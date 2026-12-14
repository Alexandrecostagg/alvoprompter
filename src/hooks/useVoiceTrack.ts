import { useCallback, useEffect, useRef, useState } from 'react'
import { createAudioLevelCapture } from '../lib/audioLevelCapture'
import { type WordToken } from '../lib/text'
import { VoiceFollower } from '../lib/voiceFollower'
import {
  getSpeechRecognitionCtor,
  type SpeechRecognitionEventLike,
  type SpeechRecognitionLike,
} from '../lib/speech'

interface VoiceTrackOptions {
  words: WordToken[]
  enabled: boolean
  lang: string
  sensitivity: number
  onWordMatch: (index: number) => void
  onSpeechActivity: (active: boolean) => void
  onUtterance?: (text: string) => void
}

const SILENCE_MS = 700
const LEVEL_SAMPLE_MS = 50
const SILENCE_REFRESH_MS = 250

export type VoiceTrackingMode = 'recognition' | 'audio-level' | 'none'

function initialTrackingMode(): VoiceTrackingMode {
  if (getSpeechRecognitionCtor()) return 'recognition'
  if (
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getUserMedia === 'function'
  ) return 'audio-level'
  return 'none'
}

export function useVoiceTrack({
  words,
  enabled,
  lang,
  sensitivity,
  onWordMatch,
  onSpeechActivity,
  onUtterance,
}: VoiceTrackOptions) {
  const [mode, setMode] = useState<VoiceTrackingMode>(initialTrackingMode)
  const [listening, setListening] = useState(false)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null)
  const runningRef = useRef(false)
  const followerRef = useRef(new VoiceFollower(words, sensitivity))
  const inputsRef = useRef({ words, sensitivity })
  if (inputsRef.current.words !== words || inputsRef.current.sensitivity !== sensitivity) {
    const position = inputsRef.current.words === words ? followerRef.current.position : 0
    followerRef.current = new VoiceFollower(words, sensitivity)
    followerRef.current.reset(position)
    inputsRef.current = { words, sensitivity }
  }
  const activeRef = useRef(false)
  const silenceTimerRef = useRef<number | null>(null)
  const lastSilenceRefreshRef = useRef(0)
  const restartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [audioCapture] = useState(createAudioLevelCapture)
  const micAnalyserRef = useRef<AnalyserNode | null>(null)
  const micFrameRef = useRef(0)
  const cbRef = useRef({ words, onWordMatch, onSpeechActivity, sensitivity, lang, onUtterance })
  cbRef.current = { words, onWordMatch, onSpeechActivity, sensitivity, lang, onUtterance }

  const markActive = useCallback(() => {
    const now = performance.now()
    if (!activeRef.current) {
      activeRef.current = true
      cbRef.current.onSpeechActivity(true)
    }
    // Evita criar/limpar cerca de 60 timers por segundo durante uma fala.
    if (
      silenceTimerRef.current != null &&
      now - lastSilenceRefreshRef.current < SILENCE_REFRESH_MS
    ) return
    lastSilenceRefreshRef.current = now
    if (silenceTimerRef.current != null) window.clearTimeout(silenceTimerRef.current)
    silenceTimerRef.current = window.setTimeout(() => {
      silenceTimerRef.current = null
      activeRef.current = false
      cbRef.current.onSpeechActivity(false)
    }, SILENCE_MS)
  }, [])

  const handleResult = useCallback(
    (event: SpeechRecognitionEventLike) => {
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const r = event.results[i]
        if (!r) continue
        const update = followerRef.current.accept(i, String(r[0]?.transcript ?? ''), r.isFinal)
        if (update.changed) markActive()
        if (update.index != null) cbRef.current.onWordMatch(update.index)
        if (update.utterance) cbRef.current.onUtterance?.(update.utterance)
      }
    },
    [markActive],
  )

  const releaseAudioLevel = useCallback(() => {
    cancelAnimationFrame(micFrameRef.current)
    micAnalyserRef.current = null
    audioCapture.stop()
  }, [audioCapture])

  const stop = useCallback(() => {
    runningRef.current = false
    if (restartTimerRef.current != null) clearTimeout(restartTimerRef.current)
    restartTimerRef.current = null
    const recognition = recognitionRef.current
    recognitionRef.current = null
    recognition?.abort()
    releaseAudioLevel()
    setListening(false)
    setStarting(false)
    if (silenceTimerRef.current != null) window.clearTimeout(silenceTimerRef.current)
    silenceTimerRef.current = null
    lastSilenceRefreshRef.current = 0
    if (activeRef.current) cbRef.current.onSpeechActivity(false)
    activeRef.current = false
  }, [releaseAudioLevel])

  const startAudioLevel = useCallback(async () => {
    if (runningRef.current || !navigator.mediaDevices?.getUserMedia) return
    setError(null)
    try {
      const capture = await audioCapture.start()
      if (!capture?.active) return
      const analyser = capture.analyser
      micAnalyserRef.current = analyser
      runningRef.current = true
      setListening(true)
      cbRef.current.onSpeechActivity(false)

      const data = new Uint8Array(analyser.fftSize)
      let lastSampleAt = 0
      const sampleLevel = (now: number) => {
        if (!runningRef.current || micAnalyserRef.current !== analyser) return
        if (now - lastSampleAt >= LEVEL_SAMPLE_MS) {
          lastSampleAt = now
          analyser.getByteTimeDomainData(data)
          let sum = 0
          for (let i = 0; i < data.length; i++) {
            const value = (data[i]! - 128) / 128
            sum += value * value
          }
          const rms = Math.sqrt(sum / data.length)
          if (rms > 0.025) markActive()
        }
        micFrameRef.current = requestAnimationFrame(sampleLevel)
      }
      micFrameRef.current = requestAnimationFrame(sampleLevel)
    } catch (err) {
      releaseAudioLevel()
      runningRef.current = false
      setListening(false)
      const name = (err as DOMException).name
      setError(
        name === 'NotAllowedError' || name === 'SecurityError'
          ? 'Permissão de microfone negada. Autorize o microfone para usar a rolagem por voz.'
          : 'Não foi possível abrir o microfone para acompanhar sua voz.',
      )
    }
  }, [markActive, releaseAudioLevel, audioCapture])

  const start = useCallback(() => {
    if (mode === 'audio-level') {
      void startAudioLevel()
      return
    }
    const Ctor = getSpeechRecognitionCtor()
    if (!Ctor || runningRef.current) return
    setError(null)
    const rec = new Ctor()
    rec.continuous = true
    rec.interimResults = true
    rec.lang = cbRef.current.lang
    rec.onstart = () => { if (recognitionRef.current === rec && runningRef.current) { setStarting(false); setListening(true) } }
    rec.onresult = event => { if (recognitionRef.current === rec && runningRef.current) handleResult(event) }
    rec.onend = () => {
      if (!runningRef.current || recognitionRef.current !== rec) return
      restartTimerRef.current = setTimeout(() => {
        if (runningRef.current && recognitionRef.current === rec) {
          try {
            followerRef.current.reset(followerRef.current.position)
            rec.start()
          } catch {
            runningRef.current = false
            setListening(false)
            setError('O acompanhamento por voz foi interrompido. Toque em Retomar texto para tentar novamente.')
          }
        }
      }, 150)
    }
    rec.onerror = (event) => {
      if (recognitionRef.current !== rec || !runningRef.current) return
      if ((event.error === 'service-not-allowed' || event.error === 'language-not-supported') && !rec.native) {
        runningRef.current = false
        recognitionRef.current = null
        rec.abort()
        setListening(false)
        setMode('audio-level')
        void startAudioLevel()
        return
      }
      if (event.error === 'not-allowed') {
        stop()
        setError('Permissão de microfone negada. Habilite o microfone para usar a rolagem por voz.')
        return
      }
      if (event.error === 'no-speech') return
      stop()
      setError(event.message ?? 'O acompanhamento por voz foi interrompido. Verifique o microfone e toque em Retomar texto para tentar novamente.')
    }
    recognitionRef.current = rec
    try {
      runningRef.current = true
      setStarting(true)
      rec.start()
      if (!rec.native) { setStarting(false); setListening(true) }
    } catch {
      stop()
      setError('Não foi possível iniciar o reconhecimento de voz neste navegador.')
    }
  }, [handleResult, mode, startAudioLevel, stop])

  const reset = useCallback((wordIndex = 0) => {
    followerRef.current.reset(wordIndex)
  }, [])

  useEffect(() => {
    if (!enabled) stop()
  }, [enabled, stop])

  useEffect(() => () => stop(), [stop])

  return { supported: mode !== 'none', mode, listening, starting, error, start, stop, reset }
}
