import { execFile } from 'node:child_process'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import type { Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { reactCompilerBabelPlugin } from './react-compiler.config'

const sourceAlias = { '@': resolve('src') }

/** The Watchtower server (ADR 0060) is its own bundle: it ships beside the shell in out/server, which launches it. */
function watchtowerServer(): Plugin {
  return {
    name: 'watchtower-server',
    async closeBundle() {
      await promisify(execFile)(process.execPath, [resolve('../server/scripts/build.mjs'), resolve('out/server')])
    },
  }
}

export default defineConfig({
  main: {
    resolve: { alias: sourceAlias },
    // Bundle the aligned Effect packages together, and the pure JavaScript
    // libraries the shell loads as it starts. Loading their module graphs from
    // node_modules delays the first window.
    plugins: [
      externalizeDepsPlugin({
        exclude: [
          'effect',
          '@effect/platform-node',
          '@effect/sql-sqlite-node',
          '@modelcontextprotocol/sdk',
          'electron-updater'
        ]
      }),
      watchtowerServer()
    ],
    build: {
      lib: {
        // The shell only: the ledger, the Workspace engine, their workers and the MCP bridges are the server's.
        entry: { index: resolve('src/platform/electron/main/index.ts') }
      }
    }
  },
  preload: {
    resolve: { alias: sourceAlias },
    // Sandboxed preloads can require Electron, but cannot load Effect from node_modules.
    plugins: [externalizeDepsPlugin({ exclude: ['effect'] })],
    build: {
      rollupOptions: {
        input: { index: resolve('src/platform/electron/preload/index.ts') },
        // Keep bundled dependency bindings out of Electron's preload wrapper scope.
        output: { banner: '(() => {', footer: '})();' }
      }
    }
  },
  renderer: {
    resolve: {
      alias: sourceAlias
    },
    // React Compiler memoizes renderer components and hooks at build time.
    plugins: [react({ babel: { plugins: [reactCompilerBabelPlugin] } }), tailwindcss()],
    worker: { format: 'es' },
    optimizeDeps: {
      // The dev dependency scan starts from the pages only, and a worker module is not reachable from them. A package
      // first imported inside a worker (the diff highlighter imports @pierre/diffs/worker) was then optimized when
      // that worker started, and Vite reloaded the whole window: a blank screen on the first Diff open after the
      // dependency cache was rebuilt. Scanning the workers too optimizes their packages before the window loads.
      entries: ['index.html', 'orb.html', 'orb-panel.html', '**/*.worker.ts'],
    },
    build: {
      assetsInlineLimit: 0,
      rollupOptions: {
        output: {
          // PDF.js loads decoder modules and ICC data beside the configured WASM URL.
          assetFileNames: asset => asset.originalFileNames.some(path => /[/\\]pdfjs-dist[/\\]wasm[/\\]/.test(path))
            ? 'assets/pdfjs/[name][extname]'
            : 'assets/[name]-[hash][extname]'
        },
        // Three pages: the full app, the floating background orb, and the
        // orb's spend panel (its own window, so the orb never resizes).
        input: {
          index: resolve('src/renderer/index.html'),
          orb: resolve('src/renderer/orb.html'),
          'orb-panel': resolve('src/renderer/orb-panel.html')
        }
      }
    }
  }
})
