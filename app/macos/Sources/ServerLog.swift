import Foundation

// Filter complete lines so a token split across pipe reads cannot leak. Bound memory
// even if a malfunctioning server writes binary data or never sends a newline.
final class ServerLog: @unchecked Sendable {
    let pipe = Pipe()
    private let drained = DispatchGroup()
    func start(destination: FileHandle, config: AppConfig) {
        drained.enter()
        DispatchQueue.global(qos: .utility).async { [self] in
            defer { drained.leave() }
            let input = pipe.fileHandleForReading
            var line = Data(), oversized = false
            func flush() throws {
                var text = oversized ? "[已省略过长的服务输出]" : String(decoding: line, as: UTF8.self)
                if let token = try? config.token() { text = text.replacingOccurrences(of: token, with: "[已隐藏]") }
                // Also cover startup/rotation, while the new token may not yet be on disk.
                text = text.replacingOccurrences(of: "(?i)[0-9a-f]{32,}", with: "[已隐藏]", options: .regularExpression)
                try destination.write(contentsOf: Data((text + "\n").utf8))
                line.removeAll(keepingCapacity: true); oversized = false
            }
            do {
                while let bytes = try input.read(upToCount: 8192), !bytes.isEmpty {
                    for b in bytes {
                        if b == 10 { try flush() }
                        else if line.count < 64 * 1024 { line.append(b) }
                        else { oversized = true }
                    }
                }
                if !line.isEmpty { try flush() }
            } catch { /* The destination or pipe has closed. Never echo raw input. */ }
            try? input.close(); try? destination.close()
        }
    }
    func finish() { _ = drained.wait(timeout: .now() + 0.5) }
}
