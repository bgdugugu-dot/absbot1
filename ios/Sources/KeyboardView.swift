import SwiftUI
import UIKit

/// An invisible view that opens the iOS keyboard and passes each key on.
struct KeyboardView: UIViewRepresentable {
    @Binding var isActive: Bool
    let onText: (String) -> Void
    let onKey: (String) -> Void

    func makeUIView(context: Context) -> InputView {
        let view = InputView()
        view.backgroundColor = .clear
        return view
    }

    func updateUIView(_ view: InputView, context: Context) {
        view.onText = onText
        view.onKey = onKey
        view.onEnd = { if isActive { isActive = false } }
        let wanted = isActive
        DispatchQueue.main.async {
            if wanted, !view.isFirstResponder { view.becomeFirstResponder() }
            if !wanted, view.isFirstResponder { view.resignFirstResponder() }
        }
    }

    final class InputView: UIView, UIKeyInput {
        var onText: ((String) -> Void)?
        var onKey: ((String) -> Void)?
        var onEnd: (() -> Void)?

        var autocorrectionType: UITextAutocorrectionType = .no
        var autocapitalizationType: UITextAutocapitalizationType = .none
        var spellCheckingType: UITextSpellCheckingType = .no
        var smartQuotesType: UITextSmartQuotesType = .no
        var smartDashesType: UITextSmartDashesType = .no

        override var canBecomeFirstResponder: Bool { true }
        var hasText: Bool { true }

        func insertText(_ text: String) {
            switch text {
            case "\n": onKey?("Enter")
            case "\t": onKey?("Tab")
            default: onText?(text)
            }
        }

        func deleteBackward() { onKey?("Backspace") }

        override func resignFirstResponder() -> Bool {
            let done = super.resignFirstResponder()
            if done { DispatchQueue.main.async { [weak self] in self?.onEnd?() } }
            return done
        }
    }
}
