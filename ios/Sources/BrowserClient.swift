import Observation
import SwiftUI
import UIKit

struct ProxyAddress: Decodable, Identifiable, Equatable {
    let id: String
    let ip: String
    let at: Double

    var date: Date { Date(timeIntervalSince1970: at / 1000) }
}

private struct ServerMessage: Decodable {
    let type: String
    var beat: Bool?
    var width: Double?
    var height: Double?
    var url: String?
    var message: String?
    var running: Bool?
    var server: String?
    var on: Bool?
    var ip: String?
    var canRotate: Bool?
    var current: String?
    var ips: [ProxyAddress]?
    var ping: Int?
    var fps: Int?
    var kbps: Int?
    var load: Int?
}

struct ConnectionStats: Equatable {
    let ping: Int
    let fps: Int
    let kbps: Int
    let load: Int
}

@MainActor
@Observable
final class BrowserClient {
    enum Status: Equatable { case needsSetup, connecting, connected, failed(String) }

    private(set) var status: Status = .needsSetup
    private(set) var stats: ConnectionStats?
    /// The size of the remote screen, in the points that taps are sent in.
    private(set) var screen = CGSize(width: 500, height: 900)
    private(set) var proxy: String?
    private(set) var proxyBusy = false
    private(set) var proxyOn = false
    private(set) var canRotate = false
    private(set) var addresses: [ProxyAddress] = []
    private(set) var currentAddress: String?
    private(set) var proxyResult: String?
    var notice: String?
    var pageToOpen: URL?

    @ObservationIgnored let video = VideoOutput()
    @ObservationIgnored private var askedForPicture = Date.distantPast
    @ObservationIgnored private var socket: URLSessionWebSocketTask?
    @ObservationIgnored private var receiver: Task<Void, Never>?
    @ObservationIgnored private var lastHeard = ContinuousClock.now
    @ObservationIgnored private var beats = false
    @ObservationIgnored private var wantedSize: CGSize?
    @ObservationIgnored private var resizeTask: Task<Void, Never>?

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
                self?.beats = false
                self?.lastHeard = .now
                task.resume()
                // A phone that changes network can keep a dead connection open for minutes. The server speaks
                // every 2 seconds, so a longer silence means starting again.
                let watch = Task { [weak self] in
                    while !Task.isCancelled {
                        try? await Task.sleep(for: .seconds(1))
                        guard let self, !Task.isCancelled else { return }
                        if self.lastHeard.duration(to: .now) > .seconds(self.beats ? 6 : 15), self.beats || self.status != .connected {
                            task.cancel(with: .goingAway, reason: nil)
                            return
                        }
                    }
                }
                defer { watch.cancel() }
                do {
                    while true {
                        let message = try await task.receive()
                        guard let self, !Task.isCancelled else { return }
                        delay = 1
                        self.lastHeard = .now
                        self.handle(message)
                    }
                } catch {
                    task.cancel(with: .goingAway, reason: nil)
                    guard let self, !Task.isCancelled else { return }
                    let refused = (task.response as? HTTPURLResponse)?.statusCode == 401
                    // The first loss only shows "Connecting" over the last picture.
                    self.status = refused ? .failed("The server refused the token.")
                        : self.status == .connected ? .connecting : .failed(error.localizedDescription)
                    self.proxyBusy = false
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
        stats = nil
        video.reset()
    }

    func send(_ type: String, _ values: [String: Any] = [:]) {
        guard let socket, status == .connected else { return }
        var body = values
        body["type"] = type
        guard let data = try? JSONSerialization.data(withJSONObject: body) else { return }
        socket.send(.string(String(decoding: data, as: UTF8.self))) { _ in }
    }

    func send(_ type: String, at point: CGPoint, _ values: [String: Any] = [:]) {
        send(type, values.merging(["x": Double(point.x), "y": Double(point.y)]) { $1 })
    }

    func command(_ name: String) { send("command", ["name": name]) }

    /// Gives the remote screen the shape of the space it has here.
    func resize(to size: CGSize) {
        guard size.width > 50, size.height > 50, size != wantedSize else { return }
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
            handleVideo(data)
        case .string(let text):
            guard let message = try? JSONDecoder().decode(ServerMessage.self, from: Data(text.utf8)) else { return }
            handle(message)
        @unknown default:
            break
        }
    }

    /// One byte says what it is, four give its number, and the rest is the picture.
    private func handleVideo(_ data: Data) {
        guard data.count > 5 else { return }
        let bytes = data.prefix(5).map { UInt32($0) }
        let number = bytes[1] << 24 | bytes[2] << 16 | bytes[3] << 8 | bytes[4]
        let body = data.dropFirst(5)
        switch bytes[0] {
        case 1:
            video.configure(Data(body))
        case 2, 3:
            // Confirming each picture tells the server how fast this connection is.
            send("ack", ["n": Int(number)])
            if !video.show(Data(body), isFull: bytes[0] == 2), Date().timeIntervalSince(askedForPicture) > 1 {
                askedForPicture = Date()
                send("picture")
            }
        default:
            notice = "This server is too old for the app. Run the setup script on the VPS again."
        }
    }

    private func handle(_ message: ServerMessage) {
        switch message.type {
        case "screen":
            beats = message.beat ?? false
            if let width = message.width, let height = message.height, width > 0, height > 0 {
                screen = CGSize(width: width, height: height)
            }
        case "stats":
            stats = ConnectionStats(ping: message.ping ?? 0, fps: message.fps ?? 0, kbps: message.kbps ?? 0, load: message.load ?? 0)
        case "pageAddress":
            pageToOpen = message.url.flatMap { URL(string: $0) }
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
        default:
            break
        }
    }
}
