/**
 * Shared by the renderer build and the unit tests, so tests run the same compiled output. Must be the first Babel
 * plugin. By default a function it cannot compile is left as written instead of failing the build.
 */
export const reactCompilerBabelPlugin = ['babel-plugin-react-compiler', { target: '19' }] as const
