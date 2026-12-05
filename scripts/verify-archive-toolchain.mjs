import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp, rm, mkdir, writeFile, readFile, readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
const require = createRequire(import.meta.url)
const cliRoot = dirname(require.resolve('@capacitor/cli/package.json'))
const cliRequire = createRequire(join(cliRoot, 'package.json'))
const { extractTemplate } = cliRequire('./dist/util/template.js')
const tar = cliRequire('tar')
async function temporary(t) {
  const root = await mkdtemp(join(tmpdir(), 'prompter-archive-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}
test('Capacitor extracts its Android template with the patched tar', async t => {
  const root = await temporary(t)
  const destination = join(root, 'android')
  await extractTemplate(join(cliRoot, 'assets/android-template.tar.gz'), destination)
  assert.ok((await readdir(destination)).length > 0)
  assert.ok((await readFile(join(destination, 'app/src/main/AndroidManifest.xml'), 'utf8')).includes('<manifest'))
})
test('Capacitor extracts its iOS SPM template with the patched tar', async t => {
  const root = await temporary(t)
  const destination = join(root, 'ios')
  await extractTemplate(join(cliRoot, 'assets/ios-spm-template.tar.gz'), destination)
  assert.ok((await readFile(join(destination, 'App/CapApp-SPM/Package.swift'), 'utf8')).includes('Package'))
})
test('Template extraction preserves a literal newline in a file name', async t => {
  const root = await temporary(t)
  const source = join(root, 'source')
  await mkdir(source)
  const name = 'synthetic\nname.txt'
  await writeFile(join(source, name), 'fixture only')
  const archive = join(root, 'fixture.tgz')
  await tar.create({ cwd: source, file: archive, gzip: true }, [name])
  const destination = join(root, 'destination')
  await extractTemplate(archive, destination)
  assert.equal(await readFile(join(destination, name), 'utf8'), 'fixture only')
  assert.deepEqual(await readdir(destination), [name])
})
