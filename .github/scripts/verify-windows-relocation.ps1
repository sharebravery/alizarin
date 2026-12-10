$ErrorActionPreference = 'Stop'

function New-RelocationFixture {
    param([Parameter(Mandatory)][string]$Stage)

    if (-not [Environment]::UserInteractive -or [Diagnostics.Process]::GetCurrentProcess().SessionId -eq 0) {
        throw 'The document relocation probe requires an interactive Windows desktop.'
    }
    $state = Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'com.alizarin.editor'
    if ((Test-Path -LiteralPath $state) -or (Get-Process -Name 'alizarin' -ErrorAction SilentlyContinue)) {
        throw 'Use a fresh hosted user profile without an existing Alizarin session.'
    }
    $root = Join-Path $Stage 'Relocation fixture'
    $workspace = Join-Path $root 'Workspace'
    $drafts = Join-Path $workspace 'Drafts'
    $pictures = Join-Path $root 'Outside Photos'
    $copies = Join-Path $root 'Exported Notes'
    foreach ($directory in @($drafts, $pictures, $copies)) {
        New-Item -ItemType Directory -Path $directory -Force | Out-Null
    }

    $source = Join-Path $drafts 'Original note.md'
    $copy = Join-Path $copies 'Saved copy.md'
    $image = Join-Path $pictures 'reference.png'
    $oldReference = '../../Outside%20Photos/reference.png'
    $newReference = '../Outside%20Photos/reference.png'
    $markdown = "# Native relocation probe`n`n![Relocation fixture image]($oldReference)`n"
    $expectedCopy = $markdown.Replace($oldReference, $newReference)
    $utf8 = [Text.UTF8Encoding]::new($false)
    [IO.File]::WriteAllText($source, $markdown, $utf8)
    [IO.File]::WriteAllBytes($image, [Convert]::FromBase64String(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNwn3gCAALDAaGUQdWHAAAAAElFTkSuQmCC'
    ))
    $fixture = [pscustomobject]@{
        State = $state
        Source = $source
        Copy = $copy
        Image = $image
        ExpectedCopy = $expectedCopy
        SourceHash = (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash
        ImageHash = (Get-FileHash -LiteralPath $image -Algorithm SHA256).Hash
    }
    New-Item -ItemType Directory -Path $state | Out-Null
    try {
        $preferences = @{
            preferences = @{
                schemaVersion = 1
                preferences = @{ workspaceFolder = $workspace; language = 'en' }
            }
        }
        [IO.File]::WriteAllText((Join-Path $state 'preferences.json'), ($preferences | ConvertTo-Json -Depth 5 -Compress), $utf8)
        return $fixture
    } catch {
        Remove-Item -LiteralPath $state -Recurse -Force
        throw
    }
}

function Wait-RelocationCondition([string]$Description, [scriptblock]$Probe, [int]$Seconds = 20) {
    $deadline = [DateTime]::UtcNow.AddSeconds($Seconds)
    do {
        try {
            $result = & $Probe
            if ($result) { return $result }
        } catch [Windows.Automation.ElementNotAvailableException] {
            # WebView2 and dialogs can replace their accessibility trees.
        }
        Start-Sleep -Milliseconds 150
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "Timed out waiting for $Description."
}

function Get-RelocationControl($Root, $Type, [string]$Property, [string]$Value) {
    $propertyId = switch ($Property) {
        'name' { [Windows.Automation.AutomationElement]::NameProperty }
        'id' { [Windows.Automation.AutomationElement]::AutomationIdProperty }
        default { throw "Invalid hosted UI automation selector: $Property." }
    }
    $byType = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty, $Type)
    $byValue = [Windows.Automation.PropertyCondition]::new($propertyId, $Value)
    $condition = [Windows.Automation.AndCondition]::new([Windows.Automation.Condition[]]@($byType, $byValue))
    return $Root.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
}

function Set-RelocationDialogPath($Dialog, [string]$Path) {
    $nameControl = Wait-RelocationCondition 'the native file name field' {
        foreach ($id in @('FileNameControlHost', '1148')) {
            $match = $Dialog.FindFirst([Windows.Automation.TreeScope]::Descendants,
                [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::AutomationIdProperty, $id))
            if (-not $match) { continue }
            if ($match.Current.ControlType -eq [Windows.Automation.ControlType]::Edit) { return $match }
            $edit = $match.FindFirst([Windows.Automation.TreeScope]::Descendants,
                [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Edit))
            if ($edit) { return $edit }
        }
        foreach ($name in @('File name:', 'File name')) {
            $edit = Get-RelocationControl $Dialog ([Windows.Automation.ControlType]::Edit) 'name' $name
            if ($edit) { return $edit }
        }
    } 2
    $value = $nameControl.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
    $value.SetValue($Path)
    if ($value.Current.Value -cne $Path) { throw "Native file name did not retain the selected fixture path." }
}

function Invoke-RelocationDialogButton($Dialog, [string]$Id, [string]$Name) {
    $button = Wait-RelocationCondition "the native $Name button" {
        $match = Get-RelocationControl $Dialog ([Windows.Automation.ControlType]::Button) 'id' $Id
        if ($match) { return $match }
        return Get-RelocationControl $Dialog ([Windows.Automation.ControlType]::Button) 'name' $Name
    }
    $button.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
}

function Invoke-InstalledRelocationProbe {
    param(
        [Parameter(Mandatory)][Diagnostics.Process]$App,
        [Parameter(Mandatory)]$Fixture
    )

    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class AlizarinRelocationWindow {
    public delegate bool Enumerate(IntPtr hwnd, IntPtr data);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] static extern bool EnumWindows(Enumerate callback, IntPtr data);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder name, int maxCount);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hwnd, uint command);
    public static IntPtr[] OwnedDialogs(uint appId, IntPtr owner) {
        var dialogs = new List<IntPtr>();
        EnumWindows(delegate(IntPtr hwnd, IntPtr unused) {
            uint pid;
            GetWindowThreadProcessId(hwnd, out pid);
            if (pid == appId && IsWindowVisible(hwnd) && GetWindow(hwnd, 4) == owner) {
                var className = new StringBuilder(48);
                GetClassName(hwnd, className, className.Capacity);
                if (className.ToString() == "#32770") dialogs.Add(hwnd);
            }
            return true;
        }, IntPtr.Zero);
        return dialogs.ToArray();
    }
}
'@
    $App.Refresh()
    $mainHandle = $App.MainWindowHandle
    if ($App.HasExited -or $mainHandle -eq [IntPtr]::Zero) { throw 'The installed editor window is unavailable.' }
    $main = [Windows.Automation.AutomationElement]::FromHandle($mainHandle)

    function Send-EditorShortcut([string]$Keys) {
        if ([AlizarinRelocationWindow]::GetForegroundWindow() -ne $mainHandle) {
            [AlizarinRelocationWindow]::SetForegroundWindow($mainHandle) | Out-Null
            Wait-RelocationCondition 'the installed editor to receive focus' {
                [AlizarinRelocationWindow]::GetForegroundWindow() -eq $mainHandle
            } | Out-Null
        }
        [Windows.Forms.SendKeys]::SendWait($Keys)
    }

    function Find-NativeDialog([string[]]$AllowedTitles) {
        foreach ($handle in [AlizarinRelocationWindow]::OwnedDialogs($App.Id, $mainHandle)) {
            $panel = [Windows.Automation.AutomationElement]::FromHandle($handle)
            if ($AllowedTitles -contains $panel.Current.Name) { return $panel }
        }
    }

    function Wait-EditorImage {
        Wait-RelocationCondition 'the decoded local image in the installed WebView2' {
            Get-RelocationControl $main ([Windows.Automation.ControlType]::Image) 'name' 'Relocation fixture image'
        } | Out-Null
    }

    function Open-NativeSaveAs {
        Write-Host 'Requesting native Save As for the installed editor.'
        $pattern = $null
        $menuButton = Get-RelocationControl $main ([Windows.Automation.ControlType]::Button) 'name' 'Document menu'
        if ($menuButton -and $menuButton.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
            $pattern.Invoke()
            $saveItem = Wait-RelocationCondition 'the Save As item in the document menu' {
                $byType = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,
                    [Windows.Automation.ControlType]::MenuItem)
                $main.FindAll([Windows.Automation.TreeScope]::Descendants, $byType) |
                    Where-Object { $_.Current.Name -match '^Save As(?:\u2026|\.{3})?(?:\s|$)' } |
                    Select-Object -First 1
            }
            $saveItem.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
            Write-Host 'Invoked the Save As item in the WebView2 document menu.'
        } else {
            Send-EditorShortcut '^+s'
            Write-Host 'Sent Ctrl+Shift+S to the foreground editor.'
        }
        $titles = @('Save Markdown As', 'Save As', 'Save')
        try {
            $dialog = Wait-RelocationCondition 'the installed editor to own a native Save As dialog' { Find-NativeDialog $titles }
        } catch {
            $count = @([AlizarinRelocationWindow]::OwnedDialogs($App.Id, $mainHandle)).Count
            Write-Host "Visible native file-dialog windows owned by this editor: $count."
            throw
        }
        Write-Host ('Native Save As dialog found using its process and owner: ' + $dialog.Current.Name)
        return $dialog
    }

    function Send-NativeSaveKeys([IntPtr]$DialogHandle, [string]$Keys) {
        $owned = [AlizarinRelocationWindow]::OwnedDialogs($App.Id, $mainHandle)
        if ($DialogHandle -eq [IntPtr]::Zero -or $owned -notcontains $DialogHandle -or
            [AlizarinRelocationWindow]::GetForegroundWindow() -ne $DialogHandle) {
            throw 'The expected owned Save As dialog is not in the foreground. No dialog key was sent.'
        }
        [Windows.Forms.SendKeys]::SendWait($Keys)
    }

    function Complete-NativeSaveAs($Dialog, [bool]$Cancel) {
        $dialogHandle = [IntPtr]::new($Dialog.Current.NativeWindowHandle)
        $ownsClipboard = $false
        try {
            try {
                Set-RelocationDialogPath $Dialog $Fixture.Copy
                Write-Host 'Set the isolated destination in the native filename field through UI Automation.'
            } catch {
                if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows' -or
                    [Threading.Thread]::CurrentThread.GetApartmentState() -ne [Threading.ApartmentState]::STA) {
                    throw 'Native clipboard fallback requires a disposable Windows Actions account and STA PowerShell.'
                }
                Write-Host 'Native filename field unavailable through UI Automation. Using its Alt+N keyboard accelerator.'
                Send-NativeSaveKeys $dialogHandle '%n'
                Send-NativeSaveKeys $dialogHandle '^a'
                [Windows.Forms.Clipboard]::SetText($Fixture.Copy, [Windows.Forms.TextDataFormat]::UnicodeText)
                $ownsClipboard = $true
                Send-NativeSaveKeys $dialogHandle '^v'
                Start-Sleep -Milliseconds 150
            }
            if ($Cancel) {
                Send-NativeSaveKeys $dialogHandle '{ESC}'
            } else {
                Send-NativeSaveKeys $dialogHandle '{ENTER}'
            }
        } finally {
            if ($ownsClipboard) {
                try {
                    if ([Windows.Forms.Clipboard]::GetText([Windows.Forms.TextDataFormat]::UnicodeText) -ceq $Fixture.Copy) {
                        [Windows.Forms.Clipboard]::Clear()
                    }
                } catch {
                    Write-Warning 'Could not clear the synthetic clipboard data after the native Save As probe.'
                }
            }
        }
    }

    Write-Host 'Waiting for the command-line Markdown document to render in the installed WebView2.'
    $heading = Wait-RelocationCondition 'the command-line fixture heading' {
        Get-RelocationControl $main ([Windows.Automation.ControlType]::Text) 'name' 'Native relocation probe'
    }
    Wait-EditorImage
    Write-Host 'Command-line open rendered the Markdown and decoded its image outside the isolated Workspace.'

    $save = Open-NativeSaveAs
    Complete-NativeSaveAs $save $true
    Wait-RelocationCondition 'the canceled native Save dialog to close' {
        @([AlizarinRelocationWindow]::OwnedDialogs($App.Id, $mainHandle)).Count -eq 0
    } | Out-Null
    if (Test-Path -LiteralPath $Fixture.Copy) { throw 'Cancel created a destination file.' }
    Wait-EditorImage
    Write-Host 'Cancel left the destination absent and the source image rendered.'

    $save = Open-NativeSaveAs
    Complete-NativeSaveAs $save $false
    Write-Host 'Confirmed the native Save As dialog. Waiting for the transaction to finish.'
    Wait-RelocationCondition 'the cross-directory document copy' { Test-Path -LiteralPath $Fixture.Copy -PathType Leaf } | Out-Null
    Wait-RelocationCondition 'the editor to display the copied document name' {
        $copyName = [IO.Path]::GetFileName($Fixture.Copy)
        $byName = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, $copyName)
        $main.FindFirst([Windows.Automation.TreeScope]::Descendants, $byName)
    } | Out-Null
    Wait-EditorImage

    $expectedBytes = [Text.UTF8Encoding]::new($false).GetBytes($Fixture.ExpectedCopy)
    $actualBytes = [IO.File]::ReadAllBytes($Fixture.Copy)
    if ([Convert]::ToBase64String($actualBytes) -cne [Convert]::ToBase64String($expectedBytes)) {
        throw 'Saved Markdown bytes did not match the original with only the intended image reference changed.'
    }
    if ((Get-FileHash -LiteralPath $Fixture.Source -Algorithm SHA256).Hash -ne $Fixture.SourceHash) {
        throw 'Save As changed the original Markdown.'
    }
    if ((Get-FileHash -LiteralPath $Fixture.Image -Algorithm SHA256).Hash -ne $Fixture.ImageHash) {
        throw 'Save As changed the original image.'
    }
    $copyDirectory = [IO.Path]::GetDirectoryName($Fixture.Copy)
    if (@(Get-ChildItem -LiteralPath $copyDirectory -Force).Count -ne 1) {
        throw 'Save As created unexpected files next to the destination.'
    }
    Write-Host "Native Save As rewrote only the image reference and kept the original files."
    Write-Host "Original Markdown SHA-256 $($Fixture.SourceHash); image SHA-256 $($Fixture.ImageHash)."
}
