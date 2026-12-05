import { readFileSync, readdirSync } from 'node:fs';
import { resolve, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSync } from 'rolldown/utils';

function fail(kind, detail) { throw new Error(`${kind}: ${detail}`); }
function files(root, folder = '') {
  return readdirSync(resolve(root, folder), { withFileTypes: true }).flatMap((entry) => {
    const name = folder ? `${folder}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) fail('files', `symlink ${name}`);
    return entry.isDirectory() ? files(root, name) : [name];
  }).sort();
}
function read(root, name) { return readFileSync(resolve(root, name), 'utf8'); }
// Parse the original source, including type-only imports that esbuild erases.
function inspectCode(root, name) {
  const { program, errors } = parseSync(name, read(root, name), { astType: 'ts' });
  if (errors.length) fail('code', `cannot parse ${name}: ${errors[0].message}`);
  const references = new Set();
  const imports = [];
  function visit(node) {
    if (!node || typeof node.type !== 'string') return;
    if (node.type === 'Identifier') references.add(node.name);
    if (node.type === 'Literal' && typeof node.value === 'string') references.add(node.value);
    if (node.type === 'ImportExpression' || node.type === 'ImportDeclaration' || node.type === 'MetaProperty' && node.meta?.name === 'import') {
      references.add('import');
    }
    if (['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration', 'ImportExpression', 'TSImportType'].includes(node.type)) {
      if (typeof node.source?.value === 'string') imports.push(node.source.value);
    } else if (node.type === 'TSExternalModuleReference') {
      imports.push(node.expression.value);
    } else if (node.type === 'CallExpression' && node.callee.name === 'require' && typeof node.arguments[0]?.value === 'string') {
      imports.push(node.arguments[0].value);
    }
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) child.forEach(visit);
      else if (child && typeof child === 'object') visit(child);
    }
  }
  visit(program);
  return { references, imports };
}
function layer(name) { return name.split('/')[1]; }
function checkDependency(name, target) {
  const from = layer(name);
  const to = target.startsWith('src/') ? layer(target) : undefined;
  const sharedValidator = ['src/rules/grouping', 'src/rules/grouping.ts', 'src/rules/duplicates', 'src/rules/duplicates.ts'].includes(target);
  if ((from === 'config' && to !== 'config' && !sharedValidator) || (from === 'rules' && to !== 'rules') ||
    (from === 'planning' && !['planning', 'rules'].includes(to)) ||
    (from === 'execution' && !['execution', 'planning'].includes(to)) ||
    (['background', 'options', 'popup'].includes(from) && ['background', 'options', 'popup'].includes(to) && from !== to)) fail('boundary', `${name} imports ${target}`);
}
export function checkSources(root) {
  for (const name of files(resolve(root, 'src')).filter((name) => /\.ts$/.test(name))) {
    const fullName = `src/${name}`;
    const { references, imports } = inspectCode(root, fullName);
    if (['config', 'rules', 'planning', 'execution'].includes(layer(fullName)) && (references.has('chrome') || references.has('browser'))) fail('boundary', `${fullName} references browser globals`);
    for (const specifier of imports) {
      const target = specifier.startsWith('.') ? relative(root, resolve(root, dirname(fullName), specifier)) : specifier;
      if (['config', 'rules', 'planning', 'execution'].includes(layer(fullName)) && !specifier.startsWith('.')) fail('boundary', `${fullName} imports ${specifier}`);
      checkDependency(fullName, target);
    }
  }
}
function checkManifest(manifest) {
  const keys = ['manifest_version', 'name', 'version', 'minimum_chrome_version', 'permissions', 'background', 'options_ui', 'action'];
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const version = typeof manifest.version === 'string' ? manifest.version.split('.') : [];
  const validVersion = version.length === 3 && version.every((part) => /^(0|[1-9]\d*)$/.test(part) && Number(part) <= 65535) && version.some((part) => Number(part) > 0);
  if (!same(Object.keys(manifest).sort(), keys.sort()) || manifest.manifest_version !== 3 || manifest.name !== 'ChromeReHome' || !validVersion || manifest.minimum_chrome_version !== '120' ||
    !same([...manifest.permissions ?? []].sort(), ['tabs', 'tabGroups', 'storage', 'webNavigation', 'contextMenus'].sort()) ||
    !same(manifest.background, { service_worker: 'background/index.js', type: 'module' }) ||
    !same(manifest.action, { default_popup: 'popup/index.html' }) ||
    !same(manifest.options_ui, { page: 'options/index.html', open_in_tab: true })) fail('manifest', 'unexpected fields, permissions, version or entry points');
}
function checkCode(root) {
  for (const name of ['background/index.js', 'options/index.js', 'popup/index.js']) {
    const forbidden = ['eval', 'Function', 'importScripts', 'fetch', 'XMLHttpRequest', 'WebSocket', 'Worker', 'SharedWorker', 'import'];
    const { references, imports } = inspectCode(root, `dist/${name}`);
    if (imports.length || forbidden.some(reference => references.has(reference))) fail('code', `executable loading or network primitive in ${name}`);
  }
  for (const page of ['options', 'popup']) {
  const html = read(root, `dist/${page}/index.html`);
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  if ([...html.matchAll(/<script\b/gi)].length !== 1 || scripts.length !== 1 || !/^\s*type="module"\s+src="\.\/index\.js"\s*$/.test(scripts[0][1]) || scripts[0][2].trim() || /\bon\w+\s*=|javascript:|<iframe|<object|<embed/i.test(html)) fail('code', 'options HTML must load only its local module');
  const links = [...html.matchAll(/<link\b([^>]*)>/gi)];
  if (links.length !== 1 || !/^\s*rel="stylesheet"\s+href="\.\/styles\.css"\s*$/.test(links[0][1])) fail('code', 'options HTML must load only its local stylesheet');
  if (/@import|url\s*\(/i.test(read(root, `dist/${page}/styles.css`))) fail('code', 'stylesheet loads external assets');
  }
}
function checkGraph(root) {
  const graph = JSON.parse(read(root, '.build/metafile.json'));
  const expected = ['dist/background/index.js', 'dist/options/index.js', 'dist/popup/index.js'];
  if (JSON.stringify(Object.keys(graph.outputs).sort()) !== JSON.stringify(expected)) fail('boundary', 'unexpected bundle outputs');
  for (const name of expected) {
    const output = graph.outputs[name];
    if (output.entryPoint !== name.replace('dist/', 'src/').replace('.js', '.ts') || !Array.isArray(output.imports) || output.imports.length) fail('boundary', `invalid entry or external imports in ${name}`);
    if (!Object.hasOwn(output.inputs, output.entryPoint)) fail('boundary', `missing entry dependency in ${name}`);
    for (const input of Object.keys(output.inputs)) {
      if (!input.startsWith('src/') || input.includes('..')) fail('boundary', `non-source dependency ${input}`);
      checkDependency(output.entryPoint, input);
    }
  }
  for (const [name, input] of Object.entries(graph.inputs)) {
    if (!name.startsWith('src/')) fail('boundary', `unexpected build dependency ${name}`);
    for (const dependency of input.imports) {
      if (dependency.external) fail('boundary', `external dependency ${dependency.path}`);
      checkDependency(name, dependency.path);
    }
  }
}
export function checkPackage(root) {
  const expected = ['LICENSE', 'background/index.js', 'manifest.json', 'options/index.html', 'options/index.js', 'options/styles.css', 'popup/index.html', 'popup/index.js', 'popup/styles.css'];
  let actual;
  try { actual = files(resolve(root, 'dist')); } catch (error) { fail('files', error.message); }
  if (JSON.stringify(actual) !== JSON.stringify(expected)) fail('files', `expected ${expected.join(', ')}; found ${actual.join(', ')}`);
  if (!readFileSync(resolve(root, 'dist/LICENSE')).equals(readFileSync(resolve(root, 'LICENSE')))) {
    fail('license', 'dist/LICENSE must match the repository LICENSE');
  }
  checkManifest(JSON.parse(read(root, 'dist/manifest.json')));
  checkCode(root);
  checkSources(root);
  checkGraph(root);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const rootIndex = process.argv.indexOf('--root');
  const root = rootIndex >= 0 ? resolve(process.argv[rootIndex + 1]) : fileURLToPath(new URL('../', import.meta.url));
  try {
    if (process.argv.includes('--sources-only')) checkSources(root); else checkPackage(root);
    console.log('Package checks passed.');
  } catch (error) { console.error(`Package check failed: ${error.message}`); process.exitCode = 1; }
}
