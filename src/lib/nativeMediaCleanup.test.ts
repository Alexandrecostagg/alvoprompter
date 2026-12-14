import 'fake-indexeddb/auto'
import { beforeEach, expect, it, vi } from 'vitest'
const mock = vi.hoisted(() => ({ inventory: vi.fn(), purge: vi.fn(), native: true, available: true }))
vi.mock('@capacitor/core', () => ({ registerPlugin: () => mock, Capacitor: { isNativePlatform: () => mock.native, getPlatform: () => 'ios', isPluginAvailable: () => mock.available } }))
import { db } from './db'
import { cleanupNativeMedia, mediaSignature } from './nativeMediaCleanup'
import { deleteLocalAccount } from './deleteLocalAccount'
import { createVideoProject, mediaScope } from './videoProjects'
beforeEach(async () => {
  vi.clearAllMocks(); mock.native = true; mock.available = true
  mock.inventory.mockResolvedValue({ legacySizes: [5] }); mock.purge.mockResolvedValue({ removed: 0, unassigned: 1 })
  for (const table of db.tables) await table.clear()
})
it('matches the streaming native digest across chunk boundaries', async () => {
  const data = new Uint8Array(1_048_576 + 31).fill(71)
  expect(await mediaSignature(new Blob([data]))).toBe('4edba46eafdc0c3842773323167070be3d0c3d31ae1220f98c065471e672ec66')
})
it('includes every account and guest in ownership proof, so identical old files stay ambiguous', async () => {
  for (const uid of ['alice', 'bob', null]) await createVideoProject({ id: String(uid), scope: mediaScope(uid, null), title: 'Synthetic', createdAt: 1, updatedAt: 1, blob: new Blob(['video']), utterances: [], srt: null })
  await cleanupNativeMedia('alice', false)
  const options = mock.purge.mock.calls[0]![0]
  expect(options.uid).toBe('alice'); expect(options.eraseDevice).toBe(false)
  expect(options.claims.map((claim: { scope: string }) => JSON.parse(claim.scope)[0])).toEqual(['alice', 'bob', null])
  expect(new Set(options.claims.map((claim: { signature: string }) => claim.signature)).size).toBe(1)
})
it('preserves database references when native cleanup fails', async () => {
  await createVideoProject({ id: 'take', scope: mediaScope('alice', null), title: 'Synthetic', createdAt: 1, updatedAt: 1, blob: new Blob(['video']), utterances: [], srt: null })
  mock.purge.mockRejectedValue(new Error('Arquivo ocupado'))
  await expect(deleteLocalAccount('alice', [], false)).rejects.toThrow('Arquivo ocupado')
  expect(await db.videoProjects.get('take')).toBeDefined(); expect(await db.videoSources.get('take')).toBeDefined()
})
it('requires the updated bridge instead of falsely reporting successful iOS cleanup', async () => {
  mock.available = false
  await expect(cleanupNativeMedia('alice', false)).rejects.toThrow('Atualize')
  expect(mock.purge).not.toHaveBeenCalled()
})
it('bypasses legacy hashing only for explicit all-device deletion', async () => {
  await cleanupNativeMedia('alice', true)
  expect(mock.inventory).not.toHaveBeenCalled()
  expect(mock.purge).toHaveBeenCalledWith({ uid: 'alice', eraseDevice: true, claims: [] })
})
