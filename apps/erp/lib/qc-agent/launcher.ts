// The fixed Windows line, the same for every laptop:
//   irm https://erp.digitalbluez.com/q/go | iex     (in an Admin PowerShell)
//     --> runs  GET /q/go  (this GO script)
//     --> asks for the 6-letter code from the engineer's phone, checks it
//         with  GET /q/<code>?check=1  and re-asks on a typo
//     --> runs the normal Auto Check script for that code (GET /q/<code>).
//
// (A double-click .cmd launcher on a pen drive was tried and removed
// 2026-11-30: Windows Defender blocks a file that elevates itself and runs
// downloaded PowerShell, which is exactly what it was.) Same rules as script.ts: Windows PowerShell 5.1, ASCII, no
// backticks, no dollar-brace.

const GO_SCRIPT = String.raw`
& {
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}
$Base = '__BASE__'
try { $host.UI.RawUI.WindowTitle = 'DB Auto Check' } catch {}
$isAdmin = $false
try { $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) } catch {}
Write-Host ''
Write-Host '  DB Auto Check' -ForegroundColor Cyan
Write-Host '  On your phone: New Entry > Auto Check > Start. It shows a 6-letter code.'
if (-not $isAdmin) { Write-Host '  (Not running as admin - some checks will be skipped. Use the launcher, or Terminal (Admin).)' -ForegroundColor Yellow }
Write-Host ''
$c = ''
while ($true) {
  $c = Read-Host '  Type the code and press Enter'
  $c = ("$c" -replace '[^A-Za-z0-9]', '').ToUpper()
  if ($c.Length -ne 6) { Write-Host '  The code has 6 letters/numbers. Try again.' -ForegroundColor Yellow; continue }
  $ans = $null
  try { $ans = Invoke-RestMethod -Uri ($Base + '/q/' + $c + '?check=1') -UseBasicParsing -TimeoutSec 20 }
  catch { Write-Host '  Cannot reach the ERP. Check the Wi-Fi / internet and try again.' -ForegroundColor Yellow; continue }
  $ans = "$ans".Trim()
  if ($ans -eq 'OK') { break }
  Write-Host ('  ' + $ans) -ForegroundColor Yellow
}
Write-Host ('  Code ' + $c + ' OK - starting.') -ForegroundColor Green
$agent = Invoke-RestMethod -Uri ($Base + '/q/' + $c) -UseBasicParsing
Invoke-Expression $agent
}
`

const crlf = (s: string) => s.replace(/\r?\n/g, '\r\n')
const safe = (base: string) => base.replace(/['"%^&|<>]/g, '')

export function buildGoScript(base: string): string {
  return crlf(GO_SCRIPT.replace('__BASE__', safe(base)))
}
