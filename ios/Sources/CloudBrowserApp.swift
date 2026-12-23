import SwiftUI

@main
struct CloudBrowserApp: App {
    @State private var client = BrowserClient()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environment(client)
                .onChange(of: phase, initial: true) { _, new in
                    switch new {
                    case .active: client.connectIfNeeded()
                    case .background: client.disconnect()
                    default: break
                    }
                }
        }
    }
}
