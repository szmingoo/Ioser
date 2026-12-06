import Foundation

enum LabAPIError: LocalizedError {
    case unauthorized
    case message(String)

    var errorDescription: String? {
        switch self {
        case .unauthorized: return "登录已失效，请重新登录"
        case .message(let text): return text
        }
    }
}

struct LabSessionResponse: Codable {
    let username: String
    let token: String
}

final class LabAPI {
    let server: String
    private let token: String

    init(server: String, token: String = "") {
        self.server = server
        self.token = token
    }

    @discardableResult
    func send(_ method: String, _ path: String, body: [String: Any]? = nil) async throws -> Data? {
        guard let url = URL(string: server + "/api/v1" + path) else {
            throw LabAPIError.message("服务地址格式错误")
        }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.timeoutInterval = 8
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if !token.isEmpty { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
        if let body = body {
            request.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
            request.httpBody = try? JSONSerialization.data(withJSONObject: body)
        }
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await URLSession.shared.data(for: request)
        } catch {
            throw LabAPIError.message("无法连接服务，请检查服务地址和网络后重试")
        }
        guard let http = response as? HTTPURLResponse else {
            throw LabAPIError.message("服务响应异常")
        }
        if http.statusCode == 204 { return nil }
        if (200..<300).contains(http.statusCode) { return data }
        if http.statusCode == 401 { throw LabAPIError.unauthorized }
        var detail = "服务请求失败（HTTP \(http.statusCode)）"
        if let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let text = object["detail"] as? String, !text.isEmpty, text.count <= 160 {
            detail = text
        }
        throw LabAPIError.message(detail)
    }

    func login(_ username: String, _ password: String) async throws -> LabSessionResponse {
        guard let data = try await send("POST", "/auth/login", body: ["username": username, "password": password]) else {
            throw LabAPIError.message("服务响应异常")
        }
        return try JSONDecoder().decode(LabSessionResponse.self, from: data)
    }

    func logout() async throws { _ = try await send("POST", "/auth/logout") }

    func reset() async throws { _ = try await send("POST", "/auth/reset") }

    func changePassword(_ old: String, _ new: String) async throws {
        _ = try await send("PUT", "/auth/password", body: ["old_password": old, "new_password": new])
    }

    func plans() async throws -> [Plan] {
        guard let data = try await send("GET", "/plans") else { return [] }
        return try JSONDecoder().decode([Plan].self, from: data)
    }

    func savePlan(_ plan: Plan) async throws {
        let body: [String: Any] = ["title": plan.title, "description": plan.body, "date": plan.date]
        if plan.id == 0 { _ = try await send("POST", "/plans", body: body) }
        else { _ = try await send("PUT", "/plans/\(plan.id)", body: body) }
    }

    func deletePlan(_ id: Int) async throws { _ = try await send("DELETE", "/plans/\(id)") }

    func diaries() async throws -> [Diary] {
        guard let data = try await send("GET", "/diaries") else { return [] }
        return try JSONDecoder().decode([Diary].self, from: data)
    }

    func saveDiary(_ body: String) async throws {
        _ = try await send("POST", "/diaries", body: ["body": body])
    }

    func deleteDiary(_ id: Int) async throws { _ = try await send("DELETE", "/diaries/\(id)") }
}
