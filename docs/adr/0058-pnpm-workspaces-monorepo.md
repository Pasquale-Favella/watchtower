# pnpm workspaces: the engine layers become packages

Status: accepted
Related: ADR 0015 (cross-platform packaging and CI), ADR 0038 (engine core and desktop adapters).

## Context

ADR 0038 split the source into shared contracts, core, infrastructure, platform and renderer layers inside one
package, and ESLint kept the layering. The architecture pass of #188 shaped those boundaries so that a split into
packages would stay cheap, and left the multi-package monorepo "not now, kept open". Two things made it worth doing
now. The layers were only directories: any file could import any installed library, so a dependency of the desktop app
was silently available to the engine. And npm's lockfile and install gave CI no way to declare which versions the
whole tree shares.

## Decision

1. **pnpm with workspaces.** The root `package.json` pins pnpm in `packageManager` (CI's `pnpm/action-setup` and a
   local pnpm both follow it; Corepack is not used). `pnpm-workspace.yaml` lists `apps/*` and `packages/*` and holds
   every pnpm setting: build-script approvals (`allowBuilds`), overrides and the catalog.
2. **Four packages and one app.** `packages/shared` (`@watchtower/shared`), `packages/core`, `packages/infrastructure`
   and `packages/test-support`; `apps/desktop` (`watchtower-desktop`, the name the userData path and the packaged
   checks already use) holds the platform and renderer code, the e2e specs and everything electron-builder packages.
   Each package declares what it imports. Internal edges are `workspace:*` and follow the layering of ADR 0038:
   shared ← core ← infrastructure ← desktop, and the renderer reaches only shared.
3. **Source packages, no build step.** A package exports its TypeScript sources (`"./*": "./src/*.ts"`), and test
   fixtures another package reuses under `./testing/*`. electron-vite bundles the engine packages into the app, so
   they are dev dependencies of the desktop app, while every runtime library the bundle leaves external stays in the
   app's `dependencies`: the desktop manifest remains the packaging unit.
4. **One version per dependency.** Every external version comes from the catalog in `pnpm-workspace.yaml`
   (`catalog:` in the manifests). The one exception is `electron-updater` in the desktop manifest, which electron-builder
   validates literally; a test keeps it equal to the catalog's. electron-builder takes the Electron version from the
   installed package (`electron-builder.config.cjs`).
5. **Hoisted node_modules.** `nodeLinker: hoisted` keeps the flat layout electron-builder's `asarUnpack` and
   `x64ArchFiles` paths and native module loading were written for. Strictness comes from the manifests instead:
   `import-x/no-extraneous-dependencies` fails an import the importing package does not declare, beside the
   existing `no-restricted-paths` zones.
6. **One TypeScript.** TypeScript 7, the native compiler, is the only type checker: `pnpm typecheck` runs it over
   every project of the workspace, `lint:effect` uses the same compiler inside `@effect/tsgo`, and the editor
   settings select its language server. It is installed as `@typescript/native` (an alias of `typescript@7`)
   because typescript-eslint still parses through the classic `typescript` package (5.9, peer range below 6.1); that
   package stays only as a parsing library, also used by the AST-scanning tests and scripts. When typescript-eslint
   parses through TypeScript 7, drop 5.9 and the alias.
7. **Tests per package.** Vitest runs one project per package plus the root tooling tests. Each project runs from
   its package directory. Tests that bundle a worker with esbuild keep third-party packages external and bundle the
   workspace's own (`@watchtower/test-support/esbuild`).
8. **CI installs once, frozen.** The shared setup action installs pnpm from `packageManager`, caches the pnpm store
   through `actions/setup-node` and the lockfile's supply-chain verification record under the files that decide it,
   then runs `pnpm install --frozen-lockfile`. Packaging runs electron-builder through pnpm so its dependency
   collector reads the pnpm workspace.

## Consequences

- An engine package can no longer reach an Electron, React or desktop-only library by accident; adding one means
  declaring it, where review sees it.
- The engine can be consumed outside the desktop app (the MCP query process, a future CLI) through package names
  instead of source paths; ADR 0038's limits on writers and process-local snapshots still apply.
- `apps/desktop` keeps the app's version and release metadata; packaging and release paths move under it.
- The hoisted layout does not catch an undeclared import at run time; the lint rule does. Switching to the isolated
  linker later needs electron-builder's unpack paths reworked first.
