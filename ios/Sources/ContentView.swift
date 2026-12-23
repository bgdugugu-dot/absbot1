import SwiftUI
import UIKit

struct ContentView: View {
    private enum Sheet: String, Identifiable { case chat, tabs, settings; var id: String { rawValue } }

    @Environment(BrowserClient.self) private var client
    @Environment(\.openURL) private var openURL
    @State private var sheet: Sheet?
    @State private var address = ""
    @State private var typing = false
    @FocusState private var editingAddress: Bool

    var body: some View {
        VStack(spacing: 0) {
            addressBar
            Divider()
            page
            if client.aiRunning { controlBar }
            Divider()
            toolbar
        }
        .background {
            KeyboardView(isActive: $typing,
                         onText: { client.send("text", ["text": $0]) },
                         onKey: { client.send("key", ["key": $0]) })
                .frame(width: 1, height: 1)
        }
        .sheet(item: $sheet) { sheet in
            switch sheet {
            case .chat: ChatView()
            case .tabs: TabsView()
            case .settings: SettingsView()
            }
        }
        .onChange(of: client.currentTab?.url, initial: true) { _, url in
            if !editingAddress { address = shown(url) }
        }
        .onChange(of: client.canTouch) { _, can in if !can { typing = false } }
        .task(id: client.notice) {
            guard client.notice != nil else { return }
            try? await Task.sleep(for: .seconds(4))
            if !Task.isCancelled { client.notice = nil }
        }
    }

    private func shown(_ url: String?) -> String { url == "about:blank" ? "" : url ?? "" }

    private var addressBar: some View {
        HStack(spacing: 12) {
            TextField("Search or enter address", text: $address)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .keyboardType(.webSearch)
                .submitLabel(.go)
                .focused($editingAddress)
                .onSubmit { client.send("navigate", ["url": address]) }
                .padding(.horizontal, 12)
                .padding(.vertical, 9)
                .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 10))
                .disabled(!client.canTouch)
            Button("Reload", systemImage: "arrow.clockwise") { client.send("reload") }
                .disabled(!client.canTouch)
            Button("Open in Safari", systemImage: "safari") {
                if let url = client.currentTab.flatMap({ URL(string: $0.url) }) { openURL(url) }
            }
            .disabled(client.currentTab?.url.hasPrefix("http") != true)
        }
        .labelStyle(.iconOnly)
        .padding(.horizontal)
        .padding(.vertical, 8)
    }

    private var page: some View {
        PageView()
            .overlay { statusView }
            .overlay {
                if client.proxyBusy, client.status == .connected {
                    ProgressView("Changing IP address")
                        .padding()
                        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
                }
            }
            .overlay(alignment: .bottom) {
                if let notice = client.notice {
                    Text(notice)
                        .font(.callout)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .background(.regularMaterial, in: Capsule())
                        .padding()
                }
            }
    }

    @ViewBuilder private var statusView: some View {
        switch client.status {
        case .connected:
            EmptyView()
        case .connecting:
            ProgressView("Connecting")
                .padding()
                .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
        case .needsSetup:
            ContentUnavailableView {
                Label("Connect your VPS", systemImage: "server.rack")
            } description: {
                Text("Enter the server address and access token.")
            } actions: {
                Button("Open Settings") { sheet = .settings }.buttonStyle(.borderedProminent)
            }
            .background(Color(.systemBackground))
        case .failed(let reason):
            ContentUnavailableView {
                Label("Not Connected", systemImage: "wifi.exclamationmark")
            } description: {
                Text(reason + "\nCheck the address and that the VPS is running.")
            } actions: {
                Button("Try Again") { client.connect() }.buttonStyle(.borderedProminent)
                Button("Open Settings") { sheet = .settings }
            }
            .background(Color(.systemBackground))
        }
    }

    private var controlBar: some View {
        HStack {
            Text(client.humanControl ? "You have control" : client.aiWaiting ? "The AI is waiting for you" : "The AI is working")
                .font(.subheadline)
            Spacer()
            Button(client.humanControl ? "Hand Back" : "Take Control") {
                client.send("control", ["on": !client.humanControl])
            }
            .buttonStyle(.borderedProminent)
            Button("Stop", role: .destructive) { client.send("agentStop") }
                .buttonStyle(.bordered)
        }
        .padding(.horizontal)
        .padding(.vertical, 8)
        .background(Color(.secondarySystemBackground))
    }

    private var toolbar: some View {
        HStack {
            Button("Back", systemImage: "chevron.left") { client.send("back") }.disabled(!client.canTouch)
            Spacer()
            Button("Forward", systemImage: "chevron.right") { client.send("forward") }.disabled(!client.canTouch)
            Spacer()
            Button("Keyboard", systemImage: typing ? "keyboard.chevron.compact.down" : "keyboard") { typing.toggle() }
                .disabled(!client.canTouch)
                .contextMenu {
                    Button("Paste", systemImage: "doc.on.clipboard") {
                        if let text = UIPasteboard.general.string { client.send("text", ["text": text]) }
                    }
                }
            Spacer()
            if client.aiAvailable {
                Button("AI", systemImage: client.aiWaiting ? "sparkles.rectangle.stack.fill" : "sparkles") { typing = false; sheet = .chat }
                Spacer()
            }
            if client.canRotate {
                // Tap for a new address, hold to go back to an earlier one.
                Menu {
                    Button(client.proxyOn ? "Turn Off Proxy" : "Turn On Proxy", systemImage: "power") {
                        client.send("proxySwitch", ["on": !client.proxyOn])
                    }
                    Section("Previous IPs") { AddressPicker() }
                } label: {
                    Label("New IP", systemImage: "arrow.triangle.2.circlepath")
                        .foregroundStyle(client.proxyOn ? Color.accentColor : Color.secondary)
                } primaryAction: {
                    client.send("proxyNew")
                }
                .disabled(client.proxyBusy || client.aiRunning)
                Spacer()
            }
            Button("Tabs", systemImage: "square.on.square") { typing = false; sheet = .tabs }
            Spacer()
            Button("Settings", systemImage: "gearshape") { typing = false; sheet = .settings }
        }
        .labelStyle(.iconOnly)
        .font(.title3)
        .padding(.horizontal, 20)
        .padding(.vertical, 12)
    }
}
