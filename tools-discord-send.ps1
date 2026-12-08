# Sends one message in the Discord desktop app, as you, after you press Send in the companion chat.
# Opens the channel, checks that Discord really is the window in front, pastes the text, presses Enter.
# The text and channel come in through environment variables, never the command line.
$ErrorActionPreference = 'Stop'
if ($env:SB_GUILD -notmatch '^(@me|\d{5,25})$' -or $env:SB_CHANNEL -notmatch '^\d{5,25}$') { Write-Output 'That place does not have a valid Discord link.'; exit 4 }
if (-not $env:SB_TEXT) { Write-Output 'There is no message to send.'; exit 4 }
Start-Process ("discord://-/channels/" + $env:SB_GUILD + "/" + $env:SB_CHANNEL)
Start-Sleep -Milliseconds 2800
$p = Get-Process -Name Discord -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $p) { Write-Output 'Discord is not open.'; exit 2 }
Add-Type @"
using System; using System.Runtime.InteropServices;
public class CompanionWin {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
}
"@
[CompanionWin]::ShowWindow($p.MainWindowHandle, 9) | Out-Null
[CompanionWin]::SetForegroundWindow($p.MainWindowHandle) | Out-Null
Start-Sleep -Milliseconds 700
$front = 0
[CompanionWin]::GetWindowThreadProcessId([CompanionWin]::GetForegroundWindow(), [ref]$front) | Out-Null
$name = (Get-Process -Id $front -ErrorAction SilentlyContinue).ProcessName
if ($name -ne 'Discord') { Write-Output 'Could not bring Discord to the front, so nothing was sent.'; exit 3 }
Add-Type -AssemblyName System.Windows.Forms
Set-Clipboard -Value $env:SB_TEXT
[System.Windows.Forms.SendKeys]::SendWait('^v')
Start-Sleep -Milliseconds 300
[System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
Write-Output 'sent'
