import AppKit
import ServiceManagement

if CommandLine.arguments.dropFirst() == ["--unregister-login-item"] {
    do {
        let service = SMAppService.mainApp
        if [.enabled, .requiresApproval].contains(service.status) { try service.unregister() }
        exit(0)
    } catch { exit(1) }
}
MainActor.assumeIsolated {
    let application = NSApplication.shared
    let delegate = App()
    application.delegate = delegate
    withExtendedLifetime(delegate) { application.run() }
}
