import AppKit
import WebKit

@MainActor final class WebView: WKWebView {
    var lastMouseDown: NSEvent?
    var onDrop: (([String], CGPoint) -> Void)?
    var onPaste: (([String]) -> Void)?

    func dragWindow() -> String {
        guard let window else { return "skipped: no window" }
        let event: NSEvent, source: String
        if let current = NSApp.currentEvent,
           (current.type == .leftMouseDown || current.type == .leftMouseDragged), current.window === window {
            event = current
            source = current.type == .leftMouseDown ? "currentDown" : "currentDragged"
        } else if let down = lastMouseDown, down.window === window {
            event = down
            source = "lastMouseDown"
        } else {
            return "skipped: no active left press in window"
        }
        lastMouseDown = nil
        window.performDrag(with: event)
        return "performDrag: \(source)"
    }

    private static let filesOnly: [NSPasteboard.ReadingOptionKey: Any] = [.urlReadingFileURLsOnly: true]
    static func filePaths(_ board: NSPasteboard) -> [String] {
        let urls = board.readObjects(forClasses: [NSURL.self], options: filesOnly) as? [URL] ?? []
        return Array(urls.lazy.filter {
            $0.isFileURL && ($0.host ?? "").isEmpty && (try? $0.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true
        }.prefix(32).map(\.path))
    }
    private func acceptsFiles(_ sender: NSDraggingInfo) -> Bool {
        // In-page tabs and assets keep their WebKit dataTransfer and drop targets.
        sender.draggingSource == nil && sender.draggingPasteboard.canReadObject(forClasses: [NSURL.self], options: Self.filesOnly)
    }
    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        acceptsFiles(sender) ? .copy : super.draggingEntered(sender)
    }
    override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation {
        acceptsFiles(sender) ? .copy : super.draggingUpdated(sender)
    }
    override func prepareForDragOperation(_ sender: NSDraggingInfo) -> Bool {
        acceptsFiles(sender) || super.prepareForDragOperation(sender)
    }
    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        guard acceptsFiles(sender) else { return super.performDragOperation(sender) }
        return dropFiles(sender.draggingPasteboard, at: convert(sender.draggingLocation, from: nil))
    }
    func dropFiles(_ board: NSPasteboard, at point: CGPoint) -> Bool {
        let paths = Self.filePaths(board)
        guard !paths.isEmpty, let onDrop else { return false }
        let top = isFlipped ? point.y - bounds.minY : bounds.maxY - point.y
        onDrop(paths, CGPoint(x: (point.x - bounds.minX) / pageZoom, y: top / pageZoom))
        return true
    }
    func pasteFiles(from board: NSPasteboard = .general) {
        let paths = Self.filePaths(board)
        if !paths.isEmpty { onPaste?(paths) }
    }
}
