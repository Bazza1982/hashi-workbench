/// <reference types="vitest" />
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const API_PROXY_TARGET = process.env.VITE_KASUMI_API_BASE ?? 'http://127.0.0.1:3001'
const API_PROXY = {
  '/api': {
    target: API_PROXY_TARGET,
    changeOrigin: true,
  },
  '/mcp/events': {
    target: API_PROXY_TARGET,
    ws: true,
    changeOrigin: true,
  },
}

const MANUAL_CHUNK_GROUPS = [
  {
    name: 'vendor-react',
    packages: ['react', 'react-dom', 'scheduler'],
  },
  {
    name: 'vendor-pm',
    packages: ['prosemirror-state', 'prosemirror-view', 'prosemirror-model'],
  },
  {
    name: 'vendor-pm-ext',
    packages: ['prosemirror-tables', 'prosemirror-schema-list', 'prosemirror-commands'],
  },
] as const

function manualChunkForModule(id: string): string | undefined {
  const normalizedId = id.replace(/\\/g, '/')
  for (const group of MANUAL_CHUNK_GROUPS) {
    if (
      group.packages.some((packageName) =>
        normalizedId.includes(`/node_modules/${packageName}/`),
      )
    ) {
      return group.name
    }
  }
  return undefined
}

// https://vitejs.dev/config/
export default defineConfig(() => ({
    plugins: [react()],

    // Kasumi is an integral HASHI Workbench surface, served from the same
    // loopback origin as the parent renderer. It is not packaged as a nested
    // Electron application.
    base: '/kasumi-app/',

    server: {
      proxy: API_PROXY,
    },

    preview: {
      proxy: API_PROXY,
    },

    build: {
      outDir: '../public/kasumi-app',
      emptyOutDir: true,
      rollupOptions: {
        output: {
          manualChunks: manualChunkForModule,
        },
      },
    },

    test: {
      globals: true,
      environment: 'jsdom',
      setupFiles: ['./src/test/setup.ts'],
      exclude: ['**/node_modules/**', '**/dist/**', '**/e2e/**', 'src/test/e2e/**'],
      include: ['src/test/unit/**/*.{test,spec}.{ts,tsx}', 'src/**/*.{test,spec}.{ts,tsx}', '!src/test/e2e/**'],
      coverage: {
        provider: 'v8',
        reporter: ['text', 'json', 'html'],
        include: ['src/modules/**/*.{ts,tsx}'],
        exclude: ['src/modules/**/*.d.ts', 'src/test/**'],
        thresholds: {
          global: { branches: 70, functions: 75, lines: 75, statements: 75 },
        },
      },
    },
}))
