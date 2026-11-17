$ErrorActionPreference = 'Stop'
$taskExecutable = Join-Path $PSScriptRoot 'node_modules\electron\dist\electron.exe'
if (-not (Test-Path -LiteralPath $taskExecutable)) { throw 'Electron is missing. Run npm ci and npm run runtime:install in the project directory first.' }
Start-Process -FilePath $taskExecutable -ArgumentList @('"{0}"' -f $PSScriptRoot) -WorkingDirectory $PSScriptRoot
