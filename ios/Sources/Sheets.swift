import SwiftUI

struct ChatView: View {
    @Environment(BrowserClient.self) private var client
    @State private var draft = ""

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if !client.aiAvailable {
                    ContentUnavailableView("AI Is Off", systemImage: "sparkles",
                                           description: Text("Set ANTHROPIC_API_KEY on the server to use it."))
                } else {
                    messages
                    input
                }
            }
            .navigationTitle("AI")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    if client.aiRunning {
                        Button("Stop", role: .destructive) { client.send("agentStop") }
                    } else {
                        Button("Clear") { client.send("agentReset") }.disabled(client.chat.isEmpty)
                    }
                }
            }
        }
        // The page stays visible and usable behind the half-height sheet.
        .presentationDetents([.medium, .large])
        .presentationBackgroundInteraction(.enabled(upThrough: .medium))
    }

    private var messages: some View {
        ScrollViewReader { reader in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 10) {
                    ForEach(client.chat) { item in row(item).id(item.id) }
                }
                .padding()
            }
            .onChange(of: client.chat.last?.id, initial: true) { _, last in
                if let last { withAnimation { reader.scrollTo(last, anchor: .bottom) } }
            }
        }
    }

    @ViewBuilder private func row(_ item: ChatItem) -> some View {
        switch item.event {
        case "user":
            Text(item.text)
                .padding(10)
                .background(Color.accentColor.opacity(0.15), in: RoundedRectangle(cornerRadius: 12))
                .frame(maxWidth: .infinity, alignment: .trailing)
        case "action":
            Text(item.text).font(.caption.monospaced()).foregroundStyle(.secondary).lineLimit(1)
        case "question":
            Label(item.text, systemImage: "questionmark.circle.fill").fontWeight(.semibold)
        default:
            Text(item.text).textSelection(.enabled)
        }
    }

    private var input: some View {
        HStack(alignment: .bottom) {
            TextField(client.aiWaiting ? "Your answer" : "What should it do?", text: $draft, axis: .vertical)
                .lineLimit(1...5)
                .textFieldStyle(.roundedBorder)
            Button("Send", systemImage: "arrow.up.circle.fill") {
                client.send("agent", ["text": draft])
                draft = ""
            }
            .labelStyle(.iconOnly)
            .font(.title2)
            .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || (client.aiRunning && !client.aiWaiting))
        }
        .padding()
    }
}

/// Earlier addresses, newest first, with a mark on the one in use.
struct AddressPicker: View {
    @Environment(BrowserClient.self) private var client

    var body: some View {
        ForEach(client.addresses) { address in
            Button {
                client.send("proxyUse", ["id": address.id])
            } label: {
                if client.proxyOn, address.id == client.currentAddress {
                    Label(address.ip, systemImage: "checkmark")
                } else {
                    Text(address.ip)
                    Text(address.date, format: .relative(presentation: .named))
                }
            }
            .disabled(client.proxyOn && address.id == client.currentAddress)
        }
    }
}

struct TabsView: View {
    @Environment(BrowserClient.self) private var client
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                ForEach(client.tabs) { tab in
                    Button {
                        client.send("selectTab", ["id": tab.id])
                        dismiss()
                    } label: {
                        HStack {
                            VStack(alignment: .leading) {
                                Text(tab.name).lineLimit(1)
                                Text(tab.url).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                            }
                            Spacer()
                            if tab.id == client.activeTab { Image(systemName: "checkmark") }
                        }
                    }
                    .tint(.primary)
                }
                .onDelete { rows in rows.forEach { client.send("closeTab", ["id": client.tabs[$0].id]) } }
            }
            .navigationTitle("Tabs")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                Button("New Tab", systemImage: "plus") { client.send("newTab"); dismiss() }
            }
            .disabled(!client.canTouch)
        }
        .presentationDetents([.medium, .large])
    }
}

struct SettingsView: View {
    @Environment(BrowserClient.self) private var client
    @Environment(\.dismiss) private var dismiss
    @State private var server = Credentials.server
    @State private var token = Credentials.token
    @State private var proxy = ""

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("vps-xxxx.vps.ovh.net", text: $server)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    SecureField("Access token", text: $token)
                } footer: {
                    Text("Use the address and token that the setup script printed on your VPS.")
                }
                if client.status == .connected { proxySection }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        Credentials.server = server
                        Credentials.token = token.trimmingCharacters(in: .whitespacesAndNewlines)
                        client.connect()
                        dismiss()
                    }
                    .disabled(server.isEmpty || token.isEmpty)
                }
            }
        }
    }

    private var proxySection: some View {
        Section {
            if let current = client.proxy {
                Toggle("Use Proxy", isOn: Binding(
                    get: { client.proxyOn },
                    set: { client.send("proxySwitch", ["on": $0]) }
                ))
                .disabled(client.proxyBusy)
                LabeledContent("Address", value: current)
            }
            if client.canRotate {
                Button("New IP") { client.send("proxyNew") }.disabled(client.proxyBusy)
                if client.addresses.count > 1 {
                    Menu("Previous IPs") { AddressPicker() }.disabled(client.proxyBusy)
                }
            }
            TextField("host:port:user:password", text: $proxy)
                .keyboardType(.URL)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            Button("Use This Proxy") {
                client.send("proxy", ["url": proxy])
                proxy = ""
            }
            .disabled(proxy.isEmpty || client.proxyBusy)
            if client.proxy != nil {
                Button("Remove Proxy", role: .destructive) { client.send("proxy", ["url": ""]) }
                    .disabled(client.proxyBusy)
            }
            if client.proxyBusy {
                HStack { ProgressView(); Text("Testing the connection") }
            } else if let result = client.proxyResult {
                Text(result).font(.callout)
            }
        } header: {
            Text("Proxy")
        } footer: {
            Text("HTTP, HTTPS, or SOCKS5 without a password. The browser restarts and reopens your tabs.")
        }
    }
}
