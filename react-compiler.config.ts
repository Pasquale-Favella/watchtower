/**
 * React Compiler options shared by the renderer build (electron.vite.config.ts) and the unit tests
 * (vitest.config.ts), so tests exercise the same compiled output as the app. It must be the first Babel plugin. The
 * defaults stay: 'infer' compiles PascalCase components and use* hooks, and a function it cannot compile is left as
 * written instead of failing the build.
 */
export const reactCompilerBabelPlugin = ['babel-plugin-react-compiler', { target: '19' }] as const
