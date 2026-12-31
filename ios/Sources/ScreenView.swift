import AVFoundation
import SwiftUI
import UIKit

/// Shows the remote screen and turns touches and keys into mouse and keyboard input.
struct ScreenView: UIViewRepresentable {
    @Environment(BrowserClient.self) private var client
    @Binding var typing: Bool

    func makeUIView(context: Context) -> RemoteScreen {
        let view = RemoteScreen()
        view.client = client
        view.show(client.video.layer)
        return view
    }

    func updateUIView(_ view: RemoteScreen, context: Context) {
        view.typing = typing
        view.client = client
        view.onTyping = { on in if typing != on { typing = on } }
        let wanted = typing
        guard wanted != view.isFirstResponder else { return }
        DispatchQueue.main.async {
            if wanted { _ = view.becomeFirstResponder() } else { _ = view.resignFirstResponder() }
        }
    }
}

final class RemoteScreen: UIView, UIKeyInput, UIGestureRecognizerDelegate {
    weak var client: BrowserClient?
    var onTyping: ((Bool) -> Void)?
    /// While the keyboard is up the remote screen keeps its size, and the picture moves up instead.
    var typing = false
    private var picture: CALayer?
    private var fullSize = CGSize.zero
    private var lastTap = CGFloat.zero
    private var shift = CGFloat.zero

    private var lastPan = CGPoint.zero
    private var unsent = CGPoint.zero
    private var lastSent = 0.0
    private var panStart = CGPoint.zero
    private var glide: Timer?
    private var holdStart = CGPoint.zero
    private var dragging = false

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .white
        clipsToBounds = true

        let tap = UITapGestureRecognizer(target: self, action: #selector(tapped))
        let pan = UIPanGestureRecognizer(target: self, action: #selector(panned))
        let hold = UILongPressGestureRecognizer(target: self, action: #selector(held))
        hold.minimumPressDuration = 0.4
        [tap, pan, hold].forEach(addGestureRecognizer)
        isAccessibilityElement = true
        accessibilityLabel = "Remote browser"
        accessibilityTraits = .allowsDirectInteraction
    }

    required init?(coder: NSCoder) { fatalError("Not used") }

    func show(_ layer: CALayer) {
        picture = layer
        self.layer.addSublayer(layer)
        setNeedsLayout()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        let covered = (typing || isFirstResponder) && bounds.width == fullSize.width && bounds.height < fullSize.height
        if covered {
            // Keeps the place that was tapped in the middle of what the keyboard leaves free.
            shift = min(max(0, lastTap - bounds.height / 2), fullSize.height - bounds.height)
        } else {
            fullSize = bounds.size
            shift = 0
        }
        picture?.frame = CGRect(x: 0, y: -shift, width: fullSize.width, height: fullSize.height)
        CATransaction.commit()
        client?.resize(to: fullSize)
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        super.touchesBegan(touches, with: event)
        glide?.invalidate()
    }

    // MARK: Positions

    private var scale: CGFloat {
        guard let screen = client?.screen else { return 1 }
        return max(0.01, min(fullSize.width / screen.width, fullSize.height / screen.height))
    }

    private func remote(_ point: CGPoint) -> CGPoint {
        guard let screen = client?.screen else { return point }
        return CGPoint(x: (point.x - (fullSize.width - screen.width * scale) / 2) / scale,
                       y: (point.y + shift - (fullSize.height - screen.height * scale) / 2) / scale)
    }

    // MARK: Touch

    @objc private func tapped(_ gesture: UITapGestureRecognizer) {
        let place = gesture.location(in: self)
        let point = remote(place)
        if !typing { lastTap = place.y }
        mark(place)
        client?.send("tap", at: point)
        // Chrome's address bar: the keyboard is always wanted there.
        if let width = client?.screen.width, (40...88).contains(point.y), point.x > 85, point.x < width - 120 { onTyping?(true) }
    }

    /// Shows at once that a tap was felt, before the remote page answers.
    private func mark(_ place: CGPoint) {
        let dot = UIView(frame: CGRect(x: place.x - 16, y: place.y - 16, width: 32, height: 32))
        dot.backgroundColor = UIColor.systemGray.withAlphaComponent(0.45)
        dot.layer.cornerRadius = 16
        dot.isUserInteractionEnabled = false
        addSubview(dot)
        UIView.animate(withDuration: 0.35, animations: { dot.alpha = 0 }, completion: { _ in dot.removeFromSuperview() })
    }

    @objc private func panned(_ gesture: UIPanGestureRecognizer) {
        let now = gesture.translation(in: self)
        switch gesture.state {
        case .began:
            panStart = remote(gesture.location(in: self))
            lastPan = .zero
            unsent = .zero
            fallthrough
        case .changed:
            add(CGPoint(x: lastPan.x - now.x, y: lastPan.y - now.y))
            lastPan = now
        case .ended:
            coast(gesture.velocity(in: self))
        default:
            break
        }
    }

    private func add(_ move: CGPoint) {
        unsent.x += move.x / scale
        unsent.y += move.y / scale
        let now = CACurrentMediaTime()
        guard now - lastSent > 0.03, unsent != .zero else { return }
        client?.send("scroll", at: panStart, ["dx": Double(unsent.x), "dy": Double(unsent.y)])
        unsent = .zero
        lastSent = now
    }

    /// Lets the page run on after a flick, as iOS does.
    private func coast(_ velocity: CGPoint) {
        var speed = velocity
        glide?.invalidate()
        glide = Timer.scheduledTimer(withTimeInterval: 1.0 / 30, repeats: true) { [weak self] timer in
            MainActor.assumeIsolated {
                guard let self, hypot(speed.x, speed.y) > 40 else { timer.invalidate(); return }
                self.add(CGPoint(x: -speed.x / 30, y: -speed.y / 30))
                speed.x *= 0.92
                speed.y *= 0.92
            }
        }
    }

    /// Hold and move drags with the mouse button down. Hold and let go opens the right-click menu.
    @objc private func held(_ gesture: UILongPressGestureRecognizer) {
        let point = gesture.location(in: self)
        switch gesture.state {
        case .began:
            holdStart = point
            dragging = false
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        case .changed:
            if !dragging, hypot(point.x - holdStart.x, point.y - holdStart.y) > 6 {
                dragging = true
                client?.send("press", at: remote(holdStart))
            }
            if dragging { client?.send("move", at: remote(point)) }
        case .ended:
            if dragging { client?.send("release", at: remote(point)) } else { client?.send("tap", at: remote(holdStart), ["button": "right"]) }
        case .cancelled, .failed:
            if dragging { client?.send("release", at: remote(point)) }
        default:
            break
        }
    }

    // MARK: Keyboard

    var autocorrectionType: UITextAutocorrectionType = .no
    var autocapitalizationType: UITextAutocapitalizationType = .none
    var spellCheckingType: UITextSpellCheckingType = .no
    var smartQuotesType: UITextSmartQuotesType = .no
    var smartDashesType: UITextSmartDashesType = .no
    var smartInsertDeleteType: UITextSmartInsertDeleteType = .no

    override var canBecomeFirstResponder: Bool { true }
    var hasText: Bool { true }

    override func becomeFirstResponder() -> Bool {
        let done = super.becomeFirstResponder()
        if done { DispatchQueue.main.async { [weak self] in self?.onTyping?(true) } }
        return done
    }

    override func resignFirstResponder() -> Bool {
        let done = super.resignFirstResponder()
        if done { DispatchQueue.main.async { [weak self] in self?.onTyping?(false) } }
        return done
    }

    func insertText(_ text: String) {
        switch text {
        case "\n": client?.send("key", ["key": "Enter"])
        case "\t": client?.send("key", ["key": "Tab"])
        default: client?.send("text", ["text": text])
        }
    }

    func deleteBackward() { client?.send("key", ["key": "Backspace"]) }
}
