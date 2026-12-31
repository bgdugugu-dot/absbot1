import SwiftUI

/// Earlier addresses, newest first, with a mark on the one in use.
struct AddressPicker: View {
    @EnvironmentObject private var client: BrowserClient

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

struct SettingsView: View {
    @EnvironmentObject private var client: BrowserClient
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
                } header: {
                    Text("Server")
                } footer: {
                    Text("Use the address and token that the setup script printed on your VPS.")
                }
                if client.status == .connected { proxySection }
                if let stats = client.stats {
                    Section("Connection") {
                        LabeledContent("Delay", value: "\(stats.ping) ms")
                        LabeledContent("Pictures", value: "\(stats.fps) per second")
                        LabeledContent("Data", value: "\((Double(stats.kbps) / 1000).formatted(.number.precision(.fractionLength(1)))) Mb/s")
                        LabeledContent("VPS load", value: "\(stats.load)%")
                    }
                }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        let newToken = token.trimmingCharacters(in: .whitespacesAndNewlines)
                        if server != Credentials.server || newToken != Credentials.token || client.status != .connected {
                            Credentials.server = server
                            Credentials.token = newToken
                            client.connect()
                        }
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
                LabeledContent("Address", value: current)
            }
            if client.canRotate {
                Button("New IP") { client.send("proxyNew") }
                if client.addresses.count > 1 {
                    Menu("Previous IPs") { AddressPicker() }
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
            .disabled(proxy.isEmpty)
            if client.proxy != nil {
                Button("Remove Proxy", role: .destructive) { client.send("proxy", ["url": ""]) }
            }
            if client.proxyBusy {
                HStack { ProgressView(); Text("Testing the connection") }
            } else if let result = client.proxyResult {
                Text(result).font(.callout)
            }
        } header: {
            Text("Proxy")
        } footer: {
            Text("HTTP, HTTPS or SOCKS5. Pages stay open when the address changes.")
        }
        .disabled(client.proxyBusy)
    }
}
