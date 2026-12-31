import Foundation
import Security

/// The address is a normal setting; the token is kept in the Keychain.
enum Credentials {
    private static let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "CloudBrowser",
        kSecAttrAccount as String: "token",
    ]

    static var server: String {
        get { UserDefaults.standard.string(forKey: "server") ?? "" }
        set { UserDefaults.standard.set(newValue, forKey: "server") }
    }

    static var token: String {
        get {
            #if DEBUG
            if ProcessInfo.processInfo.environment["CB_TEST_SERVER"] != nil { return "test" }
            #endif
            var item: CFTypeRef?
            let read = query.merging([kSecReturnData as String: true]) { $1 }
            guard SecItemCopyMatching(read as CFDictionary, &item) == errSecSuccess,
                  let data = item as? Data else { return "" }
            return String(decoding: data, as: UTF8.self)
        }
        set {
            SecItemDelete(query as CFDictionary)
            guard !newValue.isEmpty else { return }
            let add = query.merging([
                kSecValueData as String: Data(newValue.utf8),
                kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
            ]) { $1 }
            SecItemAdd(add as CFDictionary, nil)
        }
    }

    /// Accepts "host.ts.net" or "https://host.ts.net" and returns the wss address.
    static var socketURL: URL? {
        #if DEBUG
        if let test = ProcessInfo.processInfo.environment["CB_TEST_SERVER"] { return URL(string: test) }
        #endif
        var text = server.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return nil }
        if !text.contains("://") { text = "https://" + text }
        guard var parts = URLComponents(string: text), parts.host != nil else { return nil }
        parts.scheme = "wss"
        return parts.url
    }
}
