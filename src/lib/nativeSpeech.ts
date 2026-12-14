import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import type { SpeechRecognitionEventLike, SpeechRecognitionLike } from './speech'

interface Result { id: string; segment: number; text: string; isFinal: boolean }
interface NativeSpeech {
  start(options: { id: string; lang: string }): Promise<void>
  stop(options: { id: string }): Promise<void>
  addListener(event: 'result', callback: (event: Result) => void): Promise<PluginListenerHandle>
  addListener(event: 'error', callback: (event: { id: string; message: string }) => void): Promise<PluginListenerHandle>
}
const speech = registerPlugin<NativeSpeech>('AlvoSpeech')
export function nativeSpeechAvailable() {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'ios' && Capacitor.isPluginAvailable('AlvoSpeech')
}

/** Browser-compatible lifecycle with session-scoped events and late-permission cancellation. */
export class NativeSpeechRecognition implements SpeechRecognitionLike {
  readonly native = true
  continuous = true
  interimResults = true
  lang = 'pt-BR'
  onresult: ((event: SpeechRecognitionEventLike) => void) | null = null
  onerror: ((event: { error: string; message?: string }) => void) | null = null
  onend: (() => void) | null = null
  onstart: (() => void) | null = null
  private id: string | null = null
  private generation = 0
  private listeners: PluginListenerHandle[] = []
  private removed = new WeakSet<PluginListenerHandle>()
  private results: { isFinal: boolean; 0: { transcript: string } }[] = []
  private release(listeners: PluginListenerHandle[]) {
    return Promise.allSettled(listeners.map(listener => {
      if (this.removed.has(listener)) return Promise.resolve()
      this.removed.add(listener)
      return listener.remove()
    }))
  }
  start() {
    if (this.id) return
    const id = crypto.randomUUID(), generation = ++this.generation
    this.id = id; this.results = []
    void this.activate(id, generation)
  }
  private async activate(id: string, generation: number) {
    const owned: PluginListenerHandle[] = []
    try {
      owned.push(await speech.addListener('result', event => {
        if (this.id !== event.id || generation !== this.generation || !Number.isSafeInteger(event.segment) || event.segment < 0) return
        this.results[event.segment] = { isFinal: event.isFinal, 0: { transcript: event.text } }
        this.onresult?.({ resultIndex: event.segment, results: this.results })
      }))
      owned.push(await speech.addListener('error', event => {
        if (this.id === event.id && generation === this.generation) this.onerror?.({ error: 'native-error', message: event.message })
      }))
      if (this.id !== id || generation !== this.generation) return
      this.listeners = owned
      await speech.start({ id, lang: this.lang })
      if (this.id === id && generation === this.generation) this.onstart?.()
    } catch (error) {
      if (this.id === id && generation === this.generation) {
        const message = error instanceof Error ? error.message : (error as { message?: string })?.message
        this.onerror?.({ error: 'native-error', message: message || 'Não foi possível iniciar o acompanhamento por voz.' })
        this.abort()
      }
    } finally {
      if (this.id !== id || generation !== this.generation) {
        await this.release(owned)
        await speech.stop({ id }).catch(() => undefined)
      }
    }
  }
  stop() { this.abort() }
  abort() {
    const id = this.id; this.id = null; ++this.generation
    const listeners = this.listeners; this.listeners = []
    void this.release(listeners)
    if (id) void speech.stop({ id }).catch(() => undefined)
  }
}
