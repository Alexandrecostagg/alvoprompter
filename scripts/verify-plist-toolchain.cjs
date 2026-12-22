const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const { promisify } = require('node:util');
let simplePath;
try { simplePath = require.resolve('simple-plist'); }
catch {
  const store = path.join(__dirname, '../node_modules/.pnpm');
  const entry = fs.readdirSync(store).find(name => name.startsWith('simple-plist@1.3.1'));
  assert.ok(entry, 'Expected the existing simple-plist consumer');
  simplePath = require.resolve(path.join(store, entry, 'node_modules/simple-plist'));
}
const consumer = require(simplePath);
const consumerRequire = createRequire(simplePath);
const plist = consumerRequire('plist');
const fixture = { CFBundleDisplayName: 'Ensaio Árvore', CFBundleVersion: '1', UIBackgroundModes: ['audio'], Enabled: true };
let directory;
test.before(() => { directory = fs.mkdtempSync(path.join(os.tmpdir(), 'alvo-plist-compat-')); });
test.after(() => { if (directory) fs.rmSync(directory, { recursive: true, force: true }); });
test('CommonJS consumers keep synchronous plist XML parse/build compatibility', () => {
  assert.deepEqual(plist.parse(plist.build(fixture)), fixture);
});
test('simple-plist preserves synchronous XML file roundtrip', () => {
  const file = path.join(directory, 'Info.plist');
  consumer.writeFileSync(file, fixture);
  assert.deepEqual(consumer.readFileSync(file), fixture);
});
test('simple-plist preserves asynchronous XML file roundtrip', async () => {
  const file = path.join(directory, 'Async.plist');
  await promisify(consumer.writeFile)(file, fixture);
  assert.deepEqual(await promisify(consumer.readFile)(file), fixture);
});
test('simple-plist preserves binary file roundtrip', () => {
  const file = path.join(directory, 'Binary.plist');
  consumer.writeBinaryFileSync(file, fixture);
  assert.deepEqual(consumer.readFileSync(file), fixture);
});
