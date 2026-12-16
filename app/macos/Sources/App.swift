import AppKit
import ServiceManagement

// Capture before AppKit dispatches to WebKit's hit view. The script message
// can arrive after currentEvent has changed, or after the button was released.
@MainActor private final class MainWindow: NSWindow {
    override func sendEvent(_ event: NSEvent) {
        if event.type == .leftMouseDown || event.type == .leftMouseUp {
            (contentView as? WebView)?.lastMouseDown = event.type == .leftMouseDown ? event : nil
        }
        super.sendEvent(event)
    }
}

@MainActor final class App: NSObject, NSApplicationDelegate, NSWindowDelegate, NSMenuDelegate {
    private let chinese = Locale.preferredLanguages.first.map { Locale.Language(identifier: $0).languageCode == "zh" } == true
    private func localized(_ zh: String, _ en: String) -> String { chinese ? zh : en }
    private var name: String { localized("磐石", "Stone") }
    private var quit: String { localized("退出磐石", "Quit Stone") }
    private var pauseTitle: String { localized("暂停全部发布", "Pause All Publishing") }
    private let offscreen = ProcessInfo.processInfo.environment["AUTOPUB_APP_OFFSCREEN"] == "1" && ProcessInfo.processInfo.environment["AUTOPUB_APP_CONFIG"] != nil
    // Orca v1.4.304 main/window/createMainWindow.ts: hiddenInset, show:false,
    // theme-aware backing and first launch filling the visible work area.
    let window: NSWindow = MainWindow(contentRect: NSRect(x: 0, y: 0, width: 1200, height: 800), styleMask: [.titled, .closable, .resizable, .miniaturizable, .fullSizeContentView], backing: .buffered, defer: true)
    private let background = NSColor(name: nil) { appearance in
        appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? .black : NSColor(srgbRed: 252/255, green: 252/255, blue: 252/255, alpha: 1)
    }
    let notify = Notify()
    private var pendingCommand: (String, String?)?
    private var reveal: Task<Void, Never>?
    private var firstShow = true
    private var appearance = "system"
    private var zoom: CGFloat = 1
    // Offscreen probes must not read or change the installed app's preferences.
    private lazy var defaults: UserDefaults? = offscreen ? nil : .standard
    private(set) var browser: Browser?
    private var server: Server?
    private(set) var statusItem: NSStatusItem!
    private let status = NSMenu(), alma = NSMenuItem(), next = NSMenuItem(), needs = NSMenuItem(), pause = NSMenuItem(), login = NSMenuItem(), loginNote = NSMenuItem(), pauseNote = NSMenuItem()
    private var summary: Summary?, loginError: String?, connecting = false, reading = false, writing = false
    private var timer: Timer?, signals: [DispatchSourceSignal] = []

    func applicationWillFinishLaunching(_ notification: Notification) {
        notify.openSession = { [weak self] id in self?.send("openSession", id) }
        if !offscreen { notify.start() }
    }
    func applicationDidFinishLaunching(_ notification: Notification) {
        for sig in [SIGTERM, SIGINT] {
            signal(sig, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: sig, queue: .main)
            source.setEventHandler { NSApp.terminate(nil) }; source.resume(); signals.append(source)
        }
        window.title = name; window.isReleasedWhenClosed = false; window.delegate = self
        window.titlebarAppearsTransparent = true; window.titleVisibility = .hidden
        window.minSize = NSSize(width: 960, height: 640)
        window.backgroundColor = background
        applyAppearance(defaults?.string(forKey: "appearance") ?? "system")
        zoom = min(1.6, max(0.7, defaults?.object(forKey: "pageZoom") as? Double ?? 1))
        configureMenus(); reloadPage()
        let timer = Timer(timeInterval: 30, repeats: true) { [weak self] _ in Task { @MainActor in await self?.refresh() } }
        RunLoop.main.add(timer, forMode: .common); self.timer = timer
    }
    func applicationWillTerminate(_ notification: Notification) {
        reveal?.cancel(); timer?.invalidate(); server?.stop(); browser?.disconnect()
        signals.forEach { $0.cancel() }
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
    func windowWillClose(_ notification: Notification) { firstShow = false; NSApp.setActivationPolicy(.accessory) }
    func windowDidResize(_ notification: Notification) { placeTrafficLights() }
    func windowDidEndLiveResize(_ notification: Notification) { placeTrafficLights() }
    func windowDidExitFullScreen(_ notification: Notification) { placeTrafficLights() }
    func placeTrafficLights() {
        guard !window.styleMask.contains(.fullScreen) else { return }
        let buttons: [NSWindow.ButtonType] = [.closeButton, .miniaturizeButton, .zoomButton]
        for (index, kind) in buttons.enumerated() {
            guard let button = window.standardWindowButton(kind), let parent = button.superview else { continue }
            let center = parent.convert(NSPoint(x: 16 + CGFloat(index * 20), y: window.frame.height - 18), from: nil)
            button.setFrameOrigin(NSPoint(x: center.x, y: center.y - button.frame.height / 2))
        }
    }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool { showWindow(); return false }
    @objc func showWindow() {
        let initial = firstShow
        firstShow = false
        guard !offscreen else { return }
        NSApp.setActivationPolicy(.regular); window.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true)
        if initial, let primary = NSScreen.screens.first {
            // Read the original window and screen rects before AppKit can relocate an off-screen frame.
            let saved = defaults?.string(forKey: "NSWindow Frame AutopubMain")?.split(separator: " ").map { Double($0) ?? .nan } ?? []
            var frame = primary.visibleFrame
            if saved.count == 8, saved.allSatisfy(\.isFinite) {
                let rect = NSRect(x: saved[0], y: saved[1], width: saved[2], height: saved[3])
                let screenRect = NSRect(x: saved[4], y: saved[5], width: saved[6], height: saved[7])
                if !rect.isEmpty, !screenRect.isEmpty,
                   let screen = NSScreen.screens.first(where: { $0.frame.contains(screenRect) }), rect.intersects(screen.frame) {
                    frame = window.constrainFrameRect(rect, to: screen)
                }
            }
            window.setFrameAutosaveName("AutopubMain")
            window.setFrame(frame, display: true)
            // First ordering/activation can enqueue a final screen constraint.
            // Repair it once, never on subsequent focus changes or reopens.
            DispatchQueue.main.async { [weak self, frame] in
                guard let self, window.isVisible, window.frame != frame else { return }
                window.setFrame(frame, display: true)
            }
        }
        placeTrafficLights()
    }
    private func present(_ content: NSView) {
        window.contentView = content
        window.contentView?.superview?.layoutSubtreeIfNeeded()
        if firstShow { showWindow() }
        placeTrafficLights()
    }
    private func centered(_ view: NSView) -> NSView {
        let container = NSView()
        view.translatesAutoresizingMaskIntoConstraints = false
        container.addSubview(view)
        NSLayoutConstraint.activate([view.centerXAnchor.constraint(equalTo: container.centerXAnchor), view.centerYAnchor.constraint(equalTo: container.centerYAnchor)])
        return container
    }
    private func showFailure(_ error: Error) {
        connecting = false; reveal?.cancel(); browser?.disconnect(); browser = nil
        let text: String
        switch error {
        case Failure.untrusted: text = localized("服务异常", "Invalid Service")
        case Failure.invalidConfig: text = localized("配置无效", "Invalid Configuration")
        default: text = localized("连不上服务", "Service Unavailable")
        }
        let icon = NSImageView(image: NSImage(systemSymbolName: "exclamationmark.triangle", accessibilityDescription: nil)!)
        icon.symbolConfiguration = .init(pointSize: 22, weight: .regular); icon.contentTintColor = .secondaryLabelColor
        let label = NSTextField(labelWithString: text); label.font = .systemFont(ofSize: 15, weight: .medium)
        let retry = NSButton(title: localized("重试", "Retry"), target: self, action: #selector(reloadPage))
        retry.keyEquivalent = "\r"
        let log = NSButton(title: localized("日志", "Logs"), target: self, action: #selector(revealLog))
        log.isEnabled = server != nil
        let buttons = NSStackView(views: [retry, log])
        let stack = NSStackView(views: [icon, label, buttons]); stack.orientation = .vertical; stack.spacing = 12
        present(centered(stack)); render(nil)
    }
    @objc private func revealLog() {
        guard let path = server?.config.logPath, !offscreen else { return }
        NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: path)])
    }
    @objc func reloadPage() {
        guard !connecting else { return }
        if server == nil {
            do { server = Server(try AppConfig.load()) } catch { showFailure(Failure.invalidConfig); return }
        }
        guard let server else { return }
        connecting = true
        reveal = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(1500))
            guard !Task.isCancelled, let self, connecting else { return }
            let spinner = NSProgressIndicator(); spinner.style = .spinning; spinner.controlSize = .small
            spinner.sizeToFit(); spinner.startAnimation(nil)
            present(centered(spinner))
        }
        Task { [self] in
            do {
                try await server.connect()
                if let browser {
                    // A real navigation fires pagehide for the composer and keeps
                    // its in-process draft journal on a manual ⇧⌘R.
                    try await browser.loadWorkbench()
                    return
                }
                let b = Browser(server, background: background); browser = b
                b.view.frame = window.contentView?.bounds ?? window.frame; b.view.pageZoom = zoom
                b.onFailure = { [weak self] in self?.showFailure($0) }
                b.onCommand = { [weak self] in self?.receive($0, $1) }
                b.onReady = { [weak self, weak b] in
                    guard let self, let b, browser === b else { return }
                    connecting = false; reveal?.cancel(); present(b.view); window.makeFirstResponder(b.view)
                    updateLogin()
                    if let (name, arg) = pendingCommand { pendingCommand = nil; b.command(name, arg) }
                    Task { await self.refresh() }
                }
                try await b.load()
            } catch { showFailure(error) }
        }
    }
    private func action(_ item: NSMenuItem, _ title: String, _ selector: Selector, key: String = "") {
        item.title = title; item.action = selector; item.target = self; item.keyEquivalent = key
    }
    @objc private func showAbout() {
        NSApp.orderFrontStandardAboutPanel(options: [.applicationName: name])
    }
    private func send(_ name: String, _ arg: String? = nil) {
        if !firstShow && !window.isKeyWindow { showWindow() }
        if let browser, browser.ready { browser.command(name, arg) }
        else { pendingCommand = (name, arg) }
    }
    private func applyAppearance(_ value: String) {
        guard ["system", "light", "dark"].contains(value) else { return }
        appearance = value
        NSApp.appearance = value == "system" ? nil : NSAppearance(named: value == "dark" ? .darkAqua : .aqua)
    }
    private func receive(_ cmd: String, _ body: [String: Any]) {
        switch cmd {
        case "appearance":
            guard let value = body["value"] as? String else { return }
            applyAppearance(value)
            defaults?.set(appearance, forKey: "appearance")
            updateLogin()
        case "loginItem":
            guard let on = body["on"] as? Bool else { return }
            updateLogin()
            if on != (login.state != .off) { toggleLogin() }
        case "revealLog": revealLog()
        case "attention":
            guard let id = body["sessionId"] as? String, !id.isEmpty, let title = body["title"] as? String,
                  let status = body["status"] as? String, ["needs", "unread"].contains(status) else { return }
            notify.attention(id: id, title: title, status: status, window: window)
        case "badge":
            guard let count = body["count"] as? Int, !offscreen else { return }
            NSApp.dockTile.badgeLabel = Notify.badgeLabel(count)
        case "authExpired":
            guard !connecting else { return }
            browser?.disconnect(); browser = nil; reloadPage()
        default: break
        }
    }
    @objc private func menuCommand(_ item: NSMenuItem) {
        if let name = item.representedObject as? String { send(name) }
    }
    @objc private func pageZoom(_ item: NSMenuItem) {
        zoom = item.tag == 0 ? 1 : min(1.6, max(0.7, ((zoom * 10).rounded() + CGFloat(item.tag)) / 10))
        browser?.view.pageZoom = zoom
        defaults?.set(zoom, forKey: "pageZoom")
    }
    @objc private func help() { Browser.openExternal(URL(string: "https://github.com/jakob52123/stone#readme")!) }

    // Orca v1.4.304 main/menu/register-app-menu.ts and app-menu-window.ts.
    private func configureMenus() {
        let bar = NSMenu()
        func submenu(_ title: String) -> NSMenu {
            let item = bar.addItem(withTitle: title, action: nil, keyEquivalent: ""); let menu = NSMenu(title: title); item.submenu = menu; return menu
        }
        @discardableResult func add(_ menu: NSMenu, _ zh: String, _ en: String, _ selector: Selector, _ key: String = "", _ modifiers: NSEvent.ModifierFlags = .command) -> NSMenuItem {
            let item = menu.addItem(withTitle: localized(zh, en), action: selector, keyEquivalent: key)
            item.keyEquivalentModifierMask = modifiers
            if responds(to: selector) { item.target = self }
            return item
        }
        let appMenu = submenu(name)
        add(appMenu, "关于磐石", "About Stone", #selector(showAbout))
        add(appMenu, "设置…", "Settings…", #selector(menuCommand(_:)), ",").representedObject = "settings"
        appMenu.addItem(.separator())
        let services = NSMenu(title: localized("服务", "Services"))
        appMenu.addItem(withTitle: services.title, action: nil, keyEquivalent: "").submenu = services
        NSApp.servicesMenu = services
        appMenu.addItem(.separator())
        add(appMenu, "隐藏磐石", "Hide Stone", #selector(NSApplication.hide(_:)), "h")
        add(appMenu, "隐藏其他", "Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option])
        add(appMenu, "全部显示", "Show All", #selector(NSApplication.unhideAllApplications(_:)))
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: quit, action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let edit = submenu(localized("编辑", "Edit"))
        add(edit, "撤销", "Undo", Selector(("undo:")), "z")
        add(edit, "重做", "Redo", Selector(("redo:")), "z", [.command, .shift])
        edit.addItem(.separator())
        for (zh, en, selector, key) in [("剪切", "Cut", "cut:", "x"), ("复制", "Copy", "copy:", "c"), ("粘贴", "Paste", "paste:", "v"), ("全选", "Select All", "selectAll:", "a")] {
            add(edit, zh, en, Selector(selector), key)
        }
        let view = submenu(localized("视图", "View"))
        add(view, "实际大小", "Actual Size", #selector(pageZoom(_:)), "0")
        add(view, "放大", "Zoom In", #selector(pageZoom(_:)), "=").tag = 1
        add(view, "缩小", "Zoom Out", #selector(pageZoom(_:)), "-").tag = -1
        view.addItem(.separator())
        add(view, "切换侧栏", "Toggle Sidebar", #selector(menuCommand(_:)), "b").representedObject = "toggleSide"
        add(view, "素材面板", "Assets", #selector(menuCommand(_:)), "l").representedObject = "togglePanel"
        view.addItem(.separator())
        add(view, "重新载入", "Reload", #selector(reloadPage), "r", [.command, .shift])
        add(view, "进入全屏", "Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control])
        let windows = submenu(localized("窗口", "Window"))
        add(windows, "最小化", "Minimize", #selector(NSWindow.performMiniaturize(_:)), "m")
        add(windows, "缩放", "Zoom", #selector(NSWindow.performZoom(_:)))
        add(windows, "关闭窗口", "Close Window", #selector(NSWindow.performClose(_:)), "w", [.command, .shift])
        let helpMenu = submenu(localized("帮助", "Help"))
        add(helpMenu, "使用说明", "User Guide", #selector(help))
        add(helpMenu, "日志", "Logs", #selector(revealLog))
        NSApp.mainMenu = bar; NSApp.windowsMenu = windows; NSApp.helpMenu = helpMenu
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        let rock = Bundle.main.url(forResource: "RockTemplate", withExtension: "png").flatMap { NSImage(contentsOf: $0) }
        rock?.size = NSSize(width: 18, height: 18); rock?.isTemplate = true
        statusItem.button?.image = rock; statusItem.button?.setAccessibilityLabel(name)
        statusItem.button?.imagePosition = .imageLeading
        status.autoenablesItems = false; status.delegate = self
        [alma, next, needs].forEach { status.addItem($0) }; alma.isEnabled = false; next.isEnabled = false
        action(needs, "", #selector(showWindow))
        status.addItem(.separator())
        action(status.addItem(withTitle: "", action: nil, keyEquivalent: ""), localized("打开磐石", "Open Stone"), #selector(showWindow))
        action(pause, pauseTitle, #selector(togglePause)); status.addItem(pause); status.addItem(pauseNote); pauseNote.isEnabled = false; pauseNote.isHidden = true
        action(login, localized("开机自动启动", "Open at Login"), #selector(toggleLogin)); status.addItem(login); status.addItem(loginNote); loginNote.isEnabled = false
        status.addItem(.separator()); status.addItem(withTitle: quit, action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        statusItem.menu = status; render(nil); updateLogin()
    }
    func menuWillOpen(_ menu: NSMenu) { updateLogin() }
    private func updateLogin() {
        let state: SMAppService.Status = offscreen ? .notRegistered : SMAppService.mainApp.status
        login.state = state == .enabled ? .on : (state == .requiresApproval ? .mixed : .off)
        let note = loginError ?? (state == .requiresApproval ? localized("登录项待批准", "Login Item Pending Approval") : nil)
        loginNote.title = note ?? ""; loginNote.isHidden = note == nil
        browser?.native(appearance: appearance, loginItem: state == .enabled || state == .requiresApproval)
    }
    @objc private func toggleLogin() {
        guard !offscreen else { return }
        loginError = nil
        do {
            let service = SMAppService.mainApp
            if [.enabled, .requiresApproval].contains(service.status) { try service.unregister() } else { try service.register() }
        } catch { loginError = localized("登录项设置失败", "Login Item Failed") }
        updateLogin()
    }
    private func refresh() async {
        guard !connecting, !reading, !writing, let server, let current = browser else { return }
        reading = true; pause.isEnabled = false
        defer { reading = false }
        do {
            let value = try await server.summary()
            if current === browser { render(value) }
        } catch {
            guard current === browser, !connecting else { return }
            // A failing status endpoint alone must not destroy an open draft.
            switch error {
            case Failure.untrusted, URLError.cannotConnectToHost: showFailure(error)
            default: render(nil)
            }
        }
    }
    private func render(_ value: Summary?) {
        summary = value
        let count = value?.needsYou ?? 0
        statusItem.button?.title = count > 0 ? String(count) : ""
        alma.title = value.map { $0.alma.state == "running" ? localized("alma：在线", "alma: Online") : localized("alma：离线", "alma: Offline") } ?? localized("服务未连接", "Disconnected")
        needs.title = localized("要你处理：\(count) 件", "Needs Attention: \(count)"); needs.isHidden = count <= 0
        next.isHidden = true
        if let job = value?.next {
            let iso = ISO8601DateFormatter(); iso.formatOptions.insert(.withFractionalSeconds)
            let date = iso.date(from: job.at) ?? ISO8601DateFormatter().date(from: job.at)
            let fmt = DateFormatter(); fmt.locale = Locale(identifier: "en_US_POSIX"); fmt.timeZone = TimeZone(identifier: "Asia/Shanghai"); fmt.dateFormat = "MM-dd HH:mm"
            next.title = localized("下一条：", "Next: ") + "\(job.title.prefix(12)) " + (date.map { fmt.string(from: $0) } ?? localized("时间未知", "Unknown Time")); next.isHidden = false
        }
        pause.title = value?.pausedAll == true ? localized("恢复发布", "Resume Publishing") : pauseTitle; pause.isEnabled = value != nil && !writing
    }
    @objc private func togglePause() {
        guard !reading, !writing, let summary, let server else { return }
        writing = true; pause.isEnabled = false; pauseNote.isHidden = true
        Task {
            do { try await server.pause(!summary.pausedAll) } catch { pauseNote.title = localized("操作未确认", "Action Unconfirmed"); pauseNote.isHidden = false }
            writing = false; await refresh()
        }
    }
}
