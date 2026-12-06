import PhotosUI
import SwiftUI
import UIKit

@main
struct TestLabApp: App {
    @StateObject private var store = LabStore()
    var body: some Scene {
        WindowGroup { TestLabHome(store: store).preferredColorScheme(.light).tint(.indigo) }
    }
}

@MainActor
final class LabStore: ObservableObject {
    @Published var session = LabSession()
    @Published var plans: [Plan] = []
    @Published var diaries: [Diary] = []
    @Published var error: String?
    @Published private(set) var loading = false
    private let disk = LabDisk(file: FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("TestLab/session.json"))
    private var api: LabAPI { LabAPI(server: session.server, token: session.token) }

    var loggedIn: Bool { !session.token.isEmpty }

    init() {
        do { session = try disk.load() }
        catch { self.error = "会话数据无法读取，原文件已保留。" }
    }

    private func persist() {
        do { try disk.save(session) }
        catch { self.error = "保存失败，请重试。" }
    }

    private func run<T>(_ action: () async throws -> T, success: ((T) async -> Void)? = nil) async -> Bool {
        loading = true
        defer { loading = false }
        do {
            let value = try await action()
            if let success { await success(value) }
            return true
        } catch let failure as LabAPIError {
            if case .unauthorized = failure { logoutLocal() }
            self.error = failure.errorDescription ?? "服务请求失败"
            return false
        } catch {
            self.error = "操作失败，请重试。"
            return false
        }
    }

    func login(user: String, password: String) async -> Bool {
        let result = await run({ try await LabAPI(server: self.session.server).login(user, password) }) { session in
            self.session.token = session.token
            self.session.username = session.username
            self.persist()
        }
        guard result else { return false }
        await reload()
        return loggedIn
    }

    func logout() async {
        if loggedIn { _ = await run({ try await self.api.logout() }) }
        logoutLocal()
    }

    private func logoutLocal() {
        session.token = ""
        session.username = ""
        plans = []
        diaries = []
        persist()
    }

    func reload() async {
        guard loggedIn else { return }
        loading = true
        defer { loading = false }
        do {
            plans = try await api.plans()
            diaries = try await api.diaries()
        } catch let failure as LabAPIError {
            if case .unauthorized = failure { logoutLocal() }
            self.error = failure.errorDescription ?? "读取数据失败"
        } catch {
            self.error = "读取数据失败，请重试。"
        }
    }

    func setServer(_ value: String) async -> Bool {
        let normalized: String
        do { normalized = try Lab.validateServer(value) }
        catch { self.error = error.localizedDescription; return false }
        if normalized == session.server { return true }
        if loggedIn { _ = await run({ try await self.api.logout() }) }
        session.server = normalized
        logoutLocal()
        return true
    }

    func savePlan(_ plan: Plan) async -> Bool {
        await run({ try await self.api.savePlan(plan) }) { _ in await self.reload() }
    }

    func deletePlan(_ id: Int) async -> Bool {
        await run({ try await self.api.deletePlan(id) }) { _ in await self.reload() }
    }

    func saveDiary(_ body: String) async -> Bool {
        await run({ try await self.api.saveDiary(body) }) { _ in await self.reload() }
    }

    func deleteDiary(_ id: Int) async -> Bool {
        await run({ try await self.api.deleteDiary(id) }) { _ in await self.reload() }
    }

    func changePassword(old: String, new: String) async -> Bool {
        let result = await run({ try await self.api.changePassword(old, new) })
        if result { logoutLocal() }
        return result
    }

    func reset() async -> Bool {
        let result = await run({ try await self.api.reset() })
        if result {
            session.avatar = Lab.initialAvatar
            session.avatarImage = nil
            logoutLocal()
        }
        return result
    }

    func setAvatar(_ name: String) { session.avatar = name; session.avatarImage = nil; persist() }
    func setAvatarImage(_ data: Data) { session.avatar = "相册图片"; session.avatarImage = data; persist() }
}

private enum LabTab: String, CaseIterable {
    case plans = "计划", diary = "日记", profile = "我的"
    var id: String {
        switch self { case .plans: return "plans"; case .diary: return "diary"; case .profile: return "profile" }
    }
    var icon: String {
        switch self { case .plans: return "checklist"; case .diary: return "book"; case .profile: return "person.crop.circle" }
    }
}

private enum LabPage: Equatable {
    case main, plan(Plan, editing: Bool), diary, password
}

struct TestLabHome: View {
    @ObservedObject var store: LabStore
    @State private var tab = LabTab.plans
    @State private var page = LabPage.main
    @State private var changedPassword = false

    private var tabs: [LabTab] {
        #if TESTLAB_LEGACY
        return [.plans, .profile]
        #else
        return LabTab.allCases
        #endif
    }

    var body: some View {
        Group {
            if !store.loggedIn && !changedPassword {
                LoginScreen(store: store)
            } else {
                switch page {
                case .main:
                    VStack(spacing: 0) {
                        ScrollView {
                            switch tab {
                            case .plans: PlansScreen(store: store) { plan, editing in page = .plan(plan, editing: editing) }
                            case .diary: DiariesScreen(store: store) { page = .diary }
                            case .profile: ProfileScreen(store: store) { page = .password }
                            }
                        }
                        .accessibilityIdentifier("testlab.scroll")
                        Divider()
                        HStack {
                            ForEach(tabs, id: \.self) { item in
                                Button { tab = item } label: {
                                    VStack(spacing: 4) {
                                        Image(systemName: item.icon)
                                        Text(item.rawValue).font(.caption)
                                    }
                                    .frame(maxWidth: .infinity)
                                    .padding(.vertical, 9)
                                    .foregroundStyle(item == tab ? Color.indigo : Color(uiColor: .secondaryLabel))
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel(item.rawValue)
                                .accessibilityIdentifier("nav.\(item.id)")
                                .accessibilityAddTraits(item == tab ? .isSelected : [])
                            }
                        }.background(.regularMaterial)
                    }.background(Color(uiColor: .systemGroupedBackground))
                case let .plan(plan, editing):
                    PlanEditor(plan: plan, editing: editing, store: store) { page = .main }
                case .diary:
                    DiaryEditor(store: store) { page = .main }
                case .password:
                    PasswordEditor(store: store, completed: $changedPassword) { changedPassword = false; page = .main }
                }
            }
        }
        .onChange(of: store.loggedIn) { loggedIn in
            if loggedIn || !changedPassword { tab = .plans; page = .main }
        }
        .alert("计划测试台", isPresented: Binding(get: { store.error != nil }, set: { if !$0 { store.error = nil } })) {
            Button("确定") { store.error = nil }
        } message: { Text(store.error ?? "") }
    }
}

private struct LoginScreen: View {
    @ObservedObject var store: LabStore
    @State private var account = ""
    @State private var password = ""
    @State private var feedback = ""
    @State private var configure = false
    @State private var serverDraft = ""

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                Label("计划测试台", systemImage: "checkmark.square.fill").foregroundStyle(Color.indigo)
                Text("欢迎回来").font(.largeTitle.bold())
                Text("自动化测试账号").font(.headline).foregroundStyle(.secondary)
                LabCard {
                    LabField(title: "账号") {
                        TextField("请输入账号", text: $account).textContentType(.username)
                            .textInputAutocapitalization(.never).autocorrectionDisabled().accessibilityIdentifier("login.account")
                    }
                    LabField(title: "密码") {
                        SecureField("请输入密码", text: $password).textContentType(.password).accessibilityIdentifier("login.password")
                    }
                    Feedback(text: feedback)
                    Primary(title: store.loading ? "登录中…" : "登录", id: "login.submit", action: logIn)
                }
                Button { serverDraft = store.session.server; configure = true } label: {
                    Label(store.session.server, systemImage: "server.rack").font(.footnote)
                }
                .accessibilityIdentifier("login.server")
                Text("测试账号 test · 初始密码 123456").font(.footnote)
                Text("账号与数据保存在服务端，可多端共用。").font(.footnote).foregroundStyle(.secondary)
            }.padding(24).padding(.top, 24)
        }
        .background(Color(uiColor: .systemGroupedBackground))
        .sheet(isPresented: $configure) {
            NavigationStack {
                Form {
                    Section("FastAPI 服务地址") {
                        TextField("http://192.168.53.1:8765", text: $serverDraft)
                            .textInputAutocapitalization(.never).autocorrectionDisabled().accessibilityIdentifier("server.address")
                    }
                }
                .navigationTitle("服务地址")
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("取消") { configure = false } }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("保存") {
                            Task {
                                if await store.setServer(serverDraft) { configure = false }
                                else { feedback = store.error ?? "服务地址无效" }
                            }
                        }
                    }
                }
            }
        }
    }

    private func logIn() {
        let user = Lab.trimmed(account)
        guard !user.isEmpty && !password.isEmpty else { feedback = "请输入账号和密码"; return }
        feedback = ""
        Task {
            if await store.login(user: user, password: password) { feedback = "" }
            else { feedback = store.error ?? "登录失败" }
        }
    }
}

private struct PlansScreen: View {
    @ObservedObject var store: LabStore
    let edit: (Plan, Bool) -> Void
    @State private var pending: Plan?

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            LabHeading(title: "计划", subtitle: "共 \(store.plans.count) 条计划")
            Primary(title: "新建计划", id: "plan.add") { edit(Plan(), false) }
            if store.plans.isEmpty {
                LabCard { Text("还没有计划").font(.headline); Text("点击新建计划，记录要做的事。").font(.subheadline).foregroundStyle(.secondary) }
            }
            ForEach(store.plans) { plan in
                LabCard {
                    Text(plan.title).font(.headline)
                    if !plan.body.isEmpty { Text(plan.body).foregroundStyle(.secondary) }
                    Text(plan.date).font(.footnote).foregroundStyle(.secondary)
                    HStack {
                        Button("编辑") { edit(plan, true) }.accessibilityIdentifier("plan.edit")
                        Spacer()
                        Button("删除", role: .destructive) { pending = plan }.accessibilityIdentifier("plan.delete")
                    }.buttonStyle(.borderless)
                }
            }
        }.padding(22)
        .alert("删除计划？", isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }), presenting: pending) { plan in
            Button("取消", role: .cancel) {}
            Button("删除", role: .destructive) { Task { _ = await store.deletePlan(plan.id) } }
        } message: { plan in Text("将删除「\(plan.title)」。") }
    }
}

private struct PlanEditor: View {
    let editing: Bool
    @ObservedObject var store: LabStore
    let close: () -> Void
    let initial: Plan
    @State private var draft: Plan
    @State private var discard = false
    @State private var feedback = ""

    init(plan: Plan, editing: Bool, store: LabStore, close: @escaping () -> Void) {
        self.initial = plan; self.editing = editing; self.store = store; self.close = close
        _draft = State(initialValue: plan)
    }

    var body: some View {
        LabForm(title: editing ? "编辑计划" : "新建计划", back: { if draft != initial { discard = true } else { close() } }) {
            LabField(title: "计划标题") {
                TextField("输入计划标题", text: $draft.title).accessibilityIdentifier("plan.title")
                    .onChange(of: draft.title) { if $0.count > 50 { draft.title = String($0.prefix(50)) } }
            }
            LabField(title: "计划内容") {
                TextEditor(text: $draft.body).frame(minHeight: 96).scrollContentBackground(.hidden).accessibilityIdentifier("plan.body")
                    .onChange(of: draft.body) { if $0.count > 500 { draft.body = String($0.prefix(500)) } }
            }
            DatePicker("计划日期", selection: Binding(
                get: { dateFrom(draft.date) },
                set: { draft.date = dateString($0) }
            ), displayedComponents: .date).accessibilityIdentifier("plan.date")
            Feedback(text: feedback)
            Primary(title: "保存计划", id: "plan.save") {
                var plan = draft
                plan.title = Lab.trimmed(plan.title); plan.body = Lab.trimmed(plan.body)
                guard !plan.title.isEmpty else { feedback = "请输入计划标题"; return }
                Task { if await store.savePlan(plan) { close() } else { feedback = store.error ?? "保存失败" } }
            }
        }
        .alert("放弃未保存的修改？", isPresented: $discard) {
            Button("继续编辑", role: .cancel) {}
            Button("放弃修改", role: .destructive, action: close)
        } message: { Text("返回后，本次修改不会保存。") }
    }

    private func dateFrom(_ value: String) -> Date {
        let formatter = DateFormatter(); formatter.dateFormat = "yyyy-MM-dd"
        return formatter.date(from: value) ?? Date()
    }
    private func dateString(_ date: Date) -> String {
        let formatter = DateFormatter(); formatter.dateFormat = "yyyy-MM-dd"
        return formatter.string(from: date)
    }
}

private struct DiariesScreen: View {
    @ObservedObject var store: LabStore
    let add: () -> Void
    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            LabHeading(title: "日记", subtitle: "共 \(store.diaries.count) 条日记")
            Primary(title: "新建日记", id: "diary.add", action: add)
            if store.diaries.isEmpty { LabCard { Text("还没有日记").foregroundStyle(.secondary) } }
            ForEach(store.diaries) { diary in LabCard { Text(diary.preview).accessibilityIdentifier("diary.preview") } }
        }.padding(22)
    }
}

private struct DiaryEditor: View {
    @ObservedObject var store: LabStore
    let close: () -> Void
    @State private var content = ""
    @State private var feedback = ""
    @State private var discard = false
    var body: some View {
        LabForm(title: "新建日记", back: { if content.isEmpty { close() } else { discard = true } }) {
            LabField(title: "日记内容") {
                TextEditor(text: $content).frame(minHeight: 180).scrollContentBackground(.hidden).accessibilityIdentifier("diary.body")
            }
            Feedback(text: feedback)
            Primary(title: "保存日记", id: "diary.save") {
                guard !Lab.trimmed(content).isEmpty else { feedback = "请输入日记内容"; return }
                Task { if await store.saveDiary(content) { close() } else { feedback = store.error ?? "保存失败" } }
            }
        }.alert("放弃未保存的日记？", isPresented: $discard) {
            Button("继续编辑", role: .cancel) {}
            Button("放弃修改", role: .destructive, action: close)
        }
    }
}

private struct ProfileScreen: View {
    @ObservedObject var store: LabStore
    let changePassword: () -> Void
    @State private var choosingAvatar = false
    @State private var logout = false
    @State private var reset = false

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            LabHeading(title: "我的", subtitle: "管理账号、头像和测试数据")
            LabCard {
                HStack(spacing: 14) {
                    avatar
                    VStack(alignment: .leading, spacing: 6) {
                        Text(store.session.username).font(.title2.bold())
                        Text("当前头像：\(store.session.avatar)").accessibilityIdentifier("profile.avatar")
                        Text("计划数量：\(store.plans.count)").foregroundStyle(.secondary)
                    }
                }
            }
            LabCard {
                Button { choosingAvatar = true } label: { Label("修改头像", systemImage: "person.crop.circle") }
                    .accessibilityIdentifier("profile.avatar.edit")
                Divider()
                Button(action: changePassword) { Label("修改密码", systemImage: "key") }
                    .accessibilityIdentifier("profile.password")
                Divider()
                Button(role: .destructive) { logout = true } label: { Label("退出登录", systemImage: "rectangle.portrait.and.arrow.right") }
                    .accessibilityIdentifier("profile.logout")
            }
            LabCard {
                Button(role: .destructive) { reset = true } label: { Label("恢复初始测试数据", systemImage: "arrow.counterclockwise") }
                    .accessibilityIdentifier("profile.reset")
            }
        }
        .padding(22)
        .sheet(isPresented: $choosingAvatar) { AvatarPicker(store: store) }
        .alert("退出登录？", isPresented: $logout) {
            Button("取消", role: .cancel) {}
            Button("退出", role: .destructive) { Task { await store.logout() } }
        } message: { Text("退出后需要重新输入账号和密码。服务端账号数据会保留。") }
        .alert("恢复初始测试数据？", isPresented: $reset) {
            Button("取消", role: .cancel) {}
            Button("恢复", role: .destructive) { Task { _ = await store.reset() } }
        } message: { Text("将删除服务端此账号的全部计划和日记、恢复初始密码，并退出登录。") }
    }

    private var avatar: some View {
        let palette: [Color] = [.blue, .mint, .orange, .pink, .purple]
        let color = palette[Lab.avatars.firstIndex(of: store.session.avatar) ?? 0]
        return Group {
            if let image = store.session.avatarImage.flatMap({ UIImage(data: $0) }) {
                Image(uiImage: image).resizable().scaledToFill()
            } else {
                ZStack {
                    Circle().fill(color.gradient)
                    Image(systemName: "person.fill").foregroundStyle(.white).font(.title2)
                }
            }
        }.frame(width: 66, height: 66).clipShape(Circle()).accessibilityHidden(true)
    }
}

private struct AvatarPicker: View {
    @Environment(\.dismiss) private var dismiss
    @ObservedObject var store: LabStore
    @State private var item: PhotosPickerItem?
    @State private var loading = false
    @State private var error = ""

    var body: some View {
        NavigationStack {
            List {
                ForEach(Lab.avatars, id: \.self) { name in
                    Button(name) { store.setAvatar(name); dismiss() }.disabled(loading)
                }
                PhotosPicker(selection: $item, matching: .images) { Text("从相册选择图片") }.disabled(loading)
                if loading { ProgressView("正在读取图片") }
                Feedback(text: error)
            }
            .navigationTitle("选择头像")
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(loading) } }
        }.interactiveDismissDisabled(loading)
        .onChange(of: item) { selected in
            guard let selected else { return }
            loading = true; error = ""
            Task { @MainActor in
                defer { loading = false; item = nil }
                do {
                    guard let bytes = try await selected.loadTransferable(type: Data.self),
                        let image = UIImage(data: bytes), let avatar = thumbnail(image)
                    else { error = "头像更新失败，请选择其他图片"; return }
                    store.setAvatarImage(avatar); dismiss()
                } catch { self.error = "头像更新失败，请选择其他图片" }
            }
        }
    }

    private func thumbnail(_ image: UIImage) -> Data? {
        let side = max(image.size.width, image.size.height)
        guard side > 0 else { return nil }
        let ratio = min(1, 480 / side)
        let size = CGSize(width: image.size.width * ratio, height: image.size.height * ratio)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        return UIGraphicsImageRenderer(size: size, format: format).image { _ in
            image.draw(in: CGRect(origin: .zero, size: size))
        }.jpegData(compressionQuality: 0.86)
    }
}

private struct PasswordEditor: View {
    @ObservedObject var store: LabStore
    @Binding var completed: Bool
    let close: () -> Void
    @State private var current = ""
    @State private var replacement = ""
    @State private var repeated = ""
    @State private var feedback = ""
    var body: some View {
        if completed {
            VStack(alignment: .leading, spacing: 18) {
                LabHeading(title: "密码修改成功", subtitle: "请使用新密码重新登录。")
                Primary(title: "去登录", id: "password.login", action: close)
                Spacer()
            }.padding(22).background(Color(uiColor: .systemGroupedBackground))
        } else {
            LabForm(title: "修改密码", back: close) {
                LabField(title: "原密码") { SecureField("请输入原密码", text: $current).accessibilityIdentifier("password.current") }
                LabField(title: "新密码") { SecureField("请输入新密码", text: $replacement).accessibilityIdentifier("password.new") }
                LabField(title: "确认新密码") { SecureField("再次输入新密码", text: $repeated).accessibilityIdentifier("password.confirmation") }
                Feedback(text: feedback)
                Primary(title: "确认修改", id: "password.save") {
                    if current.isEmpty || replacement.isEmpty || repeated.isEmpty { feedback = "请填写完整的密码信息"; return }
                    if !(6...20).contains(replacement.count) || Lab.trimmed(replacement).isEmpty { feedback = "新密码长度应为 6–20 个字符，且不能全为空格"; return }
                    if replacement != repeated { feedback = "两次输入的新密码不一致"; return }
                    if replacement == current { feedback = "新密码不能与原密码相同"; return }
                    Task {
                        if await store.changePassword(old: current, new: replacement) { completed = true }
                        else { feedback = store.error ?? "修改失败" }
                    }
                }
            }
        }
    }
}

private struct LabHeading: View {
    let title: String
    let subtitle: String
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.largeTitle.bold()).accessibilityAddTraits(.isHeader)
            Text(subtitle).font(.subheadline).foregroundStyle(.secondary)
        }.frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct LabCard<Content: View>: View {
    @ViewBuilder let content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 14) { content }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(17)
            .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 16))
    }
}

private struct LabField<Content: View>: View {
    let title: String
    @ViewBuilder let content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            Text(title).font(.subheadline.weight(.medium))
            content.padding(10).background(Color(uiColor: .systemGroupedBackground), in: RoundedRectangle(cornerRadius: 8))
        }
    }
}

private struct LabForm<Content: View>: View {
    let title: String
    let back: () -> Void
    @ViewBuilder let content: Content
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Button(action: back) { Label("返回", systemImage: "chevron.left") }.accessibilityIdentifier("form.back")
                Text(title).font(.largeTitle.bold()).accessibilityAddTraits(.isHeader)
                LabCard { content }
            }.padding(22)
        }.scrollDismissesKeyboard(.interactively).background(Color(uiColor: .systemGroupedBackground))
    }
}

private struct Primary: View {
    let title: String
    let id: String
    let action: () -> Void
    var body: some View {
        Button(action: action) { Text(title).frame(maxWidth: .infinity).padding(.vertical, 4) }
            .buttonStyle(.borderedProminent).accessibilityIdentifier(id)
    }
}

private struct Feedback: View {
    let text: String
    var body: some View {
        if !text.isEmpty { Text(text).font(.subheadline).foregroundStyle(.red).accessibilityIdentifier("form.error") }
    }
}
