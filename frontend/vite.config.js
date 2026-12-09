import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { readFileSync } from 'fs'

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))

export default defineConfig({
  plugins: [react()],
  // App version from package.json, shown in the dashboard corner
  define: { __APP_VERSION__: JSON.stringify(version) },
  // Relative asset URLs so the build works under any path prefix (e.g. https://host/folder/)
  base: './',
  server: {
    proxy: {
      // During local dev, forward /api requests to the backend dev server
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test-setup.js'],
  },
})
