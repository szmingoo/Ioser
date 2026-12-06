import Foundation

enum Lab {
    static let defaultServer = "http://192.168.53.1:8765"
    static let initialAvatar = "天空蓝"
    static let avatars = ["天空蓝", "薄荷绿", "暖橙色", "玫瑰粉", "夜幕紫"]

    static func trimmed(_ value: String) -> String {
        value.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static func validateServer(_ input: String) throws -> String {
        guard let url = URL(string: trimmed(input)), let scheme = url.scheme?.lowercased(),
              let host = url.host, !host.isEmpty, url.user == nil, url.query == nil, url.fragment == nil else {
            throw LabAPIError.message("请填写协议、主机和可选端口，例如 \(defaultServer)")
        }
        guard scheme == "http" || scheme == "https" else {
            throw LabAPIError.message("服务地址须为 http 或 https")
        }
        let lower = host.lowercased()
        let local = lower == "127.0.0.1" || lower == "localhost"
        guard scheme == "https" || local || host.hasPrefix("192.168.") || host.hasPrefix("10.") else {
            throw LabAPIError.message("远程服务请填写 HTTPS 地址")
        }
        return scheme + "://" + host + (url.port.map { ":\($0)" } ?? "")
    }
}

struct Plan: Codable, Identifiable, Equatable {
    var id: Int = 0
    var title: String = ""
    var body: String = ""
    var date: String = Plan.today

    static var today: String {
        let formatter = DateFormatter()
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter.string(from: Date())
    }

    enum CodingKeys: String, CodingKey {
        case id, title, date
        case body = "description"
    }

    init(id: Int = 0, title: String = "", body: String = "", date: String = Plan.today) {
        self.id = id
        self.title = title
        self.body = body
        self.date = date
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decodeIfPresent(Int.self, forKey: .id) ?? 0
        title = try values.decodeIfPresent(String.self, forKey: .title) ?? ""
        body = try values.decodeIfPresent(String.self, forKey: .body) ?? ""
        date = try values.decodeIfPresent(String.self, forKey: .date) ?? Plan.today
    }
}

struct Diary: Codable, Identifiable, Equatable {
    var id: Int = 0
    var body: String = ""
    var preview: String { String(body.prefix(30)) }
}

struct LabSession: Codable {
    var server: String = Lab.defaultServer
    var token: String = ""
    var username: String = ""
    var avatar: String = Lab.initialAvatar
    var avatarImage: Data? = nil

    init() {}

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        server = try values.decodeIfPresent(String.self, forKey: .server) ?? Lab.defaultServer
        token = try values.decodeIfPresent(String.self, forKey: .token) ?? ""
        username = try values.decodeIfPresent(String.self, forKey: .username) ?? ""
        avatar = try values.decodeIfPresent(String.self, forKey: .avatar) ?? Lab.initialAvatar
        avatarImage = try values.decodeIfPresent(Data.self, forKey: .avatarImage)
    }
}

struct LabDisk {
    let file: URL

    func load() throws -> LabSession {
        guard FileManager.default.fileExists(atPath: file.path) else { return LabSession() }
        return try JSONDecoder().decode(LabSession.self, from: Data(contentsOf: file))
    }

    func save(_ session: LabSession) throws {
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONEncoder().encode(session).write(to: file, options: .atomic)
    }
}
