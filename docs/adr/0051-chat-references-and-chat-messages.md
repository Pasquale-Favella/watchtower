# Chat references and chat messages between agents

> **Amended by [ADR 0062](0062-director.md):** a Director message uses the access mode the target chat last
> had, and continues a chat whose last Run failed.

Status: accepted
Related: ADR 0041 (per-dispatch loopback credentials), ADR 0043 (side chat bring-back), ADR 0044 (Delegated Tasks).

## Context

A user cites another chat to give an agent context, and agents in two chats sometimes need to talk to each other. Until
now a cited chat became a read-only transcript snapshot written when the user picked it, and the only agent-to-agent
channel was a Delegation between a parent Run and the Delegated Task it started.

## Decision

1. **A chat reference is a chat link**, `[title](watchtower-chat://<taskId>/<conversationId>)`. The link carries identity
   only. The composer inserts it from `@`, a sidebar row copies it or is dragged onto a composer to drop it there, and
   the agent writes it to name a chat. In user and assistant
   messages it renders as a chip that reads the chat's current title and opens it, or shows "Chat no longer available".
2. **History is never inlined.** When a Run starts, its prompt gains a `<watchtower_chat_references>` block naming each
   cited chat (at most 20) and how to read it: `chat_read` when the orchestration tools are attached, otherwise a
   read-only snapshot taken at dispatch. The stored message keeps only the links. Legacy snapshot links still render.
3. **Chat tools** join the `watchtower-orchestrator` endpoint: `chat_list`, `chat_read`, `chat_send` and `chat_wait`.
   The caller is the Run bound to the endpoint. A Delegated Task and the Coach still receive no orchestration tools.
4. **A chat message** is a message one chat's agent sends to another top-level chat. It enters the target Conversation
   on the follow-up queue with origin `chat` and a recorded sender (Task, Conversation, Run, title, hop), so the hold
   rule applies: an idle chat whose last Run completed starts at once, otherwise the message waits for the user.
   `mode: auto` steers the target's running turn instead, but only when its session declares steering: a steer the
   driver refuses would leave an undelivered steer behind and deliver the message twice. The receiving agent reads a
   one-line sender note ahead of the message. The timeline shows the message on the agent side with the sending chat
   as a chip, never as the user's own message; a steered message carries its sender on the steer event and shows at
   the point of the turn where it arrived.
5. **Authority never widens.** The message's Run uses the narrower of the sender's access mode and the target chat's
   last access mode, stepped down to what the target driver supports.
6. **Chains are bounded.** A Run started by a chat message at hop _n_ sends at hop _n_ + 1, and a send past
   `CHAT_MESSAGE_MAX_HOPS` (4) is refused, so two agents cannot keep answering each other without the user.
7. **The answer is the target's turn.** The receiving agent answers in its own turn, never with another chat message,
   which would deliver every answer twice and start a chain. The sender reads that answer with `chat_wait` (at most
   45 seconds), which returns what the chat said after the caller's latest message, and only when its turn needs it: a
   reply never wakes the sender, unlike a Delegation wake. The wait never polls: it registers on the target Task, and the
   execution service's committed events and finished Runs for that Task wake it to read the chat again, the same hooks
   that drive the delegation coordinator. Side chats, Delegated Tasks, archived chats, the Coach chat and the calling
   chat itself cannot be messaged; a Delegated Task is reached through `delegation_send`.
8. The message table is rebuilt (migration 18) to widen its origin check to `chat` and add the sender column.
9. **Titles show references by their labels.** A title seeded from a prompt or a delegated task replaces each reference
   link (chat, pull request, file) with its label before it is cut to length, so a title never ends in half a link that
   no view can read. Migration 19 repairs titles that were already cut that way.

## Considered options

- Keep transcript snapshots as the only citation: stale by the time the agent reads them, and a 2 MiB file per pick.
- Wake the sender with each reply, as Delegations do: needs durable reply tracking and recovery for every message, and
  two chats waking each other is the loop the hop limit exists to stop.
- Let any chat message any chat, including Delegated Tasks and side chats: a Delegated Task belongs to its parent's
  Delegation, and a side chat to its parent chat.

Amendment (ADR 0054): a Delegated Task now receives `chat_send`, `chat_wait` and `chat_read`, limited to its parent chat, to report or ask while it works; `delegation_send` queues for a delegate that cannot steer, and the next child Run carries the message.
