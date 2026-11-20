import { defineConfig } from 'electron-vite';
import { resolve } from 'path';
import { renameSync, mkdirSync, rmSync } from 'fs';
import type { Plugin } from 'vite';

function moveHookScript(): Plugin {
  return {
    name: 'move-hook-script',
    writeBundle() {
      const from = resolve(__dirname, 'out/main/hook/switchboard-hook.js');
      const to = resolve(__dirname, 'out/hook/switchboard-hook.js');
      mkdirSync(resolve(__dirname, 'out/hook'), { recursive: true });
      renameSync(from, to);
      rmSync(resolve(__dirname, 'out/main/hook'), { recursive: true, force: true });
    }
  };
}

export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          'hook/switchboard-hook': resolve(__dirname, 'src/hook/switchboard-hook.ts')
        },
        plugins: [moveHookScript()]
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
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/renderer/index.html'),
          panel: resolve(__dirname, 'src/renderer/panel.html')
        }
      }
    }
  }
});
