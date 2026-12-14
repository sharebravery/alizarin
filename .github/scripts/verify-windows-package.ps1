param(
    [Parameter(Mandatory)][string]$Tag,
    [Parameter(Mandatory)][string]$Installer
)

$ErrorActionPreference = 'Stop'

function Assert-PE($Path, $Machine) {
    $reader = [IO.BinaryReader]::new([IO.File]::OpenRead($Path))
    try {
        if ($reader.ReadUInt16() -ne 0x5a4d) { throw "$Path has no DOS header." }
        $reader.BaseStream.Position = 0x3c
        $reader.BaseStream.Position = $reader.ReadUInt32()
        if ($reader.ReadUInt32() -ne 0x4550) { throw "$Path has no PE signature." }
        $actualMachine = $reader.ReadUInt16()
        if ($actualMachine -ne $Machine) { throw ('Unexpected PE machine 0x{0:X4} in {1}.' -f $actualMachine, $Path) }
    } finally {
        $reader.Dispose()
    }

    $version = [Diagnostics.FileVersionInfo]::GetVersionInfo($Path)
    if ($version.ProductName -ne 'Alizarin' -or $version.ProductVersion -ne $Tag.Substring(1)) {
        throw "Unexpected product name or version in ${Path}: $($version.ProductName) $($version.ProductVersion)."
    }
    Write-Host ('Verified PE machine 0x{0:X4}, {1} {2}: {3}' -f $actualMachine, $version.ProductName, $version.ProductVersion, $Path)
}

$stage = (New-Item -ItemType Directory -Path (Join-Path $env:RUNNER_TEMP ([guid]::NewGuid()))).FullName
$install = Join-Path $stage 'Alizarin install'
$app = $null
try {
    $setup = (Get-Item -LiteralPath $Installer).FullName
    Write-Host "Installer SHA-256: $((Get-FileHash -LiteralPath $setup).Hash)"

    # The standard NSIS bootstrap executable is x86. Its installed payload must be x64.
    Assert-PE $setup 0x014c
    $setupProcess = Start-Process -FilePath $setup -ArgumentList "/S /D=$install" -Wait -PassThru
    if ($setupProcess.ExitCode -ne 0) { throw "Silent setup exited with code $($setupProcess.ExitCode)." }
    Write-Host "Silent installation exited successfully: $install"

    $registration = Get-ItemProperty 'HKCU:/Software/Microsoft/Windows/CurrentVersion/Uninstall/Alizarin'
    if ($registration.DisplayVersion -ne $Tag.Substring(1) -or $registration.InstallLocation.Trim('"') -ne $install) {
        throw 'The current-user registration did not match the test installation.'
    }

    $notices = @(
        'LICENSE'
        'Third-Party-Notices/SHADCN.txt'
        'Third-Party-Notices/FORMAT.txt'
        'Third-Party-Notices/NATIVE-UPSTREAM.md'
        'Third-Party-Notices/NSIS.txt'
        'Third-Party-Notices/NSIS-TAURI-UTILS.txt'
        'Third-Party-Notices/TAILWIND-CSS.txt'
        'Third-Party-Notices/TW-ANIMATE-CSS.txt'
        'Third-Party-Notices/RUST-STANDARD-LIBRARY.html'
        'Third-Party-Notices/native-licenses.md'
        'Third-Party-Notices/renderer-licenses.md'
    )

    $installed = Join-Path $install 'alizarin.exe'
    Assert-PE $installed 0x8664
    # Tauri adds NSIS metadata to the bundled binary and restores the Cargo output.
    $payload = Join-Path $stage 'payload'
    $noticeNames = $notices | ForEach-Object { Split-Path -Leaf $_ }
    & (Join-Path $env:ProgramFiles '7-Zip/7z.exe') e $setup "-o$payload" -r alizarin.exe @noticeNames
    if ($LASTEXITCODE -ne 0) { throw 'Could not extract the NSIS payload for comparison.' }
    $installedHash = (Get-FileHash -LiteralPath $installed).Hash
    if ($installedHash -ne (Get-FileHash -LiteralPath (Join-Path $payload 'alizarin.exe')).Hash) {
        throw 'The installed executable differs from the NSIS payload.'
    }
    Write-Host "Installed executable SHA-256 matches the NSIS payload: $installedHash"

    foreach ($notice in $notices) {
        $file = Get-Item -LiteralPath (Join-Path $install $notice)
        if ($file.PSIsContainer -or $file.Length -eq 0) { throw "Missing installed notice content: $notice." }
        $bundled = Join-Path $payload (Split-Path -Leaf $notice)
        if ((Get-FileHash -LiteralPath $file.FullName).Hash -ne (Get-FileHash -LiteralPath $bundled).Hash) {
            throw "The installed notice differs from the NSIS payload: $notice."
        }
    }
    $sourceLicense = Join-Path $PSScriptRoot '../../LICENSE'
    if ((Get-FileHash -LiteralPath (Join-Path $install 'LICENSE')).Hash -ne (Get-FileHash -LiteralPath $sourceLicense).Hash) {
        throw 'The installed project license differs from the repository license.'
    }
    Write-Host "Verified $($notices.Count) installed license and notice files against the NSIS payload."

    $webviewVersions = foreach ($key in @(
        'HKLM:/SOFTWARE/WOW6432Node/Microsoft/EdgeUpdate/Clients/{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
        'HKCU:/Software/Microsoft/EdgeUpdate/Clients/{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
    )) {
        $runtime = Get-ItemProperty -LiteralPath $key -Name pv -ErrorAction SilentlyContinue
        if ($runtime.pv -and $runtime.pv -ne '0.0.0.0') { $runtime.pv }
    }
    if (-not $webviewVersions) { throw 'Microsoft Edge WebView2 Evergreen Runtime was not registered after installation.' }
    Write-Host "Registered WebView2 Evergreen runtime: $($webviewVersions -join ', ')"

    if (-not [Environment]::UserInteractive -or [Diagnostics.Process]::GetCurrentProcess().SessionId -eq 0) {
        Write-Warning 'WebView2 window smoke skipped because the runner has no interactive desktop.'
        return
    }

    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
    $editorLabel = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, 'Editor')
    $app = Start-Process -FilePath $installed -PassThru
    $deadline = [DateTime]::UtcNow.AddSeconds(45)
    do {
        $app.Refresh()
        if ($app.HasExited) { throw "Alizarin exited before showing the editor (exit code $($app.ExitCode))." }
        if ($app.MainWindowHandle -ne [IntPtr]::Zero -and $app.MainWindowTitle -eq 'Alizarin') {
            $window = [Windows.Automation.AutomationElement]::FromHandle($app.MainWindowHandle)
            $editor = $window.FindFirst([Windows.Automation.TreeScope]::Descendants, $editorLabel)
            if ($editor) { break }
        }
        Start-Sleep -Milliseconds 500
    } while ([DateTime]::UtcNow -lt $deadline)
    if (-not $editor) { throw 'UI Automation could not find the editor in the installed Alizarin window.' }
    Write-Host "The Alizarin window exposed the '$($editor.Current.Name)' landmark through WebView2."

    if (-not $app.CloseMainWindow() -or -not $app.WaitForExit(15000) -or $app.ExitCode -ne 0) {
        throw 'The installed application did not exit normally after closing the editor window.'
    }
    Write-Host 'The installed Alizarin process exited normally (exit code 0).'
} finally {
    if ($app -and -not $app.HasExited) {
        Stop-Process -Id $app.Id -Force
    }
    Remove-Item -LiteralPath $stage -Recurse -Force
}
