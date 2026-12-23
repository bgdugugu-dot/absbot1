import Observation
import SwiftUI
import UIKit

struct BrowserTab: Decodable, Identifiable, Equatable {
    let id: Int
    let url: String
    let title: String

    var name: String { title.isEmpty ? (url == "about:blank" ? "New tab" : url) : title }
}

struct ProxyAddress: Decodable, Identifiable, Equatable {
    let id: String
    let ip: String
    let at: Double

    var date: Date { Date(timeIntervalSince1970: at / 1000) }
}

struct ChatItem: Identifiable, Equatable {
    let id = UUID()
    let event: String
    let text: String
}

private struct ServerMessage: Decodable {
    struct Size: Decodable { let width: Double; let height: Double }
    struct Item: Decodable { let event: String; let text: String? }

    let type: String
    var active: Int?
    var tabs: [BrowserTab]?
    var viewport: Size?
    var event: String?
    var text: String?
    var message: String?
    var items: [Item]?
    var available: Bool?
    var running: Bool?
    var humanControl: Bool?
    var waiting: Bool?
    var server: String?
    var ip: String?
    var on: Bool?
    var canRotate: Bool?
    var current: String?
    var ips: [ProxyAddress]?
}

@MainActor
@Observable
final class BrowserClient {
    enum Status: Equatable { case needsSetup, connecting, connected, failed(String) }

    private(set) var status: Status = .needsSetup
    private(set) var frame: UIImage?
    private(set) var tabs: [BrowserTab] = []
    private(set) var activeTab: Int?
    private(set) var viewport = CGSize(width: 390, height: 700)
    private(set) var chat: [ChatItem] = []
    private(set) var aiAvailable = false
    private(set) var aiRunning = false
    private(set) var aiWaiting = false
    private(set) var humanControl = false
    private(set) var proxy: String?
    private(set) var proxyBusy = false
    private(set) var proxyOn = false
    private(set) var canRotate = false
    private(set) var addresses: [ProxyAddress] = []
    private(set) var currentAddress: String?
    private(set) var proxyResult: String?
    var notice: String?

    @ObservationIgnored private var socket: URLSessionWebSocketTask?
    @ObservationIgnored private var receiver: Task<Void, Never>?
    @ObservationIgnored private var wantedSize: CGSize?
    @ObservationIgnored private var resizeTask: Task<Void, Never>?

    var currentTab: BrowserTab? { tabs.first { $0.id == activeTab } }
    var canTouch: Bool { !aiRunning || humanControl }

    func connectIfNeeded() {
        if receiver == nil { connect() }
    }

    func connect() {
        disconnect()
        guard let url = Credentials.socketURL, !Credentials.token.isEmpty else {
            status = .needsSetup
            return
        }
        var request = URLRequest(url: url)
        request.setValue("Bearer \(Credentials.token)", forHTTPHeaderField: "Authorization")
        status = .connecting
        receiver = Task { [weak self] in
            var delay = 1.0
            while !Task.isCancelled {
                let task = URLSession.shared.webSocketTask(with: request)
                task.maximumMessageSize = 16 * 1024 * 1024
                self?.socket = task
                task.resume()
                do {
                    while true {
                        let message = try await task.receive()
                        guard let self, !Task.isCancelled else { return }
                        delay = 1
                        self.handle(message)
                    }
                } catch {
                    task.cancel(with: .goingAway, reason: nil)
                    guard let self, !Task.isCancelled else { return }
                    let refused = (task.response as? HTTPURLResponse)?.statusCode == 401
                    self.status = .failed(refused ? "The server refused the token." : error.localizedDescription)
                    if refused { return }
                }
                try? await Task.sleep(for: .seconds(delay))
                delay = min(delay * 2, 15)
            }
        }
    }

    func disconnect() {
        receiver?.cancel()
        receiver = nil
        socket?.cancel(with: .goingAway, reason: nil)
        socket = nil
    }

    func send(_ type: String, _ values: [String: Any] = [:]) {
        guard let socket, status == .connected else { return }
        var body = values
        body["type"] = type
        guard let data = try? JSONSerialization.data(withJSONObject: body) else { return }
        socket.send(.string(String(decoding: data, as: UTF8.self))) { _ in }
    }

    /// Makes the remote page the size of the space it has on screen.
    func resize(to size: CGSize) {
        guard size.width > 50, size.height > 50 else { return }
        wantedSize = size
        resizeTask?.cancel()
        resizeTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled else { return }
            self?.sendSize()
        }
    }

    private func sendSize() {
        guard let size = wantedSize else { return }
        send("resize", ["width": Double(size.width), "height": Double(size.height)])
    }

    private func handle(_ message: URLSessionWebSocketTask.Message) {
        if status != .connected {
            status = .connected
            sendSize()
        }
        switch message {
        case .data(let data):
            if let image = UIImage(data: data) { frame = image }
        case .string(let text):
            guard let message = try? JSONDecoder().decode(ServerMessage.self, from: Data(text.utf8)) else { return }
            handle(message)
        @unknown default:
            break
        }
    }

    private func handle(_ message: ServerMessage) {
        switch message.type {
        case "state":
            tabs = message.tabs ?? []
            activeTab = message.active
            if let size = message.viewport { viewport = CGSize(width: size.width, height: size.height) }
        case "history":
            chat = (message.items ?? []).map { ChatItem(event: $0.event, text: $0.text ?? "") }
        case "proxy":
            proxy = message.server
            proxyOn = message.on ?? false
            canRotate = message.canRotate ?? false
            addresses = message.ips ?? []
            currentAddress = message.current
            proxyResult = message.message ?? message.ip.map { "Websites now see \($0)." }
            let finished = proxyBusy && message.running != true
            proxyBusy = message.running ?? false
            if finished { notice = proxyResult }
        case "error":
            notice = message.message
        case "agent":
            switch message.event {
            case "status":
                aiAvailable = message.available ?? false
                aiRunning = message.running ?? false
                aiWaiting = message.waiting ?? false
                humanControl = message.humanControl ?? false
            case "reset":
                chat = []
            case let event?:
                chat.append(ChatItem(event: event, text: message.text ?? ""))
            case nil:
                break
            }
        default:
            break
        }
    }
}
