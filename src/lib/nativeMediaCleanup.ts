import { Capacitor, registerPlugin } from '@capacitor/core'
import { Directory, Filesystem } from '@capacitor/filesystem'
import { db } from './db'
import { readNativeMovie } from './capture/readNativeMovie'

interface Claim { signature: string; scope: string; bytes: number }
export interface MediaCleanupResult { removed: number; unassigned: number }
interface NativeMedia {
  inventory(): Promise<{ legacySizes: number[] }>
  purge(options: { uid: string; eraseDevice: boolean; claims: Claim[] }): Promise<MediaCleanupResult>
}
const media = registerPlugin<NativeMedia>('AlvoMedia')

/** Fixed-size chunk hashing matches CryptoKit without loading a whole movie into an ArrayBuffer. */
export async function mediaSignature(blob: Blob): Promise<string> {
  const chunks: ArrayBuffer[] = []
  for (let at = 0; at < blob.size; at += 1_048_576) chunks.push(await crypto.subtle.digest('SHA-256', await blob.slice(at, at + 1_048_576).arrayBuffer()))
  const prefix = new TextEncoder().encode(`alvo-media-v1\n${blob.size}\n`)
  const combined = new Uint8Array(prefix.length + chunks.length * 32)
  combined.set(prefix); chunks.forEach((chunk, index) => combined.set(new Uint8Array(chunk), prefix.length + index * 32))
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', combined)), byte => byte.toString(16).padStart(2, '0')).join('')
}

/** All owners participate: a legacy copy shared by two accounts must not be assigned to either. */
export async function legacyMediaClaims(sizes: readonly number[]): Promise<Claim[]> {
  if (!sizes.length) return []
  const wanted = new Set(sizes), claims: Claim[] = []
  const references = [...await db.videoProjects.toArray(), ...await db.videoVersions.toArray(), ...await db.rehearsalAudios.toArray()]
  for (const row of references) {
    const source = await db.videoSources.get(row.id)
    if (source?.blob && wanted.has(source.blob.size)) claims.push({ scope: row.scope, bytes: source.blob.size, signature: await mediaSignature(source.blob) })
  }
  return claims
}

function missingDirectory(error: unknown) {
  const message = error instanceof Error ? error.message : String((error as { message?: string })?.message ?? error)
  return /not exist|not found|no such|doesn't exist/i.test(message)
}

async function cleanAndroidCache(uid: string, eraseDevice: boolean): Promise<MediaCleanupResult> {
  let files: Awaited<ReturnType<typeof Filesystem.readdir>>['files']
  try { files = (await Filesystem.readdir({ path: 'compartilhamentos', directory: Directory.Cache })).files }
  catch (error) { if (missingDirectory(error)) return { removed: 0, unassigned: 0 }; throw error }
  const claims = eraseDevice ? [] : await legacyMediaClaims(files.map(file => file.size))
  let removed = 0, unassigned = 0
  for (const file of files) {
    // Never accept nested paths returned by an inconsistent filesystem adapter.
    if (file.type !== 'file' || !file.name || /[/\\]/.test(file.name) || file.name === '.' || file.name === '..') { unassigned++; continue }
    const path = `compartilhamentos/${file.name}`
    if (!eraseDevice) {
      if (!claims.some(claim => claim.bytes === file.size)) { unassigned++; continue }
      const { uri } = await Filesystem.getUri({ path, directory: Directory.Cache })
      const signature = await mediaSignature(await readNativeMovie({ uri, type: 'application/octet-stream', bytes: file.size }))
      const owners = new Set(claims.filter(claim => claim.bytes === file.size && claim.signature === signature).map(claim => JSON.parse(claim.scope)[0] as string | null))
      if (owners.size !== 1 || !owners.has(uid)) { unassigned++; continue }
    }
    await Filesystem.deleteFile({ path, directory: Directory.Cache }); removed++
  }
  return { removed, unassigned }
}

export async function cleanupNativeMedia(uid: string, eraseDevice: boolean): Promise<MediaCleanupResult> {
  if (!Capacitor.isNativePlatform()) return { removed: 0, unassigned: 0 }
  if (Capacitor.getPlatform() === 'android') return cleanAndroidCache(uid, eraseDevice)
  if (Capacitor.getPlatform() !== 'ios') return { removed: 0, unassigned: 0 }
  if (!Capacitor.isPluginAvailable('AlvoMedia')) throw new Error('Atualize o aplicativo para concluir a limpeza dos vídeos nativos deste aparelho.')
  const claims = eraseDevice ? [] : await legacyMediaClaims((await media.inventory()).legacySizes)
  return media.purge({ uid, eraseDevice, claims })
}
