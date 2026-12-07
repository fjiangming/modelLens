param([switch]$PreviewDetectorsOnly)
$ErrorActionPreference = 'Stop'
$mlRoot = $PSScriptRoot
$mlState = Join-Path $mlRoot '.modellens'
$null = New-Item -ItemType Directory -Path $mlState -Force
$mlPython = (Get-Command python.exe).Source
$env:PYTHONUTF8 = '1'
$env:PYTHONIOENCODING = 'utf-8'

function Start-LensService($name, $program, $arguments, $directory, $port, $path, $matchesService) {
    $url = "http://127.0.0.1:$port$path"
    function Read-LensHealth {
        try { Invoke-RestMethod -Uri $url -TimeoutSec 2 } catch { $null }
    }
    $health = Read-LensHealth
    if ($health -and (& $matchesService $health)) { return }
    if ([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port -contains $port) {
        throw "Port $port is in use. Check the existing service before starting $name."
    }
    $child = Start-Process -FilePath $program -ArgumentList $arguments -WorkingDirectory $directory -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $mlState "$name.log") -RedirectStandardError (Join-Path $mlState "$name-err.log")
    $deadline = (Get-Date).AddSeconds(45)
    do {
        Start-Sleep -Milliseconds 400
        $health = Read-LensHealth
        if ($health -and (& $matchesService $health)) { return }
        if ($child.HasExited) { break }
    } while ((Get-Date) -lt $deadline)
    throw "$name did not become ready. See $mlState\$name-err.log."
}

if ($PreviewDetectorsOnly) {
    Write-Output 'ModelTrace runs in the browser. Start the public preview using npm run dev.'
    return
}
Start-LensService 'service' $mlPython @('-m','modellens','--port','8740') $mlRoot 8740 '/healthz' { param($r) $r.service -eq 'ModelLens' -and $r.mode -eq 'workbench' }
Write-Output 'ModelLens: http://127.0.0.1:8740/'
