# Agent instructions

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
