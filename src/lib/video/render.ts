import { canReuseOriginal, type SourceVideoInfo } from './exportPlan'
import { Capacitor } from '@capacitor/core'

export type CaptionThemeKey = 'cinema' | 'social' | 'box' | 'none'

export interface CaptionTheme {
  key: CaptionThemeKey
  label: string
  color: string
  stroke: string
  strokeWidth: number
  fontSizePct: number
  background: string | null
}

export const CAPTION_THEMES: CaptionTheme[] = [
  {
    key: 'cinema',
    label: 'Cinema',
    color: '#ffffff',
    stroke: 'rgba(0,0,0,0.9)',
    strokeWidth: 6,
    fontSizePct: 5,
    background: null,
  },
  {
    key: 'social',
    label: 'Social',
    color: '#ffe066',
    stroke: 'rgba(0,0,0,0.95)',
    strokeWidth: 7,
    fontSizePct: 7,
    background: null,
  },
  {
    key: 'box',
    label: 'Com fundo',
    color: '#ffffff',
    stroke: '',
    strokeWidth: 0,
    fontSizePct: 5,
    background: 'rgba(0,0,0,0.65)',
  },
  {
    key: 'none',
    label: 'Sem legenda',
    color: '#ffffff',
    stroke: 'rgba(0,0,0,0.9)',
    strokeWidth: 0,
    fontSizePct: 0,
    background: null,
  },
]

export interface CaptionCue {
  words?: { word: string; start: number; end: number }[]
  start: number
  end: number
  text: string
}

export interface IntroOutro {
  text: string
  seconds: number
}

export type LogoPosition = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'

export interface LogoOverlay {
  image: HTMLImageElement
  position: LogoPosition
  widthPct: number
  opacity: number
}

export interface BackgroundMusic {
  buffer: AudioBuffer
  volume: number
}

export type MotionPreset = 'none' | 'zoom-in' | 'zoom-out' | 'pan-left' | 'pan-right'

export const MOTION_PRESETS: { value: MotionPreset; label: string }[] = [
  { value: 'none', label: 'Sem movimento' },
  { value: 'zoom-in', label: 'Zoom in' },
  { value: 'zoom-out', label: 'Zoom out' },
  { value: 'pan-left', label: 'Pan → esq' },
  { value: 'pan-right', label: 'Pan → dir' },
]

export interface ChromaKeyConfig {
  color: string
  similarity: number
  smoothness: number
  bgColor: string
}

export interface VideoCrop {
  sx: number
  sy: number
  sw: number
  sh: number
}

export interface RenderRange {
  start: number
  end: number
}

export interface RenderConfig {
  sourceBlob: Blob
  nativeSource?: { id: string; scope: string }
  nativeOwnerScope?: string
  sourceInfo?: SourceVideoInfo
  preserveOriginal?: boolean
  /** Visible source prevents WebKit from suspending a detached video decoder. */
  sourceVideo?: HTMLVideoElement
  targetWidth: number
  targetHeight: number
  crop: VideoCrop
  /** Substitui o crop a cada frame (ex.: reframe seguindo o rosto). Recebe o tempo absoluto do vídeo. */
  cropAt?: (t: number) => VideoCrop
  keepRanges: RenderRange[]
  captions: CaptionCue[]
  theme: CaptionTheme
  highlightWords?: boolean
  intro?: IntroOutro
  outro?: IntroOutro
  logo?: LogoOverlay
  music?: BackgroundMusic
  motion?: MotionPreset
  chroma?: ChromaKeyConfig
  /** Cores [início, fim] do gradiente usado nos cards de intro/outro (brand kit). */
  brandGradient?: [string, string]
  fps?: number
  videoBitsPerSecond?: number
  onProgress?: (fraction: number) => void
  signal?: AbortSignal
}

export function computeCrop(srcW: number, srcH: number, targetW: number, targetH: number): VideoCrop {
  const srcA = srcW / srcH
  const targetA = targetW / targetH
  if (srcA > targetA) {
    const sw = srcH * targetA
    return { sx: (srcW - sw) / 2, sy: 0, sw, sh: srcH }
  }
  const sh = srcW / targetA
  return { sx: 0, sy: (srcH - sh) / 2, sw: srcW, sh }
}

function findCue(cues: CaptionCue[], t: number): CaptionCue | null {
  for (const cue of cues) {
    if (t >= cue.start && t < cue.end) return cue
  }
  return null
}

/**
 * Aplica o preset de movimento (zoom/pan) ao crop base ao longo de um trecho.
 * f vai de 0 (início do trecho) a 1 (fim do trecho).
 */
export function applyMotion(base: VideoCrop, motion: MotionPreset, f: number, srcW: number, srcH: number): VideoCrop {
  if (motion === 'none') return base
  const cx = base.sx + base.sw / 2
  const cy = base.sy + base.sh / 2
  let scale = 1
  let dx = 0
  switch (motion) {
    case 'zoom-in':
      scale = 1 + 0.25 * f
      break
    case 'zoom-out':
      scale = 1.25 - 0.25 * f
      break
    case 'pan-left':
      scale = 1.25
      dx = -base.sw * 0.1 * f
      break
    case 'pan-right':
      scale = 1.25
      dx = base.sw * 0.1 * f
      break
  }
  let sw = base.sw / scale
  let sh = base.sh / scale
  let sx = cx - sw / 2 + dx
  let sy = cy - sh / 2 + (motion === 'pan-left' || motion === 'pan-right' ? 0 : 0)
  if (sx < 0) sx = 0
  if (sy < 0) sy = 0
  if (sx + sw > srcW) sx = srcW - sw
  if (sy + sh > srcH) sy = srcH - sh
  return { sx, sy, sw, sh }
}

function hexToRgb(hex: string): [number, number, number] {
  let h = hex.replace('#', '')
  if (h.length === 3) h = h.split('').map((c) => c + c).join('')
  const n = parseInt(h, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

/**
 * Remove o fundo verde/azul (chroma key) de um ImageData, zerando o alfa
 * dos pixels próximos da cor-chave. "similarity" controla quanto é removido
 * e "smoothness" suaviza as bordas.
 */
export function chromaKeyPixels(data: Uint8ClampedArray, chroma: ChromaKeyConfig) {
  const [kr, kg, kb] = hexToRgb(chroma.color)
  const sim = Math.max(0, Math.min(1, chroma.similarity / 100))
  const smooth = Math.max(0, Math.min(1, chroma.smoothness / 100))
  const threshold = 0.72 - 0.5 * sim
  const soft = 0.08 + 0.45 * smooth
  const keyDistScale = 1 / Math.sqrt(3 * 255 * 255)
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i]
    const g = data[i + 1]
    const b = data[i + 2]
    const max = Math.max(r, g, b)
    const min = Math.min(r, g, b)
    const sat = max === 0 ? 0 : (max - min) / max
    let green = 0
    if (g >= r && g >= b) {
      green = (g - Math.max(r, b)) / 255
    }
    const dist = Math.sqrt((r - kr) ** 2 + (g - kg) ** 2 + (b - kb) ** 2) * keyDistScale
    const keyness = Math.min(1, green * 2) * sat * (1 - dist)
    let a = (threshold - keyness) / Math.max(0.01, soft)
    if (a < 0) a = 0
    else if (a > 1) a = 1
    data[i + 3] = Math.round(a * 255)
  }
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

function drawCaption(
  ctx: CanvasRenderingContext2D,
  cue: CaptionCue,
  theme: CaptionTheme,
  w: number,
  h: number,
  t: number,
  highlight: boolean,
) {
  const size = Math.round((h * theme.fontSizePct) / 100)
  if (size < 10) return
  const text = cue.text.trim()
  const words = text.split(/\s+/).filter(Boolean)
  const fontSize = Math.min(size, Math.round(w / (text.length * 0.6)))
  ctx.font = `700 ${fontSize}px system-ui, -apple-system, sans-serif`
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  const total = ctx.measureText(text).width
  const x = w / 2 - total / 2
  // Leave breathing room for captions/buttons drawn by short-video apps.
  // This is a conservative guide; the final social preview remains authoritative.
  const y = h - Math.max(h > w ? h * 0.2 : 28, fontSize * 1.1)
  let activeIdx = -1
  if (highlight && words.length > 0 && cue.end > cue.start) {
    activeIdx = cue.words?.length === words.length ? cue.words.findIndex(word => t >= word.start && t < word.end) : Math.min(
      words.length - 1,
      Math.max(0, Math.floor(((t - cue.start) / (cue.end - cue.start)) * words.length)),
    )
  }
  if (theme.background) {
    const padX = fontSize * 0.5
    const bh = fontSize * 1.7
    ctx.fillStyle = theme.background
    roundRect(ctx, x - padX, y - bh / 2, total + padX * 2, bh, fontSize * 0.3)
    ctx.fill()
  } else if (theme.strokeWidth > 0) {
    ctx.lineJoin = 'round'
    ctx.strokeStyle = theme.stroke
    ctx.lineWidth = theme.strokeWidth
    let sx = x
    for (const word of words) {
      ctx.strokeText(word, sx, y)
      sx += ctx.measureText(word + ' ').width
    }
  }
  let cx = x
  for (let i = 0; i < words.length; i++) {
    ctx.fillStyle = i === activeIdx ? '#22d3ee' : theme.color
    ctx.fillText(words[i]!, cx, y)
    cx += ctx.measureText(words[i]! + (i < words.length - 1 ? ' ' : '')).width
  }
}

function drawLogo(
  ctx: CanvasRenderingContext2D,
  logo: LogoOverlay,
  w: number,
  h: number,
) {
  const img = logo.image
  if (!img.naturalWidth) return
  const pad = Math.max(16, w * 0.02)
  const logoW = Math.min(w * (logo.widthPct / 100), img.naturalWidth)
  const logoH = logoW * (img.naturalHeight / img.naturalWidth)
  let x = pad
  let y = pad
  if (logo.position === 'top-right' || logo.position === 'bottom-right') x = w - logoW - pad
  if (logo.position === 'bottom-left' || logo.position === 'bottom-right') y = h - logoH - pad
  ctx.save()
  ctx.globalAlpha = Math.max(0, Math.min(1, logo.opacity))
  ctx.drawImage(img, x, y, logoW, logoH)
  ctx.restore()
}

function drawBrandCard(
  ctx: CanvasRenderingContext2D,
  text: string,
  w: number,
  h: number,
  mode: 'intro' | 'outro',
  progress = 1,
  colors?: [string, string],
  logo?: HTMLImageElement,
) {
  const p = Math.max(0, Math.min(1, progress))
  const appear = Math.min(1, p * 4)
  const ease = 1 - Math.pow(1 - p, 3)
  const dy = (1 - ease) * h * 0.06
  const scale = 1.14 - 0.14 * ease

  const [from, to] = colors ?? ['#8B5CF6', '#22D3EE']
  const grad = ctx.createLinearGradient(0, 0, w, h)
  grad.addColorStop(0, from)
  grad.addColorStop(1, to)
  ctx.save()
  ctx.globalAlpha = appear
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, w, h)
  ctx.restore()

  ctx.save()
  ctx.globalAlpha = appear
  ctx.translate(w / 2, h / 2 + dy)
  ctx.scale(scale, scale)
  ctx.translate(-w / 2, -h / 2)

  const fontSize = Math.min(Math.round(h * 0.07), Math.round(w / 12))

  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = `700 ${fontSize}px system-ui, -apple-system, sans-serif`
  ctx.fillStyle = '#ffffff'
  ctx.lineJoin = 'round'
  ctx.strokeStyle = 'rgba(0,0,0,0.25)'
  ctx.lineWidth = fontSize * 0.08
  const words = text.split(/\s+/)
  const lines: string[] = []
  let cur = ''
  for (const word of words) {
    const trial = cur ? `${cur} ${word}` : word
    if (ctx.measureText(trial).width > w * 0.85 && cur) {
      lines.push(cur)
      cur = word
    } else {
      cur = trial
    }
  }
  if (cur) lines.push(cur)
  const lh = fontSize * 1.2
  const startY = h / 2 - ((lines.length - 1) * lh) / 2
  if (logo?.naturalWidth && logo.naturalHeight) {
    const lw = Math.min(w * 0.16, h * 0.18 * logo.naturalWidth / logo.naturalHeight, logo.naturalWidth)
    const logoH = lw * logo.naturalHeight / logo.naturalWidth
    // Keep the logo above the first line, including wrapped titles.
    ctx.drawImage(logo, w / 2 - lw / 2, startY - fontSize * 1.1 - logoH, lw, logoH)
  }
  for (let i = 0; i < lines.length; i++) {
    const y = startY + i * lh
    ctx.strokeText(lines[i]!, w / 2, y)
    ctx.fillText(lines[i]!, w / 2, y)
  }

  const sub = mode === 'intro' ? 'Seu roteiro no alvo. Seu olhar na câmera.' : 'Obrigado por assistir!'
  ctx.font = `${Math.round(fontSize * 0.4)}px system-ui, -apple-system, sans-serif`
  ctx.strokeStyle = 'rgba(0,0,0,0.2)'
  ctx.lineWidth = 1
  ctx.strokeText(sub, w / 2, startY + lines.length * lh + fontSize * 0.9)
  ctx.fillText(sub, w / 2, startY + lines.length * lh + fontSize * 0.9)

  const barW = w * 0.24 * ease
  ctx.fillStyle = 'rgba(255,255,255,0.9)'
  ctx.fillRect(w / 2 - barW / 2, startY + lines.length * lh + fontSize * 1.7, barW, Math.max(3, Math.round(fontSize * 0.07)))
  ctx.restore()
}

const MIME_PREFERRED = [
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
]

/**
 * Processa o vídeo gravado no navegador: recorta para a proporção alvo,
 * remove os trechos fora dos keepRanges e opcionalmente queima as legendas
 * com o tema escolhido. Usa canvas.captureStream + MediaRecorder, então roda
 * em tempo real (sem WebCodecs) e é compatível com Chrome/Edge/Safari.
 */
export async function renderVideo(cfg: RenderConfig): Promise<Blob> {
  if (!cfg.sourceBlob.size || !cfg.keepRanges.length) throw new Error('Selecione um vídeo e ao menos um trecho para exportar.')
  if (cfg.keepRanges.some((r) => !Number.isFinite(r.start) || !Number.isFinite(r.end) || r.start < 0 || r.end <= r.start)) throw new Error('Os cortes do vídeo são inválidos.')
  if (cfg.signal?.aborted) throw new DOMException('Exportação cancelada.', 'AbortError')
  if (cfg.sourceInfo && canReuseOriginal(cfg, cfg.sourceInfo)) {
    cfg.onProgress?.(1)
    return cfg.sourceBlob
  }
  if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'ios') {
    const { renderNativeVideo } = await import('./nativeRender')
    return renderNativeVideo(cfg)
  }
  const actx = new AudioContext()
  // Resume during the export click, before metadata loading consumes user activation.
  const audioReady = actx.resume()
  const url = URL.createObjectURL(cfg.sourceBlob)
  const video = cfg.sourceVideo ?? document.createElement('video')
  if (!cfg.sourceVideo) {
    video.setAttribute('aria-label', 'Vídeo em processamento')
    Object.assign(video.style, { position: 'fixed', right: '16px', bottom: 'max(16px, env(safe-area-inset-bottom))', width: '112px', maxHeight: '160px', objectFit: 'contain', zIndex: '100', borderRadius: '12px', background: '#000', pointerEvents: 'none' })
    document.body.append(video)
  }
  video.preload = 'auto'
  video.playsInline = true
  video.disablePictureInPicture = true
  video.src = url
  let out: MediaStream | undefined
  let musicNode: AudioBufferSourceNode | undefined
  let rec: MediaRecorder | undefined
  let stopRange = () => {}
  let abort = () => {}
  let done = false
  let finishing = false
  let lastFrameAt = Date.now()
  let lastProgressAt = 0
  let watchdog: ReturnType<typeof setInterval> | undefined
  let interrupt = () => {}
  const cleanup = () => {
    if (done) return
    done = true
    stopRange()
    clearInterval(watchdog)
    document.removeEventListener('visibilitychange', interrupt)
    cfg.signal?.removeEventListener('abort', abort)
    if (rec && rec.state !== 'inactive') rec.stop()
    video.pause()
    video.removeAttribute('src')
    video.load()
    if (!cfg.sourceVideo) video.remove()
    URL.revokeObjectURL(url)
    out?.getTracks().forEach((track) => track.stop())
    try { musicNode?.stop() } catch { /* Music may not have started. */ }
    if (actx.state !== 'closed') void actx.close()
  }
  try {
    await new Promise<void>((resolve, reject) => {
      const cancel = () => finish(new DOMException('Exportação cancelada.', 'AbortError'))
      const finish = (error?: unknown) => { clearTimeout(timeout); cfg.signal?.removeEventListener('abort', cancel); if (error) reject(error); else resolve() }
      const timeout = setTimeout(() => finish(new Error('O áudio não iniciou. Sua edição foi mantida; toque em aplicar novamente.')), 10_000)
      cfg.signal?.addEventListener('abort', cancel, { once: true })
      if (cfg.signal?.aborted) cancel()
      else void audioReady.then(() => finish(), finish)
    })
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => {
        clearTimeout(timeout)
        cfg.signal?.removeEventListener('abort', cancel)
        video.onloadeddata = null
        video.onerror = null
        if (error) reject(error)
        else resolve()
      }
      const cancel = () => finish(new DOMException('Exportação cancelada.', 'AbortError'))
      const timeout = setTimeout(() => finish(new Error('O vídeo demorou demais para abrir. Tente um arquivo menor.')), 15000)
      video.onloadeddata = () => finish()
      video.onerror = () => finish(new Error('Não foi possível abrir o vídeo para edição.'))
      cfg.signal?.addEventListener('abort', cancel, { once: true })
      if (cfg.signal?.aborted) cancel()
      else video.load()
    })
    if (Number.isFinite(video.duration) && cfg.keepRanges.some((r) => r.start >= video.duration)) throw new Error('Um dos cortes começa depois do fim do vídeo.')
    const canvas = document.createElement('canvas')
    canvas.width = cfg.targetWidth
    canvas.height = cfg.targetHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas indisponível neste navegador.')
    out = canvas.captureStream(cfg.fps ?? 30)
    const dest = actx.createMediaStreamDestination()
    // Safari lacks video.captureStream(); a media element source preserves its audio.
    actx.createMediaElementSource(video).connect(dest)
    if (cfg.music) {
      musicNode = actx.createBufferSource()
      musicNode.buffer = cfg.music.buffer
      musicNode.loop = true
      const gain = actx.createGain()
      gain.gain.value = Math.max(0, Math.min(1, cfg.music.volume))
      musicNode.connect(gain).connect(dest)
    }
    for (const track of dest.stream.getAudioTracks()) out.addTrack(track)
    const mime = MIME_PREFERRED.find((m) => MediaRecorder.isTypeSupported(m)) ?? ''
    const videoBitsPerSecond = Math.max(1_000_000, Math.min(12_000_000, cfg.videoBitsPerSecond ?? 8_000_000))
    const recorder = new MediaRecorder(out, { ...(mime ? { mimeType: mime } : {}), videoBitsPerSecond })
    rec = recorder
    return await new Promise<Blob>((resolve, reject) => {
      const chunks: Blob[] = []
      const fail = (error: unknown) => { cleanup(); reject(error) }
      let lastActivity = Date.now()
      let previousTime = -1
      interrupt = () => { if (document.hidden) fail(new Error('A exportação foi interrompida porque o app ficou em segundo plano. Sua edição foi mantida; tente novamente com o app aberto.')) }
      document.addEventListener('visibilitychange', interrupt)
      watchdog = setInterval(() => {
        if (done) return
        if (!finishing && Date.now() - lastFrameAt > 15_000) { fail(new Error('O vídeo parou de enviar imagens durante o preparo. Sua edição foi mantida. Tente novamente; o original continua na biblioteca.')); return }
        if (video.currentTime !== previousTime) { previousTime = video.currentTime; lastActivity = Date.now() }
        else if (Date.now() - lastActivity > 20_000) fail(new Error('A exportação parou de responder. Sua edição foi mantida; tente novamente.'))
      }, 2000)
      abort = () => fail(new DOMException('Exportação cancelada.', 'AbortError'))
      cfg.signal?.addEventListener('abort', abort, { once: true })
      recorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data) }
      recorder.onstop = () => {
        if (done) return
        const blob = new Blob(chunks, { type: recorder.mimeType || 'video/webm' })
        if (!blob.size) { fail(new Error('A exportação ficou vazia. Tente novamente.')); return }
        cfg.onProgress?.(1)
        cleanup()
        resolve(blob)
      }
      recorder.onerror = () => fail(new Error('Erro ao processar o vídeo. Tente outro navegador ou formato.'))
    const total = cfg.keepRanges.reduce((s, r) => s + (r.end - r.start), 0)
    let completed = 0
    let rangeIdx = 0

    let keyCanvas: HTMLCanvasElement | null = null
    let keyCtx: CanvasRenderingContext2D | null = null

    const drawChroma = (
      out: CanvasRenderingContext2D,
      crop: VideoCrop,
      chroma: ChromaKeyConfig,
      outW: number,
      outH: number,
    ) => {
      const vw = video.videoWidth
      const vh = video.videoHeight
      if (!vw || !vh) return
      const scale = Math.min(1, 1280 / Math.max(vw, vh))
      const kw = Math.max(2, Math.round(vw * scale))
      const kh = Math.max(2, Math.round(vh * scale))
      if (!keyCanvas) {
        keyCanvas = document.createElement('canvas')
        keyCanvas.width = kw
        keyCanvas.height = kh
        keyCtx = keyCanvas.getContext('2d', { willReadFrequently: true })
      } else if (keyCanvas.width !== kw || keyCanvas.height !== kh) {
        keyCanvas.width = kw
        keyCanvas.height = kh
      }
      if (!keyCtx) return
      keyCtx.clearRect(0, 0, kw, kh)
      keyCtx.drawImage(video, 0, 0, kw, kh)
      const img = keyCtx.getImageData(0, 0, kw, kh)
      chromaKeyPixels(img.data, chroma)
      keyCtx.putImageData(img, 0, 0)
      out.fillStyle = chroma.bgColor
      out.fillRect(0, 0, outW, outH)
      out.drawImage(
        keyCanvas,
        crop.sx * scale,
        crop.sy * scale,
        crop.sw * scale,
        crop.sh * scale,
        0,
        0,
        outW,
        outH,
      )
    }

    const draw = (fraction: number) => {
      const t = video.currentTime
      const baseCrop = cfg.cropAt ? cfg.cropAt(t) : cfg.crop
      const crop = cfg.motion
        ? applyMotion(baseCrop, cfg.motion, fraction, video.videoWidth, video.videoHeight)
        : baseCrop
      ctx.save()
      if (cfg.chroma) {
        drawChroma(ctx, crop, cfg.chroma, canvas.width, canvas.height)
      } else {
        ctx.fillStyle = '#000'
        ctx.fillRect(0, 0, canvas.width, canvas.height)
        ctx.drawImage(
          video,
          crop.sx,
          crop.sy,
          crop.sw,
          crop.sh,
          0,
          0,
          canvas.width,
          canvas.height,
        )
      }
      const first = cfg.keepRanges[0]
      const last = cfg.keepRanges[cfg.keepRanges.length - 1]
      if (cfg.intro && first && t >= first.start && t - first.start <= cfg.intro.seconds) {
        drawBrandCard(
          ctx,
          cfg.intro.text,
          canvas.width,
          canvas.height,
          'intro',
          (t - first.start) / cfg.intro.seconds,
          cfg.brandGradient,
          cfg.logo?.image,
        )
      }
      if (cfg.outro && last && last.end - t >= 0 && last.end - t <= cfg.outro.seconds) {
        const elapsed = cfg.outro.seconds - (last.end - t)
        drawBrandCard(
          ctx,
          cfg.outro.text,
          canvas.width,
          canvas.height,
          'outro',
          elapsed / cfg.outro.seconds,
          cfg.brandGradient,
          cfg.logo?.image,
        )
      }
      if (cfg.theme.key !== 'none') {
        const cue = findCue(cfg.captions, t)
        if (cue) drawCaption(ctx, cue, cfg.theme, canvas.width, canvas.height, t, !!cfg.highlightWords)
      }
      if (cfg.logo) drawLogo(ctx, cfg.logo, canvas.width, canvas.height)
      ctx.restore()
    }

    const playNext = () => {
      if (done) return
      if (rangeIdx >= cfg.keepRanges.length) { finishing = true; lastActivity = Date.now(); recorder.stop(); return }
      if (cfg.signal?.aborted) { abort(); return }
      const range = cfg.keepRanges[rangeIdx]!
      let finished = false
      let frame: number | undefined
      let animation: number | undefined
      let seekTimer: ReturnType<typeof setTimeout> | undefined
      const finishRange = () => {
        if (done || finished) return
        finished = true
        stopRange()
        completed += Math.max(0, Math.min(range.end, Number.isFinite(video.duration) ? video.duration : range.end) - range.start)
        rangeIdx++
        video.pause()
        if (recorder.state === 'recording') recorder.pause()
        playNext()
      }
      const onFrame = () => {
        if (done || finished) return
        lastFrameAt = Date.now()
        const pos = Math.max(0, Math.min(video.currentTime, range.end) - range.start)
        try { draw(Math.min(1, pos / (range.end - range.start))) }
        catch { fail(new Error('Não foi possível aplicar os efeitos. Ajuste a edição e tente novamente.')); return }
        if (Date.now() - lastProgressAt >= 250 || video.ended || video.currentTime >= range.end) {
          lastProgressAt = Date.now()
          cfg.onProgress?.(Math.min(1, (completed + pos) / total))
        }
        if (video.currentTime >= range.end || video.ended) finishRange()
        else if (typeof video.requestVideoFrameCallback === 'function') frame = video.requestVideoFrameCallback(onFrame)
        else animation = requestAnimationFrame(onFrame)
      }
      const onSeeked = async () => {
        clearTimeout(seekTimer)
        video.removeEventListener('seeked', onSeeked)
        if (done) return
        try {
          draw(0)
          await video.play()
          if (done) return
          if (recorder.state === 'paused') recorder.resume()
          lastFrameAt = Date.now()
          onFrame()
        } catch { fail(new Error('Não foi possível reproduzir o vídeo com áudio. Toque em exportar novamente.')) }
      }
      stopRange = () => {
        clearTimeout(seekTimer)
        video.removeEventListener('seeked', onSeeked)
        video.removeEventListener('ended', finishRange)
        if (frame != null) video.cancelVideoFrameCallback(frame)
        if (animation != null) cancelAnimationFrame(animation)
      }
      video.addEventListener('ended', finishRange, { once: true })
      if (Math.abs(video.currentTime - range.start) < 0.001 && video.readyState >= 2) void onSeeked()
      else {
        video.addEventListener('seeked', onSeeked, { once: true })
        seekTimer = setTimeout(() => fail(new Error('Não foi possível posicionar um dos cortes.')), 15000)
        video.currentTime = range.start
      }
    }
    // WebKit finalizes MP4 more reliably without periodic fragmented chunks.
    if (recorder.mimeType.includes('mp4')) recorder.start()
    else recorder.start(500)
    recorder.pause()
    musicNode?.start()
    playNext()
    })
  } finally { cleanup() }
}
