# Forges and source control settings

Status: accepted

> **Amended (2026-12-22):** the Analytics Pull Requests view reads one pull request by its URL, through the same
> router, adapters and credentials, when the user presses **Check status** on it. The URL comes from session text
> rather than from a checkout, so it is accepted only over HTTPS and only on a forge's public host or a host
> configured in Settings; a host recognized by its name alone never receives a request or a credential.

## Context

The Workspace pull request panel spoke only to GitHub through `gh`, and Settings › Source control held two
renderer-only preferences. Users keep repositories on GitLab, Bitbucket, Azure DevOps and Forgejo/Gitea, often on
self-hosted hostnames, and need to choose which credentials reach each host.

## Decision

### Forges

A **Forge** is a hosting service whose pull requests Watchtower reads and changes: GitHub, GitLab, Bitbucket
Cloud, Azure DevOps Services and Forgejo/Gitea. It is neither a telemetry Provider nor a Harness. Each forge has a
static definition in `src/shared/schemas/forges.ts`: label, pull request wording ("merge request" on GitLab), the
CLI whose login it can use, token help and **capabilities**. The renderer offers only what a forge's capabilities
allow, and the main process refuses the rest with `unsupported`.

### Routing

`WorkspacePullRequests` is a router. For every operation it reads the checkout's remotes (`origin` first),
recognizes the forge and repository from the URL, reads the credentials for that host and dispatches to that forge's
`ForgePullRequestAdapter`. A host the user added in Settings is mapped to the forge they chose, ahead of built-in
recognition, so self-hosted instances on any hostname work. Mutations still carry the repository identity the
panel displayed (now with the forge kind) and fail with `conflict` when the checkout resolves elsewhere.

Adapters are infrastructure: GitHub uses the user's `gh`; GitLab, Bitbucket, Azure DevOps and Forgejo use the
forges' REST APIs over HTTPS with bounded responses and timeouts. Tokens are sent only over HTTPS.

### Credentials

For each host the order is: a token saved in Settings, then the forge's own environment variable, then the forge
CLI's login (`gh auth token --user <account>` for the account chosen for that host, `glab config get token`,
`az account get-access-token`). Bitbucket and Forgejo have no CLI fallback. Without credentials, reads are tried
anonymously where the forge allows it and changes fail with `unauthenticated`.

### Source control settings live in main

Settings are owned by the main process and persisted in `<userData>/source-control-settings.json` (atomic write,
forward compatible like Harness Settings, ADR 0048): per forge, hosts with enabled and account, an encrypted token
per host, and the Bitbucket account email. Tokens follow ADR 0048's secret rules: plaintext only on the
`sourceControl:updateSettings` request, encrypted with safeStorage, never returned (views say only whether one is
saved), rejected when the OS cannot encrypt. The router reads settings on every operation, so a change applies at
once. Discovery (`sourceControl:discover`) also probes `glab` and `az` without network or token output.

The GitHub add-project offer and the default merge method stay renderer preferences: no main-process code reads
them.

## Consequences

- Watchtower makes HTTPS requests to the forges a user's checkouts point at, only when the pull request panel asks
  or the user checks one pull request's status in Analytics.
- Losing the OS keychain makes saved tokens undecryptable; the user saves them again.
- Bitbucket Data Center and Azure DevOps Server are not supported; their APIs differ from the cloud services.
