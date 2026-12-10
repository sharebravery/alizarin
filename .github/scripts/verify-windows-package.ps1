param(
    [Parameter(Mandatory)][string]$Tag,
    [Parameter(Mandatory)][string]$Archive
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
$unpacked = Join-Path $stage 'download'
$install = Join-Path $stage 'Alizarin install'
$app = $null
$relocationFixture = $null
try {
    Write-Host "Downloaded ZIP SHA-256: $((Get-FileHash -LiteralPath $Archive).Hash)"
    Expand-Archive -LiteralPath $Archive -DestinationPath $unpacked
    $setup = Join-Path $unpacked "Alizarin-$Tag-windows-x64-setup.exe"
    foreach ($notice in @(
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
    )) {
        $file = Get-Item -LiteralPath (Join-Path $unpacked $notice)
        if ($file.Length -eq 0) { throw "Missing notice content: $notice." }
    }

    # The standard NSIS bootstrap executable is x86. Its installed payload must be x64.
    Assert-PE $setup 0x014c
    $installer = Start-Process -FilePath $setup -ArgumentList "/S /D=$install" -Wait -PassThru
    if ($installer.ExitCode -ne 0) { throw "Silent setup exited with code $($installer.ExitCode)." }
    Write-Host "Silent installation exited successfully: $install"

    $registration = Get-ItemProperty 'HKCU:/Software/Microsoft/Windows/CurrentVersion/Uninstall/Alizarin'
    if ($registration.DisplayVersion -ne $Tag.Substring(1) -or $registration.InstallLocation.Trim('"') -ne $install) {
        throw 'The current-user registration did not match the test installation.'
    }

    $installed = Join-Path $install 'alizarin.exe'
    Assert-PE $installed 0x8664
    # Tauri adds NSIS metadata to the bundled binary and restores the Cargo output.
    $payload = Join-Path $stage 'payload'
    & (Join-Path $env:ProgramFiles '7-Zip/7z.exe') e $setup "-o$payload" alizarin.exe
    if ($LASTEXITCODE -ne 0) { throw 'Could not extract the NSIS payload for comparison.' }
    $installedHash = (Get-FileHash -LiteralPath $installed).Hash
    if ($installedHash -ne (Get-FileHash -LiteralPath (Join-Path $payload 'alizarin.exe')).Hash) {
        throw 'The installed executable differs from the NSIS payload.'
    }
    Write-Host "Installed executable SHA-256 matches the NSIS payload: $installedHash"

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
    . (Join-Path $PSScriptRoot 'verify-windows-relocation.ps1')
    . (Join-Path $PSScriptRoot 'verify-windows-writing-flow.ps1')
    $relocationFixture = New-RelocationFixture -Stage $stage
    $app = Start-Process -FilePath $installed -ArgumentList ('"' + $relocationFixture.Source + '"') -PassThru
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

    Invoke-InstalledRelocationProbe -App $app -Fixture $relocationFixture
    Invoke-InstalledWritingFlowProbe -App $app -Fixture $relocationFixture

    if (-not $app.CloseMainWindow() -or -not $app.WaitForExit(15000) -or $app.ExitCode -ne 0) {
        throw 'The installed application did not exit normally after closing the editor window.'
    }
    Write-Host 'The installed Alizarin process exited normally (exit code 0).'
} catch {
    Write-Host ('Installed acceptance failure: ' + $_.Exception.Message)
    throw
} finally {
    $exited = $true
    try {
        if ($app) {
            $app.Refresh()
            if (-not $app.HasExited) {
                Stop-Process -Id $app.Id -Force -ErrorAction Stop
                $exited = $app.WaitForExit(15000)
            }
        }
    } catch {
        $exited = $false
        Write-Warning 'Could not wait for the isolated verification process.'
    }
    if ($exited) {
        $paths = @($stage)
        if ($relocationFixture) { $paths += $relocationFixture.State }
        foreach ($path in $paths) {
            if (Test-Path -LiteralPath $path) {
                try { Remove-Item -LiteralPath $path -Recurse -Force -ErrorAction Stop }
                catch { Write-Warning ('The disposable runner will remove leftover verification files: ' + $_.Exception.Message) }
            }
        }
    }
}
