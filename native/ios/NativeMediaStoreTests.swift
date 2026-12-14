import Foundation

/// Runs on macOS against disposable files only; never points at an installed app container.
@main struct NativeMediaStoreTests {
    static func main() throws {
        let manager = FileManager.default
        let root = manager.temporaryDirectory.appendingPathComponent("alvo-media-test-\(UUID().uuidString)")
        try manager.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? manager.removeItem(at: root) }
        let support = root.appendingPathComponent("support"), caches = root.appendingPathComponent("caches")
        let store = NativeMediaStore(support: support, caches: caches)
        func check(_ condition: @autoclosure () throws -> Bool, _ name: String) throws {
            if try !condition() { throw CaptureFileError.invalid("Failed: \(name)") }
            print("PASS \(name)")
        }
        func file(_ folder: String, _ name: String, _ text: String, _ scope: String? = nil) throws -> URL {
            let parent = (folder == "compartilhamentos" ? caches : support).appendingPathComponent(folder)
            try manager.createDirectory(at: parent, withIntermediateDirectories: true)
            let url = parent.appendingPathComponent(name)
            try manager.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data(text.utf8).write(to: url)
            if let scope { try JSONSerialization.data(withJSONObject: ["scope": scope]).write(to: url.deletingPathExtension().appendingPathExtension("json")) }
            return url
        }
        let alice = "[\"alice\",null]", bob = "[\"bob\",null]", guest = "[null,null]"
        let original = try file("CameraTakes", "original.mov", "original", alice)
        let converted = try file("CameraTakes", "original.mp4", "converted")
        let another = try file("VideoExports", "bob.mp4", "private bob", bob)
        let anonymous = try file("VideoExports", "guest.mp4", "private guest", guest)
        let legacy = try file("VideoExports", "legacy.mp4", "alice legacy")
        let duplicate = try file("compartilhamentos", "duplicate.mp4", "shared")
        let unknown = try file("VideoExports", "unknown.mp4", "unknown")
        let falseSizeMatch = try file("VideoExports", "same-size.mp4", "fakefakefake")
        let temporary = try file("VideoExportInputs", "alice-job/ownership.json", "{\"scope\":\"[\\\"alice\\\",null]\"}")
        let anotherTemporary = try file("VideoExportInputs", "bob-job/ownership.json", "{\"scope\":\"[\\\"bob\\\",null]\"}")
        let outside = root.appendingPathComponent("user-files.mp4")
        try Data("never touch".utf8).write(to: outside)
        let link = support.appendingPathComponent("VideoExports/external.mp4")
        try manager.createSymbolicLink(at: link, withDestinationURL: outside)
        let claims = [MediaClaim(signature: try NativeMediaStore.signature(legacy), scope: alice, bytes: 12),
                      MediaClaim(signature: try NativeMediaStore.signature(duplicate), scope: alice, bytes: 6),
                      MediaClaim(signature: try NativeMediaStore.signature(duplicate), scope: bob, bytes: 6)]
        let inventory = try store.inventory()
        try check(inventory.contains(12) && inventory.contains(6), "legacy inventory")
        let result = try store.purge(uid: "alice", eraseDevice: false, claims: claims)
        try check(result["removed"] == 4, "only three owned movies and one staging directory removed")
        try check(!manager.fileExists(atPath: original.path) && !manager.fileExists(atPath: converted.path), "original and converted take removed together")
        try check(!manager.fileExists(atPath: legacy.path), "legacy content proof")
        try check(manager.fileExists(atPath: another.path) && manager.fileExists(atPath: anonymous.path), "other account and guest preserved")
        try check(manager.fileExists(atPath: duplicate.path), "ambiguous duplicate preserved")
        try check(manager.fileExists(atPath: falseSizeMatch.path) && manager.fileExists(atPath: unknown.path), "size alone never proves ownership")
        try check(!manager.fileExists(atPath: temporary.path) && manager.fileExists(atPath: anotherTemporary.path), "staging ownership")
        try check(manager.fileExists(atPath: outside.path), "external user file preserved")
        let activity = NativeMediaActivity()
        try check(activity.begin("capture") && !activity.beginDeletion(), "active capture blocks deletion")
        activity.end("capture")
        try check(activity.beginDeletion() && !activity.begin("export"), "deletion blocks new export")
        activity.endDeletion(); try check(activity.begin("export"), "export can resume after deletion")
        _ = try store.purge(uid: "alice", eraseDevice: true, claims: [])
        try check(manager.fileExists(atPath: outside.path) && !manager.fileExists(atPath: another.path), "explicit app media erasure remains inside app folders")
        print("Native media filesystem checks complete")
    }
}
