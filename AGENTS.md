# Agent instructions

## Comments

Code is the first documentation: make names, types and structure say what it does. Write a comment only for what the code cannot say, in one or two lines: a non-obvious reason, an invariant or required order, an external constraint, a security or concurrency concern, a unit or format. Do not restate code, narrate steps, add section banners or record history; decisions belong in `docs/adr/`.

## Agent skills

### Issue tracker

Issues and PRDs live as GitHub issues in this repo; use the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Issues use the default triage labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `CONTEXT.md` + `docs/adr/` at the repo root. See `docs/agents/domain.md`.

### Effect

This repository uses the Effect Typescript library. See `docs/agents/effect.md` and the service conventions in `docs/agents/effect-services.md`.

### React

This repository builds its renderer with React 19.2 on Effect atoms. See `docs/agents/react.md`.

### Provider facts

Never hardcode what an agent or provider declares: models, efforts, versions, features. See `docs/agents/provider-facts.md`.
