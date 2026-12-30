# Contributing to Watchtower

Thanks for helping. Watchtower reads session files from dozens of tools and runs agents on three operating systems, so a
report or a fix from a setup we don't have is worth a lot.

## Ways to help

- **Report a bug** with the [bug form](https://github.com/Pasquale-Favella/watchtower/issues/new?template=bug_report.yml).
  Exact steps and versions matter more than a long description.
- **Suggest a feature** with the [feature form](https://github.com/Pasquale-Favella/watchtower/issues/new?template=feature_request.yml).
  Start from the problem you have, not only the solution.
- **Fix something.** Issues labelled
  [`good first issue`](https://github.com/Pasquale-Favella/watchtower/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22)
  and [`help wanted`](https://github.com/Pasquale-Favella/watchtower/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22)
  are open to anyone.
- **Add an analytics source or an agent.** See [below](#adding-an-analytics-source-or-an-agent).

Found a security problem? Don't open an issue. Follow the [security policy](SECURITY.md).

## Before you write code

| Your change                                                 | What to do first                                         |
| ----------------------------------------------------------- | -------------------------------------------------------- |
| Bug fix, documentation, new analytics source                | Open a pull request                                      |
| New feature, new screen, change to how something behaves    | Open an issue and wait for a go-ahead                    |
| New dependency, storage or process change, new network call | Open an issue; it may need a [decision record](docs/adr) |

Check the open pull requests too, so you don't redo work in progress. Watchtower is local-first, with no account and no
telemetry. Changes that weaken that will not be merged.

## Set up

You need Git, Node.js 22 or later, and pnpm. The root `package.json` pins the pnpm version.

```bash
git clone https://github.com/<your-username>/watchtower.git
cd watchtower
pnpm install
pnpm dev
```

`pnpm dev` opens the app with hot reload. It reads the real session files on your machine, without changing them. On
macOS, some locations need Full Disk Access.

The code is a pnpm workspace:

| Path                      | What lives there                                          |
| ------------------------- | --------------------------------------------------------- |
| `apps/desktop`            | Electron shell and the React interface                    |
| `apps/server`             | Server process that runs agents, terminals and scans      |
| `packages/core`           | Domain rules and analytics, with no I/O                   |
| `packages/infrastructure` | Analytics sources, agents, SQLite and everything with I/O |
| `packages/shared`         | Schemas and RPC contracts between the processes           |

The [development guide](docs/development.md) covers conventions and every script. The [architecture](docs/architecture.md)
explains the boundaries, and the [glossary](CONTEXT.md) defines the terms used in the code.

## Check your change

While you work, run only the tests you need:

```bash
pnpm test --run --project core                        # one package
pnpm test --run --project infrastructure goose-effect # one file
```

Before you open the pull request, run what CI runs on every code change:

```bash
pnpm format:check
pnpm lint
pnpm lint:effect
pnpm typecheck
pnpm test --run
```

`pnpm format` and `pnpm lint:fix` fix most style problems. If you touched the interface or a process boundary, also run
`pnpm test:e2e`, which opens a real window. On Linux without a display, use `xvfb-run -a pnpm test:e2e`.

A bug fix needs a test that fails without it, whenever the bug can be tested.

## Adding an analytics source or an agent

**An analytics source** reads the sessions a tool has already written to disk.

1. Add a module to `packages/infrastructure/src/provider-adapters/` that implements the `Provider` contract in `types.ts`.
2. Register it in `index.ts`, in the same folder.
3. If an environment variable can move the tool's data, list it under `PROVIDER_ENV_VARS` in
   `packages/infrastructure/src/ingestion/session-cache.ts`, so a change to it is noticed.
4. Add a test to `packages/infrastructure/tests/` that builds a small session store and checks the calls it yields.
   `goose-effect.test.ts` is a good SQLite example.

Build test data by hand. Never commit a real session file: it holds prompts, paths and sometimes secrets. Don't invent a
price for a model you can't price, because Watchtower flags those instead.

**An agent** may need no code. Settings › Providers can already add agents from the Agent Client Protocol registry, or any
local ACP command. To have one detected automatically:

1. Declare its kind in `harness-drivers.ts` and its settings in `harness-driver-config.ts`, both in
   `packages/shared/src/schemas/`.
2. Add a spec to `packages/infrastructure/src/agent-harnesses/harnesses/` and register it in `index.ts`.
3. Add an icon in `apps/desktop/src/renderer/features/harnesses/harness-icon.tsx`, if the agent has a single-colour one.

Models, effort levels and features come from what the agent declares, never from a
[hardcoded list](docs/agents/provider-facts.md).

## Open the pull request

- **Solve one problem.** Put unrelated cleanup in its own pull request.
- **Use a conventional title**, such as `fix(workspace): keep the draft when a send fails`. Common types are `feat`, `fix`,
  `perf`, `refactor`, `docs`, `test`, `build`, `ci` and `chore`.
- **Say what you checked**, on which system, and what you could not check.
- **Show interface changes** with before and after screenshots, in light and dark themes. Remove private data from them.
- **Leave `CHANGELOG.md` and version numbers alone.** They change when a release is prepared.

A draft pull request skips the end-to-end checks. Mark it ready for review to run them.

You can use coding agents, and [`AGENTS.md`](AGENTS.md) gives them the repository's rules. You are still the author: read
the whole diff, test it, and be ready to explain it.

By taking part you agree to the [Code of Conduct](CODE_OF_CONDUCT.md). Your contributions are released under the
[MIT License](LICENSE).
