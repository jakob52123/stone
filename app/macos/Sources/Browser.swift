import AppKit
import UniformTypeIdentifiers
import WebKit

@MainActor final class Browser: NSObject, WKNavigationDelegate, WKScriptMessageHandler, WKUIDelegate {
    let config: AppConfig
    let view: WebView
    private let server: Server
    private var bootstrap: WKNavigation?
    private var disconnected = false
    private(set) var ready = false
    var onFailure: ((Error) -> Void)?
    var onReady: (() -> Void)?
    var onCommand: ((String, [String: Any]) -> Void)?
    private weak var picker: NSOpenPanel?

    init(_ server: Server, background: NSColor) {
        self.server = server
        config = server.config
        let settings = WKWebViewConfiguration()
        settings.websiteDataStore = .nonPersistent()
        settings.preferences.javaScriptCanOpenWindowsAutomatically = false
        view = WebView(frame: .zero, configuration: settings)
        super.init()
        view.setValue(false, forKey: "drawsBackground")
        view.underPageBackgroundColor = background
        view.onDrop = { [weak self] paths, point in
            self?.call("window.__wbDropPaths(paths, x, y)", ["paths": paths, "x": point.x, "y": point.y])
        }
        view.onPaste = { [weak self] paths in self?.call("window.__wbPastePaths(paths)", ["paths": paths]) }
        view.navigationDelegate = self; view.uiDelegate = self
        view.configuration.userContentController.add(self, name: "autopub")
    }
    func disconnect() {
        disconnected = true; ready = false
        picker?.cancel(nil)
        view.navigationDelegate = nil; view.uiDelegate = nil
        view.stopLoading()
        view.configuration.userContentController.removeScriptMessageHandler(forName: "autopub")
    }
    func load() async throws {
        // Navigation policy alone doesn't cover images, scripts or fetch().
        let port = config.port == 80 ? "(:80)?" : ":\(config.port)"
        let local = #"http://127\.0\.0\.1"# + port + "/"
        let filters = [".*", "^" + local, "^blob:" + local, "^data:"]
        let entries = filters.map { ["trigger": ["url-filter": $0], "action": ["type": $0 == ".*" ? "block" : "ignore-previous-rules"]] }
        let rules = String(decoding: try JSONEncoder().encode(entries), as: UTF8.self)
        let list = try await WKContentRuleListStore.default()!.compileContentRuleList(forIdentifier: "Autopub-Loopback-\(config.port)", encodedContentRuleList: rules)
        guard let list else { throw Failure.unavailable }
        view.configuration.userContentController.add(list)
        try await loadWorkbench()
    }
    func loadWorkbench() async throws {
        _ = try await server.verifiedToken()
        guard !disconnected else { return }
        ready = false
        // Load an inert, same-origin document first. auth.js can then read its
        // normal sessionStorage synchronously, even on the very first request.
        bootstrap = view.loadHTMLString("<!doctype html><meta name=color-scheme content='light dark'>", baseURL: config.base.appendingPathComponent(""))
        if bootstrap == nil { throw Failure.unavailable }
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard !disconnected, config.local(view.url) else { return }
        if let bootstrap {
            guard navigation === bootstrap else { return }
            Task {
                do {
                    let token = try await server.verifiedToken()
                    guard !disconnected, self.bootstrap === bootstrap, config.local(view.url) else { return }
                    _ = try await view.callAsyncJavaScript("sessionStorage.setItem('autopub.session', token)", arguments: ["token": token], in: nil, contentWorld: .page)
                    guard !disconnected else { return }
                    self.bootstrap = nil
                    guard view.load(URLRequest(url: config.base.appendingPathComponent(""))) != nil else { throw Failure.unavailable }
                } catch { if !disconnected { onFailure?(error) } }
            }
        } else {
            ready = true; onReady?()
        }
    }
    private func call(_ script: String, _ arguments: [String: Any]) {
        guard ready, config.local(view.url) else { return }
        view.callAsyncJavaScript(script, arguments: arguments, in: nil, in: .page, completionHandler: nil)
    }
    func command(_ name: String, _ arg: String? = nil) {
        call("window.__wbCommand(name, arg)", ["name": name, "arg": arg as Any? ?? NSNull()])
    }
    func native(appearance: String, loginItem: Bool) {
        call("window.__wbNative({appearance, loginItem})", ["appearance": appearance, "loginItem": loginItem])
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        if config.local(url) {
            guard url.fragment?.hasPrefix("token=") != true else { decisionHandler(.cancel); return }
            if action.targetFrame == nil { decisionHandler(.cancel); webView.load(action.request); return }
            // A later link, redirect or WebKit reload also inherits sessionStorage.
            // Do not entrust it to a process that has since replaced the listener.
            if action.targetFrame?.isMainFrame == true && ready {
                Task {
                    do {
                        _ = try await server.verifiedToken()
                        decisionHandler(disconnected ? .cancel : .allow)
                    } catch {
                        decisionHandler(.cancel)
                        if !disconnected { onFailure?(error) }
                    }
                }
            } else { decisionHandler(.allow) }
        } else {
            decisionHandler(.cancel)
            // Hand links (including window.open) off, not embedded frames or redirected API traffic.
            if action.sourceFrame.isMainFrame && action.targetFrame?.isMainFrame != false && (action.navigationType == .linkActivated || action.targetFrame == nil) { Self.openExternal(url) }
        }
    }
    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        let allowed = config.local(response.response.url)
        let error = (response.response as? HTTPURLResponse).map { $0.statusCode >= 400 } ?? false
        decisionHandler(allowed && !(response.isForMainFrame && error) ? .allow : .cancel)
        if response.isForMainFrame && (!allowed || error) { onFailure?(Failure.unavailable) }
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let e = error as NSError
        if e.code != NSURLErrorCancelled && !(e.domain == WKError.errorDomain && e.code == 102) { onFailure?(error) }
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        self.webView(webView, didFailProvisionalNavigation: navigation, withError: error)
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { onFailure?(Failure.unavailable) }
    static func openExternal(_ url: URL) {
        guard ["http", "https"].contains(url.scheme?.lowercased()), url.host?.isEmpty == false else { return }
        let ws = NSWorkspace.shared
        if let ego = ws.urlForApplication(withBundleIdentifier: "com.citrolabs.ego.lite") {
            ws.open([url], withApplicationAt: ego, configuration: NSWorkspace.OpenConfiguration(), completionHandler: nil)
        }
    }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        let frame = message.frameInfo, origin = frame.securityOrigin
        guard !disconnected, bootstrap == nil, message.name == "autopub", message.webView === view, frame.isMainFrame,
              origin.protocol == "http", origin.host == "127.0.0.1", (origin.port == config.port || (origin.port == 0 && config.port == 80)), config.local(view.url),
              let body = message.body as? [String: Any], let cmd = body["cmd"] as? String else { return }
        switch cmd {
        case "dragWindow":
            let result = view.dragWindow(), path = config.logPath
            DispatchQueue.global(qos: .utility).async {
                let fd = open(path, O_WRONLY | O_CREAT | O_APPEND | O_CLOEXEC | O_NOFOLLOW, 0o600)
                guard fd >= 0 else { return }
                let log = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
                try? log.write(contentsOf: Data("\(Date()) dragWindow received: \(result)\n".utf8))
            }
        case "zoomWindow": view.window?.performZoom(nil)
        case "closeWindow": view.window?.performClose(nil)
        case "pasteFiles": view.pasteFiles()
        case "appearance", "loginItem", "revealLog", "attention", "badge", "authExpired": onCommand?(cmd, body)
        case "openExternal":
            if let raw = body["url"] as? String, let url = URL(string: raw) { Self.openExternal(url) }
        case "revealFile":
            // Reveal only; never execute or open an agent-produced file.
            if let path = body["path"] as? String, path.hasPrefix("/"), FileManager.default.fileExists(atPath: path) {
                NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: path)])
            }
        case "pickFile":
            guard let kind = body["kind"] as? String, let id = body["id"], id is String || id is NSNumber,
                  let extensions = ["video": ["mp4", "mov", "m4v"], "image": ["png", "jpg", "jpeg", "webp"], "card": ["md", "txt"], "folder": [], "attachment": [], "memory": []][kind],
                  let window = view.window, window.isVisible, picker == nil else { return }
            let panel = NSOpenPanel(); picker = panel
            panel.canChooseDirectories = kind == "folder" || kind == "memory"; panel.canChooseFiles = kind != "folder"
            panel.allowsMultipleSelection = false
            if !extensions.isEmpty { panel.allowedContentTypes = extensions.compactMap { UTType(filenameExtension: $0) } }
            panel.beginSheetModal(for: window) { [weak self] answer in
                self?.picker = nil
                let selected = panel.url.flatMap { extensions.isEmpty || extensions.contains($0.pathExtension.lowercased()) ? $0.path : nil }
                self?.returnSelection(id, path: answer == .OK ? selected : nil, frame: frame)
            }
        default: break
        }
    }
    func returnSelection(_ id: Any, path: String?, frame: WKFrameInfo?) {
        guard !disconnected, config.local(view.url) else { return }
        // WebKit serializes values; filenames and request IDs are never JavaScript source.
        view.callAsyncJavaScript("window.__autopubPicked(id, path)", arguments: ["id": id, "path": path as Any? ?? NSNull()], in: frame, in: .page, completionHandler: nil)
    }
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        guard config.local(frame.request.url), let window = view.window, window.isVisible else { completionHandler(false); return }
        let alert = NSAlert(); alert.messageText = message
        alert.addButton(withTitle: "确认"); alert.addButton(withTitle: "取消")
        alert.beginSheetModal(for: window) { completionHandler($0 == .alertFirstButtonReturn) }
    }
}
