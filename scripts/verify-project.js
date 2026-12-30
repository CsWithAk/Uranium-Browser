const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const main = fs.readFileSync(path.join(root, 'src/main.js'), 'utf8');
const preload = fs.readFileSync(path.join(root, 'src/chrome-preload.js'), 'utf8');
const browser = fs.readFileSync(path.join(root, 'src/browser.js'), 'utf8');
const errors = [];

const handlers = new Set([...main.matchAll(/ipcMain\.handle\(['"]([^'"]+)['"]/g)].map(m => m[1]));
const invokes = new Set([...preload.matchAll(/ipcRenderer\.invoke\(['"]([^'"]+)['"]/g)].map(m => m[1]));
for (const channel of invokes) if (!handlers.has(channel)) errors.push(`Preload invokes missing IPC handler: ${channel}`);

const bridgeMethods = new Set([...preload.matchAll(/(?:^|[,{\s])([A-Za-z_$][\w$]*)\s*:/g)].map(m => m[1]));
const usedMethods = new Set([...browser.matchAll(/window\.uranium\.([A-Za-z_$][\w$]*)/g)].map(m => m[1]));
for (const method of usedMethods) {
  if (!bridgeMethods.has(method) && !['onState','onOpenPanel','onDismissOverlays','onFocusAddress','onRequestBounds'].includes(method)) {
    errors.push(`Browser UI uses missing preload bridge method: ${method}`);
  }
}

for (const file of ['browser.html', 'newtab.html', 'private.html', 'classic-dashboard.html']) {
  const html = fs.readFileSync(path.join(root, 'src', file), 'utf8');
  const ids = [...html.matchAll(/\bid=["']([^"']+)["']/g)].map(m => m[1]);
  const seen = new Set();
  for (const id of ids) {
    if (seen.has(id)) errors.push(`${file} contains duplicate id="${id}"`);
    seen.add(id);
  }
  let index = 0;
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = match[1] || '';
    const code = match[2] || '';
    if (/\bsrc\s*=/.test(attrs) || !code.trim()) continue;
    try { new vm.Script(code, { filename: `${file}:inline-script-${++index}` }); }
    catch (error) { errors.push(`${file} inline script ${index}: ${error.message}`); }
  }
}

if (errors.length) {
  console.error('Uranium project verification failed:');
  for (const error of errors) console.error(` - ${error}`);
  process.exit(1);
}
console.log(`Uranium project verification passed: ${handlers.size} IPC handlers, ${invokes.size} invoked channels, ${usedMethods.size} renderer bridge methods, and inline scripts in 4 HTML files.`);
