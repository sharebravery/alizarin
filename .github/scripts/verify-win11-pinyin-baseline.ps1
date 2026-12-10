$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
. (Join-Path $PSScriptRoot 'verify-windows-relocation.ps1')
. (Join-Path $PSScriptRoot 'verify-windows-pinyin.ps1')

$archive = Join-Path $env:RUNNER_TEMP 'alizarin-download/Alizarin-v0.1.1-windows-x64.zip'
$stage = (New-Item -ItemType Directory -Path (Join-Path $env:RUNNER_TEMP ([guid]::NewGuid()))).FullName
$profileBefore = $null
$fixture = $null
$app = $null
try {
    Assert-WindowsHostedPinyinDesktop
    $unpacked = Join-Path $stage 'download'
    $install = Join-Path $stage 'Alizarin install'
    Expand-Archive -LiteralPath $archive -DestinationPath $unpacked
    Write-Host "Candidate ZIP SHA-256 $((Get-FileHash -LiteralPath $archive).Hash)."
    $setup = Join-Path $unpacked 'Alizarin-v0.1.1-windows-x64-setup.exe'
    $installer = Start-Process -FilePath $setup -ArgumentList "/S /D=$install" -Wait -PassThru
    if ($installer.ExitCode -ne 0) { throw "NSIS install exited with $($installer.ExitCode)." }
    $profileBefore = Enable-WindowsHostedPinyinProfile
    $fixture = New-RelocationFixture -Stage $stage
    $note = Join-Path ([IO.Path]::GetDirectoryName($fixture.Source)) 'Native Pinyin Probe.md'
    [IO.File]::WriteAllText($note, "# Native Windows Pinyin Probe`n`nNative input anchor`n", [Text.UTF8Encoding]::new($false))
    $installed = Join-Path $install 'alizarin.exe'
    $app = Start-Process -FilePath $installed -ArgumentList ('"' + $note + '"') -PassThru
    Wait-RelocationCondition 'the installed Alizarin editor window' {
        $app.Refresh()
        if ($app.HasExited) { throw "Alizarin process exited before validation with $($app.ExitCode)." }
        if ($app.MainWindowHandle -ne [IntPtr]::Zero) { return $app.MainWindowHandle }
    } | Out-Null
    Invoke-InstalledPinyinProbe -App $app -Fixture $fixture -InstalledPath $installed
    if (-not $app.CloseMainWindow() -or -not $app.WaitForExit(15000) -or $app.ExitCode -ne 0) {
        throw 'The installed app did not close normally.'
    }
} finally {
    if ($app -and -not $app.HasExited) {
        Stop-Process -Id $app.Id -Force -ErrorAction SilentlyContinue
        $app.WaitForExit(15000) | Out-Null
    }
    try { Restore-WindowsHostedPinyinProfile $profileBefore } catch { Write-Warning $_ }
    if ($fixture) { Remove-Item -LiteralPath $fixture.State -Recurse -Force -ErrorAction SilentlyContinue }
    Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
}
