import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import PrompterView from '../src/components/prompter/PrompterView'
import ScriptLibrary from '../src/components/library/ScriptLibrary'
import VideoEditor from '../src/components/editor/VideoEditor'
import { useAppStore } from '../src/store/useAppStore'
import { DEFAULT_SETTINGS } from '../src/lib/types'
import '../src/index.css'

const query = new URLSearchParams(location.search)
class SyntheticSpeech {
  static current: SyntheticSpeech | null = null
  continuous = true; interimResults = true; lang = 'pt-BR'
  onresult: ((event: { resultIndex: number; results: { isFinal: boolean; 0: { transcript: string } }[] }) => void) | null = null
  onerror: ((event: { error: string }) => void) | null = null
  onend: (() => void) | null = null
  onstart: (() => void) | null = null
  start() { SyntheticSpeech.current = this; this.onstart?.() }
  abort() { if (SyntheticSpeech.current === this) SyntheticSpeech.current = null }
  static say(text: string) { this.current?.onresult?.({ resultIndex: 0, results: [{ isFinal: false, 0: { transcript: text } }] }) }
}
if (query.has('synthetic-speech')) Object.defineProperty(window, 'SpeechRecognition', { value: SyntheticSpeech })
if (query.has('iphone')) {
  Object.defineProperty(navigator, 'userAgent', { value: 'iPhone QA' })
  const style = document.createElement('style')
  style.textContent = '.prompter-screen > div:first-child { padding-top: 55px !important; } .prompter-settings-overlay,.prompter-result-overlay { padding-top:55px !important; }'
  document.head.append(style)
}
const audioSession = { type: 'auto' }
Object.defineProperty(navigator, 'audioSession', { value: audioSession, configurable: true })
const streams: MediaStream[] = []
const audioContexts: AudioContext[] = []
const resumeSyntheticAudio = () => { audioContexts.filter(audio => audio.state !== 'closed').forEach(audio => { void audio.resume().catch(() => undefined) }) }
document.addEventListener('pointerdown', resumeSyntheticAudio)
document.addEventListener('click', resumeSyntheticAudio)
if (query.has('unsupported-filter')) Reflect.deleteProperty(CanvasRenderingContext2D.prototype, 'filter')
// Synthetic camera only: this harness never requests camera/microphone hardware.
navigator.mediaDevices.getUserMedia = async () => {
  if (query.has('denied')) throw new DOMException('Camera permission denied for regression test', 'NotAllowedError')
  const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 360
  const ctx = canvas.getContext('2d')!
  let x = 0
  const draw = () => { ctx.fillStyle = '#264b7e'; ctx.fillRect(0,0,640,360); ctx.fillStyle = '#e9c543'; ctx.fillRect((x += 5) % 600,80,40,120) }
  draw()
  const timer = setInterval(draw, 33)
  const stream = canvas.captureStream(30)
  const audio = new AudioContext(); audioContexts.push(audio); void audio.resume().catch(() => undefined)
  const source = audio.createOscillator(); const gain = audio.createGain(); gain.gain.value = .01
  const destination = audio.createMediaStreamDestination(); source.connect(gain).connect(destination); source.start()
  destination.stream.getAudioTracks().forEach(track => stream.addTrack(track))
  const track = stream.getVideoTracks()[0]
  const stop = track.stop.bind(track)
  track.stop = () => { stop(); clearInterval(timer); if (audio.state !== 'closed') void audio.close().catch(() => undefined) }
  streams.push(stream)
  return stream
}
if (query.has('empty')) {
  class EmptyEncoder {
    static isTypeSupported = () => true
    mimeType = 'video/mp4'
    state = 'inactive'
    onstop: (() => void) | null = null
    ondataavailable: ((e: {data:Blob}) => void) | null = null
    start() { this.state = 'recording' }
    stop() { this.state = 'inactive'; setTimeout(() => { this.ondataavailable?.({data:new Blob([])}); this.onstop?.() }, 600) }
  }
  Object.defineProperty(window, 'MediaRecorder', { value: EmptyEncoder })
}
useAppStore.setState({ view: query.has('library') ? 'library' : 'prompter', librarySection: 'videos', currentScript: { id: 991, key: 'capture-flow-test', title: 'Teste de gravação', content: 'Primeiro prepare seu roteiro. Depois olhe para a câmera e fale com calma. '.repeat(query.has('long') ? 30 : 1), createdAt: Date.now(), updatedAt: Date.now() }, settings: { ...DEFAULT_SETTINGS, cameraOn: !query.has('reading'), mode: query.has('voice') ? 'voice' : 'fixed', wpm: query.has('long') ? 120 : 300, openMic: query.has('long'), fontSize: 48, beauty: query.has('unsupported-filter') ? 'glamour' : 'none' } })
function Harness() {
  const view = useAppStore(s => s.view)
  useEffect(() => {
    const take = useAppStore.getState().recording
    if (query.has('captions') && view === 'video-editor' && take && !take.utterances.length) {
      useAppStore.setState({ recording: { ...take, utterances: [{ text: 'Seu próximo vídeo começa aqui.', at: 2 }] } })
    }
  }, [view])
  const [capture, setCapture] = useState('')
  useEffect(() => {
    const timer = setInterval(() => setCapture(`microfones ativos: ${streams.flatMap(s => s.getAudioTracks()).filter(t => t.readyState === 'live').length}; sessão: ${audioSession.type}`), 100)
    return () => clearInterval(timer)
  }, [])
  return <>{query.has('synthetic-speech') && <div aria-label="Controles de fala sintética" style={{position:'fixed',top:170,right:8,zIndex:110,display:'flex',flexDirection:'column',background:'#fff',color:'#000',fontSize:12}}>
    <button onClick={() => SyntheticSpeech.say('Primeiro prepare seu roteiro')}>Falar início</button>
    <button onClick={() => SyntheticSpeech.say('Primeiro prepare seu roteiro')}>Repetir resultado</button>
    <button onClick={() => SyntheticSpeech.say('Primeiro prepare seu roteiro Depois olhe para a câmera')}>Falar próximo trecho</button>
    <button onClick={() => SyntheticSpeech.current?.onerror?.({error:'not-allowed'})}>Simular falha de permissão</button>
  </div>}<output aria-label="Diagnóstico de captura" style={{position:'fixed',bottom:0,right:0,zIndex:100,fontSize:9,background:'#fff',color:'#000'}}>{capture}</output>{view === 'video-editor' ? <VideoEditor /> : view === 'editor' ? <p>Roteiro recuperado</p> : view === 'library' ? <ScriptLibrary /> : <PrompterView />}</>
}
const root = import.meta.hot?.data.root ?? createRoot(document.getElementById('root')!)
if (import.meta.hot) import.meta.hot.data.root = root
root.render(<Harness />)
