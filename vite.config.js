import { defineConfig } from 'vite'
import { fileURLToPath } from 'node:url'

const entry = (p) => fileURLToPath(new URL(p, import.meta.url))

// One renderer entry point per window: the main window (history + settings),
// the fullscreen region selector, the annotation editor, the confirmation card,
// a capture floating on screen, the recording bar (which is also the recorder),
// the bug report form, the recording trimmer, and the page that is never shown and only encodes and
// decodes WebP.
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
        codec: entry('./src/codec/index.html'),
        pin: entry('./src/pin/index.html'),
        recorder: entry('./src/recorder/index.html'),
        report: entry('./src/report/index.html'),
        trim: entry('./src/trim/index.html'),
      },
    },
  },
})
