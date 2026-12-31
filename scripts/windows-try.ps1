$PSNativeCommandUseErrorActionPreference = $false
$cli = "$(Resolve-Path apps/cli/dist/watchtower.js)"
$node = (Get-Command node).Source
Write-Host '=== a standard user, over SSH'
$password = 'Wt-' + [guid]::NewGuid().ToString('N').Substring(0, 8) + '!9'
net user 'zoe r' $password /add | Out-Null
$credential = [pscredential]::new("$env:COMPUTERNAME\zoe r", (ConvertTo-SecureString $password -AsPlainText -Force))
Start-Process cmd -ArgumentList '/c exit' -Credential $credential -LoadUserProfile -Wait -WorkingDirectory C:\
Get-ChildItem C:\Users | Select-Object -ExpandProperty Name
$h = "C:\Users\zoe r"
mkdir -Force "$h\.ssh" | Out-Null
Copy-Item $HOME\.ssh\id_ed25519.pub "$h\.ssh\authorized_keys"
icacls "$h\.ssh\authorized_keys" /inheritance:r /grant 'zoe r:F' /grant 'SYSTEM:F' | Out-Null
"`nHost zoe`n  HostName 127.0.0.1`n  User `"zoe r`"`n" | Add-Content -Encoding ascii $HOME/.ssh/config
icacls "$h\.ssh\authorized_keys"; Get-Acl "$h\.ssh\authorized_keys" | Format-List Owner
ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new zoe whoami /groups | Select-String 'Mandatory|Administrators'
ssh -o BatchMode=yes zoe "`"$node`" `"$cli`" service install --data-dir C:\Users\Public\zoe-data"
"exit $LASTEXITCODE"
ssh -o BatchMode=yes zoe "schtasks /query /v /fo list /tn Watchtower" | Select-String 'Status|Last|Run As|Schedule Type'
Get-CimInstance Win32_Process -Filter "name='node.exe'" | Format-Table ProcessId, SessionId, CommandLine -AutoSize | Out-String -Width 200
"--- as that user, on the desktop session"
Start-Process cmd -ArgumentList "/c `"set `"USERPROFILE=C:\Users\zoe r`"&& set `"APPDATA=C:\Users\zoe r\AppData\Roaming`"&& set `"USERNAME=zoe r`"&& `"$node`" `"$cli`" service install > C:\Users\Public\out.txt 2>&1`"" -Credential $credential -LoadUserProfile -Wait -WorkingDirectory C:\
Get-Content C:\Users\Public\out.txt
schtasks /query /v /fo list /tn Watchtower | Select-String 'Status|Last|Run As|Schedule Type'
schtasks /delete /f /tn Watchtower
exit 0
