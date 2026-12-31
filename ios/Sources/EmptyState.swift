import SwiftUI

/// A centered message with an icon, a line of help and buttons.
struct EmptyState<Title: View, Description: View, Actions: View>: View {
    @ViewBuilder var title: Title
    @ViewBuilder var description: Description
    @ViewBuilder var actions: Actions

    var body: some View {
        VStack(spacing: 12) {
            title.labelStyle(Stacked()).font(.title2.bold())
            description.font(.callout).foregroundStyle(.secondary)
            actions.padding(.top, 8)
        }
        .multilineTextAlignment(.center)
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

private struct Stacked: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        VStack(spacing: 14) {
            configuration.icon.font(.system(size: 48)).foregroundStyle(.secondary)
            configuration.title
        }
    }
}

extension Button where Label == SwiftUI.Label<Text, Image> {
    init(_ title: String, icon: String, action: @escaping () -> Void) {
        self.init(action: action) { SwiftUI.Label(title, systemImage: icon) }
    }
}
