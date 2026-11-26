# Serves the built client and the multiplayer server to your local network, so
# phones and laptops on the same Wi-Fi can open the game and fly together.
#   powershell -ExecutionPolicy Bypass -File scripts\lan.ps1
#
# What it opens, and only while it runs:
# - The server listens on this PC's Wi-Fi (or Ethernet) address only, not on
#   VPNs, hotspots or other adapters.
# - A firewall rule lets in only TCP on this one port, only for orbital-server.exe,
#   only from your local subnet, and only on networks Windows marks Private.
#   Windows asks for admin (UAC) to add it, and again to remove it when you stop
#   the server with Ctrl+C.
# - HTTPS with a throwaway certificate made at start, because phones only share
#   their motion sensors with secure pages. Each device shows a certificate
#   warning once per run.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$port = 8090
$exe = Join-Path $root 'server\orbital-server.exe'
$rule = "Orbital LAN $port"

$addr = Get-NetIPAddress -AddressFamily IPv4 |
  Where-Object { $_.PrefixOrigin -in 'Dhcp', 'Manual' -and $_.IPAddress -notlike '169.254.*' -and $_.InterfaceAlias -notmatch 'vEthernet|Loopback|Bluetooth|WSL' } |
  Sort-Object { $_.InterfaceAlias -notmatch 'Wi-?Fi|Ethernet' } |
  Select-Object -First 1
if (-not $addr) { throw 'No local network address found. Connect to Wi-Fi first.' }
$ip = $addr.IPAddress

$net = Get-NetConnectionProfile -InterfaceIndex $addr.InterfaceIndex -ErrorAction SilentlyContinue
if (-not $net -or $net.NetworkCategory -ne 'Private') {
  throw "Windows marks '$($addr.InterfaceAlias)' as $($net.NetworkCategory), not Private, so the game stays closed. On your own home network, set it to Private in Settings > Network & internet > Wi-Fi > (your network). Never do that on public Wi-Fi."
}

# Runs a firewall command as admin. One UAC prompt per call; refusing it throws.
function Invoke-Elevated([string]$script) {
  $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  if ($isAdmin) {
    & ([scriptblock]::Create($script))
    return
  }
  $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes("`$ErrorActionPreference = 'Stop'; $script"))
  $p = Start-Process powershell -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile', '-EncodedCommand', $encoded
  if ($p.ExitCode -ne 0) { throw "firewall change failed (exit $($p.ExitCode))" }
}

function ConvertTo-Quoted([string]$s) { "'" + $s.Replace("'", "''") + "'" }

npm --prefix "$root\web" run build
if ($LASTEXITCODE -ne 0) { throw 'web build failed' }
go -C "$root\server" build -o orbital-server.exe .
if ($LASTEXITCODE -ne 0) { throw 'server build failed' }

# Older runs may have left broad rules for this exe from the Windows "allow
# access" prompt (any port, any address). Replace them with one narrow rule.
# Every removal names its rules: Remove-NetFirewallRule with no filter would
# delete all of them.
$add = @"
foreach (`$f in @(Get-NetFirewallApplicationFilter -Program $(ConvertTo-Quoted $exe) -ErrorAction SilentlyContinue)) {
  foreach (`$r in @(Get-NetFirewallRule -AssociatedNetFirewallApplicationFilter `$f)) {
    if (`$r.Name) { Remove-NetFirewallRule -Name `$r.Name }
  }
}
Remove-NetFirewallRule -DisplayName $(ConvertTo-Quoted $rule) -ErrorAction SilentlyContinue
New-NetFirewallRule -DisplayName $(ConvertTo-Quoted $rule) -Direction Inbound -Action Allow -Program $(ConvertTo-Quoted $exe) -Protocol TCP -LocalPort $port -LocalAddress $ip -RemoteAddress LocalSubnet -Profile Private | Out-Null
"@
$remove = "Remove-NetFirewallRule -DisplayName $(ConvertTo-Quoted $rule) -ErrorAction SilentlyContinue"

Write-Host 'Adding the firewall rule (Windows asks for admin)...'
try {
  Invoke-Elevated $add
} catch {
  throw "The firewall rule was not added, so the server is not starting: $_"
}

$env:ORBITAL_ADDR = "${ip}:$port"
$env:ORBITAL_ORIGINS = "https://${ip}:$port"
Write-Host ''
Write-Host "  Open on this PC and on phones:  https://${ip}:$port   (same Wi-Fi)"
Write-Host '  The certificate is made fresh each run, so accept the browser warning once.'
Write-Host '  On a phone, Add to Home Screen to open it as an app.'
Write-Host '  Press Ctrl+C to stop; the firewall rule is removed then (admin prompt).'
Write-Host ''
try {
  & $exe -static "$root\web\dist" -tls
} finally {
  Write-Host 'Removing the firewall rule...'
  try { Invoke-Elevated $remove } catch { Write-Warning "Could not remove the firewall rule '$rule'. Remove it in Windows Defender Firewall > Inbound Rules." }
}
