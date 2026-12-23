# Chats opened by an agent

Status: accepted
Related: ADR 0044 (Delegated Tasks), ADR 0051 (chat references and chat messages), ADR 0052 (transactional outbox).

## Context

An agent could reach another chat only if one already existed (`chat_send`, ADR 0051) or start hidden work through a
Delegation, whose Delegated Task lives under its parent's row, gets no orchestration tools and reports back on its own.
When a user asks an agent to "start a new chat for this", or the work belongs in another Project, neither fits: the
user wants a normal chat they can open, read and continue, and the opener may want its result.

Two gaps in chat messages showed up on the way. A message to a chat that had never run was queued, but the follow-up
pump only promotes a head behind a finished Run, so it waited forever. A message to a chat whose last Run failed, was
interrupted or ended uncertain was held by the pump (ADR 0044's hold rule), while the sender was told `queued`.

## Decision

1. **`chat_open` opens a normal top-level chat.** The orchestration endpoint gains `chat_open` (`message`, optional
   `title`, `project`, `connection`, `model`, `effort`, `accessMode`, `reportBack`, `clientRequestId`) and the
   read-only `chat_capabilities`, which lists the Projects, connections, models and efforts it accepts and what an
   omitted choice inherits. The new chat is an ordinary Task with one Conversation in the sidebar; its first Run starts
   at once with the message, carrying the opener as its chat sender, so it is a chat message at the next hop.
2. **Every choice defaults to the opener's.** The Project is named by id or by name (case-insensitive; the chat
   without a Project as "No project"); the Coach is never a target and an archived Project is refused. The connection
   is named by id, label or harness; the model and effort are checked against the connection's cached catalog, and a
   connection not yet inspected takes them as given, as the composer does; so does a model whose effort levels the
   agent did not report, which is not the same as one that reports none. An omitted model is the opener's only on the
   opener's connection, an omitted effort only on the opener's model. A refusal is a typed error
   (`project-unavailable`, `connection-unavailable`, `model-unavailable`, `effort-unavailable`) whose message lists
   the valid values, at most 20. The pure rules live in `core/domain/chats/open-target.ts`.
3. **Where it runs.** In the opener's Project the chat shares the opener's checkout, as a side chat does; in another
   Project it starts where a new chat there would: its main checkout, or a folder of its own for a chat without a
   Project. A "No project" folder admits its owner Conversation only, so the store admits an opened chat there when its
   opening names an opener Run that ran in the checkout the chat inherited. Its access mode never exceeds the opener's, stepped down to what the target harness supports.
4. **The link is durable and shown both ways.** `workspace_chat_opening` (migration 21) records the opened Task and
   Conversation, the opener's Task, Conversation and Run, and the depth, written in the same transaction that creates
   the Task. Task detail returns `openedFrom` and the newest `openedChats` (at most 20); the chat column shows "Opened
   by" on the opened chat and "Opened a chat" on the opener, each as a chat chip.
5. **Limits are checked by the store.** The opener must be a running top-level chat, not a side chat or Delegated Task (which reaches only its parent,
   ADR 0054, so `chat_open` and `chat_capabilities` refuse it);
   a Run opens at most 4 chats; a chat opened by an opened chat is depth 2, and depth 2 cannot open more; chat-message
   hops (4) still bound any exchange. Admission runs inside the creating transaction, so concurrent calls cannot pass
   a limit together; a refusal is `open-limit`.
6. **Results flow back as chat messages, not a new wake.** With `reportBack`, the opened chat's first message asks its
   agent to send its result to the opener once with `chat_send`; that message is queued in the opener's Conversation
   and the follow-up pump starts the opener's next turn under the existing hold rule. Without it the opened chat works
   on its own and the user follows it. No completion wake or reply tracking is added.
7. **Retries are idempotent.** Ids derive from `<runId>:open:<clientRequestId>`; the Task is created with command
   `chat-open:<key>` and its Run with `chat-open-run:<key>`, so a retry with the same id answers `existing`. If the
   Task was created but its Run could not start, the error gives the reason in fixed text and says whether to retry; a
   retry with the same id starts it. The refusal is logged as `chat.first-run.refused` with its code.
8. **Chat messages close their two gaps.** `chat_send` to a chat that has never run starts its first Run (command
   `chat-message-start:<key>`, Run `chat-message-run:<key>`) on the sender's connection, model and effort, and
   answers `started`. While its Project initializes Git the message is refused with that reason and never queued,
   because the pump cannot start a chat without a Run. A message to a chat whose last Run did not complete answers `held`, read from the same rule the
   pump applies (`queuedHeadDisposition`), so the sender is told the user must resume that chat.

## Considered options

- Reuse Delegations with a visible flag: a Delegated Task belongs to its parent, is settled by it and has no
  orchestration tools; making it a full chat would change both.
- Wake the opener when the opened chat's first Run ends: needs durable completion tracking per opened chat; the
  opened chat's own `chat_send` already rides the follow-up queue and the hold rule.
- Accept any model and effort as given: an agent's typo would only fail inside the harness, after the chat exists.
