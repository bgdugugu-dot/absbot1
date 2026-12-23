import SwiftUI

/// The live picture of the remote page. Taps and drags go back to the server.
struct PageView: View {
    @Environment(BrowserClient.self) private var client
    @State private var lastDrag: CGSize = .zero
    @State private var lastSent = Date.distantPast

    var body: some View {
        GeometryReader { space in
            ZStack {
                Color(.systemBackground)
                if let frame = client.frame {
                    Image(uiImage: frame)
                        .resizable()
                        .frame(width: fitted(in: space.size).width, height: fitted(in: space.size).height)
                        .contentShape(Rectangle())
                        .gesture(drag(in: space.size))
                        .simultaneousGesture(SpatialTapGesture().onEnded { tap in
                            guard allowed() else { return }
                            let point = remote(tap.location, in: space.size)
                            client.send("tap", ["x": Double(point.x), "y": Double(point.y)])
                        })
                        .accessibilityLabel("Remote page: \(client.currentTab?.name ?? "")")
                }
            }
            .frame(width: space.size.width, height: space.size.height)
            .onChange(of: space.size, initial: true) { _, size in client.resize(to: size) }
        }
        .clipped()
    }

    private func scale(in size: CGSize) -> CGFloat {
        min(size.width / client.viewport.width, size.height / client.viewport.height)
    }

    private func fitted(in size: CGSize) -> CGSize {
        let scale = scale(in: size)
        return CGSize(width: client.viewport.width * scale, height: client.viewport.height * scale)
    }

    private func remote(_ point: CGPoint, in size: CGSize) -> CGPoint {
        let scale = max(scale(in: size), 0.01)
        return CGPoint(x: point.x / scale, y: point.y / scale)
    }

    private func allowed() -> Bool {
        if !client.canTouch { client.notice = "Tap Take control first." }
        return client.canTouch
    }

    private func drag(in size: CGSize) -> some Gesture {
        DragGesture(minimumDistance: 8)
            .onChanged { value in
                guard client.canTouch, Date().timeIntervalSince(lastSent) > 0.03 else { return }
                scroll(value, in: size)
            }
            .onEnded { value in
                if allowed() { scroll(value, in: size) }
                lastDrag = .zero
            }
    }

    private func scroll(_ value: DragGesture.Value, in size: CGSize) {
        let point = remote(value.startLocation, in: size)
        let scale = max(scale(in: size), 0.01)
        client.send("scroll", [
            "x": Double(point.x), "y": Double(point.y),
            "dx": Double((lastDrag.width - value.translation.width) / scale),
            "dy": Double((lastDrag.height - value.translation.height) / scale),
        ])
        lastDrag = value.translation
        lastSent = Date()
    }
}
