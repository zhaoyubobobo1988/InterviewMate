param(
    [string]$QuestionFile = (Join-Path (Split-Path $PSScriptRoot -Parent) 'tests\fixtures\computer-questions-50.json'),
    [string]$OutputDirectory = (Join-Path (Split-Path $PSScriptRoot -Parent) 'local-data\benchmarks\computer-50x30s')
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$questions = ([IO.File]::ReadAllText($QuestionFile, [Text.Encoding]::UTF8) | ConvertFrom-Json).questions
if ($questions.Count -ne 50) { throw 'Expected 50 questions' }
$rawDirectory = Join-Path $OutputDirectory '_raw'
New-Item -ItemType Directory -Path $rawDirectory -Force | Out-Null
$synthesizer = New-Object System.Speech.Synthesis.SpeechSynthesizer
$voiceName = 'Microsoft Huihui Desktop'
$synthesizer.SelectVoice($voiceName)
$synthesizer.Rate = 0
$synthesizer.Volume = 90
$format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo -ArgumentList 16000, ([System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen), ([System.Speech.AudioFormat.AudioChannel]::Mono)
try {
    foreach ($question in $questions) {
        $rawFile = Join-Path $rawDirectory ($question.id + '-' + $question.slug + '.wav')
        $synthesizer.SetOutputToWaveFile($rawFile, $format)
        $synthesizer.Speak($question.text)
        $synthesizer.SetOutputToNull()
        Write-Output ('Synthesized ' + $question.id + '/050: ' + $question.slug)
    }
} finally {
    $synthesizer.Dispose()
}
& python (Join-Path $PSScriptRoot 'normalize-asr-computer-fixtures.py') --questions $QuestionFile --output $OutputDirectory --voice $voiceName
if ($LASTEXITCODE -ne 0) { throw 'Audio normalization or validation failed' }
