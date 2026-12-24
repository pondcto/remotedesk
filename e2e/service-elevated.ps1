# The part of e2e/service.mjs that needs administrator rights: a real service, with a throwaway pairing.
# Puts everything back at the end, also when something fails. Refuses to touch an existing installation.
param([string]$Exe, [string]$Server, [string]$Work)
$ErrorActionPreference = 'Stop'
$data = "$env:SystemRoot\System32\config\systemprofile\AppData\Roaming\RemoteMorrow Host"
$key = 'HKLM:\SOFTWARE\RemoteMorrow'
function Write-Step([string]$Text) { Add-Content -Path "$Work\elevated.log" -Value "$(Get-Date -Format HH:mm:ss) $Text" -Encoding utf8 }
if ((Get-Service RemoteMorrowHost -ErrorAction SilentlyContinue) -or (Test-Path $data) -or (Test-Path $key)) {
  Write-Step 'REFUSED: RemoteMorrow Host is already installed here'
  Set-Content "$Work\finished" 'refused'
  exit 1
}
try {
  New-Item -ItemType Directory -Force $data | Out-Null
  Copy-Item "$Work\seed.json" "$data\host.json"
  New-Item -Force $key | Out-Null
  Set-ItemProperty $key Server $Server
  & $Exe install
  if ($LASTEXITCODE) { throw "install returned $LASTEXITCODE" }
  $service = Get-CimInstance Win32_Service -Filter "Name='RemoteMorrowHost'"
  Write-Step "service $($service.State), starts $($service.StartMode), as $($service.StartName)"
  Set-Content "$Work\ready" 'yes'
  $deadline = (Get-Date).AddMinutes(3)
  while (-not (Test-Path "$Work\stop") -and (Get-Date) -lt $deadline) {
    if (Test-Path "$Work\restart") { Remove-Item "$Work\restart"; Restart-Service RemoteMorrowHost; Write-Step 'service restarted' }
    Start-Sleep -Milliseconds 200
  }
} catch {
  Write-Step "ERROR $_"
} finally {
  if (Test-Path "$data\host.log") { Copy-Item "$data\host.log" "$Work\host.log" }
  try { Get-WinEvent -FilterHashtable @{ LogName = 'Application'; ProviderName = 'RemoteMorrowHost' } -MaxEvents 20 -ErrorAction Stop | ForEach-Object { Write-Step "event: $($_.Message)" } } catch { Write-Step 'no service events' }
  & $Exe uninstall --purge
  Remove-Item $key -Recurse -Force -ErrorAction SilentlyContinue
  Write-Step "cleaned up: service gone $(-not (Get-Service RemoteMorrowHost -ErrorAction SilentlyContinue)), data gone $(-not (Test-Path $data))"
  Set-Content "$Work\finished" 'yes'
}
