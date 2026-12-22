import SwiftUI
import WebKit
import Capacitor

// Os PDFs abrem dentro do próprio WebView; o gesto de voltar é a saída dessa tela.
class MainViewController: CAPBridgeViewController {
    private var openingScreen: OpeningScreen?

    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        webView?.allowsBackForwardNavigationGestures = true
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        if let site = webView {
            openingScreen = OpeningScreen(over: site)
        }
    }
}

/// Abertura animada (public/splash.html): cobre o site até ele aparecer pronto por baixo.
private final class OpeningScreen {
    /// Tempo da animação do logo; o site rápido não a corta no meio.
    private static let minVisible: TimeInterval = 2.6
    /// Em sequência de páginas (erro, redirecionamento), espera a última.
    private static let settle: TimeInterval = 0.2
    private static let maxVisible: TimeInterval = 60

    private let view: WKWebView
    private var shownAt: Date?
    private var siteReady = false
    private var drawing: NSKeyValueObservation?
    private var loading: NSKeyValueObservation?
    private var pendingClose: DispatchWorkItem?

    init?(over site: WKWebView) {
        guard let file = Bundle.main.url(forResource: "splash", withExtension: "html", subdirectory: "public") else {
            return nil
        }
        view = WKWebView(frame: site.bounds)
        view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.isOpaque = false
        view.backgroundColor = UIColor(red: 0, green: 26 / 255, blue: 94 / 255, alpha: 1)
        view.scrollView.isScrollEnabled = false
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.loadFileURL(file, allowingReadAccessTo: file)
        // No Capacitor, o WebView é a própria view da tela; a abertura entra por cima dele.
        site.addSubview(view)

        drawing = view.observe(\.isLoading) { [weak self] view, _ in
            guard !view.isLoading else { return }
            DispatchQueue.main.async {
                self?.shownAt = Date()
                self?.closeWhenDone()
            }
        }
        loading = site.observe(\.isLoading) { [weak self] site, _ in
            DispatchQueue.main.async { self?.siteChanged(isLoading: site.isLoading) }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.maxVisible) { [weak self] in self?.close() }
    }

    private func siteChanged(isLoading: Bool) {
        siteReady = !isLoading
        closeWhenDone()
    }

    /// Sai quando o site está pronto e a animação já apareceu por inteiro.
    private func closeWhenDone() {
        pendingClose?.cancel()
        guard siteReady, let shownAt else { return }
        let work = DispatchWorkItem { [weak self] in self?.close() }
        pendingClose = work
        let rest = Self.minVisible - Date().timeIntervalSince(shownAt)
        DispatchQueue.main.asyncAfter(deadline: .now() + max(Self.settle, rest), execute: work)
    }

    private func close() {
        guard loading != nil else { return }
        loading = nil
        drawing = nil
        UIView.animate(withDuration: 0.38, animations: {
            self.view.alpha = 0
            self.view.transform = CGAffineTransform(scaleX: 1.06, y: 1.06)
        }, completion: { _ in self.view.removeFromSuperview() })
    }
}

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        MainViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}
