import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Queue from 'effect/Queue'
import * as Result from 'effect/Result'
import { RpcClient, RpcMessage, RpcSerialization, RpcServer } from 'effect/rpc'
import { RpcClientDefect, RpcClientError } from 'effect/rpc/RpcClientError'
import * as Schema from 'effect/Schema'
import * as Scope from 'effect/Scope'

/**
 * `send` transfers one JSON-encoded frame. `subscribeClose` must report a remote close without
 * polling.
 */
export interface RpcMessagePort {
  readonly send: (frame: string) => Effect.Effect<void, RpcPortError>
  /**
   * A full inbox closes the connection on `receive`. A transport that can pause its peer awaits `offer`
   * instead, which finishes once the frame has room.
   */
  readonly subscribe: (
    receive: (frame: unknown) => void,
    offer: (frame: unknown) => Effect.Effect<void>,
  ) => Effect.Effect<() => void>
  readonly subscribeClose: (onClose: () => void) => Effect.Effect<() => void>
  readonly close: () => Effect.Effect<void>
}

export class RpcPortError extends Schema.TaggedError<RpcPortError>()('RpcPortError', {
  code: Schema.Literals(['closed', 'send-failed']),
}) {}

const requestIdSchema = Schema.Union([Schema.String, Schema.Finite])
const requestFrameSchema = Schema.Struct({
  _tag: Schema.Literal('Request'),
  id: requestIdSchema,
  tag: Schema.String,
  payload: Schema.Unknown,
  headers: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
  isNotification: Schema.optional(Schema.Literal(true)),
  traceId: Schema.optional(Schema.String),
  spanId: Schema.optional(Schema.String),
  sampled: Schema.optional(Schema.Boolean),
})
const clientFrameSchema = Schema.Union([
  requestFrameSchema,
  Schema.Struct({ _tag: Schema.Literal('Ack'), requestId: requestIdSchema }),
  Schema.Struct({ _tag: Schema.Literal('Interrupt'), requestId: requestIdSchema }),
  Schema.Struct({ _tag: Schema.Literal('Ping') }),
  Schema.Struct({ _tag: Schema.Literal('Eof') }),
])
const serverFrameSchema = Schema.Union([
  requestFrameSchema,
  Schema.Struct({
    _tag: Schema.Literal('Chunk'),
    requestId: requestIdSchema,
    values: Schema.NonEmptyArray(Schema.Unknown),
  }),
  Schema.Struct({
    _tag: Schema.Literal('Exit'),
    requestId: requestIdSchema,
    exit: Schema.Union([
      Schema.Struct({ _tag: Schema.Literal('Success'), value: Schema.Unknown }),
      Schema.Struct({
        _tag: Schema.Literal('Failure'),
        cause: Schema.Array(
          Schema.Union([
            Schema.Struct({ _tag: Schema.Literal('Fail'), error: Schema.Unknown }),
            Schema.Struct({ _tag: Schema.Literal('Die'), defect: Schema.Unknown }),
            Schema.Struct({
              _tag: Schema.Literal('Interrupt'),
              fiberId: Schema.optional(Schema.NullOr(Schema.Finite)),
            }),
          ]),
        ),
      }),
    ]),
  }),
  Schema.Struct({ _tag: Schema.Literal('Defect'), defect: Schema.Unknown }),
  Schema.Struct({ _tag: Schema.Literal('Pong') }),
])

export const MAX_FRAME_CHARS = 16 * 1024 * 1024
const INBOX_CAPACITY = 64
const MAX_ACTIVE_REQUESTS_PER_PORT = 64
const json = RpcSerialization.json

type ClientFrame = Schema.Schema.Type<typeof clientFrameSchema>
type ServerFrame = Schema.Schema.Type<typeof serverFrameSchema>

const protocolError = (code: 'closed' | 'send-failed' | 'invalid-frame' = 'closed'): RpcClientError =>
  new RpcClientError({
    reason: new RpcClientDefect({
      message: {
        closed: 'RPC port disconnected',
        'invalid-frame': 'Invalid RPC frame received',
        'send-failed': 'RPC port send failed',
      }[code],
      cause: code,
    }),
  })

const encodeFrame = (frame: unknown): string => {
  const encoded = json.makeUnsafe().encode(frame)
  if (typeof encoded !== 'string' || encoded.length > MAX_FRAME_CHARS) {
    throw new Error('RPC frame exceeds the size limit')
  }
  return encoded
}

const decodeFrame = <S extends Schema.ConstraintDecoder<unknown>>(raw: unknown, schema: S): Schema.Schema.Type<S> => {
  if (typeof raw !== 'string' || raw.length > MAX_FRAME_CHARS) {
    throw new Error('Invalid RPC frame')
  }
  const frames = json.makeUnsafe().decode(raw)
  if (frames.length !== 1) throw new Error('Invalid RPC frame count')
  return Schema.decodeUnknownSync(schema)(frames[0]) as Schema.Schema.Type<S>
}

type ConnectionRefusal =
  'inbox-overflow' | 'unsendable-reply' | 'invalid-frame' | 'notification' | 'duplicate-request' | 'too-many-requests'

/** The peer sees an ordinary close, so the reason is only in this log. */
const logRefusal = (code: ConnectionRefusal): Effect.Effect<void> =>
  Effect.logWarning('rpc.connection.refused').pipe(Effect.annotateLogs({ event: 'rpc.connection.refused', code }))

const closeQuietly = (port: RpcMessagePort): Effect.Effect<void> =>
  Effect.ignoreCause(port.close().pipe(Effect.catchDefect(() => Effect.void)))

const offerTo =
  (inbox: Queue.Queue<unknown, RpcPortError>) =>
  (frame: unknown): Effect.Effect<void> =>
    Effect.asVoid(Queue.offer(inbox, frame))

const sanitizeServerResponse = (response: RpcMessage.FromServerEncoded): RpcMessage.FromServerEncoded => {
  if (response._tag === 'Defect') return { ...response, defect: 'RPC server failure' }
  if (response._tag !== 'Exit' || response.exit._tag !== 'Failure') return response
  return {
    ...response,
    exit: {
      ...response.exit,
      cause: response.exit.cause.map(entry =>
        entry._tag === 'Die' ? { ...entry, defect: 'RPC operation failed' } : entry,
      ),
    },
  }
}

export const clientProtocolLayer = (port: RpcMessagePort): Layer.Layer<RpcClient.Protocol> => {
  const protocol: Effect.Effect<RpcClient.Protocol['Service'], never, Scope.Scope> = RpcClient.Protocol.make(
    (writeResponse, clientIds) =>
      Effect.gen(function* () {
        const scope = yield* Effect.scope
        const inbox = yield* Queue.bounded<unknown, RpcPortError>(INBOX_CAPACITY)
        const requestClients = new Map<string | number, number>()
        let failure: RpcClientError | undefined
        const reportFailure = (error: RpcClientError) => {
          failure = error
          requestClients.clear()
          return Effect.forEach(
            clientIds,
            clientId => writeResponse(clientId, { _tag: 'ClientProtocolError', error }),
            { discard: true },
          )
        }
        const onFrame = (raw: unknown) => {
          if (!Queue.offerUnsafe(inbox, raw)) {
            Queue.failCauseUnsafe(inbox, Cause.fail(new RpcPortError({ code: 'send-failed' })))
          }
        }
        const onClose = () => {
          Queue.failCauseUnsafe(inbox, Cause.fail(new RpcPortError({ code: 'closed' })))
        }
        yield* Scope.addFinalizer(scope, closeQuietly(port))
        yield* Effect.acquireRelease(port.subscribe(onFrame, offerTo(inbox)), unsubscribe => Effect.sync(unsubscribe))
        yield* Effect.acquireRelease(port.subscribeClose(onClose), unsubscribe => Effect.sync(unsubscribe))
        yield* Effect.forkScoped(
          Effect.gen(function* () {
            while (true) {
              const taken = yield* Effect.result(Queue.take(inbox))
              if (Result.isFailure(taken)) {
                if (taken.failure.code === 'send-failed') yield* logRefusal('inbox-overflow')
                yield* reportFailure(protocolError('closed'))
                yield* closeQuietly(port)
                return
              }
              let frame: ServerFrame
              try {
                frame = decodeFrame(taken.success, serverFrameSchema)
              } catch {
                yield* logRefusal('invalid-frame')
                yield* reportFailure(protocolError('invalid-frame'))
                yield* closeQuietly(port)
                return
              }
              if (frame._tag === 'Pong') continue
              const requestId = 'requestId' in frame ? frame.requestId : undefined
              const clientId = requestId === undefined ? undefined : requestClients.get(requestId)
              if (clientId !== undefined) {
                if (frame._tag === 'Exit') requestClients.delete(frame.requestId)
                yield* writeResponse(clientId, frame as RpcMessage.FromServerEncoded)
                continue
              }
              yield* Effect.forEach(clientIds, id => writeResponse(id, frame as RpcMessage.FromServerEncoded), {
                discard: true,
              })
            }
          }).pipe(Effect.catchCause(() => Effect.void)),
        )
        return {
          send(clientId, request) {
            if (failure) return Effect.fail(failure)
            let frame: string
            try {
              frame = encodeFrame(request)
            } catch {
              return Effect.fail(protocolError('send-failed'))
            }
            if (request._tag === 'Request') requestClients.set(request.id, clientId)
            return port.send(frame).pipe(
              Effect.catchCause(() => {
                if (request._tag === 'Request') requestClients.delete(request.id)
                const error = protocolError('send-failed')
                return Effect.andThen(reportFailure(error), Effect.andThen(closeQuietly(port), Effect.fail(error)))
              }),
            )
          },
          supportsAck: true,
          supportsTransferables: false,
          codecFor: json.codecFor,
        }
      }),
  )
  return Layer.effect(RpcClient.Protocol, protocol)
}

export const serverProtocolLayer = (
  port: RpcMessagePort,
  maxActiveRequests = MAX_ACTIVE_REQUESTS_PER_PORT,
): Layer.Layer<RpcServer.Protocol> => {
  if (!Number.isSafeInteger(maxActiveRequests) || maxActiveRequests < 1) {
    throw new RangeError('maxActiveRequests must be a positive safe integer')
  }
  const protocol: Effect.Effect<RpcServer.Protocol['Service'], never, Scope.Scope> = RpcServer.Protocol.make(
    writeRequest =>
      Effect.gen(function* () {
        const scope = yield* Effect.scope
        const inbox = yield* Queue.bounded<unknown, RpcPortError>(INBOX_CAPACITY)
        const disconnects = yield* Queue.unbounded<number>()
        const clientIds = new Set<number>([0])
        const activeRequests = new Set<string | number>()
        let closed = false
        const disconnect = () => {
          if (closed) return
          closed = true
          activeRequests.clear()
          clientIds.delete(0)
          Queue.failCauseUnsafe(inbox, Cause.fail(new RpcPortError({ code: 'closed' })))
          Queue.offerUnsafe(disconnects, 0)
        }
        const closeConnection = Effect.andThen(Effect.sync(disconnect), closeQuietly(port))
        const refuse = (code: ConnectionRefusal) => Effect.andThen(logRefusal(code), closeConnection)
        const onFrame = (frame: unknown) => {
          if (closed) return
          if (!Queue.offerUnsafe(inbox, frame)) {
            Queue.failCauseUnsafe(inbox, Cause.fail(new RpcPortError({ code: 'send-failed' })))
          }
        }
        const refusalOf = (frame: Extract<ClientFrame, { _tag: 'Request' }>): ConnectionRefusal | undefined => {
          if (frame.isNotification === true) return 'notification'
          if (activeRequests.has(frame.id)) return 'duplicate-request'
          return activeRequests.size >= maxActiveRequests ? 'too-many-requests' : undefined
        }
        const onClose = disconnect
        yield* Scope.addFinalizer(scope, closeConnection)
        yield* Effect.acquireRelease(port.subscribe(onFrame, offerTo(inbox)), unsubscribe => Effect.sync(unsubscribe))
        yield* Effect.acquireRelease(port.subscribeClose(onClose), unsubscribe => Effect.sync(unsubscribe))
        yield* Effect.forkScoped(
          Effect.gen(function* () {
            while (true) {
              const taken = yield* Effect.result(Queue.take(inbox))
              if (Result.isFailure(taken)) {
                yield* taken.failure.code === 'send-failed' ? refuse('inbox-overflow') : closeConnection
                return
              }
              let frame: ClientFrame
              try {
                frame = decodeFrame(taken.success, clientFrameSchema)
              } catch {
                yield* refuse('invalid-frame')
                return
              }
              if (closed) return
              if (frame._tag === 'Request') {
                const refusal = refusalOf(frame)
                if (refusal) {
                  yield* refuse(refusal)
                  return
                }
                activeRequests.add(frame.id)
              }
              yield* writeRequest(0, frame as RpcMessage.FromClientEncoded)
            }
          }).pipe(Effect.catchCause(() => closeConnection)),
        )

        return {
          disconnects,
          send(_clientId, response) {
            if (closed) return Effect.void
            let frame: string
            try {
              frame = encodeFrame(sanitizeServerResponse(response))
            } catch {
              return refuse('unsendable-reply')
            }
            return port.send(frame).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  if (response._tag === 'Exit') activeRequests.delete(response.requestId)
                }),
              ),
              Effect.catchCause(() => closeConnection),
            )
          },
          end() {
            return closeConnection
          },
          clientIds: Effect.sync(() => clientIds),
          initialMessage: Effect.succeedNone,
          supportsAck: true,
          supportsTransferables: false,
          supportsSpanPropagation: true,
          supportsNotifications: false,
          codecFor: json.codecFor,
        }
      }),
  )
  return Layer.effect(RpcServer.Protocol, protocol)
}
