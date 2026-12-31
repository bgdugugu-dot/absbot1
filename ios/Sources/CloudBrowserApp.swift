import SwiftUI

@main
struct CloudBrowserApp: App {
    @StateObject private var client = BrowserClient()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environmentObject(client)
                .onAppear { client.connectIfNeeded() }
                .onChange(of: phase) { new in
                    switch new {
                    case .active: client.connectIfNeeded()
                    case .background: client.disconnect()
                    default: break
                    }
                }
        }
    }
}
