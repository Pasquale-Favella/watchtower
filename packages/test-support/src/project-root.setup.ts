// Each Vitest project runs its files from its own package directory, the same working directory
// `pnpm --filter <package> test` gives it, so a path such as resolve('src/...') means one thing in both runs.
const projectRoot = process.env.WATCHTOWER_TEST_PROJECT_ROOT
if (projectRoot) process.chdir(projectRoot)
