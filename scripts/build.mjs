import { compile } from 'tailwindcss';
import { build, transform } from 'esbuild';
import { mkdir, rm, copyFile, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { checkSources } from './check-package.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
checkSources(root);
await rm(new URL('../dist/', import.meta.url), { recursive: true, force: true });
await mkdir(new URL('../dist/popup/', import.meta.url), { recursive: true });
await mkdir(new URL('../dist/options/', import.meta.url), { recursive: true });
const result = await build({
  absWorkingDir: root,
  entryPoints: { 'popup/index': 'src/popup/index.ts', 'background/index': 'src/background/index.ts', 'options/index': 'src/options/index.ts' },
  outdir: 'dist', bundle: true, splitting: false, format: 'esm', platform: 'browser',
  target: 'chrome120', sourcemap: false, metafile: true, legalComments: 'none', charset: 'utf8',
});
for (const [source, destination] of [
  ['LICENSE', 'LICENSE'],
  ['src/popup/index.html', 'popup/index.html'],
  ['manifest.json', 'manifest.json'],
  ['src/options/index.html', 'options/index.html'],
]) await copyFile(new URL(`../${source}`, import.meta.url), new URL(`../dist/${destination}`, import.meta.url));
// Each page ships only its own selectors and explicitly applied utilities.
for (const page of ['options', 'popup']) {
  const styles = await readFile(new URL(`../src/${page}/styles.css`, import.meta.url), 'utf8');
  const compiler = await compile(styles);
  const stylesheet = await transform(compiler.build([]), { loader: 'css', target: 'chrome120', minify: true, legalComments: 'inline' });
  await writeFile(new URL(`../dist/${page}/styles.css`, import.meta.url), stylesheet.code);
}
await mkdir(new URL('../.build/', import.meta.url), { recursive: true });
await writeFile(new URL('../.build/metafile.json', import.meta.url), JSON.stringify(result.metafile, null, 2) + '\n');
console.log('Built Chrome 120 extension into dist/; dependency graph in .build/metafile.json');
