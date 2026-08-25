import { defineConfig } from 'vite'
import { fileURLToPath } from 'node:url'

const entry = (p) => fileURLToPath(new URL(p, import.meta.url))

// Three separate renderer entry points: the main window (history + settings),
// the fullscreen region selector, and the annotation editor.
export default defineConfig({
  root: 'src',
  base: './',
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    target: 'chrome130',
    rollupOptions: {
      input: {
        main: entry('./src/main/index.html'),
        region: entry('./src/region/index.html'),
        editor: entry('./src/editor/index.html'),
        toast: entry('./src/toast/index.html'),
      },
    },
  },
})
