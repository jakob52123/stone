// Links the shipping App/Browser/Server classes; only the executable entry point is different.
import AppKit
import WebKit
import UserNotifications

@MainActor private final class MockCenter: NotificationDelivery {
    weak var delegate: UNUserNotificationCenterDelegate?
    var prompts = 0
    var requests = [UNNotificationRequest]()
    func requestAuthorization(options: UNAuthorizationOptions) async throws -> Bool {
        prompts += 1
        return options.contains(.alert)
    }
    func add(_ request: UNNotificationRequest) async throws { requests.append(request) }
}

@main struct Smoke {
    @MainActor static func main() {
        guard ProcessInfo.processInfo.environment["AUTOPUB_APP_OFFSCREEN"] == "1",
              let c = try? AppConfig.load(), c.serverScript?.hasSuffix("/stub-server.mjs") == true else { exit(2) }
        let app = NSApplication.shared, delegate = App()
        app.delegate = delegate
        Task { @MainActor in
            do {
                try await check(delegate)
                print("SMOKE_OK: 桩页面、菜单图标/2、北京时间、暂停/恢复、文件路径及 null")
                app.terminate(nil)
            } catch {
                fputs("SMOKE_FAIL: 窗口、桥接或菜单状态未达到预期\n", stderr)
                delegate.applicationWillTerminate(Notification(name: NSApplication.willTerminateNotification)); exit(1)
            }
        }
        withExtendedLifetime(delegate) { app.run() }
    }
    @MainActor static func until(_ test: () async throws -> Bool) async throws {
        let deadline = ProcessInfo.processInfo.systemUptime + 12
        repeat {
            if (try? await test()) == true { return }
            try await Task.sleep(for: .milliseconds(100))
        } while ProcessInfo.processInfo.systemUptime < deadline
        throw Failure.unavailable
    }
    @MainActor static func check(_ app: App) async throws {
        try await until {
            guard let b = app.browser, b.view === app.window.contentView, b.view.url?.query == nil, b.view.url?.fragment == nil,
                  app.statusItem?.button?.image != nil, app.statusItem.button?.title == "2" else { return false }
            return try await b.view.evaluateJavaScript("document.body.innerText.trim()") as? String == "桩页面"
        }
        print("WEBKIT_OK")
        let language = Locale.preferredLanguages.first ?? "en"
        let zh = language.lowercased().hasPrefix("zh")
        let expected = zh ? "磐石" : "Stone"
        let titles = zh ? ["关于磐石", "隐藏磐石", "退出磐石"] : ["About Stone", "Hide Stone", "Quit Stone"]
        let open = zh ? "打开磐石" : "Open Stone"
        guard let b = app.browser, let menu = app.statusItem.menu,
              menu.item(withTitle: (zh ? "下一条：" : "Next: ") + "下一期视频 12-20 07:15")?.isHidden == false,
              menu.item(withTitle: zh ? "要你处理：2 件" : "Needs Attention: 2")?.isHidden == false else { throw Failure.unavailable }
        let health = try await b.view.callAsyncJavaScript("const {request}=await import('/wb/auth.js'); return (await request('/api/health')).status", arguments: [:], in: nil, contentWorld: .page)
        let display = Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String
        guard health as? Int == 200, app.window.title == expected, app.statusItem.button?.image?.isTemplate == true,
              let main = NSApp.mainMenu?.items.first?.submenu,
              titles.allSatisfy({ main.item(withTitle: $0) != nil }),
              NSApp.mainMenu?.item(withTitle: zh ? "视图" : "View")?.submenu?.item(withTitle: zh ? "重新载入" : "Reload") != nil,
              NSApp.mainMenu?.item(withTitle: zh ? "编辑" : "Edit")?.submenu?.item(withTitle: zh ? "全选" : "Select All") != nil,
              menu.item(withTitle: open) != nil, menu.item(withTitle: titles[2]) != nil,
              menu.item(withTitle: zh ? "开机自动启动" : "Open at Login") != nil else { throw Failure.unavailable }
        print("NAME_OK: \(language) display=\(display ?? "-") window=\(app.window.title) menu=\(titles.joined(separator: "/")) status=\(open)/\(titles[2])")
        try await checkShell(app, b)
        let pause = zh ? "暂停全部发布" : "Pause All Publishing", resume = zh ? "恢复发布" : "Resume Publishing"
        for (from, to) in [(pause, resume), (resume, pause)] {
            guard let item = menu.item(withTitle: from), item.isEnabled else { throw Failure.unavailable }
            menu.performActionForItem(at: menu.index(of: item))
            try await until { menu.item(withTitle: to)?.isEnabled == true }
        }
        let id = "'\"\\请求\n", path = "/tmp/这是'\"\\一条\n路径\u{2028}.mp4"
        _ = try await b.view.evaluateJavaScript("window.__autopubPicked = (id, path) => { window.received = {id, path} }; true")
        for input in [path, nil] {
            b.returnSelection(id, path: input, frame: nil)
            try await until {
                let result = try await b.view.evaluateJavaScript("window.received") as? [String: Any]
                guard result?["id"] as? String == id else { return false }
                if let input { return result?["path"] as? String == input }; return result?["path"] is NSNull
            }
        }
        _ = try? await b.view.callAsyncJavaScript("""
            const {request} = await import('/wb/auth.js');
            await request('/api/expired'); await request('/api/expired');
            """, arguments: [:], in: nil, contentWorld: .page)
        try await until { app.browser !== b && app.browser?.ready == true }
        try await checkRecovery(app, zh: zh)
    }

    @MainActor static func checkShell(_ app: App, _ browser: Browser) async throws {
        let view = browser.view, window = app.window
        guard window.titleVisibility == .hidden, window.titlebarAppearsTransparent, window.styleMask.contains(.fullSizeContentView),
              NSApp.windowsMenu != nil, NSApp.helpMenu != nil, NSApp.servicesMenu != nil else { throw Failure.unavailable }
        for width: CGFloat in [1100, 1200] {
            window.setContentSize(NSSize(width: width, height: 760))
            window.contentView?.superview?.layoutSubtreeIfNeeded()
            app.placeTrafficLights()
            let buttons: [NSWindow.ButtonType] = [.closeButton, .miniaturizeButton, .zoomButton]
            for (index, kind) in buttons.enumerated() {
                guard let button = window.standardWindowButton(kind) else { throw Failure.unavailable }
                let rect = button.convert(button.bounds, to: nil)
                guard abs(rect.minX - CGFloat(16 + index * 20)) < 0.5, abs(window.frame.height - rect.midY - 18) < 0.5 else { throw Failure.unavailable }
            }
        }
        let items = NSApp.mainMenu!.items.flatMap { $0.submenu?.items ?? [] }
        for key in ["w", "r", "z"] {
            guard items.contains(where: { $0.keyEquivalent == key && $0.keyEquivalentModifierMask == [.shift, .command] }),
                  key == "z" || !items.contains(where: { $0.keyEquivalent == key && $0.keyEquivalentModifierMask == .command }) else { throw Failure.unavailable }
        }
        func press(_ key: String) throws {
            guard let item = items.first(where: { $0.keyEquivalent == key }), let menu = item.menu else { throw Failure.unavailable }
            menu.performActionForItem(at: menu.index(of: item))
        }
        for _ in 1...10 { try press("=") }
        guard abs(view.pageZoom - 1.6) < 0.001 else { throw Failure.unavailable }
        for _ in 1...12 { try press("-") }
        guard abs(view.pageZoom - 0.7) < 0.001 else { throw Failure.unavailable }
        try press("0"); try press("="); try press("=")
        print("WINDOW_OK: traffic lights, menus, zoom")
        _ = try await view.evaluateJavaScript("""
            window.__wbCommand = (name, arg) => { window.commandName = name; window.commandArg = arg };
            window.__wbDropPaths = (paths, x, y) => { window.dropped = {paths, x, y} };
            window.__wbPastePaths = paths => { window.pasted = paths };
            window.__wbNative = state => { window.state = state };
            window.webkit.messageHandlers.autopub.postMessage({cmd:'appearance',value:'dark'}); true
            """)
        try await until { try await view.evaluateJavaScript("window.state?.appearance === 'dark' && !state.loginItem") as? Bool == true }
        for (key, name) in [(",", "settings"), ("b", "toggleSide"), ("l", "togglePanel")] {
            try press(key)
            try await until { try await view.evaluateJavaScript("window.commandName") as? String == name }
        }
        let session = "a'\"\\b\n"
        let center = MockCenter()
        app.notify.start(center)
        _ = try await view.callAsyncJavaScript("""
            for (const status of ['needs','unread']) {
                window.webkit.messageHandlers.autopub.postMessage({cmd:'attention',sessionId:id,title:'石'.repeat(45),status});
            }
            """, arguments: ["id": session], in: nil, contentWorld: .page)
        try await until { center.requests.count == 2 }
        guard center.prompts == 1, center.requests.allSatisfy({ $0.content.title.count == 40 }),
              Set(center.requests.map { $0.content.body }) == ["待处理", "完成"] else { throw Failure.unavailable }
        app.notify.handle(UNNotificationDefaultActionIdentifier, request: center.requests[0])
        try await until { try await view.evaluateJavaScript("window.commandName === 'openSession' ? commandArg : null") as? String == session }
        let folder = URL(fileURLWithPath: browser.config.home), board = NSPasteboard.withUniqueName()
        defer { board.releaseGlobally() }
        let urls = try (1...33).map { i in
            let file = folder.appendingPathComponent("附件'\(i).md")
            try Data().write(to: file)
            return file
        }
        board.writeObjects(([folder] + urls) as [NSURL])
        let expected = urls.prefix(32).map(\.path)
        guard view.dropFiles(board, at: CGPoint(x: 960, y: view.isFlipped ? 120 : view.bounds.height - 120)) else { throw Failure.unavailable }
        view.pasteFiles(from: board)
        try await until {
            guard let value = try await view.evaluateJavaScript("window.dropped") as? [String: Any],
                  let x = value["x"] as? Double, let y = value["y"] as? Double,
                  abs(x - 800) < 0.1, abs(y - 100) < 0.1, value["paths"] as? [String] == expected else { return false }
            return try await view.evaluateJavaScript("window.pasted") as? [String] == expected
        }
        try press("0")
        guard Notify.badgeLabel(0) == nil, Notify.badgeLabel(99) == "99", Notify.badgeLabel(100) == "99+" else { throw Failure.unavailable }
        print("BRIDGE_OK: commands, 32 files, CSS coordinates, notification content and badge")
        _ = try await view.evaluateJavaScript("""
            addEventListener('pagehide', () => localStorage.setItem('smoke.pagehide', 'saved'));
            true
            """)
        try press("r")
        try await until {
            guard browser.ready, !view.isLoading else { return false }
            return try await view.evaluateJavaScript("localStorage.getItem('smoke.pagehide') === 'saved' && document.body.innerText.trim() === '桩页面'") as? Bool == true
        }
        print("RELOAD_OK: pagehide and session journal")
    }

    @MainActor static func checkRecovery(_ app: App, zh: Bool) async throws {
        let config = try AppConfig.load()
        func shot(_ name: String) throws {
            guard zh, let dir = ProcessInfo.processInfo.environment["AUTOPUB_SMOKE_SHOTS"] else { return }
            let content = app.window.contentView!.superview!
            content.layoutSubtreeIfNeeded()
            app.placeTrafficLights()
            guard let bitmap = content.bitmapImageRepForCachingDisplay(in: content.bounds) else { throw Failure.unavailable }
            content.cacheDisplay(in: content.bounds, to: bitmap)
            try bitmap.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: dir).appendingPathComponent("OR-06-\(name).png"))
        }
        func descendants(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(descendants) }
        for (marker, title) in [("bad-proof", zh ? "服务异常" : "Invalid Service"), ("offline", zh ? "连不上服务" : "Service Unavailable")] {
            let file = URL(fileURLWithPath: config.home + "/app/" + marker)
            try Data().write(to: file)
            defer { try? FileManager.default.removeItem(at: file) }
            app.reloadPage()
            try await until { descendants(app.window.contentView!).compactMap { $0 as? NSTextField }.contains { $0.stringValue == title } }
            let buttons = descendants(app.window.contentView!).compactMap { $0 as? NSButton }
            guard buttons.contains(where: { $0.title == (zh ? "日志" : "Logs") }),
                  let retry = buttons.first(where: { $0.title == (zh ? "重试" : "Retry") }) else { throw Failure.unavailable }
            NSApp.appearance = NSAppearance(named: marker == "offline" ? .aqua : .darkAqua)
            try await Task.sleep(for: .milliseconds(250))
            try shot(marker)
            try FileManager.default.removeItem(at: file)
            retry.performClick(nil)
            try await until { app.browser?.ready == true && app.statusItem.button?.title == "2" }
        }
        if zh {
            let file = URL(fileURLWithPath: config.home + "/app/slow")
            try Data().write(to: file)
            defer { try? FileManager.default.removeItem(at: file) }
            let started = ProcessInfo.processInfo.systemUptime
            app.reloadPage()
            try await until { descendants(app.window.contentView!).contains { $0 is NSProgressIndicator } }
            guard ProcessInfo.processInfo.systemUptime - started >= 1.49 else { throw Failure.unavailable }
            try shot("spinner")
            try await until { app.browser?.ready == true && app.window.contentView === app.browser?.view }
        }
        print("RECOVERY_OK: consecutive 401, rejected proof, unavailable service, retry")
    }
}
