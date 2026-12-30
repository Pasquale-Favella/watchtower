export interface ServiceSettings {
  readonly node: string
  /** The bundle of this command. */
  readonly entry: string
  readonly dataDir: string
  /** Service managers start with a short PATH, where most coding agents are not installed. */
  readonly path: string
}

export const LAUNCHD_LABEL = 'com.watchtower.server'

/** Longer than `serve` waits for the server. */
const STOP_TIMEOUT_SECONDS = 20
const RESTART_SECONDS = 10

const serveArguments = ({ node, entry, dataDir }: ServiceSettings) => [node, entry, 'serve', '--data-dir', dataDir]

const systemdQuoted = (value: string): string =>
  `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%')}"`

export const systemdUnit = (settings: ServiceSettings): string => `[Unit]
Description=Watchtower server

[Service]
ExecStart=${serveArguments(settings)
  .map(argument => systemdQuoted(argument).replaceAll('$', '$$$$'))
  .join(' ')}
Environment=${systemdQuoted(`PATH=${settings.path}`)}
Restart=on-failure
RestartSec=${RESTART_SECONDS}
KillMode=mixed
TimeoutStopSec=${STOP_TIMEOUT_SECONDS}

[Install]
WantedBy=default.target
`

const xmlString = (value: string): string =>
  `<string>${value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</string>`

export const launchdAgent = (settings: ServiceSettings): string => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  ${xmlString(LAUNCHD_LABEL)}
  <key>ProgramArguments</key>
  <array>
    ${serveArguments(settings).map(xmlString).join('\n    ')}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    ${xmlString(settings.path)}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>${RESTART_SECONDS}</integer>
  <key>ExitTimeOut</key>
  <integer>${STOP_TIMEOUT_SECONDS}</integer>
</dict>
</plist>
`

/** Marks a launcher as ours, so another program of the same name is never replaced. */
export const LAUNCHER_MARK = '# Installed by "watchtower service install".'

const shellQuoted = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`

export const launcherScript = ({ node, entry }: ServiceSettings): string => `#!/bin/sh
${LAUNCHER_MARK}
exec ${shellQuoted(node)} ${shellQuoted(entry)} "$@"
`
