param(
  [Parameter(Mandatory = $true)][string]$MixdownDir,
  [int]$TimeoutSec = 300,
  [string]$ScreenshotDir = "",
  [switch]$WaitForDialogOnly
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms

Add-Type @"
using System;
using System.Runtime.InteropServices;

public static class WinMixdownInput {
    [StructLayout(LayoutKind.Sequential)]
    public struct INPUT {
        public uint type;
        public InputUnion U;
    }

    [StructLayout(LayoutKind.Explicit)]
    public struct InputUnion {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
        [FieldOffset(0)] public HARDWAREINPUT hi;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct MOUSEINPUT {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct KEYBDINPUT {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct HARDWAREINPUT {
        public uint uMsg;
        public ushort wParamL;
        public ushort wParamH;
    }

    public const uint INPUT_KEYBOARD = 1;
    public const uint KEYEVENTF_KEYUP = 0x0002;
    public const int SW_RESTORE = 9;

    [DllImport("user32.dll", SetLastError = true)]
    public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll")]
    public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);

    [DllImport("kernel32.dll")]
    public static extern uint GetCurrentThreadId();

    private static INPUT KeyEvent(ushort vk, ushort scan, uint flags) {
        INPUT inp = new INPUT();
        inp.type = INPUT_KEYBOARD;
        inp.U.ki.wVk = vk;
        inp.U.ki.wScan = scan;
        inp.U.ki.dwFlags = flags;
        return inp;
    }

    private static void SendSingle(ushort vk, ushort scan, uint flags) {
        INPUT[] inputs = new INPUT[] { KeyEvent(vk, scan, flags) };
        SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT)));
    }

    public static void SendCtrlE() {
        SendSingle(0xA2, 0x1D, 0); // VK_LCONTROL down
        System.Threading.Thread.Sleep(50);
        SendSingle(0x45, 0x12, 0); // 'E' down
        System.Threading.Thread.Sleep(50);
        SendSingle(0x45, 0x12, KEYEVENTF_KEYUP);
        System.Threading.Thread.Sleep(50);
        SendSingle(0xA2, 0x1D, KEYEVENTF_KEYUP);
    }

    public static void SendEnter() {
        SendSingle(0x0D, 0x1C, 0);
        System.Threading.Thread.Sleep(40);
        SendSingle(0x0D, 0x1C, KEYEVENTF_KEYUP);
    }

    public static void SendEscape() {
        SendSingle(0x1B, 0x01, 0);
        System.Threading.Thread.Sleep(40);
        SendSingle(0x1B, 0x01, KEYEVENTF_KEYUP);
    }

    public static bool FocusWindow(IntPtr hwnd) {
        if (hwnd == IntPtr.Zero) return false;
        if (IsIconic(hwnd)) ShowWindow(hwnd, SW_RESTORE);
        IntPtr fg = GetForegroundWindow();
        uint fgPid = 0;
        uint fgThread = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out fgPid) : 0;
        uint targetPid = 0;
        uint targetThread = GetWindowThreadProcessId(hwnd, out targetPid);
        uint curThread = GetCurrentThreadId();
        bool attachedFg = false;
        bool attachedTarget = false;
        try {
            if (fgThread != 0 && fgThread != curThread) attachedFg = AttachThreadInput(curThread, fgThread, true);
            if (targetThread != 0 && targetThread != curThread) attachedTarget = AttachThreadInput(curThread, targetThread, true);
            SetForegroundWindow(hwnd);
        } finally {
            if (attachedTarget) AttachThreadInput(curThread, targetThread, false);
            if (attachedFg) AttachThreadInput(curThread, fgThread, false);
        }
        IntPtr nowFg = GetForegroundWindow();
        uint nowPid = 0;
        if (nowFg != IntPtr.Zero) GetWindowThreadProcessId(nowFg, out nowPid);
        return nowPid == targetPid && targetPid != 0;
    }

    public static uint GetForegroundPid() {
        IntPtr fg = GetForegroundWindow();
        if (fg == IntPtr.Zero) return 0;
        uint pid = 0;
        GetWindowThreadProcessId(fg, out pid);
        return pid;
    }
}
"@

function Emit-Json($obj) {
  Write-Output ($obj | ConvertTo-Json -Compress -Depth 5)
  exit 0
}

function Save-FailScreenshot([string]$dir, [string]$tag) {
  if ([string]::IsNullOrWhiteSpace($dir)) { return $null }
  try {
    if (-not (Test-Path -LiteralPath $dir)) {
      New-Item -ItemType Directory -Path $dir -Force | Out-Null
    }
    $bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
    $bmp = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
    $gfx = [System.Drawing.Graphics]::FromImage($bmp)
    try {
      $gfx.CopyFromScreen($bounds.Left, $bounds.Top, 0, 0, $bmp.Size)
      $stamp = (Get-Date).ToString("yyyyMMdd-HHmmss-fff")
      $path = Join-Path $dir ("export-" + $tag + "-" + $stamp + ".png")
      $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
      return $path
    } finally {
      $gfx.Dispose()
      $bmp.Dispose()
    }
  } catch {
    return $null
  }
}

function Get-StudioDialogs([int]$processId) {
  $list = @()
  $seen = @{}
  try {
    $root = [System.Windows.Automation.AutomationElement]::RootElement
    $pidCond = New-Object System.Windows.Automation.PropertyCondition(
      [System.Windows.Automation.AutomationElement]::ProcessIdProperty,
      $processId
    )
    $topWins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, $pidCond)
    foreach ($w in $topWins) {
      try {
        $c = $w.Current
        if ($c.ClassName -eq "CCLDialogClass") {
          $h = [int64]$c.NativeWindowHandle
          if (-not $seen.ContainsKey($h)) {
            $seen[$h] = $true
            $list += [PSCustomObject]@{ Name = $c.Name; ClassName = $c.ClassName; Handle = $h }
          }
        }
        $dlgCond = New-Object System.Windows.Automation.PropertyCondition(
          [System.Windows.Automation.AutomationElement]::ClassNameProperty,
          "CCLDialogClass"
        )
        $children = $w.FindAll([System.Windows.Automation.TreeScope]::Children, $dlgCond)
        foreach ($d in $children) {
          try {
            $dc = $d.Current
            $dh = [int64]$dc.NativeWindowHandle
            if (-not $seen.ContainsKey($dh)) {
              $seen[$dh] = $true
              $list += [PSCustomObject]@{ Name = $dc.Name; ClassName = $dc.ClassName; Handle = $dh }
            }
          } catch {}
        }
      } catch {}
    }
  } catch {}
  return ,$list
}

function Get-WavSnapshot([string]$dir) {
  $map = @{}
  if (Test-Path -LiteralPath $dir) {
    foreach ($f in (Get-ChildItem -LiteralPath $dir -File -Filter "*.wav" -ErrorAction SilentlyContinue)) {
      $map[$f.FullName] = "$($f.Length):$($f.LastWriteTimeUtc.Ticks)"
    }
  }
  return $map
}

function Find-ChangedWav([string]$dir, $beforeMap) {
  if (-not (Test-Path -LiteralPath $dir)) { return $null }
  $changed = Get-ChildItem -LiteralPath $dir -File -Filter "*.wav" -ErrorAction SilentlyContinue |
    Where-Object {
      $sig = "$($_.Length):$($_.LastWriteTimeUtc.Ticks)"
      (-not $beforeMap.ContainsKey($_.FullName)) -or ($beforeMap[$_.FullName] -ne $sig)
    } |
    Sort-Object LastWriteTimeUtc -Descending |
    Select-Object -First 1
  if ($changed) { return $changed.FullName }
  return $null
}

$proc = Get-Process -Name "Studio Pro" -ErrorAction SilentlyContinue |
  Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero } |
  Select-Object -First 1

if (-not $proc) {
  Emit-Json @{ ok = $false; reason = "not_running"; error = "Studio Pro window not found" }
}

$procId = [int]$proc.Id
if (-not $WaitForDialogOnly) {
  $initialDialogs = Get-StudioDialogs $procId
  if ($initialDialogs.Count -gt 0) {
    $shot = Save-FailScreenshot $ScreenshotDir "already-open"
    Emit-Json @{
      ok = $false
      reason = "dialog_already_open"
      dialogTitle = ($initialDialogs.Name -join "; ")
      screenshot = $shot
      error = "A modal dialog is already open in Studio Pro; close it before exporting."
    }
  }
}

$beforeWavs = Get-WavSnapshot $MixdownDir

if (-not $WaitForDialogOnly) {
  if (-not [WinMixdownInput]::FocusWindow($proc.MainWindowHandle)) {
    Emit-Json @{ ok = $false; reason = "focus_failed"; error = "Could not bring Studio Pro to the foreground" }
  }
  Start-Sleep -Milliseconds 150
  [WinMixdownInput]::SendCtrlE()
}

$opened = $null
$waitOpenSec = if ($WaitForDialogOnly) { 8 } else { 3.5 }
$openDeadline = (Get-Date).AddSeconds($waitOpenSec)
while ((Get-Date) -lt $openDeadline) {
  Start-Sleep -Milliseconds 100
  $dialogs = Get-StudioDialogs $procId
  if ($dialogs.Count -gt 0) {
    $opened = $dialogs
    break
  }
}

if (-not $opened -or $opened.Count -eq 0) {
  $shot = Save-FailScreenshot $ScreenshotDir "no-dialog"
  Emit-Json @{
    ok = $false
    reason = "dialog_not_found"
    screenshot = $shot
    error = "Export Mixdown dialog did not open within ${waitOpenSec}s."
  }
}

$openedTitle = ($opened[0].Name)
if ($opened.Count -ne 1 -or ($openedTitle -notmatch "^(Экспорт микса|Export Mixdown)$")) {
  $shot = Save-FailScreenshot $ScreenshotDir "unexpected-open"
  [WinMixdownInput]::SendEscape()
  Emit-Json @{
    ok = $false
    reason = "unexpected_dialog"
    dialogTitle = ($opened.Name -join "; ")
    dialogCount = $opened.Count
    screenshot = $shot
    error = "Unexpected dialog opened instead of Export Mixdown: $($opened.Name -join '; ')"
  }
}

if (-not $WaitForDialogOnly -and [WinMixdownInput]::GetForegroundPid() -ne [uint32]$procId) {
  [WinMixdownInput]::SendEscape()
  Emit-Json @{
    ok = $false
    reason = "focus_lost"
    error = "Studio Pro lost foreground focus before confirming Export Mixdown."
  }
}
if ($WaitForDialogOnly) {
  $dlgPtr = [IntPtr]$opened[0].Handle
  $okFocus = [WinMixdownInput]::FocusWindow($dlgPtr)
  if (-not $okFocus) { $okFocus = [WinMixdownInput]::FocusWindow($proc.MainWindowHandle) }
  if (-not $okFocus) {
    [WinMixdownInput]::SendEscape()
    Emit-Json @{ ok = $false; reason = "focus_failed"; error = "Could not bring Studio Pro to the foreground to confirm Export Mixdown" }
  }
}

$exportHandle = $opened[0].Handle
$startTime = Get-Date
Start-Sleep -Milliseconds 150
[WinMixdownInput]::SendEnter()

$deadline = $startTime.AddSeconds($TimeoutSec)
$detected = $null
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 250
  $dialogs = Get-StudioDialogs $procId
  $detected = Find-ChangedWav $MixdownDir $beforeWavs

  if ($dialogs.Count -ge 2) {
    $shot = Save-FailScreenshot $ScreenshotDir "nested-popup"
    [WinMixdownInput]::SendEscape()
    Start-Sleep -Milliseconds 150
    [WinMixdownInput]::SendEscape()
    Emit-Json @{
      ok = $false
      reason = "unexpected_dialog"
      dialogTitle = ($dialogs.Name -join "; ")
      dialogCount = $dialogs.Count
      screenshot = $shot
      error = "Unexpected popup appeared after pressing Enter: $($dialogs.Name -join '; ')"
    }
  }

  if ($dialogs.Count -eq 1) {
    $cur = $dialogs[0]
    $elapsed = ((Get-Date) - $startTime).TotalSeconds
    $badTitle = $cur.Name -match "Перезапис|Overwrite|Ошибка|Error|Предупрежд|Warning|существует|already exists|Недостаточно|Invalid|Cannot"
    $stuckSame = ($cur.Handle -eq $exportHandle) -and ($elapsed -ge 3.5) -and (-not $detected)
    if ($badTitle -or $stuckSame) {
      $shot = Save-FailScreenshot $ScreenshotDir "dialog-stuck"
      [WinMixdownInput]::SendEscape()
      Emit-Json @{
        ok = $false
        reason = "unexpected_dialog"
        dialogTitle = $cur.Name
        screenshot = $shot
        error = "Export Mixdown showed an unexpected prompt or did not start: $($cur.Name)"
      }
    }
    continue
  }

  # All dialogs closed: wait briefly for filesystem flush if WAV not seen yet
  $flushDeadline = (Get-Date).AddSeconds(3)
  while (-not $detected -and (Get-Date) -lt $flushDeadline) {
    Start-Sleep -Milliseconds 150
    $detected = Find-ChangedWav $MixdownDir $beforeWavs
  }

  $durMs = [int]((Get-Date) - $startTime).TotalMilliseconds
  Emit-Json @{
    ok = $true
    dialogTitle = $openedTitle
    durationMs = $durMs
    detectedFile = $detected
  }
}

$shot = Save-FailScreenshot $ScreenshotDir "timeout"
$durMs = [int]((Get-Date) - $startTime).TotalMilliseconds
Emit-Json @{
  ok = $false
  reason = "timeout"
  durationMs = $durMs
  screenshot = $shot
  error = "Export did not complete within ${TimeoutSec}s."
}
