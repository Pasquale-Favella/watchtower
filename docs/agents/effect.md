# Effect

Before writing any Effect code, first read `node_modules/effect/AGENTS.md`
**completely**, and follow the links in the file when required.

If you need to learn more about particular Effect apis and concepts that the
guide doesn't cover, search through the source code in `node_modules/effect/src`.

For how services, errors, runtimes and tests are written in this repository,
see [effect-services.md](effect-services.md).

## Lint rules

`scripts/lint/effect-rules.mjs` holds the repository's Effect rules; `eslint.config.mjs`
turns them on at `error` for `src/**`, and `tests/lint-effect-rules.test.ts` pins
what each one reports and how it fixes. The rules marked _fixable_ carry an ESLint
fixer that only rewrites shapes it can prove equivalent, so `pnpm lint:fix` is
the codemod. Shapes it cannot prove are still reported and need a manual rewrite.

- `no-run-outside-composition-root`: `Effect.run*` only in the files listed in
  `EFFECT_COMPOSITION_ROOTS` (ADR 0032). The list holds runtime edges only;
  remove an entry once its file no longer runs an Effect.
- `no-bare-throw-in-sync`: a `throw` inside `Effect.sync` is a defect; use
  `Effect.try`.
- `prefer-catch-tags` (fixable): an `Effect.catch` callback that only
  branches on `error._tag` and re-fails the rest with `Effect.fail(error)`, or an
  `Effect.catchIf` whose predicate is a `_tag` test or `Predicate.isTagged`,
  becomes `Effect.catchTag(tag, handler)` (an array of tags for one handler) or
  `Effect.catchTags({ Tag: handler })`. Other tags pass through unchanged.
  The rule also reports a branch on a nested reason (`error.reason._tag === 'NotFound'`
  in an `Effect.catchIf` predicate, or an `Effect.catch` that re-fails the rest): use
  `Effect.catchReason('PlatformError', 'NotFound', handler)` (`Effect.catchReasons`
  for several). Without types the error tag is not in the source, so the fixer only
  rewrites a predicate that names it (`error._tag === 'PlatformError' && ...`) with a
  handler that ignores its argument (catchReason passes the reason, not the error).
- `prefer-effect-fn` (fixable): an exported `(args) => Effect.gen(function* () {...})`,
  or an exported function whose body only returns one, becomes
  `Effect.fn('Module.name')(function* (args) {...})`. The span name is the file
  name in PascalCase plus the export name; rename it when a clearer one exists. A
  `.pipe(...)` tail becomes Effect.fn pipeables, and a return type annotation moves
  to the const. The fixer skips overloads, `this`/`arguments`, non-literal
  parameter defaults (they would run later), pipes that read a parameter, and a
  function declaration read above itself (the const would be in its temporal dead
  zone). For a function that runs per item in a hot loop (per file, per event), use
  `Effect.fnUntraced` with a comment: the operational log records one line per span.
- `no-inline-schema-compile` (fixable): `Schema.decode*`, `encode*`, `is` and
  `asserts` called inside a function on a module-level schema compile the codec on
  every call. The fixer hoists the compile below the schema's declaration (or the
  imports) and reuses an existing hoisted const with the same text. A schema built
  from parameters stays inline.
  Hoisted compiles are named for intent: the verb (`decode`, `encode`, `is`,
  `assert`) plus the schema's noun without `Schema`, so
  `Schema.decodeUnknownSync(sessionSchema)` is `decodeSession` and
  `Schema.is(runEventSchema)` is `isRunEvent`. `Unknown` and the result kind
  (`Sync`, `Effect`, `Option`, `Result`, `Exit`, `Promise`) stay out of the name,
  since the call's type shows them; the kind is appended only when the short name is
  taken in the module (`decodeStashOption`). `Schema.fromJsonString(X)` adds `Json`
  (`decodeSessionJson`) and `Schema.Array(X)` adds `List`. An inline schema has no
  noun to borrow: the fixer spells out its identifiers, and that name should be
  replaced by what the value is (`decodePluginManifest`, `decodeNotebook`).
- `no-check-scan-abort`: `checkScanAbort` is retired. A scan stops when its fiber
  is interrupted.
- `no-write-file-sync`: no `writeFileSync` in `src`. Use `writeFileAtomic` or the
  `FileWriter` port (see [effect-services.md](effect-services.md)).
- `no-fiber-collection`: no `Set<Fiber>` or `Map<K, Fiber>`, as a constructor type
  argument or a type annotation. Use `FiberSet`, `FiberMap` or `FiberHandle`.
  Exception: `OwnedExecution.leases` in `apps/desktop/src/platform/electron/main/workspace/host.ts`,
  whose leases close their parent scope themselves (disable comment with the reason).

An exception is a `// eslint-disable-next-line <rule> -- <reason>` on the line
itself, never a file-wide ignore.
