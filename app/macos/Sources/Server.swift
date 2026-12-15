import CryptoKit
import Foundation
import Darwin

struct AppConfig: Decodable {
    let node, repo, home: String
    let port: Int
    let serverScript: String?
    /// 可选：只合并代理类变量（HTTPS_PROXY 等），给 AI 起草时的 claude 走代理用
    let env: [String: String]?
    var base: URL { URL(string: "http://127.0.0.1:\(port)")! }
    var logPath: String { home + "/logs/app-server.log" }
    static var path: String {
        ProcessInfo.processInfo.environment["AUTOPUB_APP_CONFIG"] ??
            NSHomeDirectory() + "/Library/Application Support/Autopub/app.json"
    }
    static func load() throws -> Self {
        let cfg = try JSONDecoder().decode(Self.self, from: Data(contentsOf: URL(fileURLWithPath: path)))
        guard (1...65535).contains(cfg.port), [cfg.home, cfg.repo, cfg.node, cfg.serverScript ?? cfg.repo].allSatisfy({ $0.hasPrefix("/") }) else { throw Failure.invalidConfig }
        return cfg
    }
    func local(_ url: URL?) -> Bool {
        guard let url else { return false }
        return url.scheme == "http" && url.host == "127.0.0.1" && (url.port ?? 80) == port && url.user == nil && url.password == nil
    }
    func token() throws -> String {
        let value = try String(contentsOfFile: home + "/app/token", encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty, value.rangeOfCharacter(from: .controlCharacters) == nil else { throw Failure.noToken }
        return value
    }
}

enum Failure: Error { case invalidConfig, noToken, unavailable, untrusted }
struct Summary: Decodable {
    struct Alma: Decodable { let state: String }
    struct Next: Decodable { let title, at: String }
    let alma: Alma, needsYou: Int, pausedAll: Bool, next: Next?
}
private struct Health: Decodable { let ok: Bool }
private struct Hello: Decodable { let proof: String }
private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}

@MainActor final class Server {
    let config: AppConfig
    private let session: URLSession
    private var child: Process?
    private var logging: ServerLog?
    init(_ config: AppConfig) {
        self.config = config
        let c = URLSessionConfiguration.ephemeral
        c.connectionProxyDictionary = [:]
        c.httpShouldSetCookies = false
        c.urlCredentialStorage = nil
        c.urlCache = nil
        c.timeoutIntervalForResource = 2
        session = URLSession(configuration: c, delegate: NoRedirect(), delegateQueue: nil)
    }
    // SEC-AUTH-1: never cache trust in a port. Return the exact secret proved by
    // this challenge, not a second read that could race a service restart.
    func verifiedToken(timeout: Double = 2) async throws -> String {
        let nonce = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
        let url = config.base.appendingPathComponent("api/hello").appending(queryItems: [URLQueryItem(name: "nonce", value: nonce)])
        let request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        let (stream, response) = try await session.bytes(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw Failure.untrusted }
        var data = Data()
        for try await byte in stream {
            guard data.count < 1024 else { throw Failure.untrusted }
            data.append(byte)
        }
        guard let hex = try? JSONDecoder().decode(Hello.self, from: data).proof,
              hex.utf8.count == 64, hex.allSatisfy(\.isHexDigit),
              let token = try? config.token() else { throw Failure.untrusted }
        var mac = Data()
        let bytes = Array(hex.utf8)
        for i in stride(from: 0, to: bytes.count, by: 2) {
            guard let byte = UInt8(String(decoding: bytes[i...i+1], as: UTF8.self), radix: 16) else { throw Failure.untrusted }
            mac.append(byte)
        }
        guard HMAC<SHA256>.isValidAuthenticationCode(mac, authenticating: Data(nonce.utf8), using: SymmetricKey(data: Data(token.utf8))) else { throw Failure.untrusted }
        return token
    }
    private func request(_ path: String, paused: Bool? = nil, timeout: Double = 2) async throws -> Data {
        var r = URLRequest(url: config.base.appendingPathComponent(path), timeoutInterval: timeout)
        r.setValue(try await verifiedToken(timeout: timeout), forHTTPHeaderField: "X-Autopub-Token")
        if let paused {
            r.httpMethod = "POST"
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
            r.httpBody = try JSONEncoder().encode(["paused": paused])
        }
        let (data, response) = try await session.data(for: r)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw Failure.unavailable }
        return data
    }
    func summary() async throws -> Summary { try JSONDecoder().decode(Summary.self, from: await request("api/summary")) }
    func pause(_ paused: Bool) async throws { _ = try await request("api/pause-all", paused: paused) }
    private func healthy(_ timeout: Double) async throws -> Bool {
        do { return try JSONDecoder().decode(Health.self, from: await request("api/health", timeout: timeout)).ok }
        catch Failure.untrusted { throw Failure.untrusted }
        catch { return false }
    }
    func connect() async throws {
        if try await healthy(0.8) { return }
        if child?.isRunning != true { try spawn() }
        let deadline = ProcessInfo.processInfo.systemUptime + 10
        while child?.isRunning == true {
            let remaining = deadline - ProcessInfo.processInfo.systemUptime
            if remaining <= 0 { break }
            if try await healthy(min(0.7, remaining)) { return }
            try await Task.sleep(for: .milliseconds(150))
        }
        throw Failure.unavailable
    }
    private func spawn() throws {
        let logs = URL(fileURLWithPath: config.logPath).deletingLastPathComponent()
        try FileManager.default.createDirectory(at: logs, withIntermediateDirectories: true)
        let fd = open(config.logPath, O_WRONLY | O_CREAT | O_APPEND | O_CLOEXEC | O_NOFOLLOW, 0o600)
        guard fd >= 0 else { throw Failure.unavailable }
        let log = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        let process = Process()
        process.executableURL = URL(fileURLWithPath: config.node)
        process.arguments = [config.serverScript ?? config.repo + "/bin/autopub.mjs", "app-server", "--port", String(config.port)]
        process.currentDirectoryURL = URL(fileURLWithPath: config.repo)
        var env = ProcessInfo.processInfo.environment
        env.removeValue(forKey: "AUTOPUB_ALLOW_LIVE")
        let bin = URL(fileURLWithPath: config.node).deletingLastPathComponent().path
        env["PATH"] = [bin, "/usr/bin:/bin:/usr/sbin:/sbin", NSHomeDirectory() + "/.local/bin", env["PATH"] ?? "/usr/local/bin"].joined(separator: ":")
        env["AUTOPUB_HOME"] = config.home
        for (key, value) in config.env ?? [:] where ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "all_proxy", "no_proxy"].contains(key) {
            env[key] = value
        }
        process.environment = env
        process.standardInput = FileHandle.nullDevice
        let logger = ServerLog()
        process.standardOutput = logger.pipe.fileHandleForWriting; process.standardError = logger.pipe.fileHandleForWriting
        try process.run()
        try? logger.pipe.fileHandleForWriting.close()
        logger.start(destination: log, config: config)
        child = process; logging = logger
    }
    func stop() {
        session.invalidateAndCancel()
        defer { logging?.finish() }
        // Only the Process we launched, never a PID from server.json.
        guard let child, child.isRunning else { return }
        child.terminate()
        let until = ProcessInfo.processInfo.systemUptime + 2
        while child.isRunning && ProcessInfo.processInfo.systemUptime < until { usleep(20_000) }
        if child.isRunning { kill(child.processIdentifier, SIGKILL) }
        child.waitUntilExit()
    }
}
