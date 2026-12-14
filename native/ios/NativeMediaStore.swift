import Foundation
import CryptoKit

struct MediaClaim: Decodable { let signature: String; let scope: String; let bytes: Int }

/// Coordinates file writers with explicit account/device deletion.
final class NativeMediaActivity: @unchecked Sendable {
    private let lock = NSLock()
    private var writers = Set<String>()
    private var deleting = false
    func begin(_ id: String) -> Bool {
        lock.lock(); defer { lock.unlock() }
        guard !deleting else { return false }; writers.insert(id); return true
    }
    func end(_ id: String) { lock.lock(); writers.remove(id); lock.unlock() }
    func beginDeletion() -> Bool {
        lock.lock(); defer { lock.unlock() }
        guard !deleting && writers.isEmpty else { return false }; deleting = true; return true
    }
    func endDeletion() { lock.lock(); deleting = false; lock.unlock() }
}

/// Only app-owned media directories are accepted. This never traverses exported user files.
struct NativeMediaStore {
    let support: URL
    let caches: URL
    private let manager = FileManager.default
    private var folders: [URL] {
        ["CameraTakes", "VideoExports", "VideoExportInputs"].map { support.appendingPathComponent($0, isDirectory: true) }
        + [caches.appendingPathComponent("compartilhamentos", isDirectory: true)]
    }
    static func scopeOwner(_ scope: String) throws -> String? {
        guard let bytes = scope.data(using: .utf8), let parts = try JSONSerialization.jsonObject(with: bytes) as? [Any], parts.count == 2,
              parts.allSatisfy({ $0 is NSNull || ($0 as? String).map { !$0.isEmpty && $0.count <= 256 } == true }) else {
            throw CaptureFileError.invalid("A identificação dos arquivos locais é inválida.")
        }
        return parts[0] as? String
    }
    private func children(_ folder: URL) throws -> [URL] {
        guard manager.fileExists(atPath: folder.path) else { return [] }
        guard !(try folder.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink ?? false) else {
            throw CaptureFileError.invalid("Não foi possível conferir com segurança a pasta de mídia local.")
        }
        return try manager.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
    }
    private func record(_ url: URL) -> [String: Any]? {
        guard let data = try? Data(contentsOf: url), let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        return json
    }
    private func scope(_ record: [String: Any]?) -> String? {
        if let context = record?["context"] as? [String: Any] { return context["scope"] as? String }
        return record?["scope"] as? String
    }
    private func regular(_ url: URL) throws -> Bool {
        let values = try url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey])
        return values.isRegularFile == true && values.isSymbolicLink != true
    }
    private func bytes(_ url: URL) throws -> Int { try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0 }

    /// Shared with JS: SHA256(header || SHA256(each fixed 1 MiB chunk)). Bounded memory.
    static func signature(_ url: URL) throws -> String {
        let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
        let handle = try FileHandle(forReadingFrom: url); defer { try? handle.close() }
        var digest = SHA256(); digest.update(data: Data("alvo-media-v1\n\(size)\n".utf8))
        var total = 0
        while total < size {
            let length = min(1_048_576, size - total)
            var chunk = Data()
            while chunk.count < length {
                guard let data = try handle.read(upToCount: length - chunk.count), !data.isEmpty else { throw CaptureFileError.invalid("A leitura de um arquivo local foi interrompida.") }
                chunk.append(data)
            }
            digest.update(data: Data(SHA256.hash(data: chunk))); total += chunk.count
        }
        guard (try handle.read(upToCount: 1))?.isEmpty != false else { throw CaptureFileError.invalid("O arquivo local mudou durante a conferência.") }
        return digest.finalize().map { String(format: "%02x", $0) }.joined()
    }

    func inventory() throws -> [Int] {
        var sizes = Set<Int>()
        for folder in folders where folder.lastPathComponent != "VideoExportInputs" {
            for file in try children(folder) where ["mp4", "mov", "webm", "wav", "m4a", "mp3", "ogg"].contains(file.pathExtension.lowercased()) {
                if try regular(file), scope(record(file.deletingPathExtension().appendingPathExtension("json"))) == nil { sizes.insert(try bytes(file)) }
            }
        }
        return sizes.sorted()
    }

    func purge(uid: String, eraseDevice: Bool, claims: [MediaClaim]) throws -> [String: Int] {
        guard !uid.isEmpty && uid.count <= 256 else { throw CaptureFileError.invalid("Conta inválida para limpeza local.") }
        var removed = 0, unassigned = 0
        var candidates: [String: Set<String?>] = [:]
        for claim in claims {
            guard claim.signature.count == 64, claim.bytes >= 0 else { continue }
            let owner = try Self.scopeOwner(claim.scope)
            candidates["\(claim.bytes):\(claim.signature)", default: []].insert(owner)
        }
        for folder in folders {
            let files = try children(folder)
            if eraseDevice {
                for file in files { try manager.removeItem(at: file); removed += 1 }
                continue
            }
            if folder.lastPathComponent == "VideoExportInputs" {
                for directory in files {
                    let values = try directory.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
                    guard values.isDirectory == true, values.isSymbolicLink != true else { continue }
                    guard let scope = scope(record(directory.appendingPathComponent("ownership.json"))), let owner = try? Self.scopeOwner(scope) else { unassigned += 1; continue }
                    if owner == uid { try manager.removeItem(at: directory); removed += 1 }
                }
                continue
            }
            var removedJournals = Set<URL>()
            for file in files where file.pathExtension != "json" {
                guard try regular(file) else { continue }
                let journal = file.deletingPathExtension().appendingPathExtension("json")
                let savedScope = scope(record(journal))
                if let savedScope {
                    let owner: String?
                    do { owner = try Self.scopeOwner(savedScope) } catch { unassigned += 1; continue }
                    if owner == uid { try manager.removeItem(at: file); removed += 1; removedJournals.insert(journal) }
                } else {
                    let length = try bytes(file)
                    guard claims.contains(where: { $0.bytes == length }) else { unassigned += 1; continue }
                    let signature = try Self.signature(file)
                    if candidates["\(length):\(signature)"] == Set([uid as String?]) {
                        try manager.removeItem(at: file); removed += 1; removedJournals.insert(journal)
                    } else { unassigned += 1 }
                }
            }
            for journal in removedJournals where manager.fileExists(atPath: journal.path) {
                // A take can contain MOV + MP4. Keep the journal if either file remains.
                let stem = journal.deletingPathExtension().lastPathComponent
                let remaining = try children(folder).contains { $0.pathExtension != "json" && $0.deletingPathExtension().lastPathComponent == stem }
                if !remaining { try manager.removeItem(at: journal) }
            }
            for file in try children(folder) where file.pathExtension == "json" {
                if let savedScope = scope(record(file)), (try? Self.scopeOwner(savedScope)) == uid {
                    let stem = file.deletingPathExtension().lastPathComponent
                    if !(try children(folder)).contains(where: { $0.pathExtension != "json" && $0.deletingPathExtension().lastPathComponent == stem }) { try manager.removeItem(at: file) }
                }
            }
        }
        return ["removed": removed, "unassigned": unassigned]
    }
}
