import { writeFileAtomic } from '@watchtower/infrastructure/filesystem/atomic-write'
import { listChatSummaries } from '@watchtower/shared/rpc/chat-list'
import { MachinesRpcError } from '@watchtower/shared/rpc/machines'
import { clientProtocolLayer, MAX_FRAME_CHARS, type RpcMessagePort } from '@watchtower/shared/rpc/port-protocol'
import { WorkspaceRpcGroup } from '@watchtower/shared/rpc/workspace'
import {
  type ChatSummary,
  type Machine,
  machineHostSchema,
  type MachineState,
  MAX_MACHINES,
} from '@watchtower/shared/schemas/machines'
import * as Context from 'effect/Context'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as FiberMap from 'effect/FiberMap'
import * as FileSystem from 'effect/FileSystem'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as ChildProcessSpawner from 'effect/process/ChildProcessSpawner'
import * as RpcClient from 'effect/rpc/RpcClient'
import * as Schema from 'effect/Schema'
import type * as Scope from 'effect/Scope'
import * as Semaphore from 'effect/Semaphore'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'

import { connectMachine, MachineConnectionError } from './machine-connection.js'

const machinesFileSchema = Schema.Struct({
  version: Schema.Literal(1),
  hosts: Schema.Array(machineHostSchema).check(Schema.isMaxLength(MAX_MACHINES)),
})
const decodeMachinesFile = Schema.decodeUnknownEffect(Schema.fromJsonString(machinesFileSchema))
const encodeMachinesFile = Schema.encodeEffect(Schema.fromJsonString(machinesFileSchema))

/** Slow enough not to look like an attack on the other machine's SSH. */
const FIRST_RETRY = Duration.seconds(5)
const LONGEST_RETRY = Duration.minutes(5)
/** An agent at work sends many events; the list needs only their outcome. */
const CHATS_PAUSE = '1 second'

/** What one machine may add to the list, in JSON characters. The whole list must fit in one frame. */
const MACHINE_SHARE = MAX_FRAME_CHARS / (2 * MAX_MACHINES)

/** The chats that wait for the user, then the newest others, as far as they fit. */
function withinShare(all: readonly ChatSummary[]): readonly ChatSummary[] {
  const chats = [...all.filter(chat => chat.needsYou), ...all.filter(chat => !chat.needsYou)]
  let size = 0
  const end = chats.findIndex(chat => (size += JSON.stringify(chat).length) > MACHINE_SHARE)
  return end < 0 ? chats : chats.slice(0, end)
}

export class Machines extends Context.Service<
  Machines,
  {
    readonly changes: Stream.Stream<readonly Machine[]>
    readonly add: (host: string) => Effect.Effect<void, MachinesRpcError>
    readonly remove: (host: string) => Effect.Effect<void, MachinesRpcError>
    readonly retry: (host: string) => Effect.Effect<void>
    /** A connection of its own for a window, to a machine in the list. */
    readonly open: (host: string) => Effect.Effect<RpcMessagePort, MachineConnectionError, Scope.Scope>
  }
>()('watchtower/server/Machines') {}

export interface MachinesOptions {
  readonly file: string
  readonly appVersion: string
}

export const MachinesLive = (options: MachinesOptions) =>
  Layer.effect(
    Machines,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const gate = yield* Semaphore.make(1)
      const connections = yield* FiberMap.make<string>()
      const stored = yield* fs.readFileString(options.file).pipe(
        Effect.flatMap(decodeMachinesFile),
        Effect.map(file => file.hosts),
        Effect.catchReason('PlatformError', 'NotFound', () => Effect.succeed([])),
        Effect.tapError(() => Effect.logWarning('machines.load.failed')),
        Effect.orElseSucceed((): readonly string[] => []),
      )
      const machines = yield* SubscriptionRef.make<readonly Machine[]>(
        stored.map(host => ({ host, state: { _tag: 'Connecting' } })),
      )
      const setState = (host: string, state: MachineState) =>
        SubscriptionRef.update(machines, list =>
          list.map(machine => (machine.host === host ? { host, state } : machine)),
        )

      const connect = (host: string) =>
        connectMachine(host, options.appVersion).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        )

      /** Keeps the chats of a machine current until its connection drops. */
      const follow = Effect.fn('Machines.follow')(function* (host: string) {
        const protocol = yield* Layer.build(clientProtocolLayer(yield* connect(host)))
        const client = yield* RpcClient.make(WorkspaceRpcGroup, { disableTracing: true }).pipe(
          Effect.provideContext(protocol),
        )
        const { highWatermark } = yield* client['workspace:status']()
        const publishChats = Effect.flatMap(listChatSummaries(client), chats =>
          setState(host, { _tag: 'Connected', chats: withinShare(chats) }),
        )
        yield* publishChats
        yield* client['workspace:events']({ afterSequence: highWatermark }).pipe(
          Stream.buffer({ capacity: 1, strategy: 'sliding' }),
          Stream.runForEach(() => Effect.andThen(publishChats, Effect.sleep(CHATS_PAUSE))),
        )
      }, Effect.scoped)

      const keepConnected = Effect.fn('Machines.keepConnected')(function* (host: string) {
        let delay = FIRST_RETRY
        while (true) {
          yield* setState(host, { _tag: 'Connecting' })
          const error = yield* follow(host).pipe(
            Effect.andThen(Effect.fail(new MachineConnectionError({ problem: 'lost' }))),
            Effect.flip,
          )
          const wasConnected = (yield* SubscriptionRef.get(machines)).some(
            machine => machine.host === host && machine.state._tag === 'Connected',
          )
          if (wasConnected) delay = FIRST_RETRY
          const problem = error._tag === 'MachineConnectionError' ? error.problem : 'lost'
          yield* setState(host, { _tag: 'Unavailable', problem })
          yield* Effect.logInfo('machines.unavailable').pipe(Effect.annotateLogs({ code: problem }))
          yield* Effect.sleep(delay)
          delay = Duration.min(Duration.times(delay, 2), LONGEST_RETRY)
        }
      })
      const start = (host: string) => Effect.asVoid(FiberMap.run(connections, host, keepConnected(host)))
      yield* Effect.forEach(stored, start, { discard: true })

      const save = (hosts: readonly string[]) =>
        encodeMachinesFile({ version: 1, hosts }).pipe(
          Effect.flatMap(json => writeFileAtomic(options.file, json, { mode: 0o600 })),
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.mapError(() => new MachinesRpcError({ code: 'storage-failed' })),
        )
      const hosts = Effect.map(SubscriptionRef.get(machines), list => list.map(machine => machine.host))

      return Machines.of({
        changes: SubscriptionRef.changes(machines),
        add: Effect.fn('Machines.add')(function* (host) {
          const current = yield* hosts
          if (current.includes(host)) return yield* new MachinesRpcError({ code: 'already-added' })
          if (current.length >= MAX_MACHINES) return yield* new MachinesRpcError({ code: 'too-many' })
          yield* save([...current, host])
          yield* SubscriptionRef.update(machines, list => [...list, { host, state: { _tag: 'Connecting' } } as const])
          yield* start(host)
        }, gate.withPermit),
        remove: Effect.fn('Machines.remove')(function* (host) {
          const current = yield* hosts
          yield* save(current.filter(item => item !== host))
          yield* FiberMap.remove(connections, host)
          yield* SubscriptionRef.update(machines, list => list.filter(machine => machine.host !== host))
        }, gate.withPermit),
        retry: Effect.fn('Machines.retry')(function* (host) {
          if ((yield* hosts).includes(host)) yield* start(host)
        }, gate.withPermit),
        open: Effect.fn('Machines.open')(function* (host) {
          // A window reconnects every few seconds, so it follows the pace of the list's own connection.
          const settled = yield* SubscriptionRef.changes(machines).pipe(
            Stream.map(list => list.find(machine => machine.host === host)),
            Stream.filter(machine => machine?.state._tag !== 'Connecting'),
            Stream.runHead,
          )
          const state = Option.getOrUndefined(settled)?.state
          if (state?._tag !== 'Connected')
            return yield* new MachineConnectionError({
              problem: state?._tag === 'Unavailable' ? state.problem : 'unreachable',
            })
          return yield* connect(host)
        }),
      })
    }),
  )
