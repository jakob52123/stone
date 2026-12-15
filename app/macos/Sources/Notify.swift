import AppKit
import UserNotifications

@MainActor protocol NotificationDelivery: AnyObject {
    var delegate: UNUserNotificationCenterDelegate? { get set }
    func requestAuthorization(options: UNAuthorizationOptions) async throws -> Bool
    func add(_ request: UNNotificationRequest) async throws
}
extension UNUserNotificationCenter: NotificationDelivery {}

// Orca v1.4.304: attention/agent-attention-notification-delivery.ts and
// main/dock/unread-badge.ts. Keep the badge independent of banner permission.
@MainActor final class Notify: NSObject, UNUserNotificationCenterDelegate {
    var openSession: ((String) -> Void)?
    private var authorization: Task<Bool, Never>?
    private var center: NotificationDelivery?

    func start(_ delivery: NotificationDelivery = UNUserNotificationCenter.current()) {
        center = delivery
        delivery.delegate = self
    }
    static func badgeLabel(_ count: Int) -> String? {
        count <= 0 ? nil : (count > 99 ? "99+" : String(count))
    }
    static func content(id: String, title: String, status: String) -> UNMutableNotificationContent {
        let content = UNMutableNotificationContent()
        content.title = String(title.prefix(40))
        content.body = status == "needs" ? "待处理" : "完成"
        content.userInfo = ["sessionId": id]
        content.sound = .default
        return content
    }
    func attention(id: String, title: String, status: String, window: NSWindow) {
        guard let center else { return }
        if authorization == nil {
            authorization = Task { (try? await center.requestAuthorization(options: [.alert, .sound, .badge])) == true }
        }
        guard !window.isKeyWindow || !NSApp.isActive else { return }
        Task { [weak window] in
            guard await authorization?.value == true, window?.isKeyWindow != true || !NSApp.isActive else { return }
            let request = UNNotificationRequest(identifier: id, content: Self.content(id: id, title: title, status: status), trigger: nil)
            try? await center.add(request)
        }
    }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                             withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .sound])
    }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                             withCompletionHandler completionHandler: @escaping () -> Void) {
        let request = response.notification.request, action = response.actionIdentifier
        Task { @MainActor in
            handle(action, request: request)
            completionHandler()
        }
    }
    func handle(_ action: String, request: UNNotificationRequest) {
        guard action == UNNotificationDefaultActionIdentifier, let id = request.content.userInfo["sessionId"] as? String else { return }
        openSession?(id)
    }
}
