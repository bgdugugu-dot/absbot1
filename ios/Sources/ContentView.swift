import SwiftUI
import UIKit

struct ContentView: View {
    @EnvironmentObject private var client: BrowserClient
    @Environment(\.openURL) private var openURL
    @State private var showSettings = false
    @State private var typing = false
    @AppStorage("touchMode") private var touchMode = false

    var body: some View {
        VStack(spacing: 0) {
            ScreenView(typing: $typing, touchMode: touchMode)
                .overlay { statusView }
                .overlay { busyView }
                .overlay(alignment: .bottom) { noticeView }
            Divider()
            if typing { keyRow }
            toolbar
        }
        .sheet(isPresented: $showSettings) { SettingsView() }
        .onChange(of: client.pageToOpen) { url in
            guard let url else { return }
            client.pageToOpen = nil
            openURL(url)
        }
        .task(id: client.notice) {
            guard client.notice != nil else { return }
            try? await Task.sleep(for: .seconds(4))
            if !Task.isCancelled { client.notice = nil }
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
            EmptyState {
                Label("Connect your VPS", systemImage: "server.rack")
            } description: {
                Text("Enter the server address and access token.")
            } actions: {
                Button("Open Settings") { showSettings = true }.buttonStyle(.borderedProminent)
            }
            .background(Color(.systemBackground))
        case .failed(let reason):
            EmptyState {
                Label("Not Connected", systemImage: "wifi.exclamationmark")
            } description: {
                Text(reason + "\nCheck the address and that the VPS is running.")
            } actions: {
                Button("Try Again") { client.connect() }.buttonStyle(.borderedProminent)
                Button("Open Settings") { showSettings = true }
            }
            .background(Color(.systemBackground))
        }
    }

    @ViewBuilder private var busyView: some View {
        if client.proxyBusy, client.status == .connected {
            ProgressView("Changing IP address")
                .padding()
                .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
        }
    }

    @ViewBuilder private var noticeView: some View {
        if let notice = client.notice {
            Text(notice)
                .font(.callout)
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 18))
                .padding()
        }
    }

    private var keyRow: some View {
        HStack {
            key("Esc", "Escape")
            key("Tab", "Tab")
            key("←", "ArrowLeft", spoken: "Left")
            key("→", "ArrowRight", spoken: "Right")
            key("↑", "ArrowUp", spoken: "Up")
            key("↓", "ArrowDown", spoken: "Down")
            Button("Paste") {
                if let text = UIPasteboard.general.string { client.send("text", ["text": text]) }
            }
            .frame(maxWidth: .infinity)
        }
        .font(.callout)
        .padding(.horizontal, 8)
        .padding(.top, 8)
    }

    private func key(_ title: String, _ name: String, spoken: String? = nil) -> some View {
        Button(title) { client.send("key", ["key": name]) }
            .frame(maxWidth: .infinity)
            .accessibilityLabel(spoken ?? title)
    }

    private var toolbar: some View {
        HStack {
            Group {
                Button("Back", icon: "chevron.left") { client.command("back") }
                Spacer()
                Button("Forward", icon: "chevron.right") { client.command("forward") }
                Spacer()
                Button("Reload", icon: "arrow.clockwise") { client.command("reload") }
                Spacer()
                Button("Keyboard", icon: typing ? "keyboard.chevron.compact.down" : "keyboard") { typing.toggle() }
                Spacer()
            }
            Button(touchMode ? "Scroll With Finger" : "Drag With Finger", icon: touchMode ? "hand.draw.fill" : "hand.draw") {
                touchMode.toggle()
                client.notice = touchMode ? "Touch mode: your finger drags, for emulators and maps" : "Normal mode: your finger scrolls"
            }
            Spacer()
            if client.canRotate {
                // Tap for a new address, hold to go back to an earlier one or turn the proxy off.
                Menu {
                    Button(client.proxyOn ? "Turn Off Proxy" : "Turn On Proxy", icon: "power") {
                        client.send("proxySwitch", ["on": !client.proxyOn])
                    }
                    Section("Previous IPs") { AddressPicker() }
                } label: {
                    Label("New IP", systemImage: "arrow.triangle.2.circlepath")
                        .foregroundStyle(client.proxyOn ? Color.accentColor : Color.secondary)
                } primaryAction: {
                    client.send("proxyNew")
                }
                .disabled(client.proxyBusy)
                Spacer()
            }
            Button("Open in Safari", icon: "safari") { client.send("pageAddress") }
            Spacer()
            Button("Settings", icon: "gearshape") { typing = false; showSettings = true }
        }
        .labelStyle(.iconOnly)
        .font(.title3)
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
    }
}
