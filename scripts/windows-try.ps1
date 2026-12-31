$ErrorActionPreference = 'Continue'
$PSNativeCommandUseErrorActionPreference = $false
$cli = Resolve-Path apps/cli/dist/watchtower.js
$bin = "$HOME\agents"
mkdir -Force $bin, "$HOME\shop" | Out-Null
git -C "$HOME\shop" init -q
$agent = Resolve-Path apps/desktop/e2e/fixtures/workspace-agent.mjs
"@echo off`r`n`"$((Get-Command node).Source)`" `"$agent`" `"$HOME\protocol.jsonl`" %*" | Set-Content -Encoding ascii "$bin\gemini.cmd"
[Environment]::SetEnvironmentVariable('Path', "$bin;" + [Environment]::GetEnvironmentVariable('Path', 'User'), 'User')
$env:Path = "$bin;$env:Path"
function Show($name, $block) { Write-Host "--- $name"; $t = Get-Date; & $block; Write-Host "=> exit $LASTEXITCODE in $([int]((Get-Date) - $t).TotalMilliseconds) ms" }
Show 'not installed yet' { node $cli --on workstation status }
Show 'install' { node $cli service install }
Get-ScheduledTask Watchtower -ErrorAction Continue | Format-List State, TaskName
schtasks /query /v /fo list /tn Watchtower
Get-Process node, conhost -ErrorAction SilentlyContinue | Format-Table Id, ProcessName, SessionId, MainWindowTitle
Get-Content "$HOME\.local\bin\watchtower.cmd"
Get-ChildItem "$env:APPDATA\watchtower-desktop"
Show 'status' { node $cli service status }
Show 'local status' { node $cli status --json }
$message = "it's `"quoted`" & %PATH% ^ | è`nsecond"
foreach ($shell in 'cmd', 'powershell', 'pwsh') {
  $path = (Get-Command $shell).Source
  New-ItemProperty -Path HKLM:\SOFTWARE\OpenSSH -Name DefaultShell -Value $path -PropertyType String -Force | Out-Null
  Write-Host "===== $path"
  Show 'status' { node $cli --on workstation status --json }
  Show 'agents' { node $cli --on workstation agents }
  Show 'run' { node $cli --on workstation run $message --agent gemini --dir shop --json }
  Show 'run piped' { "piped è" | node $cli --on workstation run hi --stdin --agent gemini --dir shop }
  Show 'chats' { node $cli --on workstation chats }
  Show 'bridge' { "" | ssh -T workstation "~/.local/bin/watchtower ' 2>nul&.local\bin\watchtower.cmd ' over-ssh $([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('{"host":"w","args":["bridge"]}')).TrimEnd('=')) ;exit `$LASTEXITCODE" }
}
Write-Host '--- kill the server: it must come back'
$before = (Get-Content "$env:APPDATA\watchtower-desktop\server.json" | ConvertFrom-Json).pid
Stop-Process -Force -Id $before
Start-Sleep 14
$after = (Get-Content "$env:APPDATA\watchtower-desktop\server.json" | ConvertFrom-Json).pid
"before $before after $after"
Show 'status' { node $cli status --json }
Show 'pair' { node $cli pair }
Show 'install again' { node $cli service install }
Show 'status after' { node $cli --on workstation status --json }
Show 'uninstall' { node $cli service uninstall }
Start-Sleep 5
Get-Process node -ErrorAction SilentlyContinue | Format-Table Id, StartTime
Show 'uninstalled' { node $cli --on workstation status }
Get-Content "$env:APPDATA\watchtower-desktop\logs\operational.log" -Tail 25
exit 0
