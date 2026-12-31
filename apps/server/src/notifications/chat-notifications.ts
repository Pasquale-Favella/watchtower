import { listChatsFrom } from '@watchtower/shared/rpc/chat-list'
import type { ChatSummary } from '@watchtower/shared/schemas/machines'
import { chatLinkPath } from '@watchtower/shared/schemas/push'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schedule from 'effect/Schedule'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'

import { Machines } from '../machines/machines.js'
import { WorkspaceHost } from '../workspace/host.js'
import { type ChatNews, makeChatNewsReader } from './chat-news.js'
import { type PushMessage, PushNotifications } from './push-notifications.js'

/** An agent at work records many events; only their outcome matters here. */
const LIST_PAUSE = '1 second'
const STORE_RETRY = '30 seconds'
/** Push services limit a message to 4 KB. */
const MAX_TITLE = 120

const TEXT: Readonly<Record<ChatNews, string>> = {
  'needs-you': 'Waiting for you',
  finished: 'Finished',
  failed: 'Stopped with a problem',
}

export const pushMessage = (machine: string | null, chat: ChatSummary, news: ChatNews): PushMessage => ({
  title: chat.title.slice(0, MAX_TITLE),
  body: [TEXT[news], chat.project.slice(0, MAX_TITLE), ...(machine === null ? [] : [machine])].join(' · '),
  tag: `${machine ?? ''}:${chat.id}`,
  url: chatLinkPath({ chat: chat.id, project: chat.projectId, ...(machine === null ? {} : { machine }) }),
})

/** Tells paired browsers when a chat needs its user, here or on another machine (ADR 0069). */
export const ChatNotificationsLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const push = yield* PushNotifications
    const host = yield* WorkspaceHost
    const machines = yield* Machines

    const own = Stream.unwrap(Effect.as(host.ensureOpen, SubscriptionRef.changes(host.eventHighWatermark))).pipe(
      Stream.buffer({ capacity: 1, strategy: 'sliding' }),
      Stream.mapEffect(() =>
        listChatsFrom(host.store).pipe(
          Effect.map(chats => [{ machine: null, chats }]),
          Effect.catch(() => Effect.as(Effect.logWarning('notifications.chats.failed'), [])),
          Effect.tap(() => Effect.sleep(LIST_PAUSE)),
        ),
      ),
      // Meanwhile this server still has news of the other machines.
      Stream.tapError(() => Effect.logWarning('notifications.store.failed')),
      Stream.retry(Schedule.spaced(STORE_RETRY)),
    )
    const others = Stream.map(machines.changes, list =>
      list.flatMap(({ host: machine, state }) => (state._tag === 'Connected' ? [{ machine, chats: state.chats }] : [])),
    )
    const watch = Stream.unwrap(
      Effect.sync(() => {
        const read = makeChatNewsReader()
        return Stream.merge(own, others).pipe(
          Stream.mapEffect(lists =>
            Effect.forEach(
              lists.flatMap(({ machine, chats }) =>
                read(machine, chats).map(({ chat, news }) => pushMessage(machine, chat, news)),
              ),
              push.send,
              { concurrency: 4, discard: true },
            ),
          ),
        )
      }),
    )
    // Nothing is read while no browser wants to know.
    yield* push.wanted.pipe(
      Stream.switchMap(wanted => (wanted ? watch : Stream.never)),
      Stream.runDrain,
      Effect.forkScoped,
    )
  }),
)
