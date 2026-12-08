# Listens on the default microphone for the companion's wake phrases, using the speech recognizer built into Windows.
# Everything is recognized on this computer. Nothing is recorded or saved. Only what follows a wake phrase is passed on.
# Prints lines for the Second Brain server: READY, then HEARD: <what you said> each time it is woken.
$ErrorActionPreference = 'Stop'
function Say([string]$line) { [Console]::Out.WriteLine($line); [Console]::Out.Flush() }
try {
  Add-Type -AssemblyName System.Speech
  $rec = New-Object System.Speech.Recognition.SpeechRecognitionEngine
  $rec.SetInputToDefaultAudioDevice()
} catch { Say ("ERROR: " + $_.Exception.Message); exit 1 }

$names = @($env:SB_NAMES -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
if (-not $names.Count) { $names = @('companion') }
$wake = New-Object System.Speech.Recognition.Choices
foreach ($n in $names) { foreach ($p in @("rise and shine $n", "hey $n", "okay $n", "good morning $n", "good night $n")) { $wake.Add($p) } }

# The wake phrase on its own, and the wake phrase followed by anything ("rise and shine sam, how was your day").
$alone = New-Object System.Speech.Recognition.Grammar((New-Object System.Speech.Recognition.GrammarBuilder($wake)))
$alone.Name = 'wake'
$gb = New-Object System.Speech.Recognition.GrammarBuilder($wake)
$gb.AppendDictation()
$plus = New-Object System.Speech.Recognition.Grammar($gb)
$plus.Name = 'wakeplus'
$free = New-Object System.Speech.Recognition.DictationGrammar
$free.Name = 'free'
$rec.LoadGrammar($alone); $rec.LoadGrammar($plus); $rec.LoadGrammar($free)
$free.Enabled = $false
$rec.EndSilenceTimeout = [TimeSpan]::FromMilliseconds(1000)
$rec.EndSilenceTimeoutAmbiguous = [TimeSpan]::FromMilliseconds(1400)
Say 'READY'

while ($true) {
  $r = $rec.Recognize([TimeSpan]::FromSeconds(6))
  if (-not $r) { continue }
  if ($r.Confidence -lt 0.5) { continue }
  $text = $r.Text
  if ($r.Grammar.Name -eq 'wake') {
    # Just the name: it is listening now. Take the next thing said, for up to 8 seconds.
    Say 'WAKE'
    $alone.Enabled = $false; $plus.Enabled = $false; $free.Enabled = $true
    $r2 = $rec.Recognize([TimeSpan]::FromSeconds(8))
    $free.Enabled = $false; $alone.Enabled = $true; $plus.Enabled = $true
    if ($r2 -and $r2.Confidence -ge 0.25 -and $r2.Text) { $text = $text + ', ' + $r2.Text }
  }
  Say ("HEARD: " + $text)
}
