import CryptoKit
import Foundation

enum Lab {
    static let account = "test"
    static let initialPassword = "123456"
    static let initialAvatar = "天空蓝"
    static let avatars = ["天空蓝", "薄荷绿", "暖橙色", "玫瑰粉", "夜幕紫"]

    static func trimmed(_ value: String) -> String {
        value.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static func digest(_ value: String) -> String {
        SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    static func passwordError(current: String, replacement: String, repeated: String, saved: String) -> String? {
        if current.isEmpty || replacement.isEmpty || repeated.isEmpty { return "请填写完整的密码信息" }
        if digest(current) != saved { return "原密码错误" }
        if !(6...20).contains(replacement.count) || trimmed(replacement).isEmpty { return "新密码长度应为 6–20 个字符，且不能全为空格" }
        if replacement != repeated { return "两次输入的新密码不一致" }
        if replacement == current { return "新密码不能与原密码相同" }
        return nil
    }
}

struct Plan: Codable, Identifiable, Equatable {
    var id = UUID()
    var title = ""
    var body = ""
    var date = Calendar.current.startOfDay(for: Date())
}

struct Diary: Codable, Identifiable {
    var id = UUID()
    var body: String
    var preview: String { String(body.prefix(30)) }
}

struct LabData: Codable {
    var loggedIn = false
    var password = Lab.digest(Lab.initialPassword)
    var avatar = Lab.initialAvatar
    var avatarImage: Data?
    var plans: [Plan] = []
    var diaries: [Diary] = []

    init() {}

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        loggedIn = try values.decodeIfPresent(Bool.self, forKey: .loggedIn) ?? false
        password = try values.decodeIfPresent(String.self, forKey: .password) ?? Lab.digest(Lab.initialPassword)
        avatar = try values.decodeIfPresent(String.self, forKey: .avatar) ?? Lab.initialAvatar
        avatarImage = try values.decodeIfPresent(Data.self, forKey: .avatarImage)
        plans = try values.decodeIfPresent([Plan].self, forKey: .plans) ?? []
        diaries = try values.decodeIfPresent([Diary].self, forKey: .diaries) ?? []
    }

    mutating func save(_ plan: Plan) {
        if let index = plans.firstIndex(where: { $0.id == plan.id }) { plans[index] = plan }
        else { plans.insert(plan, at: 0) }
    }
}

struct LabDisk {
    let file: URL

    func load() throws -> LabData {
        guard FileManager.default.fileExists(atPath: file.path) else { return LabData() }
        return try JSONDecoder().decode(LabData.self, from: Data(contentsOf: file))
    }

    func save(_ data: LabData) throws {
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONEncoder().encode(data).write(to: file, options: .atomic)
    }
}
