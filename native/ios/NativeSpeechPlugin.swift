import Capacitor
import UIKit

@objc(NativeSpeechPlugin)
final class NativeSpeechPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "NativeSpeechPlugin"
    let jsName = "AlvoSpeech"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise), CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise)]
    private let service: NativeSpeechService
    private var observer: NSObjectProtocol?
    init(service: NativeSpeechService) {
        self.service = service; super.init()
        service.onEvent = { [weak self] name, data in self?.notifyListeners(name, data: data) }
        observer = NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: nil) { [weak service] _ in service?.stop() }
    }
    deinit { if let observer { NotificationCenter.default.removeObserver(observer) }; service.stop() }
    @objc func start(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), UUID(uuidString: id) != nil,
              let language = call.getString("lang"), language.count >= 2, language.count <= 20,
              language.range(of: "^[a-zA-Z]+(?:[-_][a-zA-Z0-9]+)*$", options: .regularExpression) != nil else { call.reject("Idioma de leitura inválido."); return }
        service.start(id: id, language: language) { error in
            if let error { call.reject(error.localizedDescription) } else { call.resolve() }
        }
    }
    @objc func stop(_ call: CAPPluginCall) {
        guard let id = call.getString("id") else { call.reject("Sessão de voz indisponível."); return }
        service.stop(id: id) { call.resolve() }
    }
}
