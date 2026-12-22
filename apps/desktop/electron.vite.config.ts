import { execFile } from 'node:child_process'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import type { Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { reactCompilerBabelPlugin } from './react-compiler.config'

const sourceAlias = { '@': resolve('src') }

/** The shell launches this bundle from out/server (ADR 0060). */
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
    // Bundled because loading these module graphs from node_modules delays the first window.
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
    plugins: [react({ babel: { plugins: [reactCompilerBabelPlugin] } }), tailwindcss()],
    worker: { format: 'es' },
    // The engine keeps loaded script source in memory, at two bytes per character if any one is outside Latin-1.
    esbuild: { charset: 'ascii' },
    optimizeDeps: {
      // The dev dependency scan does not reach workers from the pages. A package first imported inside a worker would
      // be optimized when that worker starts, and Vite would then reload the whole window.
      entries: ['index.html', 'orb.html', 'orb-panel.html', '**/*.worker.ts'],
    },
    build: {
      minify: 'esbuild',
      assetsInlineLimit: 0,
      rollupOptions: {
        output: {
          // PDF.js loads decoder modules and ICC data beside the configured WASM URL.
          assetFileNames: asset => asset.originalFileNames.some(path => /[/\\]pdfjs-dist[/\\]wasm[/\\]/.test(path))
            ? 'assets/pdfjs/[name][extname]'
            : 'assets/[name]-[hash][extname]'
        },
        input: {
          index: resolve('src/renderer/index.html'),
          orb: resolve('src/renderer/orb.html'),
          'orb-panel': resolve('src/renderer/orb-panel.html')
        }
      }
    }
  }
})
