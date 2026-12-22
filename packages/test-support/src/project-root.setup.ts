// Files run from their package directory, as `pnpm --filter <package> test` does, so relative paths
// mean the same in both runs.
const projectRoot = process.env.WATCHTOWER_TEST_PROJECT_ROOT
if (projectRoot) process.chdir(projectRoot)
