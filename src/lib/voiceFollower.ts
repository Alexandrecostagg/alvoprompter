import { normalizeWord, similarity, type WordToken } from './text'

interface Segment {
  anchor: number
  tokens: string[]
  positions: (number | null)[]
  final: boolean
}
export interface VoiceUpdate { changed: boolean; index?: number; utterance?: string }
const MAX_SPOKEN = 96

/** Align a phrase near the reading position. One common word never seeks across a script. */
export function alignVoicePhrase(spoken: readonly string[], script: readonly WordToken[], anchor: number, sensitivity: number): (number | null)[] {
  const start = Math.max(0, Math.min(script.length, anchor))
  const n = spoken.length, m = Math.min(script.length - start, Math.max(24, n * 2 + 16), 208)
  const empty = () => Array<number | null>(n).fill(null)
  if (!n || !m) return empty()
  const cols = m + 1, score = new Float32Array((n + 1) * cols), trace = new Uint8Array(score.length)
  const threshold = Math.max(.4, Math.min(1, sensitivity))
  const cache = new Map<string, number>()
  const match = (i: number, j: number) => {
    const a = spoken[i]!, b = script[start + j]!.normalized, key = `${a}\0${b}`
    let value = cache.get(key)
    if (value == null) {
      value = a === b ? 1 : threshold === 1 || Math.max(a.length, b.length) > 64 ? 0 : similarity(a, b)
      cache.set(key, value)
    }
    return value >= threshold && (Math.min(a.length, b.length) > 2 || a === b) ? value : 0
  }
  for (let j = 1; j <= m; j++) score[j] = -j * .55
  for (let i = 1; i <= n; i++) {
    score[i * cols] = -i * 1.25
    for (let j = 1; j <= m; j++) {
      const value = match(i - 1, j - 1), at = i * cols + j
      const weight = spoken[i - 1]!.length > 2 ? 4 : 2
      const diagonal = score[at - cols - 1]! + (value ? weight * (.55 + .45 * value) : -2.5)
      const extraSpoken = score[at - cols]! - 1.25, skippedScript = score[at - 1]! - 1
      if (diagonal >= extraSpoken && diagonal >= skippedScript) { score[at] = diagonal; trace[at] = 1 }
      else if (extraSpoken >= skippedScript) { score[at] = extraSpoken; trace[at] = 2 }
      else { score[at] = skippedScript; trace[at] = 3 }
    }
  }
  let end = 0
  for (let j = 1; j <= m; j++) if (score[n * cols + j]! > score[n * cols + end]! + .001) end = j
  const positions = empty()
  let i = n, j = end
  while (i > 0 && j > 0) {
    const direction = trace[i * cols + j]
    if (direction === 1) { if (match(i - 1, j - 1)) positions[i - 1] = start + j - 1; i--; j-- }
    else if (direction === 2) i--
    else j--
  }
  const matched = positions.filter((value): value is number => value != null)
  if (!matched.length || matched.length / n < .5) return empty()
  const first = matched[0]!, far = first - start > 8
  const meaningful = positions.filter((position, index) => position != null && spoken[index]!.length > 2).length
  if (far && (matched.length < 3 || meaningful < 2 || matched.length / n < .7)) return empty()
  if (matched.length === 1 && (first - start > 2 || meaningful === 0 && first !== start)) return empty()
  if (matched.some((position, index) => index > 0 && position - matched[index - 1]! > 4)) return empty()
  return positions
}

/** Interim hypotheses replace a segment; they are never appended as fresh spoken words. */
export class VoiceFollower {
  private next = 0
  private segments = new Map<number, Segment>()
  private readonly words: readonly WordToken[]
  private readonly sensitivity: number
  constructor(words: readonly WordToken[], sensitivity = .6) { this.words = words; this.sensitivity = sensitivity }
  reset(wordIndex = 0) {
    this.next = Math.max(0, Math.min(this.words.length, Number.isFinite(wordIndex) ? Math.round(wordIndex) : 0))
    this.segments.clear()
  }
  get position() { return this.next }
  accept(id: number, text: string, isFinal: boolean): VoiceUpdate {
    const tokens = text.split(/\s+/).map(normalizeWord).filter(Boolean)
    const previous = this.segments.get(id)
    if (previous?.final) return { changed: false }
    const same = previous?.tokens.length === tokens.length && tokens.every((token, index) => token === previous.tokens[index])
    const utterance = isFinal && text.trim() ? text.trim() : undefined
    if (same) { if (isFinal) previous!.final = true; return { changed: false, utterance } }
    const anchor = previous?.anchor ?? this.next
    let offset = 0, from = anchor, prefix: (number | null)[] = []
    const cut = Math.max(0, tokens.length - MAX_SPOKEN)
    if (cut && previous && tokens.slice(0, cut).every((token, index) => token === previous.tokens[index])) {
      const known = previous.positions.slice(0, cut).filter((value): value is number => value != null)
      if (known.length) { offset = cut; from = known[known.length - 1]! + 1; prefix = previous.positions.slice(0, cut) }
    }
    const positions = prefix.concat(alignVoicePhrase(tokens.slice(offset, offset + MAX_SPOKEN), this.words, from, this.sensitivity))
    this.segments.set(id, { anchor, tokens, positions, final: isFinal })
    if (this.segments.size > 16) for (const key of this.segments.keys()) if (key < id - 8) this.segments.delete(key)
    const matched = positions.filter((value): value is number => value != null)
    const last = matched[matched.length - 1]
    if (last == null || last < this.next) return { changed: tokens.length > 0, utterance }
    this.next = last + 1
    return { changed: true, index: last, utterance }
  }
}
