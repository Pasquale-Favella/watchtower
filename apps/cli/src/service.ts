import * as Config from 'effect/Config'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Option from 'effect/Option'
import * as Path from 'effect/Path'
import * as ChildProcess from 'effect/process/ChildProcess'
import * as Schedule from 'effect/Schedule'

import { sshName } from './command-name.js'
import { homeDirectory } from './data-directory.js'
import { CliFailure } from './failure.js'
import { serve } from './serve.js'
import {
  LAUNCHD_LABEL,
  launchdAgent,
  LAUNCHER_MARK,
  launcherScript,
  type ServiceSettings,
  systemdUnit,
  windowsLauncher,
  windowsTask,
} from './service-definition.js'
import { userPath } from './user-path.js'
import { isAlive, isServerProcessAlive, WorkspaceClient, WorkspaceClientLive } from './workspace-client.js'

const WINDOWS_TASK = 'Watchtower'
const SYSTEMD_UNIT = 'watchtower.service'
const START_CHECKS = 30
const STOP_CHECKS = 25
const TASK_START_CHECKS = 5

const NO_MANAGER_ANSWER = 127

interface CommandOptions {
  readonly quiet?: boolean
  readonly env?: Record<string, string>
}

/** The exit code. The program's own explanation of a failure reaches the terminal unless `quiet`. */
const run = Effect.fn('Service.command')(
  function* (command: string, args: readonly string[], options: CommandOptions = {}) {
    const child = yield* ChildProcess.make(command, args, {
      extendEnv: true,
      env: options.env ?? {},
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: options.quiet ? 'ignore' : 'inherit',
    })
    return Number(yield* child.exitCode)
  },
  Effect.scoped,
  Effect.orElseSucceed(() => NO_MANAGER_ANSWER),
)

const required = (command: string, args: readonly string[], failure: string, options?: CommandOptions) =>
  Effect.flatMap(run(command, args, options), code =>
    code === 0 ? Effect.void : Effect.fail(CliFailure.failed(failure)),
  )

const systemd = Effect.gen(function* () {
  const path = yield* Path.Path
  const home = yield* homeDirectory
  const config = yield* Config.option(Config.String('XDG_CONFIG_HOME'))
  // Not every remote or switched session names the directory where the user's systemd listens.
  const runtime = yield* Config.option(Config.String('XDG_RUNTIME_DIR'))
  const env = { XDG_RUNTIME_DIR: Option.getOrElse(runtime, () => `/run/user/${process.getuid?.() ?? 0}`) }
  const systemctl = (...args: string[]) =>
    required('systemctl', ['--user', ...args], 'systemd did not accept the change. The service may be unchanged.', {
      env,
    })
  return {
    file: path.join(
      Option.getOrElse(config, () => path.join(home, '.config')),
      'systemd',
      'user',
      SYSTEMD_UNIT,
    ),
    definition: systemdUnit,
    start: () =>
      Effect.gen(function* () {
        yield* systemctl('daemon-reload')
        yield* systemctl('enable', SYSTEMD_UNIT)
        yield* systemctl('restart', SYSTEMD_UNIT)
      }),
    stop: systemctl('disable', '--now', SYSTEMD_UNIT),
    forget: systemctl('daemon-reload'),
    isActive: Effect.map(
      run('systemctl', ['--user', 'is-active', SYSTEMD_UNIT], { quiet: true, env }),
      code => code === 0,
    ),
    // Without this a user's services wait for the first sign-in and stop at the last sign-out.
    startsAt: Effect.map(run('loginctl', ['enable-linger'], { quiet: true }), code =>
      code === 0
        ? 'It starts with this machine.'
        : 'It starts when you sign in. To start it with the machine, run "sudo loginctl enable-linger $USER".',
    ),
    logs: `journalctl --user -u ${SYSTEMD_UNIT}`,
  }
})

const launchd = Effect.gen(function* () {
  const path = yield* Path.Path
  const file = path.join(yield* homeDirectory, 'Library', 'LaunchAgents', `${LAUNCHD_LABEL}.plist`)
  const domain = `gui/${process.getuid?.() ?? 0}`
  const service = `${domain}/${LAUNCHD_LABEL}`
  const isActive = Effect.map(run('launchctl', ['print', service], { quiet: true }), code => code === 0)
  // `bootout` returns before the server has stopped, and starting it again fails until then.
  const stop = Effect.gen(function* () {
    yield* run('launchctl', ['bootout', service], { quiet: true })
    const active = yield* isActive.pipe(
      Effect.repeat({ until: running => !running, schedule: Schedule.spaced('1 second'), times: STOP_CHECKS }),
    )
    if (active) return yield* CliFailure.failed('macOS did not stop the server.')
  })
  return {
    file,
    definition: launchdAgent,
    start: () =>
      Effect.gen(function* () {
        yield* stop
        yield* required(
          'launchctl',
          ['bootstrap', domain, file],
          'macOS did not start the server. Sign in on the screen of this Mac once, then try again.',
        )
      }),
    stop,
    forget: Effect.void,
    isActive,
    startsAt: Effect.succeed('It starts when you sign in to this Mac.'),
    logs: `launchctl print ${service}`,
  }
})

const windowsTasks = Effect.gen(function* () {
  const path = yield* Path.Path
  const user = `${yield* Config.String('USERDOMAIN')}\\${yield* Config.String('USERNAME')}`
  const file = path.join(yield* homeDirectory, '.local', 'share', 'watchtower', 'service.xml')
  const schtasks = (...args: string[]) => run('schtasks', args, { quiet: true })
  // The states that `schtasks` prints are translated.
  const isActive = Effect.map(
    run('powershell', ['-NoProfile', '-Command', `exit ((Get-ScheduledTask ${WINDOWS_TASK}).State -ne 'Running')`], {
      quiet: true,
    }),
    code => code === 0,
  )
  const stop = schtasks('/end', '/tn', WINDOWS_TASK)
  return {
    file,
    // The one encoding `schtasks` reads.
    definition: (settings: ServiceSettings) => Buffer.from(windowsTask(settings, user), 'utf16le'),
    start: (dataDir: string) =>
      Effect.gen(function* () {
        yield* stop
        // The server ends after the task, and the data folder is taken until then.
        yield* isServerProcessAlive(dataDir).pipe(
          Effect.repeat({ until: alive => !alive, schedule: Schedule.spaced('1 second'), times: STOP_CHECKS }),
        )
        yield* required(
          'schtasks',
          ['/create', '/f', '/tn', WINDOWS_TASK, '/xml', file],
          'Windows did not accept the service.',
        )
        yield* required('schtasks', ['/run', '/tn', WINDOWS_TASK], 'Windows did not start the server.')
        const started = yield* isActive.pipe(
          Effect.repeat({ until: active => active, schedule: Schedule.spaced('1 second'), times: TASK_START_CHECKS }),
        )
        if (!started)
          return yield* CliFailure.failed(
            'The service is installed, but Windows starts it only while you are signed in on its screen. Sign in there.',
          )
      }),
    stop,
    forget: Effect.asVoid(schtasks('/delete', '/f', '/tn', WINDOWS_TASK)),
    isActive,
    startsAt: Effect.succeed('It starts when you sign in to Windows.'),
    logs: `schtasks /query /v /fo list /tn ${WINDOWS_TASK}`,
  }
})

const serviceManager = Effect.gen(function* () {
  if (process.platform === 'linux') return yield* systemd
  if (process.platform === 'darwin') return yield* launchd
  if (process.platform === 'win32') return yield* windowsTasks
  return yield* CliFailure.failed(
    'The service works on Linux, macOS and Windows. On this system, keep "watchtower serve" running.',
  )
})

const launcherFile = Effect.gen(function* () {
  const path = yield* Path.Path
  return path.join(
    yield* homeDirectory,
    '.local',
    'bin',
    process.platform === 'win32' ? 'watchtower.cmd' : 'watchtower',
  )
})

/** False when another program holds the name. */
const isReplaceable = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem
  if (!(yield* fs.exists(file))) return true
  return (yield* fs.readFileString(file)).includes(LAUNCHER_MARK)
})

const write = Effect.fnUntraced(function* (file: string, content: string | Uint8Array, mode: number) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  yield* fs.makeDirectory(path.dirname(file), { recursive: true })
  // A crash must not leave half of it: the next install would take it for another program.
  const complete = `${file}.new`
  yield* fs.writeFile(complete, typeof content === 'string' ? Buffer.from(content) : content)
  yield* fs.chmod(complete, mode)
  yield* fs.rename(complete, file)
})

const isAnswering = (dataDir: string) =>
  Effect.flatMap(WorkspaceClient, client => client['workspace:status']()).pipe(
    Effect.provide(WorkspaceClientLive(dataDir)),
    Effect.scoped,
    Effect.isSuccess,
  )

/** Installs the service and the command, or replaces them with this version. */
export const installService = Effect.fn('Service.install')(function* (options: {
  readonly entry: string
  readonly dataDir: string
}) {
  const remote = yield* sshName
  // The service keeps this PATH, and the one of a single SSH command lacks most coding agents.
  if (Option.isSome(remote))
    return yield* CliFailure.failed(
      `Sign in with "ssh ${remote.value}" and run "watchtower service install" there, so that it finds your coding agents.`,
    )
  const manager = yield* serviceManager
  const launcher = yield* launcherFile
  if (!(yield* isReplaceable(launcher)))
    return yield* CliFailure.failed(`${launcher} is another program. Move it, then try again.`)
  if (!(yield* manager.isActive) && (yield* isAnswering(options.dataDir)))
    return yield* CliFailure.failed('A server is already running in a terminal. Stop it first, then try again.')
  const settings: ServiceSettings = {
    node: process.execPath,
    entry: options.entry,
    dataDir: options.dataDir,
    // Windows spells it `Path`, and gives a task the user's own.
    path: userPath(yield* Config.String('PATH').pipe(Config.withDefault(''))),
  }
  yield* write(launcher, (process.platform === 'win32' ? windowsLauncher : launcherScript)(settings), 0o755)
  yield* write(manager.file, manager.definition(settings), 0o600)
  yield* manager.start(options.dataDir)
  const answered = yield* isAnswering(options.dataDir).pipe(
    Effect.repeat({ until: answering => answering, schedule: Schedule.spaced('1 second'), times: START_CHECKS }),
  )
  if (!answered)
    return yield* CliFailure.failed(
      `The service is installed, but the server does not answer. If the desktop app is open, close it. Details: ${manager.logs}`,
    )
  return { launcher, startsAt: yield* manager.startsAt }
})

export const uninstallService = Effect.fn('Service.uninstall')(function* () {
  const fs = yield* FileSystem.FileSystem
  const manager = yield* serviceManager
  const launcher = yield* launcherFile
  if (yield* fs.exists(manager.file)) {
    yield* manager.stop
    yield* fs.remove(manager.file)
    yield* manager.forget
  }
  if (yield* isReplaceable(launcher)) yield* fs.remove(launcher, { force: true })
})

export const serviceStatus = Effect.fn('Service.status')(function* () {
  const fs = yield* FileSystem.FileSystem
  const manager = yield* serviceManager
  return { installed: yield* fs.exists(manager.file), active: yield* manager.isActive, logs: manager.logs }
})

const RESTART_AFTER = '10 seconds'

/** What the Windows task runs. Ending the task ends only its console, so this stops when the console is gone. */
export const runService = Effect.fn('Service.run')(function* (dataDir: string) {
  const { ppid } = process
  const consoleClosed = Effect.sync(() => isAlive(ppid)).pipe(
    Effect.repeat({ until: alive => !alive, schedule: Schedule.spaced('1 second') }),
  )
  yield* serve({ dataDir, port: Option.none() }).pipe(
    Effect.retry(Schedule.spaced(RESTART_AFTER)),
    Effect.raceFirst(consoleClosed),
  )
})
