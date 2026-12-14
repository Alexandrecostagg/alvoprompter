import { useModalFocus } from '../../hooks/useModalFocus'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Capacitor } from '@capacitor/core'
import { StatusBar, Style } from '@capacitor/status-bar'
import { useAppStore } from '../../store/useAppStore'
import { capturedProject } from '../../lib/capture/context'
import { mediaScope } from '../../lib/videoProjects'
import { splitWords } from '../../lib/text'
import { useTextScrub } from '../../hooks/useTextScrub'
import { usePrompterEngine } from '../../hooks/usePrompterEngine'
import { useVoiceTrack, type VoiceTrackingMode } from '../../hooks/useVoiceTrack'
import { nativeSpeechAvailable } from '../../lib/nativeSpeech'
import { useGamepad } from '../../hooks/useGamepad'
import { useRecorder, formatElapsed } from '../../hooks/useRecorder'
import { useTranscription } from '../../hooks/useTranscription'
import { prepareRecordedPlayback } from '../../lib/recordingAudio'
import { beautyFilterCss } from '../../lib/beauty'
import { buildSrt, type CaptionUtterance } from '../../lib/srt'
import { SRT_LANGUAGES, translateSrt } from '../../lib/translate'
import { isShareCancelled, saveVideo, shareVideo } from '../../lib/share'
import { recordSeconds, trackEvent } from '../../lib/stats'
import SettingsPanel from './SettingsPanel'
import AspectGuide from './AspectGuide'
import { useRehearsalAudio } from '../../hooks/useRehearsalAudio'
import { useRehearsalSave } from '../../hooks/useRehearsalSave'
import type { View } from '../../lib/types'

const ACTIVE_WORD_CLASS = 'word-active'
const WORD_CLASS = 'prompter-word'
const isAppleMobile = () => Capacitor.getPlatform() === 'ios' || /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)

export default function PrompterView() {
  const currentScript = useAppStore((s) => s.currentScript)
  const settings = useAppStore((s) => s.settings)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const setView = useAppStore((s) => s.setView)

  const [immersive, setImmersive] = useState(false)
  const [nativeTop, setNativeTop] = useState(0)
  const iosCamera = isAppleMobile() && settings.cameraOn
  const cameraBlocksVoice = iosCamera && !nativeSpeechAvailable()
  const [showSettings, setShowSettings] = useState(false)
  const [showResult, setShowResult] = useState(false)
  const resultModalRef = useRef<HTMLDivElement>(null)
  useModalFocus(resultModalRef, showResult, () => { if (!recorder.isFinishing) closeResult() })
  const [progressPct, setProgressPct] = useState(0)
  const [srtText, setSrtText] = useState<string | null>(null)
  const [transLangIdx, setTransLangIdx] = useState(0)
  const [translatedSrt, setTranslatedSrt] = useState<string | null>(null)
  const [translating, setTranslating] = useState(false)
  const [transError, setTransError] = useState<string | null>(null)
  const [shareBusy, setShareBusy] = useState(false)
  const [shareMsg, setShareMsg] = useState<string | null>(null)
  const [pendingLeave, setPendingLeave] = useState<View | null>(null)
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return
    let disposed = false
    let previous: Style | undefined
    void StatusBar.getInfo().then(async (info) => {
      if (disposed) return
      previous = info.style
      setNativeTop(info.height || 0)
      await StatusBar.setStyle({ style: Style.Dark })
      if (disposed) await StatusBar.setStyle({ style: info.style })
    }).catch(() => undefined)
    return () => { disposed = true; if (previous) void StatusBar.setStyle({ style: previous }).catch(() => undefined) }
  }, [])
  const transAbortRef = useRef<AbortController | null>(null)

  const viewportRef = useRef<HTMLDivElement>(null)
  const innerRef = useRef<HTMLDivElement>(null)
  const spacerTopRef = useRef<HTMLDivElement>(null)
  const spacerBottomRef = useRef<HTMLDivElement>(null)
  const spansRef = useRef<(HTMLSpanElement | null)[]>([])
  const offsetsRef = useRef<number[]>([])
  const lineHRef = useRef(0)
  const activeIdxRef = useRef(-1)
  const pausedByVoiceRef = useRef(false)
  const voiceModeRef = useRef<VoiceTrackingMode>('none')
  const lastPctAtRef = useRef(0)

  const content = currentScript?.content ?? ''

  const words = useMemo(() => splitWords(content), [content])

  const effectiveWpm =
    settings.mode === 'timed'
      ? Math.max(1, Math.round(words.length / Math.max(0.1, settings.targetMinutes)))
      : settings.wpm

  const segments = useMemo(() => {
    const parts = content.split(/(\s+)/)
    const segs: { text: string; wordIndex: number | null }[] = []
    let wi = 0
    for (const part of parts) {
      if (part === '') continue
      if (/\s/.test(part[0]!)) segs.push({ text: part, wordIndex: null })
      else segs.push({ text: part, wordIndex: wi++ })
    }
    return segs
  }, [content])

  const updateActiveWord = useCallback((idx: number) => {
    if (activeIdxRef.current === idx) return
    const prev = activeIdxRef.current
    if (prev >= 0 && spansRef.current[prev]) {
      spansRef.current[prev]!.classList.remove(ACTIVE_WORD_CLASS)
    }
    if (idx >= 0 && spansRef.current[idx]) {
      spansRef.current[idx]!.classList.add(ACTIVE_WORD_CLASS)
    }
    activeIdxRef.current = idx
  }, [])

  const applyFrame = useCallback(
    (fraction: number) => {
      const viewport = viewportRef.current
      const inner = innerRef.current
      if (!viewport || !inner) return
      const offsets = offsetsRef.current
      const n = offsets.length
      if (n === 0) return
      const pos = Math.max(0, Math.min(n - 1, fraction * (n - 1)))
      const idx = Math.floor(pos)
      const t = pos - idx
      const y =
        idx < n - 1 ? offsets[idx]! + (offsets[idx + 1]! - offsets[idx]!) * t : offsets[n - 1]!
      const target = viewport.clientHeight / 2 - (y + lineHRef.current / 2)
      const scale = settings.mirror ? -1 : 1
      inner.style.transform = `translate3d(0, ${target}px, 0) scaleX(${scale})`
      updateActiveWord(settings.highlightWords ? Math.round(pos) : -1)
      const now = performance.now()
      if (now - lastPctAtRef.current > 250 || fraction === 0 || fraction === 1) {
        lastPctAtRef.current = now
        setProgressPct(Math.round(fraction * 100))
      }
    },
    [settings.mirror, settings.highlightWords, updateActiveWord],
  )

  const engine = usePrompterEngine({
    mode: settings.mode,
    wordCount: words.length,
    wpm: effectiveWpm,
    onFrame: applyFrame,
  })
  const rehearsal = useRehearsalSave(currentScript, settings, engine)
  const rehearsalAudio = useRehearsalAudio(currentScript, settings, () => engine.fraction.current)

  const statusRef = useRef({ state: engine.state, fraction: 0 })
  statusRef.current = { state: engine.state, fraction: engine.fraction.current }

  useEffect(() => {
    const setPrompterState = useAppStore.getState().setPrompterState
    const id = window.setInterval(() => setPrompterState(statusRef.current), 300)
    setPrompterState(statusRef.current)
    return () => {
      window.clearInterval(id)
      useAppStore.getState().setPrompterState(null)
    }
  }, [])

  const handleSpeechActivity = useCallback(
    (active: boolean) => {
      const state = useAppStore.getState()
      if (state.settings.mode !== 'voice') return
      if (active) {
        if (voiceModeRef.current === 'audio-level') {
          pausedByVoiceRef.current = false
          engine.start('fixed')
          return
        }
        if (pausedByVoiceRef.current) {
          pausedByVoiceRef.current = false
          engine.start()
        }
      } else if (engine.getState() === 'running') {
        pausedByVoiceRef.current = true
        engine.pause()
      }
    },
    [engine],
  )

  const captionRef = useRef<CaptionUtterance[]>([])
  const recStartRef = useRef(0)

  const pushCaption = useCallback((text: string) => {
    if (!recStartRef.current) return
    captionRef.current.push({ text, at: (performance.now() - recStartRef.current) / 1000 })
  }, [])

  const voice = useVoiceTrack({
    words,
    enabled:
      settings.mode === 'voice' && !rehearsalAudio.active && !showResult && !cameraBlocksVoice && (engine.state === 'running' || engine.state === 'paused'),
    lang: settings.voiceLang,
    sensitivity: settings.voiceSensitivity,
    onWordMatch: (i) => engine.seekToWord(i),
    onSpeechActivity: handleSpeechActivity,
    onUtterance: (text) => pushCaption(text),
  })

  const recorder = useRecorder()
  const pauseText = () => { pausedByVoiceRef.current = false; engine.pause(); voice.stop() }
  const resetText = () => { pauseText(); engine.stop(); voice.reset() }
  const nudgeText = (delta: number) => { pauseText(); engine.nudge(delta) }
  useEffect(() => {
    const onSeek = (event: Event) => {
      const fraction = (event as CustomEvent<number>).detail
      if (typeof fraction === 'number' && Number.isFinite(fraction)) { pauseText(); engine.seekToFraction(fraction) }
    }
    window.addEventListener('pf-seek', onSeek)
    return () => window.removeEventListener('pf-seek', onSeek)
  })
  const textScrub = useTextScrub({
    fraction: () => engine.fraction.current,
    offsets: () => offsetsRef.current,
    pause: pauseText,
    seek: engine.seekToFraction,
  })
  const closeResult = () => {
    // A failed camera must not be enabled again just because its dialog closed.
    // Keep rehearsal available; the user can explicitly turn the camera back on.
    if (recorder.error) updateSettings({ cameraOn: false })
    setShowResult(false)
  }
  const transcription = useTranscription()
  const pauseEngine = engine.pause
  const stopVoice = voice.stop
  const stopTranscription = transcription.stop
  voiceModeRef.current = voice.mode

  const { setFilter: setRecorderFilter } = recorder
  const beautyCss = recorder.filterUnavailable ? null : beautyFilterCss(settings.beauty, settings.beautyIntensity)
  useEffect(() => {
    setRecorderFilter(beautyCss)
  }, [setRecorderFilter, beautyCss])

  useEffect(() => {
    if (settings.mode === 'voice' && (cameraBlocksVoice || rehearsalAudio.active || !voice.supported || voice.error) && engine.state === 'running') {
      pausedByVoiceRef.current = false
      pauseEngine()
      stopVoice()
    }
  }, [engine.state, settings.mode, voice.error, voice.supported, cameraBlocksVoice, rehearsalAudio.active, pauseEngine, stopVoice])

  const handleShareRecording = async (saveOnly = false) => {
    if (!recorder.videoBlob || shareBusy) return
    setShareBusy(true)
    setShareMsg(null)
    try {
      const ext = recorder.videoBlob.type.includes('mp4') ? 'mp4' : 'webm'
      const outcome = await (saveOnly ? saveVideo : shareVideo)({
        blob: recorder.videoBlob,
        fileName: `alvoprompter-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.${ext}`,
        title: currentScript?.title || 'Vídeo do AlvoPrompter',
        text: currentScript?.title,
      })
      setShareMsg(outcome === 'shared'
        ? saveOnly ? 'No menu do iPhone, escolha Salvar Vídeo ou Salvar em Arquivos para concluir.' : 'Compartilhamento aberto — escolha Instagram, YouTube, TikTok ou outro app.'
        : 'O vídeo foi baixado. Abra a rede social para publicar.')
      trackEvent('video_shared')
    } catch (err) {
      if (!isShareCancelled(err)) setShareMsg((err as Error).message)
    } finally {
      setShareBusy(false)
    }
  }

  const stopRecording = useCallback(() => {
    stopVoice()
    pausedByVoiceRef.current = false
    stopTranscription()
    recorder.stop()
    pauseEngine()
    const start = recStartRef.current
    if (start) {
      recordSeconds('record_end', (performance.now() - start) / 1000)
      recStartRef.current = 0
    }
    setSrtText(buildSrt(captionRef.current) || null)
    setShowResult(true)
  }, [recorder, pauseEngine, stopVoice, stopTranscription])

  useEffect(() => {
    if (recorder.videoBlob) {
      stopVoice()
      pausedByVoiceRef.current = false
      stopTranscription()
      pauseEngine()
      setShowResult(true)
    }
  }, [recorder.videoBlob, pauseEngine, stopVoice, stopTranscription])

  useEffect(() => {
    if (recorder.status !== 'error') return
    stopVoice()
    stopTranscription()
    pauseEngine()
    setShowResult(true)
  }, [recorder.status, pauseEngine, stopVoice, stopTranscription])

  const startTake = async () => {
    if (rehearsalAudio.active || rehearsalAudio.unsaved) return
    setPendingLeave(null)
    // Reset done/paused progress before starting the encoder, so the automatic
    // end-of-script effect cannot stop a brand new take on its first render.
    const resumeFraction = engine.state === 'paused' ? engine.fraction.current : 0
    engine.stop()
    if (resumeFraction > 0 && resumeFraction < 1) engine.seekToFraction(resumeFraction)
    voice.stop()
    voice.reset(Math.round(resumeFraction * Math.max(0, words.length - 1)))
    transcription.stop()
    if (!await recorder.start()) { setShowResult(true); return }
    recStartRef.current = performance.now()
    captionRef.current = []
    setSrtText(null)
    setTranslatedSrt(null)
    setShareMsg(null)
    setShowResult(false)
    trackEvent('record_start')
    if (settings.mode === 'voice' && (cameraBlocksVoice || !voice.supported)) return
    engine.start()
    if (settings.mode === 'voice') voice.start()
  }

  const handleTranslate = useCallback(async () => {
    if (!srtText || translating) return
    setTransError(null)
    setTranslatedSrt(null)
    setTranslating(true)
    const controller = new AbortController()
    transAbortRef.current = controller
    try {
      const result = await translateSrt(srtText, SRT_LANGUAGES[transLangIdx]!, {
        signal: controller.signal,
        onToken: (t) => setTranslatedSrt(t),
      })
      setTranslatedSrt(result)
    } catch (err) {
      if ((err as Error).name !== 'AbortError') setTransError((err as Error).message)
    } finally {
      setTranslating(false)
      transAbortRef.current = null
    }
  }, [srtText, translating, transLangIdx])

  useEffect(() => () => transAbortRef.current?.abort(), [])

  const measure = useCallback(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    lineHRef.current = settings.fontSize * settings.lineHeight
    const half = viewport.clientHeight / 2
    if (spacerTopRef.current) spacerTopRef.current.style.height = `${half}px`
    if (spacerBottomRef.current) spacerBottomRef.current.style.height = `${half}px`
    const offsets: number[] = []
    for (const s of spansRef.current) {
      if (s) offsets.push(s.offsetTop)
    }
    offsetsRef.current = offsets
  }, [settings.fontSize, settings.lineHeight])

  useLayoutEffect(() => {
    activeIdxRef.current = -1
    measure()
    applyFrame(engine.fraction.current)
    const viewport = viewportRef.current
    if (!viewport) return
    const ro = new ResizeObserver(() => {
      measure()
      applyFrame(engine.fraction.current)
    })
    ro.observe(viewport)
    return () => ro.disconnect()
  }, [words, settings.fontSize, settings.lineHeight, settings.letterSpacing, measure, applyFrame, engine.fraction])

  useEffect(() => {
    if (showResult) { stopVoice(); stopTranscription() }
    if (settings.cameraOn && !showResult && !rehearsalAudio.active && !rehearsalAudio.unsaved) void recorder.enable()
    else void recorder.disable()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.cameraOn, showResult, rehearsalAudio.active, rehearsalAudio.unsaved])

  const visibilityActionsRef = useRef({
    isRecording: recorder.isRecording,
    cameraOn: settings.cameraOn && !showResult && !rehearsalAudio.active && !rehearsalAudio.unsaved,
    stopRecording,
    stopVoice: voice.stop,
    disableRecorder: recorder.disable,
    enableRecorder: recorder.enable,
    pauseEngine: engine.pause,
  })
  visibilityActionsRef.current = {
    isRecording: recorder.isRecording,
    cameraOn: settings.cameraOn && !showResult && !rehearsalAudio.active && !rehearsalAudio.unsaved,
    stopRecording,
    stopVoice: voice.stop,
    disableRecorder: recorder.disable,
    enableRecorder: recorder.enable,
    pauseEngine: engine.pause,
  }

  useEffect(() => {
    const onVisibilityChange = () => {
      const actions = visibilityActionsRef.current
      if (document.hidden) {
        if (actions.isRecording) actions.stopRecording()
        actions.stopVoice()
        actions.disableRecorder()
        actions.pauseEngine()
        return
      }
      if (actions.cameraOn) void actions.enableRecorder()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => document.removeEventListener('visibilitychange', onVisibilityChange)
  }, [])

  useEffect(() => {
    if (engine.state === 'done' && rehearsalAudio.status === 'recording') void rehearsalAudio.finish().catch(() => undefined)
    if (engine.state === 'done' && !settings.openMic && recorder.isRecording) {
      stopRecording()
    } else if (engine.state === 'done' && !recorder.isRecording && !recorder.isFinishing) {
      setShowResult(true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine.state, settings.openMic, recorder.isRecording, rehearsalAudio.status])

  const recordingSaveStatus = useAppStore(s => s.recordingSaveStatus)
  const recordingSaveError = useAppStore(s => s.recordingSaveError)
  const storedTakeRef = useRef<Blob | null>(null)
  useEffect(() => {
    if (!recorder.videoBlob?.size || recorder.isFinishing || storedTakeRef.current === recorder.videoBlob) return
    const project = recorder.capturedMovie ? capturedProject(recorder.capturedMovie) : undefined
    const state = useAppStore.getState()
    if (project && project.scope !== mediaScope(state.mediaOwner, state.cloudWorkspace?.id ?? null)) return
    storedTakeRef.current = recorder.videoBlob
    if (project) { project.srt = buildSrt(captionRef.current); project.utterances = captionRef.current.slice(); project.resumeFraction = engine.fraction.current }
    state.setRecording({ project, blob: recorder.videoBlob, url: '', srt: buildSrt(captionRef.current), utterances: captionRef.current.slice(), resumeFraction: engine.fraction.current })
  }, [recorder.videoBlob, recorder.capturedMovie, recorder.isFinishing, engine.fraction])

  const saveAndLeave = async (view: View = 'library') => {
    engine.pause()
    try { await rehearsalAudio.finish(); await rehearsal.save() } catch { return }
    if (recorder.isRecording) { setPendingLeave(view); stopRecording(); return }
    if (recorder.isFinishing || (recorder.videoBlob && recordingSaveStatus !== 'saved')) { setPendingLeave(view); setShowResult(true); return }
    if (view === 'library') useAppStore.getState().setLibrarySection(recorder.videoBlob || recorder.error ? 'videos' : 'rehearsals')
    setView(view)
  }
  useEffect(() => {
    if (pendingLeave && !recorder.isFinishing && recorder.videoBlob && recordingSaveStatus === 'saved' && useAppStore.getState().recording?.blob === recorder.videoBlob) { if (pendingLeave === 'library') useAppStore.getState().setLibrarySection('videos'); setView(pendingLeave) }
  }, [pendingLeave, recorder.isFinishing, recorder.videoBlob, recordingSaveStatus, setView])

  const { supported: transSupported, start: transStart, stop: transStop } = transcription

  useEffect(() => {
    if (settings.mode === 'voice') return
    if (showResult || !recorder.isRecording) {
      transStop()
      return
    }
    if (!transSupported || iosCamera) return
    transStart(settings.voiceLang, (text) => pushCaption(text))
    return () => transStop()
  }, [recorder.isRecording, settings.mode, transSupported, settings.voiceLang, pushCaption, transStart, transStop, iosCamera, showResult])

  const handlePrimary = useCallback(() => {
    if (engine.state === 'running') {
      pausedByVoiceRef.current = false
      engine.pause()
      voice.stop()
      return
    }
    if (engine.state === 'done') {
      engine.stop()
      return
    }
    // A silence pause keeps the same recognition segment alive. Re-anchoring
    // its cumulative transcript here would replay words already consumed.
    if (!pausedByVoiceRef.current || !voice.listening) voice.reset(Math.round(engine.fraction.current * Math.max(0, words.length - 1)))
    if (settings.mode === 'voice' && (rehearsalAudio.active || cameraBlocksVoice || !voice.supported)) return
    pausedByVoiceRef.current = false
    engine.start()
    if (settings.mode === 'voice') voice.start()
  }, [engine, voice, settings.mode, cameraBlocksVoice, rehearsalAudio.active, words.length])

  const refs = useRef({ handlePrimary, showSettings, settings, updateSettings, setView: saveAndLeave })
  refs.current = { handlePrimary, showSettings, settings, updateSettings, setView: saveAndLeave }

  const engineRef = useRef({ stop: resetText, nudge: nudgeText })
  engineRef.current = { stop: resetText, nudge: nudgeText }

  const gamepadConnected = useGamepad((action) => {
    if (action === 'primary') refs.current.handlePrimary()
    else if (action === 'stop') engineRef.current.stop()
    else if (action === 'nudge-up') engineRef.current.nudge(-0.02)
    else if (action === 'nudge-down') engineRef.current.nudge(0.02)
  })

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      ) {
        return
      }
      const { handlePrimary: primary, showSettings: open, settings: s, updateSettings: up, setView: nav } =
        refs.current
      switch (e.key) {
        case ' ':
          e.preventDefault()
          primary()
          break
        case 'Escape':
          if (open) setShowSettings(false)
          else void nav('library')
          break
        case 'ArrowUp':
          engineRef.current.nudge(-0.02)
          break
        case 'ArrowDown':
          engineRef.current.nudge(0.02)
          break
        case 'm':
        case 'M':
          up({ mirror: !s.mirror })
          break
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [engine])

  const toggleFullscreen = useCallback(async () => {
    // iPhone's native fullscreen adds system controls over our toolbar and can
    // report zero safe-area insets. Keep the app viewport on Apple mobile.
    if (isAppleMobile() || !document.documentElement.requestFullscreen) {
      setImmersive((value) => !value)
      return
    }
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else await document.documentElement.requestFullscreen()
    } catch { setImmersive((value) => !value) }
  }, [])

  if (!currentScript || words.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4">
        <p className="text-lg text-white">Este roteiro está vazio.</p>
        <button
          onClick={() => setView('editor')}
          className="rounded-lg px-4 py-2 text-sm font-semibold text-black"
          style={{ background: 'var(--accent)' }}
        >
          Ir para o editor
        </button>
      </div>
    )
  }

  const statusLabel = (() => {
    if (engine.state === 'idle') return 'Pronto'
    if (engine.state === 'done') return 'Concluído'
    if (engine.state === 'paused') {
      return pausedByVoiceRef.current ? 'Pausado · aguardando sua voz' : 'Pausado'
    }
    if (settings.mode === 'voice') {
      if (voice.mode === 'audio-level') {
        return voice.listening ? 'Microfone ativo · siga falando' : 'Preparando microfone...'
      }
      return voice.listening ? 'Ouvindo sua voz...' : 'Rolando (voz)'
    }
    if (settings.mode === 'timed') return 'Rolando (tempo-alvo)'
    return 'Rolando'
  })()

  const isFullscreenCam = settings.cameraPosition === 'fullscreen'
  const isSideCam = settings.cameraPosition === 'side'
  const showScrim = Boolean(settings.bgImage) || Boolean(settings.bgVideo) || isFullscreenCam
  const cameraBlock = settings.cameraOn && !isFullscreenCam && !isSideCam && (
    <div
      className="relative w-full overflow-hidden"
      style={{ height: '38%' }}
    >
      {recorder.isNative ? <div ref={recorder.attachPreview} aria-label="Prévia da câmera" className="h-full w-full" /> : <video
        ref={recorder.attachPreview}
        autoPlay playsInline muted
        className="h-full w-full object-cover"
        style={{ transform: 'scaleX(-1)' }}
      />}
      {recorder.status === 'requesting' && (
        <div className="absolute inset-0 flex items-center justify-center text-sm" style={{ background: 'rgba(0,0,0,0.6)', color: '#fff' }}>
          Solicitando câmera...
        </div>
      )}
      {settings.eyeContactDot && (
        <div
          className="absolute left-1/2 top-1/2 z-20 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white/90"
          style={{ background: 'rgba(34,211,238,0.85)', boxShadow: '0 0 10px rgba(0,0,0,0.7)' }}
          title="Ponto de contato visual"
          aria-label="Ponto de contato visual próximo à câmera"
        />
      )}
      <AspectGuide ratio={settings.aspectGuide} dimOutside />
    </div>
  )

  const cameraFullscreen = settings.cameraOn && isFullscreenCam && (
    <div className="absolute inset-0 z-0">
      {recorder.isNative ? <div ref={recorder.attachPreview} aria-label="Prévia da câmera" className="h-full w-full" /> : <video
        ref={recorder.attachPreview}
        autoPlay playsInline muted
        className="h-full w-full object-cover"
        style={{ transform: 'scaleX(-1)' }}
      />}
      {recorder.status === 'requesting' && (
        <div className="absolute inset-0 flex items-center justify-center text-sm" style={{ background: 'rgba(0,0,0,0.6)', color: '#fff' }}>
          Solicitando câmera...
        </div>
      )}
      {settings.eyeContactDot && (
        <div
          className="absolute left-1/2 top-1/2 z-20 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white/90"
          style={{ background: 'rgba(34,211,238,0.85)', boxShadow: '0 0 10px rgba(0,0,0,0.7)' }}
          title="Ponto de contato visual"
          aria-label="Ponto de contato visual próximo à câmera"
        />
      )}
      <AspectGuide ratio={settings.aspectGuide} dimOutside />
    </div>
  )

  const cameraSide = settings.cameraOn && isSideCam && (
    <div className="relative h-full w-2/5 max-w-[40vw] shrink-0 overflow-hidden border-r" style={{ borderColor: 'rgba(255,255,255,.12)' }}>
      {recorder.isNative ? <div ref={recorder.attachPreview} aria-label="Prévia da câmera" className="h-full w-full" /> : <video
        ref={recorder.attachPreview}
        autoPlay playsInline muted
        className="h-full w-full object-cover"
        style={{ transform: 'scaleX(-1)' }}
      />}
      {recorder.status === 'requesting' && (
        <div className="absolute inset-0 flex items-center justify-center text-sm" style={{ background: 'rgba(0,0,0,0.6)', color: '#fff' }}>
          Solicitando câmera...
        </div>
      )}
      {settings.eyeContactDot && (
        <div
          className="absolute left-1/2 top-1/2 z-20 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white/90"
          style={{ background: 'rgba(34,211,238,0.85)', boxShadow: '0 0 10px rgba(0,0,0,0.7)' }}
          title="Ponto de contato visual"
          aria-label="Ponto de contato visual próximo à câmera"
        />
      )}
      <AspectGuide ratio={settings.aspectGuide} dimOutside />
    </div>
  )

  const textViewport = (
    <div ref={viewportRef} {...textScrub} aria-label="Texto do teleprompter" aria-describedby="text-scrub-help" className="prompter-text-viewport relative z-10 min-h-0 flex-1 overflow-hidden" style={{ touchAction: 'none', userSelect: 'none', background: recorder.isNative && !isFullscreenCam ? settings.bgColor : undefined }}>
      <div
        className="pointer-events-none absolute left-0 right-0 top-1/2 z-10 h-px"
        style={{ background: 'rgba(255,255,255,0.25)' }}
      />
      <div
        ref={innerRef}
        className="absolute left-0 top-0 w-full will-change-transform"
        style={{ transform: 'translate3d(0, 50vh, 0)' }}
      >
        <div ref={spacerTopRef} />
        <div
          dir={settings.rtl ? 'rtl' : 'ltr'}
          style={{
            padding: '0 max(2rem, 8vw)',
            fontSize: settings.fontSize,
            lineHeight: settings.lineHeight,
            letterSpacing: settings.letterSpacing,
            fontFamily: settings.fontFamily,
            color: settings.fontColor,
            whiteSpace: 'pre-wrap',
            direction: settings.rtl ? 'rtl' : 'ltr',
            textShadow: showScrim ? '0 2px 6px rgba(0,0,0,.85), 0 0 18px rgba(0,0,0,.5)' : undefined,
          }}
        >
          {segments.map((seg, i) =>
            seg.wordIndex == null ? (
              seg.text
            ) : (
              <span
                key={i}
                ref={(el) => {
                  spansRef.current[seg.wordIndex!] = el
                }}
                className={WORD_CLASS}
              >
                {seg.text}
              </span>
            ),
          )}
        </div>
        <div ref={spacerBottomRef} />
      </div>
      {!settings.cameraOn && <AspectGuide ratio={settings.aspectGuide} dimOutside={false} />}
    </div>
  )

  return (
    <div data-theme="dark" className="prompter-screen relative flex h-[100dvh] min-h-0 flex-col overflow-hidden" style={{ color: 'var(--text)', background: recorder.isNative ? 'transparent' : settings.bgColor, paddingLeft: 'env(safe-area-inset-left)', paddingRight: 'env(safe-area-inset-right)' }}>
      {settings.bgVideo && !isFullscreenCam ? (
        <>
          <video
            src={settings.bgVideo}
            autoPlay
            muted
            loop
            playsInline
            className="absolute inset-0 z-0 h-full w-full object-cover"
            aria-hidden="true"
          />
          <div className="absolute inset-0 z-[1]" style={{ background: 'rgba(0,0,0,0.3)' }} aria-hidden="true" />
        </>
      ) : settings.bgImage && !isFullscreenCam ? (
        <>
          <div className="absolute inset-0 z-0 bg-cover bg-center" style={{ backgroundImage: `url(${settings.bgImage})` }} aria-hidden="true" />
          <div className="absolute inset-0 z-[1]" style={{ background: 'rgba(0,0,0,0.38)' }} aria-hidden="true" />
        </>
      ) : null}
      {cameraFullscreen}
      <div
        className="relative z-10 grid shrink-0 min-h-14 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 border-b px-3 pb-2 pt-2 sm:px-4"
        style={{ borderColor: 'var(--border)', background: showScrim ? 'rgba(0,0,0,0.45)' : 'rgba(10,12,18,0.94)', backdropFilter: showScrim ? 'blur(6px)' : undefined, paddingTop: `calc(.5rem + max(env(safe-area-inset-top, 0px), ${nativeTop}px))` }}
      >
        <button onClick={() => { if (recorder.isRecording) stopRecording(); else void saveAndLeave('editor') }} className="grid h-11 w-11 place-items-center rounded-2xl border text-lg font-bold" style={{ borderColor: 'rgba(255,255,255,.28)', color: '#fff', background: 'rgba(255,255,255,.08)' }} aria-label={recorder.isRecording ? 'Parar e revisar gravação' : 'Salvar e voltar ao roteiro'}>←</button>
        <div className="min-w-0 text-center">
          {!immersive && <p className="truncate text-sm font-semibold text-white on-dark">{currentScript.title || 'Sem título'}</p>}
          <span
            className={`mt-0.5 inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] font-semibold ${recorder.isRecording ? 'animate-pulse' : ''}`}
            style={{
              background:
                recorder.isRecording ? 'rgba(229,72,77,.22)' : engine.state === 'running' ? 'rgba(52,211,153,0.15)' : 'var(--panel)',
              color: recorder.isRecording ? 'var(--danger)' : engine.state === 'running' ? 'var(--ok)' : 'var(--muted)',
              border: '1px solid rgba(255,255,255,.24)',
            }}
          >
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: 'currentColor' }} />
            {recorder.isRecording ? (engine.state === 'running' ? 'GRAVANDO VÍDEO' : 'GRAVANDO · TEXTO PAUSADO') : rehearsalAudio.status === 'recording' ? 'GRAVANDO ÁUDIO' : statusLabel}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={toggleFullscreen}
            className="grid h-11 w-11 place-items-center rounded-2xl border text-lg font-bold"
            style={{ borderColor: 'rgba(255,255,255,.28)', color: '#fff', background: 'rgba(255,255,255,.08)' }}
            aria-label={immersive ? "Sair da tela cheia" : "Alternar tela cheia"} aria-pressed={immersive}
          >
            {immersive ? '✕' : '⛶'}
          </button>
          <button
            onClick={() => setShowSettings(true)}
            className="flex min-h-11 items-center justify-center gap-2 rounded-2xl border px-3 text-sm font-bold"
            style={{ borderColor: 'rgba(196,181,253,.7)', color: '#fff', background: 'rgba(124,58,237,.48)' }}
            aria-label="Abrir ajustes de gravação" aria-haspopup="dialog" aria-expanded={showSettings} aria-controls="recording-settings"
          >
            <span aria-hidden="true" className="text-lg">⚙</span> Ajustes
          </button>
        </div>
      </div>

      {settings.cameraOn && recorder.filterUnavailable && settings.beauty !== 'none' && (
        <div className="relative z-10 shrink-0 border-b bg-slate-900 px-4 py-2 text-xs text-slate-200" style={{ borderColor: 'var(--border)' }} role="status">
          Filtro indisponível neste aparelho. O vídeo será gravado sem filtro.
          <button className="ml-2 min-h-8 underline" onClick={() => updateSettings({ beauty: 'none' })}>Entendi</button>
        </div>
      )}

      {settings.mode === 'voice' && (cameraBlocksVoice || rehearsalAudio.active || !voice.supported || voice.error) ? (
        <div className="relative z-10 border-b px-3 py-2 text-center text-xs" style={{ borderColor: 'var(--border)', background: 'rgba(251,191,36,.12)', color: 'var(--warn)' }} role="status">
          <p>{cameraBlocksVoice ? 'Para acompanhar a voz com a câmera, use a versão atualizada do app para iPhone.' : rehearsalAudio.active ? 'O acompanhamento por voz não está disponível durante este ensaio com áudio.' : voice.error ?? 'O acompanhamento por voz não está disponível neste aparelho.'} O texto permanece pausado.{recorder.isRecording ? ' O vídeo continua gravando.' : ''}</p>
          <div className="mt-2 flex flex-wrap justify-center gap-2">{voice.error && !cameraBlocksVoice && !rehearsalAudio.active && voice.supported && <button className="min-h-11 rounded-lg border px-3 font-semibold" onClick={handlePrimary}>Tentar acompanhar novamente</button>}<button className="min-h-11 rounded-lg border px-3 font-semibold" onClick={() => { voice.stop(); pausedByVoiceRef.current = false; updateSettings({ mode: 'fixed' }); engine.start('fixed') }}>Usar velocidade automática</button></div>
        </div>
      ) : null}
      {settings.mode === 'voice' && voice.starting && <p role="status" className="relative z-10 px-3 py-2 text-center text-xs">Preparando o acompanhamento por voz…</p>}

      {settings.mode === 'voice' && !cameraBlocksVoice && voice.supported && !voice.error && voice.mode === 'audio-level' ? (
        <div className="relative z-10 border-b px-3 py-2 text-center text-xs" style={{ borderColor: 'rgba(34,211,238,.3)', background: 'rgba(34,211,238,.1)', color: '#a5f3fc' }} role="status">
          Acompanhamento pelo som: o texto avança ao detectar fala e pausa no silêncio. Este modo não identifica as palavras lidas.
        </div>
      ) : null}

      {settings.cameraPosition === 'side' ? (
        <div className="relative z-10 flex min-h-0 flex-1">
          {cameraSide}
          {textViewport}
        </div>
      ) : (
        <>
          {settings.cameraPosition === 'top' && cameraBlock}
          {textViewport}
        </>
      )}

      {settings.cameraPosition === 'bottom' && cameraBlock}

      <div
        className="relative z-10 shrink-0 border-t px-3 pb-3 pt-2 sm:px-4"
        style={{ borderColor: 'var(--border)', background: showScrim ? 'rgba(0,0,0,0.45)' : 'rgba(10,12,18,0.94)', backdropFilter: showScrim ? 'blur(6px)' : undefined, paddingBottom: 'max(.75rem, env(safe-area-inset-bottom))' }}
      >
        <div className={`${immersive ? 'hidden' : 'flex'} mx-auto mb-2 max-w-4xl items-center gap-2`}>
          <div className="h-1.5 flex-1 overflow-hidden rounded-full" style={{ background: 'var(--border)' }}>
            <div className="h-full rounded-full transition-[width] duration-200" style={{ width: `${progressPct}%`, background: 'var(--accent)' }} />
          </div>
          <span className="w-9 text-right text-[11px] tabular-nums" style={{ color: 'var(--muted)' }}>{progressPct}%</span>
        </div>
        <div className="mx-auto flex max-w-4xl items-center justify-center gap-2 sm:gap-3">
          <button
            onClick={resetText}
            className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl border text-lg"
            style={{ borderColor: 'var(--border)', color: 'var(--muted)' }}
            aria-label="Reiniciar roteiro"
          >
            ⟲
          </button>
          <button
            onClick={handlePrimary}
            aria-label={engine.state === 'running' ? 'Pausar texto' : 'Retomar texto'}
            className="flex min-h-14 min-w-24 flex-col items-center justify-center gap-1 rounded-2xl px-3 py-2 font-semibold"
            style={{
              background: engine.state === 'running' ? 'var(--warn)' : 'var(--brand-gradient)',
              color: engine.state === 'running' ? '#151927' : '#fff',
              boxShadow: engine.state === 'running' ? 'none' : '0 8px 20px rgba(128,82,255,.45)',
            }}
          >
            <span aria-hidden="true">{engine.state === 'running' ? '❚❚' : '▶'}</span><span className="text-xs">{engine.state === 'running' ? 'Pausar texto' : 'Retomar texto'}</span>
          </button>
          {gamepadConnected && (
            <span className="hidden rounded-full border px-2 py-1 text-[11px] sm:inline" style={{ borderColor: 'var(--accent)', color: 'var(--accent)' }}>
              🎮 pedal ativo
            </span>
          )}
          {!settings.cameraOn && <button disabled={rehearsalAudio.active || rehearsalAudio.unsaved} onClick={() => updateSettings({ cameraOn: true })} className="min-h-12 rounded-2xl border px-3 text-sm font-semibold" style={{ borderColor: 'var(--border)' }}>Ligar câmera</button>}
          {settings.cameraOn && (
            <button
              onClick={() => { if (recorder.isRecording) stopRecording(); else void startTake() }}
              disabled={rehearsalAudio.active || rehearsalAudio.unsaved || (recorder.status !== 'ready' && !recorder.isRecording)}
              className="flex min-h-14 items-center gap-2 rounded-2xl border px-3 py-2 text-xs font-semibold"
              style={{
                borderColor: recorder.isRecording ? 'var(--danger)' : 'var(--border)',
                color: recorder.isRecording ? 'var(--danger)' : 'var(--text)',
              }}
            >
              {recorder.isRecording ? (
                <>
                  <span className="h-2 w-2 animate-pulse rounded-full" style={{ background: 'var(--danger)' }} />
                  <span>Parar gravação<span className="block tabular-nums">{formatElapsed(recorder.elapsed)}</span></span>
                </>
              ) : (
                <>
                  <span className="h-2 w-2 rounded-full" style={{ background: 'var(--danger)' }} />
                  <span>Gravar vídeo</span>
                </>
              )}
            </button>
          )}
        </div>
        {!showResult && <p id="text-scrub-help" className="mx-auto mt-2 max-w-4xl text-center text-xs" style={{ color: 'var(--muted)' }}>Arraste o texto para reler.{recorder.isRecording ? ' A câmera continua gravando.' : ' Toque em Retomar texto para seguir.'}</p>}
        {!showResult && <details className="mx-auto mt-2 max-w-4xl text-center"><summary className="min-h-11 cursor-pointer py-3 text-xs font-semibold">Salvar e opções do ensaio</summary><div className="flex flex-wrap justify-center gap-2">
          <button disabled={recorder.isRecording || recorder.isFinishing || rehearsalAudio.status === 'requesting' || rehearsalAudio.status === 'saving'} className="min-h-11 rounded-xl border px-3 text-xs font-semibold" onClick={() => { void (async () => {
            if (rehearsalAudio.status === 'recording' || rehearsalAudio.unsaved) { engine.pause(); await rehearsalAudio.finish(); await rehearsal.save(); return }
            engine.pause(); voice.stop(); transcription.stop(); updateSettings({ cameraOn: false, mode: 'fixed' }); await recorder.disable()
            if (await rehearsalAudio.start()) { setShowResult(false); engine.start('fixed') }
          })().catch(() => undefined) }}>{rehearsalAudio.status === 'recording' ? `Parar e salvar áudio · ${formatElapsed(rehearsalAudio.elapsed)}` : rehearsalAudio.status === 'saving' ? 'Salvando áudio…' : rehearsalAudio.unsaved ? 'Tentar salvar áudio' : rehearsalAudio.status === 'requesting' ? 'Abrindo microfone…' : 'Gravar áudio do ensaio'}</button>
          <button disabled={recorder.isFinishing || rehearsalAudio.status === 'saving' || rehearsalAudio.status === 'requesting'} className="min-h-11 rounded-xl border px-3 text-xs font-semibold" onClick={() => { engine.pause(); void (async () => { await rehearsalAudio.finish(); await rehearsal.save() })().catch(() => undefined) }}>Salvar ensaio</button>
          <button disabled={recorder.isFinishing} className="min-h-11 rounded-xl border px-3 text-xs font-semibold" onClick={() => void saveAndLeave()}>{recorder.isRecording ? 'Salvar tomada e sair' : 'Salvar e continuar depois'}</button>
        </div></details>}
        {!showResult && rehearsal.resume && engine.state === 'idle' && <div className="mt-2 flex flex-wrap items-center justify-center gap-2 text-xs"><span>Ensaio guardado · {Math.round(rehearsal.resume.fraction * 100)}%</span><button className="min-h-11 rounded-xl border px-3 font-semibold" onClick={() => { rehearsal.restore(); setProgressPct(Math.round(engine.fraction.current * 100)) }}>{rehearsal.resume.fraction >= 1 ? 'Recuperar ajustes do ensaio' : 'Continuar do ponto salvo'}</button></div>}
        {rehearsalAudio.message && <p role="status" className="mt-2 text-center text-xs">{rehearsalAudio.message}</p>}
        {rehearsal.message && <p role="status" className="mt-2 text-center text-xs">{rehearsal.message}</p>}
        {!showResult && !recorder.isRecording && !recorder.isFinishing && (recorder.videoUrl || recorder.error) && <button className="mx-auto mt-3 block min-h-11 rounded-xl border px-4 text-sm" onClick={() => setShowResult(true)}>{recorder.error ? 'Resolver problema da gravação' : 'Ver último vídeo'}</button>}
        <p className="mt-2 hidden text-center text-[11px] sm:block" style={{ color: 'var(--muted)' }}>
          Espaço: iniciar/pausar · ↑↓: ajustar posição · M: espelhar · Esc: sair
          {gamepadConnected && ' · Pedal: ▶=botão 1 · ⟲=botão 2 · ↑↓=botões 3/4'}
        </p>
      </div>

      {showSettings && (
        <SettingsPanel voiceWithCameraUnavailable={cameraBlocksVoice} settings={settings} filterUnavailable={recorder.filterUnavailable} isRecording={recorder.isRecording || rehearsalAudio.active} wordCount={words.length} onClose={() => setShowSettings(false)} />
      )}

      {showResult && (
        <div ref={resultModalRef} className="prompter-result-overlay fixed inset-0 z-50 flex items-end justify-center bg-black/80 sm:items-center" role="dialog" aria-modal="true" aria-labelledby="recording-result-title">
          <div
            className="max-h-full w-full overflow-y-auto rounded-t-[2rem] border p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:max-w-2xl sm:rounded-2xl sm:pb-5"
            style={{ background: 'var(--panel)', borderColor: 'var(--border)' }}
          >
            <div className="mb-4 flex items-center justify-between gap-3">
              <h3 id="recording-result-title" className="font-semibold text-white on-dark">{recorder.isFinishing ? 'Salvando gravação…' : recorder.error ? 'Precisamos ajustar a gravação' : recorder.warning ? 'Gravação interrompida' : recorder.videoUrl ? 'Gravação concluída' : 'Leitura concluída'}</h3>
              {!recorder.isFinishing && <button onClick={closeResult} className="min-h-11 shrink-0 rounded-xl border px-3 text-sm" style={{ borderColor: 'var(--border)' }}>Fechar</button>}
            </div>
            {recorder.isFinishing ? <p role="status" className="py-6 text-sm">Aguarde enquanto o aparelho finaliza o vídeo.</p> : recorder.error ? <div role="alert" className="space-y-4">
              <p className="text-sm leading-relaxed">{recorder.error}</p>
              <div className="flex flex-wrap gap-2">
                <button className="min-h-11 rounded-xl px-4 font-semibold" style={{ background: 'var(--accent)', color: '#111' }} onClick={() => { setShowResult(false); engine.stop(); void recorder.retry() }}>Preparar nova gravação</button>
                <button className="min-h-11 rounded-xl border px-4" onClick={() => setView('editor')}>Voltar ao roteiro</button>
              </div>
            </div> : recorder.videoUrl ? <video src={recorder.videoUrl} onPlay={prepareRecordedPlayback} controls playsInline className="mb-4 max-h-[45dvh] w-full rounded-lg" /> : <div className="space-y-4">
              <p className="text-sm">Você terminou o ensaio de leitura. Guarde o roteiro, os ajustes e o ponto de leitura para usar depois. Para guardar imagem e som, use Gravar.</p>
              <div className="flex flex-wrap gap-2">
                <button className="min-h-11 rounded-xl border px-4 font-semibold" onClick={() => void saveAndLeave()}>Salvar ensaio e sair</button>
                <button className="min-h-11 rounded-xl border px-4" onClick={() => { engine.stop(); setShowResult(false); if (!settings.cameraOn) updateSettings({ cameraOn: true }) }}>Preparar gravação</button>
                <button className="min-h-11 rounded-xl border px-4" onClick={() => { engine.stop(); setShowResult(false) }}>Ensaiar novamente</button>
                <button className="min-h-11 rounded-xl border px-4" onClick={() => setView('editor')}>Editar roteiro</button>
              </div>
            </div>}
            {recorder.warning && <p role="alert" className="mb-4 rounded-xl border p-3 text-sm" style={{ borderColor: 'var(--warn)' }}>{recorder.warning}</p>}
            {recorder.videoUrl && !recorder.isFinishing && !recorder.error && <>

            {recorder.videoBlob?.size ? <div role="status" className="mb-4 rounded-xl border p-3 text-sm" style={{ borderColor: recordingSaveError ? 'var(--danger)' : 'var(--border)' }}>
              {recordingSaveError ?? (recordingSaveStatus === 'saved' ? 'Tomada salva neste aparelho. Você pode retomá-la na biblioteca.' : 'Salvando sua tomada…')}
              {recordingSaveError && <button className="mt-2 min-h-11 underline" onClick={() => { const take = useAppStore.getState().recording; if (take) useAppStore.getState().setRecording(take) }}>Tentar salvar tomada</button>}
            </div> : null}
            {srtText && (
              <div
                className="mb-4 rounded-lg border p-3"
                style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
              >
                <div className="mb-2 flex items-center justify-between">
                  <p className="text-xs font-medium" style={{ color: 'var(--muted)' }}>
                    Legenda automática gerada
                  </p>
                  <button
                    onClick={() => {
                      const blob = new Blob([srtText], { type: 'text/plain' })
                      const url = URL.createObjectURL(blob)
                      const a = document.createElement('a')
                      a.href = url
                      a.download = `alvoprompter-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.srt`
                      a.click()
                      URL.revokeObjectURL(url)
                    }}
                    className="rounded-lg px-3 py-1 text-xs font-semibold text-black"
                    style={{ background: 'var(--accent)' }}
                  >
                    Baixar legenda (.srt)
                  </button>
                </div>
                <pre className="max-h-32 overflow-y-auto whitespace-pre-wrap font-sans text-xs leading-relaxed text-white on-dark">
                  {srtText}
                </pre>
              </div>
            )}
            {srtText && (
              <div
                className="mb-4 rounded-lg border p-3"
                style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
              >
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-medium" style={{ color: 'var(--muted)' }}>
                    Traduzir legenda
                  </p>
                  <div className="flex items-center gap-2">
                    <select
                      value={transLangIdx}
                      onChange={(e) => {
                        setTransLangIdx(Number(e.target.value))
                        setTranslatedSrt(null)
                      }}
                      className="rounded-lg border bg-transparent px-2 py-1 text-xs text-white on-dark"
                      style={{ borderColor: 'var(--border)' }}
                    >
                      {SRT_LANGUAGES.map((l, i) => (
                        <option key={l.code} value={i} style={{ background: 'var(--panel)' }}>
                          {l.label}
                        </option>
                      ))}
                    </select>
                    {translating ? (
                      <button
                        onClick={() => transAbortRef.current?.abort()}
                        className="rounded-lg border px-3 py-1 text-xs"
                        style={{ borderColor: 'var(--border)', color: 'var(--muted)' }}
                      >
                        Cancelar
                      </button>
                    ) : (
                      <button
                        onClick={() => void handleTranslate()}
                        className="rounded-lg px-3 py-1 text-xs font-semibold text-black"
                        style={{ background: 'var(--accent-2)', color: '#0e0a1a' }}
                      >
                        ✨ Traduzir
                      </button>
                    )}
                  </div>
                </div>
                {transError && (
                  <p className="mb-2 rounded-md border px-2 py-1.5 text-xs" style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}>
                    {transError}
                  </p>
                )}
                {translatedSrt && (
                  <>
                    <pre className="max-h-32 overflow-y-auto whitespace-pre-wrap font-sans text-xs leading-relaxed text-white on-dark">
                      {translatedSrt}
                    </pre>
                    <div className="mt-2 flex justify-end">
                      <button
                        onClick={() => {
                          const blob = new Blob([translatedSrt], { type: 'text/plain' })
                          const url = URL.createObjectURL(blob)
                          const a = document.createElement('a')
                          a.href = url
                          a.download = `alvoprompter-${SRT_LANGUAGES[transLangIdx]!.code}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.srt`
                          a.click()
                          URL.revokeObjectURL(url)
                        }}
                        className="rounded-lg px-3 py-1 text-xs font-semibold text-black"
                        style={{ background: 'var(--accent)' }}
                      >
                        Baixar traduzido ({SRT_LANGUAGES[transLangIdx]!.code})
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
            {shareMsg && (
              <p className="mb-3 text-right text-xs" style={{ color: 'var(--muted)' }}>{shareMsg}</p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <button className="min-h-11 rounded-xl border px-4 text-sm font-semibold" onClick={() => void saveAndLeave()}>Salvar e continuar depois</button>
              <button
                onClick={() => { engine.stop(); setShowResult(false) }}
                className="rounded-lg border px-4 py-2 text-sm"
                style={{ borderColor: 'var(--border)', color: 'var(--muted)' }}
              >
                Gravar novamente
              </button>
              <button
                onClick={() => {
                  if (!recorder.videoBlob || !recorder.videoUrl) return
                  if (useAppStore.getState().recording?.blob !== recorder.videoBlob) useAppStore.getState().setRecording({
                    blob: recorder.videoBlob,
                    url: '',
                    srt: srtText,
                    utterances: captionRef.current.slice(),
                  })
                  setShowResult(false)
                  setView('video-editor')
                }}
                className="rounded-lg border px-4 py-2 text-sm font-medium"
                style={{ borderColor: 'var(--accent-2)', color: 'var(--accent-2)' }}
              >
                Editar / usar um trecho
              </button>
              <button
                onClick={() => void handleShareRecording()}
                disabled={!recorder.videoBlob || shareBusy}
                className="rounded-lg border px-4 py-2 text-sm font-medium disabled:opacity-50"
                style={{ borderColor: 'var(--accent)', color: 'var(--accent)' }}
              >
                {shareBusy ? 'Preparando…' : '↗ Compartilhar'}
              </button>
              <button
                onClick={() => void handleShareRecording(true)}
                disabled={!recorder.videoBlob || shareBusy}
                className="min-h-11 rounded-lg px-4 py-2 text-sm font-semibold text-black disabled:opacity-50"
                style={{ background: 'var(--accent)' }}
              >{shareBusy ? 'Abrindo salvamento…' : 'Salvar vídeo'}</button>
            </div>
            </>}
          </div>
        </div>
      )}
    </div>
  )
}
