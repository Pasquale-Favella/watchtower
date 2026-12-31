$PSNativeCommandUseErrorActionPreference = $false
$node = (Get-Command node).Source
$dir = "$HOME\try"; mkdir -Force $dir | Out-Null
@'
const fs = require('fs'), cp = require('child_process')
const log = m => fs.appendFileSync(process.argv[2], new Date().toISOString() + ' ' + m + '\n')
if (process.argv[3] === 'child') {
  log('child ' + process.pid)
  process.stdin.on('end', () => log('child stdin end')).on('close', () => { log('child closing'); setTimeout(() => { log('child done'); process.exit(0) }, 2000) }).resume()
} else {
  log(`parent ${process.pid} tty=${process.stdout.isTTY} args=${process.argv.slice(3)}`)
  process.on('exit', c => log('parent exit ' + c)); process.on('SIGHUP', () => log('SIGHUP')); process.on('SIGINT', () => log('SIGINT'))
  try { process.stdout.write('hello\n') } catch (e) { log(String(e)) }
  process.stdout.on('error', e => log('stdout ' + e))
  cp.spawn(process.execPath, [__filename, process.argv[2], 'child'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
  cp.exec('cmd /c echo hi', (e, o) => log('exec ' + e + o))
  if (process.argv[3] === 'fail') setTimeout(() => process.exit(7), 1500)
}
'@ | Set-Content "$dir\p.js"
function Try-Task($name, $exe, $arguments, $log) {
  Write-Host "=== $name : $exe $arguments"
  $action = New-ScheduledTaskAction -Execute $exe -Argument $arguments
  Register-ScheduledTask -Force -TaskName $name -Action $action -Principal (New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive) | Out-Null
  schtasks /run /tn $name
  Start-Sleep 6
  "state $((Get-ScheduledTask $name).State) result $((Get-ScheduledTaskInfo $name).LastTaskResult)"
  Get-CimInstance Win32_Process -Filter "name='node.exe' or name='conhost.exe' or name='OpenConsole.exe'" | Format-Table ProcessId, ParentProcessId, SessionId, CommandLine -AutoSize | Out-String -Width 220
  schtasks /end /tn $name
  Start-Sleep 5
  Get-Content $log -ErrorAction SilentlyContinue
  "left: $(@(Get-Process node -ErrorAction SilentlyContinue).Count)"
  Get-Process node -ErrorAction SilentlyContinue | Stop-Process -Force
}
Try-Task A 'conhost.exe' "--headless `"$node`" `"$dir\p.js`" `"$dir\a.log`" x" "$dir\a.log"
Try-Task B 'conhost.exe' "--headless $node $dir\p.js $dir\b.log x" "$dir\b.log"
Try-Task C 'conhost.exe' "--headless cmd.exe /d /s /c `"`"$node`" `"$dir\p.js`" `"$dir\c.log`" x`"" "$dir\c.log"
Try-Task D 'conhost.exe' "--headless `"$node`" `"$dir\p.js`" `"$dir\d.log`" fail" "$dir\d.log"
Try-Task E "$node" "`"$dir\p.js`" `"$dir\e.log`" x" "$dir\e.log"
Try-Task F 'conhost.exe' "--headless -- `"$node`" `"$dir\p.js`" `"$dir\f.log`" x" "$dir\f.log"
Try-Task G 'conhost.exe' "--headless powershell.exe -NoProfile -Command `"& '$node' '$dir\p.js' '$dir\g.log' x`"" "$dir\g.log"
exit 0
