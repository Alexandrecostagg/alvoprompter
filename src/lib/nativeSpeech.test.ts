import { beforeEach, expect, it, vi } from 'vitest'
const mock = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn(), addListener: vi.fn(), callbacks: new Map<string, (data: never) => void>(), handles: [] as { remove: ReturnType<typeof vi.fn> }[] }))
vi.mock('@capacitor/core', () => ({ registerPlugin: () => mock, Capacitor: { isNativePlatform: () => true, getPlatform: () => 'ios', isPluginAvailable: () => true } }))
import { NativeSpeechRecognition } from './nativeSpeech'
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }
beforeEach(() => {
  vi.clearAllMocks(); mock.callbacks.clear(); mock.handles.length = 0
  mock.addListener.mockImplementation(async (name, callback) => { mock.callbacks.set(name, callback); const handle = { remove: vi.fn().mockResolvedValue(undefined) }; mock.handles.push(handle); return handle })
  mock.start.mockResolvedValue(undefined); mock.stop.mockResolvedValue(undefined)
})
it('waits for microphone permission and accepts only the current native session', async () => {
  let ready!: () => void
  mock.start.mockImplementation(() => new Promise<void>(resolve => { ready = resolve }))
  const recognition = new NativeSpeechRecognition(), onstart = vi.fn(), onresult = vi.fn()
  recognition.onstart = onstart; recognition.onresult = onresult
  recognition.start(); await flush()
  expect(onstart).not.toHaveBeenCalled()
  const { id } = mock.start.mock.calls[0]![0]
  mock.callbacks.get('result')!({ id: 'another-session', segment: 0, text: 'ignorar', isFinal: false } as never)
  expect(onresult).not.toHaveBeenCalled()
  ready(); await flush(); expect(onstart).toHaveBeenCalledOnce()
  mock.callbacks.get('result')!({ id, segment: 0, text: 'Olá mundo', isFinal: false } as never)
  expect(onresult).toHaveBeenCalledWith(expect.objectContaining({ resultIndex: 0, results: [{ isFinal: false, 0: { transcript: 'Olá mundo' } }] }))
  recognition.stop(); await flush()
  mock.callbacks.get('result')!({ id, segment: 1, text: 'tarde', isFinal: true } as never)
  expect(onresult).toHaveBeenCalledOnce()
  mock.handles.forEach(handle => expect(handle.remove).toHaveBeenCalledOnce())
})
it('cancels a pending permission request without reviving speech or leaking listeners', async () => {
  let ready!: () => void
  mock.start.mockImplementation(() => new Promise<void>(resolve => { ready = resolve }))
  const recognition = new NativeSpeechRecognition(), onstart = vi.fn(), onerror = vi.fn()
  recognition.onstart = onstart; recognition.onerror = onerror
  recognition.start(); await flush(); recognition.abort(); ready(); await flush()
  expect(onstart).not.toHaveBeenCalled(); expect(onerror).not.toHaveBeenCalled()
  mock.handles.forEach(handle => expect(handle.remove).toHaveBeenCalledOnce())
  expect(mock.stop).toHaveBeenCalledWith({ id: mock.start.mock.calls[0]![0].id })
})
it('reports permission failure and permits a clean retry', async () => {
  mock.start.mockRejectedValueOnce(new Error('Microfone negado'))
  const recognition = new NativeSpeechRecognition(), onerror = vi.fn(), onstart = vi.fn()
  recognition.onerror = onerror; recognition.onstart = onstart
  recognition.start(); await flush()
  expect(onerror).toHaveBeenCalledWith({ error: 'native-error', message: 'Microfone negado' })
  mock.handles.forEach(handle => expect(handle.remove).toHaveBeenCalledOnce())
  recognition.start(); await flush(); expect(onstart).toHaveBeenCalledOnce()
  recognition.stop()
})
