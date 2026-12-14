import AVFoundation
import Speech
import Foundation

/// Speech consumes PCM from the camera session, never opens a second microphone while filming.
final class NativeSpeechService: NSObject, AVCaptureAudioDataOutputSampleBufferDelegate {
    private let queue = DispatchQueue(label: "com.alvoprompter.speech.audio", qos: .userInitiated)
    private let samples = DispatchQueue(label: "com.alvoprompter.speech.samples", qos: .userInitiated)
    private weak var camera: AVCaptureSession?
    private var cameraOutput: AVCaptureAudioDataOutput?
    private var microphoneSession: AVCaptureSession?
    private var microphoneOutput: AVCaptureAudioDataOutput?
    private var identifier: String?
    private var generation = 0
    private var taskRevision = 0
    private var segment = 0
    private var latestText = ""
    private var failures = 0
    private var recognizer: SFSpeechRecognizer?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var rotation: DispatchWorkItem?
    private var pending: ((Error?) -> Void)?
    var onEvent: ((String, [String: Any]) -> Void)?

    var keepsAudioSession: Bool { queue.sync { identifier != nil } }

    /// Called on the camera's configuration queue, inside begin/commitConfiguration.
    func connectCamera(_ session: AVCaptureSession) {
        queue.sync {
            microphoneOutput = nil; microphoneSession?.stopRunning(); microphoneSession = nil
            camera = session
            let output = AVCaptureAudioDataOutput()
            if #available(iOS 16.0, *), session.canAddOutput(output) {
                output.setSampleBufferDelegate(self, queue: samples); session.addOutput(output); cameraOutput = output
                if request != nil { rotateNow() }
            } else {
                cameraOutput = nil
                if identifier != nil { fail("Este aparelho não disponibilizou o áudio da câmera para acompanhar a leitura.") }
            }
        }
    }

    func disconnectCamera() {
        queue.async {
            self.camera = nil; self.cameraOutput = nil
            guard self.identifier != nil, self.request != nil else { return }
            do { try self.startMicrophone(); self.rotateNow() }
            catch { self.fail("Não foi possível retomar o microfone para acompanhar sua leitura.") }
        }
    }

    func start(id: String, language: String, completion: @escaping (Error?) -> Void) {
        queue.async {
            guard self.identifier == nil else { completion(CaptureFileError.invalid("O acompanhamento por voz já está ativo.")); return }
            self.identifier = id; self.generation += 1; self.segment = 0; self.failures = 0
            self.pending = completion
            let generation = self.generation
            SFSpeechRecognizer.requestAuthorization { status in
                self.queue.async {
                    guard self.generation == generation, self.identifier == id else { return }
                    guard status == .authorized else { self.fail("Autorize o reconhecimento de fala nos Ajustes do iPhone para acompanhar o roteiro."); return }
                    AVCaptureDevice.requestAccess(for: .audio) { permitted in
                        self.queue.async {
                            guard self.generation == generation, self.identifier == id else { return }
                            guard permitted else { self.fail("Autorize o microfone nos Ajustes do iPhone para acompanhar o roteiro."); return }
                            guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: language)), recognizer.isAvailable else {
                                self.fail("O reconhecimento de fala não está disponível para este idioma agora. Tente novamente."); return
                            }
                            self.recognizer = recognizer
                            if self.camera != nil && self.cameraOutput == nil { self.fail("O acompanhamento por voz com a câmera não está disponível neste aparelho."); return }
                            do {
                                if self.camera == nil { try self.startMicrophone() }
                                self.beginRecognition()
                                let callback = self.pending; self.pending = nil; callback?(nil)
                            } catch { self.fail("Não foi possível abrir o microfone para acompanhar sua leitura.") }
                        }
                    }
                }
            }
        }
    }

    func stop(id: String? = nil, completion: (() -> Void)? = nil) {
        queue.async {
            if id == nil || id == self.identifier { self.stopInternal() }
            completion?()
        }
    }

    private func emit(_ event: String, _ fields: [String: Any]) {
        guard let id = identifier else { return }
        let data = fields.merging(["id": id]) { first, _ in first }
        DispatchQueue.main.async { self.onEvent?(event, data) }
    }
    private func fail(_ message: String) {
        let callback = pending; pending = nil
        if let callback { callback(CaptureFileError.invalid(message)) }
        else { emit("error", ["message": message]) }
        stopInternal()
    }
    private func stopInternal() {
        identifier = nil; generation += 1; taskRevision += 1
        rotation?.cancel(); rotation = nil
        request?.endAudio(); request = nil; task?.cancel(); task = nil; recognizer = nil
        microphoneOutput = nil; microphoneSession?.stopRunning(); microphoneSession = nil
        let callback = pending; pending = nil; callback?(CaptureFileError.invalid("Acompanhamento por voz cancelado."))
        #if os(iOS)
        if camera == nil {
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback)
        }
        #endif
    }

    private func startMicrophone() throws {
        guard microphoneSession == nil else { return }
        let session = AVCaptureSession()
        guard let microphone = AVCaptureDevice.default(for: .audio) else { throw CaptureFileError.invalid("Microfone indisponível.") }
        let input = try AVCaptureDeviceInput(device: microphone), output = AVCaptureAudioDataOutput()
        session.beginConfiguration()
        guard session.canAddInput(input), session.canAddOutput(output) else { throw CaptureFileError.invalid("Microfone indisponível.") }
        session.addInput(input); output.setSampleBufferDelegate(self, queue: samples); session.addOutput(output)
        session.commitConfiguration()
        #if os(iOS)
        try AVAudioSession.sharedInstance().setCategory(.playAndRecord, mode: .videoRecording, options: [.allowBluetooth])
        try AVAudioSession.sharedInstance().setActive(true)
        #endif
        session.startRunning()
        guard session.isRunning else { throw CaptureFileError.invalid("O microfone não iniciou.") }
        microphoneSession = session; microphoneOutput = output
    }

    private func beginRecognition() {
        guard let recognizer, identifier != nil else { return }
        taskRevision += 1; let revision = taskRevision
        rotation?.cancel(); request?.endAudio(); task?.cancel()
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true; request.taskHint = .dictation
        request.requiresOnDeviceRecognition = recognizer.supportsOnDeviceRecognition
        self.request = request; latestText = ""
        task = recognizer.recognitionTask(with: request) { result, error in
            self.queue.async {
                guard revision == self.taskRevision, self.identifier != nil else { return }
                if let result {
                    let text = result.bestTranscription.formattedString
                    if text != self.latestText || result.isFinal {
                        self.latestText = text; self.failures = 0
                        self.emit("result", ["segment": self.segment, "text": text, "isFinal": result.isFinal])
                    }
                    if result.isFinal { self.segment += 1; self.beginRecognition(); return }
                }
                if error != nil {
                    self.failures += 1
                    if self.failures > 2 { self.fail("O reconhecimento de fala foi interrompido. Verifique o microfone e tente retomar o texto."); return }
                    self.rotateAfter(0.5)
                }
            }
        }
        rotateAfter(40)
    }
    private func rotateAfter(_ delay: Double) {
        rotation?.cancel()
        let revision = taskRevision
        let item = DispatchWorkItem { [weak self] in
            guard let self, self.identifier != nil, self.taskRevision == revision else { return }
            self.rotateNow()
        }
        rotation = item; queue.asyncAfter(deadline: .now() + delay, execute: item)
    }
    private func rotateNow() {
        if !latestText.isEmpty { emit("result", ["segment": segment, "text": latestText, "isFinal": true]) }
        segment += 1; beginRecognition()
    }
    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        queue.async {
            guard self.identifier != nil, output === self.cameraOutput || output === self.microphoneOutput else { return }
            self.request?.appendAudioSampleBuffer(sampleBuffer)
        }
    }
}
