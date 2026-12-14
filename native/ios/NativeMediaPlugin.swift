import Capacitor
import Foundation

@objc(NativeMediaPlugin)
final class NativeMediaPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "NativeMediaPlugin"
    let jsName = "AlvoMedia"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "inventory", returnType: CAPPluginReturnPromise), CAPPluginMethod(name: "purge", returnType: CAPPluginReturnPromise)]
    private let activity: NativeMediaActivity
    private let queue = DispatchQueue(label: "com.alvoprompter.media.cleanup", qos: .userInitiated)
    init(activity: NativeMediaActivity) { self.activity = activity; super.init() }
    private func store() throws -> NativeMediaStore {
        let fm = FileManager.default
        return NativeMediaStore(support: try fm.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true),
                                caches: try fm.url(for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: true))
    }
    @objc func inventory(_ call: CAPPluginCall) {
        queue.async {
            do { call.resolve(["legacySizes": try self.store().inventory()]) }
            catch { call.reject("Não foi possível conferir os arquivos locais. Tente novamente.") }
        }
    }
    @objc func purge(_ call: CAPPluginCall) {
        guard let uid = call.getString("uid"), let erase = call.getBool("eraseDevice") else { call.reject("Identificação da limpeza indisponível."); return }
        guard activity.beginDeletion() else { call.reject("Encerre a gravação ou a exportação antes de excluir os arquivos locais."); return }
        queue.async {
            defer { self.activity.endDeletion() }
            do {
                let data = try JSONSerialization.data(withJSONObject: call.getArray("claims") ?? [])
                let claims = try JSONDecoder().decode([MediaClaim].self, from: data)
                let result = try self.store().purge(uid: uid, eraseDevice: erase, claims: claims)
                call.resolve(["removed": result["removed"] ?? 0, "unassigned": result["unassigned"] ?? 0])
            } catch { call.reject("Não foi possível concluir a limpeza dos arquivos locais. Suas referências foram preservadas para tentar novamente.") }
        }
    }
}
