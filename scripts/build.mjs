import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

async function buildServer() {
  ensureDir(path.join(rootDir, 'dist', 'server'));
  await esbuild.build({
    entryPoints: [path.join(rootDir, 'src', 'server', 'index.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    outfile: path.join(rootDir, 'dist', 'server', 'index.js'),
    banner: {
      js: `import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);`
    },
    sourcemap: false,
    minify: false
  });
  console.log('[build] server -> dist/server/index.js');
}

async function buildUi() {
  ensureDir(path.join(rootDir, 'dist', 'ui'));
  const jsResult = await esbuild.build({
    entryPoints: [path.join(rootDir, 'src', 'ui', 'app.ts')],
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: 'es2022',
    write: false,
    minify: true
  });

  const bundledJs = jsResult.outputFiles[0].text;
  const css = fs.readFileSync(path.join(rootDir, 'src', 'ui', 'styles.css'), 'utf8');
  const htmlTemplate = fs.readFileSync(path.join(rootDir, 'src', 'ui', 'index.html'), 'utf8');

  const finalHtml = htmlTemplate
    .replace('/* __INLINE_CSS__ */', () => css)
    .replace('/* __INLINE_JS__ */', () => bundledJs.replace(/<\/script>/gi, '<\\/script>'));

  fs.writeFileSync(path.join(rootDir, 'dist', 'ui', 'app.html'), finalHtml, 'utf8');
  console.log(`[build] ui -> dist/ui/app.html (${(Buffer.byteLength(finalHtml, 'utf8') / 1024).toFixed(1)} KB)`);
}

async function main() {
  await buildServer();
  await buildUi();
}

main().catch((err) => {
  console.error('[build] failed:', err);
  process.exit(1);
});
