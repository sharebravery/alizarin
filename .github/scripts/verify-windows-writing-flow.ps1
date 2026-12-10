$ErrorActionPreference = 'Stop'

function Invoke-InstalledWritingFlowProbe {
    param(
        [Parameter(Mandatory)][Diagnostics.Process]$App,
        [Parameter(Mandatory)]$Fixture
    )

    if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows') {
        throw 'Run this clipboard probe only on the disposable Windows Actions desktop.'
    }
    if ([Threading.Thread]::CurrentThread.GetApartmentState() -ne [Threading.ApartmentState]::STA) {
        throw 'Native clipboard verification requires Windows PowerShell in STA mode.'
    }
    Add-Type -AssemblyName System.Drawing, System.Windows.Forms
    $App.Refresh()
    $mainHandle = $App.MainWindowHandle
    if ($App.HasExited -or $mainHandle -eq [IntPtr]::Zero) {
        throw 'The installed WebView2 editor is unavailable after Save As.'
    }
    $main = [Windows.Automation.AutomationElement]::FromHandle($mainHandle)
    $copyDirectory = [IO.Path]::GetDirectoryName($Fixture.Copy)
    $assets = Join-Path $copyDirectory 'assets'
    if ((Test-Path -LiteralPath $assets) -or -not (Test-Path -LiteralPath $Fixture.Copy -PathType Leaf)) {
        throw 'The writing probe requires the untouched result of the native Save As fixture.'
    }
    $retainedImage = 'Relocation fixture image'
    $visualMarker = 'Windows clipboard typing marker'
    $sourceMarker = 'Windows source mode marker'
    $attachment = [regex]'!\[[^\]\r\n]*\]\((assets/[A-Za-z0-9._-]+\.png)\)'

    function Send-WritingKeys([string]$Keys) {
        if ([AlizarinRelocationWindow]::GetForegroundWindow() -ne $mainHandle) {
            throw "The isolated editor lost foreground focus before sending $Keys."
        }
        [System.Windows.Forms.SendKeys]::SendWait($Keys)
    }

    function Find-ExistingImage {
        Get-RelocationControl $main ([Windows.Automation.ControlType]::Image) 'name' $retainedImage
    }

    function Source-EditorReady {
        if (Find-ExistingImage) { return $false }
        $header = '# Native relocation probe'
        $focus = [Windows.Automation.AutomationElement]::FocusedElement
        $pattern = $null
        if ($focus -and $focus.TryGetCurrentPattern([Windows.Automation.TextPattern]::Pattern, [ref]$pattern)) {
            if ($pattern.DocumentRange.GetText(1024).Contains($header)) { return $true }
        }
        if ($focus -and $focus.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) {
            if ($pattern.Current.Value.Contains($header)) { return $true }
        }
        $line = Get-RelocationControl $main ([Windows.Automation.ControlType]::Text) 'name' $header
        return $null -ne $line
    }

    function Get-WritingSnapshot {
        $markdown = [IO.File]::ReadAllText($Fixture.Copy)
        $references = $attachment.Matches($markdown)
        if ($references.Count -ne 1 -or -not $markdown.Contains($visualMarker)) { return }
        $reference = $references[0].Groups[1].Value
        $path = Join-Path $copyDirectory $reference
        if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { return }
        return [pscustomobject]@{ Markdown = $markdown; Reference = $reference; Path = $path }
    }

    Wait-RelocationCondition 'the original image in Visual mode' { Find-ExistingImage } | Out-Null
    Send-WritingKeys '^{END}{ENTER}'

    $background = [Drawing.Color]::FromArgb(255, 24, 84, 176)
    $corner = [Drawing.Color]::FromArgb(255, 238, 174, 25)
    $bitmap = [Drawing.Bitmap]::new(24, 18)
    try {
        $graphics = [Drawing.Graphics]::FromImage($bitmap)
        try { $graphics.Clear($background) } finally { $graphics.Dispose() }
        $bitmap.SetPixel(23, 17, $corner)
        [Windows.Forms.Clipboard]::SetImage($bitmap)
        $clipboardImage = [Windows.Forms.Clipboard]::GetImage()
        if (-not $clipboardImage) { throw 'Windows did not retain the native clipboard bitmap.' }
        try {
            if ($clipboardImage.Width -ne 24 -or $clipboardImage.Height -ne 18) {
                throw 'The native clipboard did not contain the expected raster dimensions.'
            }
        } finally {
            $clipboardImage.Dispose()
        }
        Send-WritingKeys ('^v' + $visualMarker)
        $visual = Wait-RelocationCondition 'native clipboard raster, following keystrokes and autosave' { Get-WritingSnapshot }
    } finally {
        try { [Windows.Forms.Clipboard]::Clear() } finally { $bitmap.Dispose() }
    }
    $link = $attachment.Match($visual.Markdown)
    if ($link.Index -ge $visual.Markdown.IndexOf($visualMarker, [StringComparison]::Ordinal)) {
        throw 'The pasted image did not retain its location before the following typed text.'
    }
    if (-not $visual.Markdown.Contains('![Relocation fixture image](../Outside%20Photos/reference.png)')) {
        throw 'The clipboard paste changed the existing local image link.'
    }
    if (@(Get-ChildItem -LiteralPath $assets -Force).Count -ne 1) {
        throw 'The clipboard paste did not publish exactly one attachment.'
    }
    $savedImage = [Drawing.Bitmap]::new($visual.Path)
    try {
        if ($savedImage.Width -ne 24 -or $savedImage.Height -ne 18 -or
            $savedImage.GetPixel(0, 0).ToArgb() -ne $background.ToArgb() -or
            $savedImage.GetPixel(23, 17).ToArgb() -ne $corner.ToArgb()) {
            throw 'The published PNG did not match the native clipboard raster.'
        }
    } finally {
        $savedImage.Dispose()
    }
    $assetHash = (Get-FileHash -LiteralPath $visual.Path -Algorithm SHA256).Hash
    Write-Host "WebView2 clipboard raster and following text autosaved with attachment SHA-256 $assetHash."

    Send-WritingKeys '^/'
    Wait-RelocationCondition 'the focused Source editor to expose literal Markdown' { Source-EditorReady } | Out-Null
    Send-WritingKeys ('^{END}{ENTER}' + $sourceMarker)
    $source = Wait-RelocationCondition 'the Source mode edit to autosave' {
        $snapshot = Get-WritingSnapshot
        if ($snapshot -and $snapshot.Markdown.Contains($sourceMarker)) { return $snapshot }
    }
    if ($source.Reference -cne $visual.Reference) { throw 'The Source transition changed the pasted image reference.' }

    Send-WritingKeys '^/'
    Wait-RelocationCondition 'the original decoded raster to return in Visual mode' { Find-ExistingImage } | Out-Null
    Send-WritingKeys '^s'
    $final = Get-WritingSnapshot
    if (-not $final -or $final.Reference -cne $source.Reference -or
        -not $final.Markdown.Contains($sourceMarker) -or
        (Get-FileHash -LiteralPath $final.Path -Algorithm SHA256).Hash -ne $assetHash -or
        (Get-FileHash -LiteralPath $Fixture.Source -Algorithm SHA256).Hash -ne $Fixture.SourceHash -or
        (Get-FileHash -LiteralPath $Fixture.Image -Algorithm SHA256).Hash -ne $Fixture.ImageHash) {
        throw 'Visual/Source round trip lost writing or changed an image or original Markdown.'
    }
    Write-Host 'Installed WebView2 retained both edits, the rebased link and the clipboard attachment through the editor mode round trip.'
}
