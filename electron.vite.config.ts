import { defineConfig } from 'electron-vite';
import { resolve } from 'path';
import { renameSync, mkdirSync, rmSync } from 'fs';
import type { Plugin } from 'vite';

// The hook script and the terminal command's CLI run with plain Node, outside the app: each moves from out/main/<dir> to out/<dir>.
function moveNodeScripts(): Plugin {
  return {
    name: 'move-node-scripts',
    writeBundle() {
      for (const [dir, file] of [['hook', 'switchboard-hook.js'], ['cli', 'switchboard.js']]) {
        mkdirSync(resolve(__dirname, 'out', dir), { recursive: true });
        renameSync(resolve(__dirname, 'out/main', dir, file), resolve(__dirname, 'out', dir, file));
        rmSync(resolve(__dirname, 'out/main', dir), { recursive: true, force: true });
      }
    }
  };
}

export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          'hook/switchboard-hook': resolve(__dirname, 'src/hook/switchboard-hook.ts'),
          'cli/switchboard': resolve(__dirname, 'src/cli/switchboard.ts')
        },
        plugins: [moveNodeScripts()]
      }
    }
  },
  preload: {
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/preload/index.ts'),
          panel: resolve(__dirname, 'src/preload/panel.ts')
        },
        // A sandboxed preload must be CommonJS; main loads out/preload/index.cjs.
        output: { format: 'cjs', entryFileNames: '[name].cjs' }
      }
    }
  },
  renderer: {
    build: {
      // R22: Vite inlines files under 4 KB as data: URLs, and the CSP's default-src 'self' blocks a fetch of one, so no
      // Café theme asset is ever inlined. Anything else keeps Vite's default (undefined).
      assetsInlineLimit: (file) => (file.replace(/\\/g, '/').includes('/src/renderer/cafe/themes/') ? false : undefined),
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/renderer/index.html'),
          panel: resolve(__dirname, 'src/renderer/panel.html')
        },
        output: {
          manualChunks(id) {
            if (id.includes('/node_modules/three/')) return 'three';
          }
        }
      }
    }
  }
});
