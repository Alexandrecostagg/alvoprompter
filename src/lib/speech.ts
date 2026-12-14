import { NativeSpeechRecognition, nativeSpeechAvailable } from './nativeSpeech'

export type SpeechRecognitionLike = {
  readonly native?: boolean
  continuous: boolean
  interimResults: boolean
  lang: string
  onstart?: (() => void) | null
  onresult: ((event: SpeechRecognitionEventLike) => void) | null
  onend: (() => void) | null
  onerror: ((event: { error: string; message?: string }) => void) | null
  start: () => void
  stop: () => void
  abort: () => void
}

export type SpeechRecognitionEventLike = {
  resultIndex: number
  results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>
}

export function getSpeechRecognitionCtor(): (new () => SpeechRecognitionLike) | null {
  if (nativeSpeechAvailable()) return NativeSpeechRecognition
  if (typeof window === 'undefined') return null
  const w = window as unknown as Record<string, unknown>
  return ((w.SpeechRecognition || w.webkitSpeechRecognition) ?? null) as
    | (new () => SpeechRecognitionLike)
    | null
}

export function speechRecognitionSupported(): boolean {
  return getSpeechRecognitionCtor() !== null
}
