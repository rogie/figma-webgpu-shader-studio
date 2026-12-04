import { build } from 'vite';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const outDir = process.argv[2];
if (!outDir) throw new Error('Pass the pilot public/pilot-renderer directory.');
await build({
  root,
  configFile: false,
  envFile: false,
  publicDir: false,
  build: {
    target: 'esnext',
    outDir: resolve(outDir),
    emptyOutDir: true,
    lib: { entry: resolve(root, 'src/payload-pilot/renderer.js'), formats: ['es'], fileName: () => 'renderer.js' },
  },
});
