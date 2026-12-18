# React

Before writing or reviewing any React component or hook under `apps/desktop/src/renderer`, read
`.claude/skills/react/SKILL.md` **completely** (mirrored at `.agents/skills/react/SKILL.md`),
then the reference file it points to for your task.

Remote data, commands, subscriptions and shared state go through Effect atoms behind
feature store hooks. See `.claude/skills/react/effect-atoms.md` and ADR 0036.

Lint errors are bug reports. Fix the code; never disable `react-hooks` rules.
See `.claude/skills/react/lint.md`.
