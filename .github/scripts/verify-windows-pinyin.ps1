$ErrorActionPreference = 'Stop'

function Assert-WindowsHostedPinyinDesktop {
    if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows' -or $env:RUNNER_ARCH -ne 'ARM64') {
        throw 'The Pinyin probe requires the disposable Windows ARM64 Actions runner.'
    }
    if (-not [Environment]::UserInteractive -or [Diagnostics.Process]::GetCurrentProcess().SessionId -eq 0) {
        throw 'Pinyin unavailable: the runner has no interactive desktop.'
    }
    $os = Get-CimInstance Win32_OperatingSystem
    if ($os.ProductType -ne 1 -or [int]$os.BuildNumber -lt 22000 -or $os.OSArchitecture -notmatch 'ARM') {
        throw 'Pinyin unavailable: the runner is not a Windows 11 desktop client.'
    }
    $capability = Get-WindowsCapability -Online -Name 'Language.Basic~~~zh-CN~0.0.1.0'
    if ($capability.State -ne 'Installed') {
        throw "Pinyin unavailable: Simplified Chinese Basic Typing capability state is $($capability.State)."
    }
    Write-Host "Windows 11 ARM64 interactive build $($os.BuildNumber), Simplified Chinese Basic Typing installed."
}

function Enable-WindowsHostedPinyinProfile {
    Assert-WindowsHostedPinyinDesktop
    $original = [pscustomobject]@{
        LanguageList = Get-WinUserLanguageList
        InputTip = (Get-WinDefaultInputMethodOverride).InputMethodTip
    }
    $pinyinTip = '0804:{81D4E9C9-1D3B-41BC-9E6C-4B40BF79E35E}{FA550B04-5AD7-411F-A5AC-CA038EC515D7}'
    $languages = New-WinUserLanguageList -Language 'en-US'
    $languages.Add('zh-CN')
    $english = $languages | Where-Object LanguageTag -eq 'en-US'
    $chinese = $languages | Where-Object LanguageTag -eq 'zh-CN'
    $english.InputMethodTips.Clear()
    $english.InputMethodTips.Add('0409:00000409')
    $chinese.InputMethodTips.Clear()
    $chinese.InputMethodTips.Add($pinyinTip)
    try {
        Set-WinUserLanguageList -LanguageList $languages -Force
        Set-WinDefaultInputMethodOverride -InputTip $pinyinTip
        $registeredLanguages = Get-WinUserLanguageList
        foreach ($language in $registeredLanguages) {
            Write-Host "Hosted profile $($language.LanguageTag) uses $($language.InputMethodTips -join ',')."
        }
        $pinyinProfile = $registeredLanguages | Where-Object { $_.InputMethodTips -contains $pinyinTip }
        if (-not $pinyinProfile) {
            throw 'Pinyin unavailable: Windows did not register Microsoft Pinyin for this hosted account.'
        }
    } catch {
        Restore-WindowsHostedPinyinProfile $original
        throw
    }
    return $original
}

function Restore-WindowsHostedPinyinProfile($Profile) {
    if (-not $Profile) { return }
    Set-WinUserLanguageList -LanguageList $Profile.LanguageList -Force
    if ($Profile.InputTip) { Set-WinDefaultInputMethodOverride -InputTip $Profile.InputTip }
    else { Set-WinDefaultInputMethodOverride }
}

function Invoke-InstalledPinyinProbe {
    param(
        [Parameter(Mandatory)][Diagnostics.Process]$App,
        [Parameter(Mandatory)]$Fixture,
        [Parameter(Mandatory)][string]$InstalledPath
    )

    Assert-WindowsHostedPinyinDesktop
    Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class AlizarinPinyinKeys {
    [StructLayout(LayoutKind.Sequential)]
    struct MouseInput { public int X, Y; public uint Data, Flags, Time; public UIntPtr Extra; }
    [StructLayout(LayoutKind.Sequential)]
    struct KeyInput { public ushort Key, Scan; public uint Flags, Time; public UIntPtr Extra; }
    [StructLayout(LayoutKind.Explicit)]
    struct InputData {
        [FieldOffset(0)] public MouseInput Mouse;
        [FieldOffset(0)] public KeyInput Keyboard;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Input { public uint Type; public InputData Data; }

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool IsWow64Process2(IntPtr process, out ushort machine, out ushort nativeMachine);
    [DllImport("user32.dll")]
    static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")]
    static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")]
    static extern IntPtr GetKeyboardLayout(uint thread);
    [DllImport("user32.dll")]
    public static extern short GetKeyState(int key);
    [DllImport("user32.dll", SetLastError = true)]
    static extern uint SendInput(uint count, Input[] input, int size);

    public static bool ForegroundIs(IntPtr expected) { return GetForegroundWindow() == expected; }
    public static ushort ForegroundLanguage(IntPtr expected) {
        if (!ForegroundIs(expected)) return 0;
        uint pid;
        uint thread = GetWindowThreadProcessId(expected, out pid);
        return (ushort)(GetKeyboardLayout(thread).ToInt64() & 0xffff);
    }
    static Input Event(ushort key, uint flags) {
        return new Input { Type = 1, Data = new InputData { Keyboard = new KeyInput { Key = key, Flags = flags } } };
    }
    public static void Press(IntPtr expected, ushort key, ushort modifier, bool extended) {
        if (!ForegroundIs(expected)) throw new InvalidOperationException("The fixture editor lost foreground focus.");
        uint keyFlags = extended ? 1u : 0u;
        uint modifierFlags = modifier == 0x5B ? 1u : 0u;
        Input[] events = modifier == 0
            ? new Input[] { Event(key, keyFlags), Event(key, keyFlags | 2u) }
            : new Input[] { Event(modifier, modifierFlags), Event(key, keyFlags), Event(key, keyFlags | 2u), Event(modifier, modifierFlags | 2u) };
        if (SendInput((uint)events.Length, events, Marshal.SizeOf(typeof(Input))) != events.Length) {
            throw new Win32Exception(Marshal.GetLastWin32Error(), "SendInput did not submit every physical-key event.");
        }
    }
}
'@
    $App.Refresh()
    $mainHandle = $App.MainWindowHandle
    if ($App.HasExited -or $mainHandle -eq [IntPtr]::Zero) { throw 'The installed WebView2 editor is unavailable.' }
    $processImage = (Get-CimInstance Win32_Process -Filter "ProcessId = $($App.Id)").ExecutablePath
    if (-not $processImage -or $processImage -ne $InstalledPath) {
        throw "The probe did not find the expected installed Alizarin process."
    }
    $reader = [IO.BinaryReader]::new([IO.File]::OpenRead($InstalledPath))
    try {
        if ($reader.ReadUInt16() -ne 0x5a4d) { throw 'Missing DOS header.' }
        $reader.BaseStream.Position = 0x3c
        $reader.BaseStream.Position = $reader.ReadUInt32()
        if ($reader.ReadUInt32() -ne 0x4550 -or $reader.ReadUInt16() -ne 0x8664) {
            throw 'The installed process image is not x64.'
        }
    } finally { $reader.Dispose() }
    [uint16]$processMachine = 0
    [uint16]$nativeMachine = 0
    if ([AlizarinPinyinKeys]::IsWow64Process2($App.Handle, [ref]$processMachine, [ref]$nativeMachine)) {
        Write-Host ('Process architecture API returned process 0x{0:X4}, host 0x{1:X4}.' -f $processMachine, $nativeMachine)
    }
    Write-Host 'Verified the running process is the installed x64 PE on the tested Windows 11 ARM64 host.'

    $main = [Windows.Automation.AutomationElement]::FromHandle($mainHandle)
    $anchor = 'Native input anchor'
    $heading = '# Native Windows Pinyin Probe'
    $originalText = "$heading`n`n$anchor`n"
    $note = Join-Path ([IO.Path]::GetDirectoryName($Fixture.Source)) 'Native Pinyin Probe.md'
    $utf8 = [Text.UTF8Encoding]::new($false)
    $visualChinese = [string][char]0x4E2D + [char]0x6587
    $sourceChinese = [string][char]0x4F60 + [char]0x597D
    $expectedVisual = "$heading`n`n$anchor$visualChinese`n"
    $expectedSource = "$expectedVisual$sourceChinese`n"

    function Press-PinyinKey([uint16]$Key, [uint16]$Modifier = 0, [bool]$Extended = $false) {
        [AlizarinPinyinKeys]::Press($mainHandle, $Key, $Modifier, $Extended)
        Start-Sleep -Milliseconds 65
    }

    function Can-See-PinyinText([string]$Text) {
        if (-not [AlizarinPinyinKeys]::ForegroundIs($mainHandle)) { return $false }
        $focus = [Windows.Automation.AutomationElement]::FocusedElement
        $pattern = $null
        if ($focus -and $focus.TryGetCurrentPattern([Windows.Automation.TextPattern]::Pattern, [ref]$pattern)) {
            if ($pattern.DocumentRange.GetText(1024).Contains($Text)) { return $true }
        }
        if ($focus -and $focus.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) {
            if ($pattern.Current.Value.Contains($Text)) { return $true }
        }
        return $null -ne (Get-RelocationControl $main ([Windows.Automation.ControlType]::Text) 'name' $Text)
    }

    function Wait-PinyinLayout {
        Wait-RelocationCondition 'foreground WebView2 to receive the Microsoft Pinyin language change' {
            [AlizarinPinyinKeys]::ForegroundLanguage($mainHandle) -eq 0x0804
        } | Out-Null
        Start-Sleep -Milliseconds 350
    }

    function Verify-PinyinEdit([string]$Mode, [string]$Roman, [string]$Before, [string]$After, [string]$ExpectedText) {
        $beforeBytes = [Convert]::ToBase64String($utf8.GetBytes($Before))
        $afterBytes = [Convert]::ToBase64String($utf8.GetBytes($After))
        if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($note)) -cne $beforeBytes) {
            throw "The $Mode fixture changed before composition started."
        }
        Press-PinyinKey 0x23 0x11 $true  # Ctrl+End
        Wait-PinyinLayout
        foreach ($letter in $Roman.ToUpperInvariant().ToCharArray()) {
            Press-PinyinKey ([uint16]$letter)
        }
        Start-Sleep -Milliseconds 1300
        $during = [IO.File]::ReadAllBytes($note)
        if ([Convert]::ToBase64String($during) -cne $beforeBytes) {
            $duringText = $utf8.GetString($during)
            if ($duringText.Contains($Roman)) { throw "Microsoft Pinyin did not compose in $Mode. Roman input was saved." }
            throw "The $Mode fixture changed before the selected candidate was committed."
        }
        if ([AlizarinPinyinKeys]::ForegroundLanguage($mainHandle) -ne 0x0804) {
            throw 'The selected Pinyin profile changed before commit.'
        }
        Press-PinyinKey 0x20  # Select first Pinyin candidate using Space.
        Wait-RelocationCondition "the committed $Mode text in the WebView2 editor" {
            Can-See-PinyinText $ExpectedText
        } | Out-Null
        try {
            Wait-RelocationCondition "exact autosave after the $Mode candidate was committed" {
                [Convert]::ToBase64String([IO.File]::ReadAllBytes($note)) -ceq $afterBytes
            } | Out-Null
        } catch {
            $actual = [Convert]::ToBase64String([IO.File]::ReadAllBytes($note))
            Write-Host "Expected fixture UTF-8 base64 $afterBytes, observed $actual."
            throw
        }
        Write-Host "Microsoft Pinyin $($Mode): uncommitted text left the file unchanged, exact committed UTF-8 autosaved."
    }

    try {
        Wait-RelocationCondition 'the synthetic document to render in Visual mode' {
            Get-RelocationControl $main ([Windows.Automation.ControlType]::Text) 'name' $anchor
        } 55 | Out-Null
        if (-not [AlizarinPinyinKeys]::ForegroundIs($mainHandle)) {
            [AlizarinPinyinKeys]::SetForegroundWindow($mainHandle) | Out-Null
        }
        Wait-RelocationCondition 'the installed editor to own the desktop focus' {
            [AlizarinPinyinKeys]::ForegroundIs($mainHandle)
        } | Out-Null
        if (-not (Can-See-PinyinText $anchor)) {
            throw 'The rendered fixture was not available to the active input context.'
        }
        Write-Host 'The synthetic Visual document rendered and the installed editor owns the foreground.'
    } catch {
        Write-Host "Editor process owns foreground: $([AlizarinPinyinKeys]::ForegroundIs($mainHandle))."
        $focused = [Windows.Automation.AutomationElement]::FocusedElement
        if ($focused -and $focused.Current.ProcessId -eq $App.Id) {
            Write-Host "Focused UI Automation control $($focused.Current.ControlType.ProgrammaticName) $($focused.Current.Name)."
        }
        $children = $main.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition)
        for ($index = 0; $index -lt [Math]::Min($children.Count, 35); $index++) {
            $child = $children.Item($index)
            Write-Host "Fixture window UI $($child.Current.ControlType.ProgrammaticName) $($child.Current.Name)."
        }
        throw
    }
    if (([AlizarinPinyinKeys]::GetKeyState(0x14) -band 1) -ne 0) { throw 'Pinyin unavailable: Caps Lock is enabled.' }

    if ([AlizarinPinyinKeys]::ForegroundLanguage($mainHandle) -ne 0x0804) {
        Press-PinyinKey 0x20 0x5B  # Win+Space selects the only other profile.
    }
    Wait-PinyinLayout
    Verify-PinyinEdit 'Visual' 'zhongwen' $originalText $expectedVisual "$anchor$visualChinese"

    Press-PinyinKey 0xBF 0x11  # Ctrl+/
    Wait-RelocationCondition 'the Source editor to expose literal Markdown' { Can-See-PinyinText $heading } | Out-Null
    Verify-PinyinEdit 'Source' 'nihao' $expectedVisual $expectedSource $sourceChinese
    Press-PinyinKey 0x20 0x5B  # Return to the initial input profile.
    Wait-RelocationCondition 'the foreground editor to return to the US input profile' {
        [AlizarinPinyinKeys]::ForegroundLanguage($mainHandle) -eq 0x0409
    } | Out-Null
    Write-Host 'Windows 11 ARM64 emulation Pinyin probe completed for the x64 installer payload.'
}
