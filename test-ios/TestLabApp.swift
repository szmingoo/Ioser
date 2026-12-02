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

final class LabStore: ObservableObject {
    @Published private(set) var data = LabData()
    @Published var error: String?
    private let disk = LabDisk(file: FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("TestLab/state.json"))
    private var readable = true

    init() {
        do { data = try disk.load() }
        catch { readable = false; self.error = "测试数据无法读取，原文件已保留。" }
    }

    @discardableResult func change(_ transaction: (inout LabData) -> Void) -> Bool {
        guard readable else { error = "测试数据无法读取，原文件已保留。"; return false }
        var next = data
        transaction(&next)
        do { try disk.save(next); data = next; return true }
        catch { self.error = "保存失败，请重试。"; return false }
    }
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
            if !store.data.loggedIn && !changedPassword {
                LoginScreen(store: store)
            } else {
                switch page {
                case .main:
                    VStack(spacing: 0) {
                        ScrollView {
                            switch tab {
                            case .plans: PlansScreen(store: store) { plan, editing in page = .plan(plan, editing: editing) }
                            case .diary: DiariesScreen(diaries: store.data.diaries) { page = .diary }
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
        .onChange(of: store.data.loggedIn) { loggedIn in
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
                    Primary(title: "登录", id: "login.submit", action: logIn)
                }
                Text("测试账号 test · 初始密码 123456").font(.footnote)
                Text("所有数据保存在当前模拟器").font(.footnote).foregroundStyle(.secondary)
            }.padding(24).padding(.top, 24)
        }.background(Color(uiColor: .systemGroupedBackground))
    }

    private func logIn() {
        let user = Lab.trimmed(account)
        guard !user.isEmpty && !password.isEmpty else { feedback = "请输入账号和密码"; return }
        guard user == Lab.account && Lab.digest(password) == store.data.password else { feedback = "账号或密码错误"; return }
        store.change { $0.loggedIn = true }
    }
}

private struct PlansScreen: View {
    @ObservedObject var store: LabStore
    let edit: (Plan, Bool) -> Void
    @State private var pending: Plan?

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            LabHeading(title: "计划", subtitle: "共 \(store.data.plans.count) 条计划")
            Primary(title: "新建计划", id: "plan.add") { edit(Plan(), false) }
            if store.data.plans.isEmpty {
                LabCard { Text("还没有计划").font(.headline); Text("点击新建计划，记录要做的事。").font(.subheadline).foregroundStyle(.secondary) }
            }
            ForEach(store.data.plans) { plan in
                LabCard {
                    Text(plan.title).font(.headline)
                    if !plan.body.isEmpty { Text(plan.body).foregroundStyle(.secondary) }
                    Text(plan.date.formatted(.dateTime.year().month().day())).font(.footnote).foregroundStyle(.secondary)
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
            Button("删除", role: .destructive) { store.change { $0.plans.removeAll { $0.id == plan.id } } }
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
            DatePicker("计划日期", selection: $draft.date, displayedComponents: .date).accessibilityIdentifier("plan.date")
            Feedback(text: feedback)
            Primary(title: "保存计划", id: "plan.save") {
                var plan = draft
                plan.title = Lab.trimmed(plan.title); plan.body = Lab.trimmed(plan.body)
                guard !plan.title.isEmpty else { feedback = "请输入计划标题"; return }
                if store.change({ $0.save(plan) }) { close() }
            }
        }
        .alert("放弃未保存的修改？", isPresented: $discard) {
            Button("继续编辑", role: .cancel) {}
            Button("放弃修改", role: .destructive, action: close)
        } message: { Text("返回后，本次修改不会保存。") }
    }
}

private struct DiariesScreen: View {
    let diaries: [Diary]
    let add: () -> Void
    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            LabHeading(title: "日记", subtitle: "共 \(diaries.count) 条日记")
            Primary(title: "新建日记", id: "diary.add", action: add)
            if diaries.isEmpty { LabCard { Text("还没有日记").foregroundStyle(.secondary) } }
            ForEach(diaries) { diary in LabCard { Text(diary.preview).accessibilityIdentifier("diary.preview") } }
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
                if store.change({ $0.diaries.insert(Diary(body: content), at: 0) }) { close() }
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
                        Text(Lab.account).font(.title2.bold())
                        Text("当前头像：\(store.data.avatar)").accessibilityIdentifier("profile.avatar")
                        Text("计划数量：\(store.data.plans.count)").foregroundStyle(.secondary)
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
            Button("退出", role: .destructive) { store.change { $0.loggedIn = false } }
        } message: { Text("计划、日记、头像和当前密码会保留。") }
        .alert("恢复初始测试数据？", isPresented: $reset) {
            Button("取消", role: .cancel) {}
            Button("恢复", role: .destructive) { store.change { $0 = LabData() } }
        } message: { Text("将删除全部计划和日记、恢复默认头像和初始密码，并退出登录。") }
    }

    private var avatar: some View {
        let palette: [Color] = [.blue, .mint, .orange, .pink, .purple]
        let color = palette[Lab.avatars.firstIndex(of: store.data.avatar) ?? 0]
        return Group {
            if let image = store.data.avatarImage.flatMap({ UIImage(data: $0) }) {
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
                    Button(name) {
                        if store.change({ $0.avatar = name; $0.avatarImage = nil }) { dismiss() }
                    }.disabled(loading)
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
                    if store.change({ $0.avatar = "相册图片"; $0.avatarImage = avatar }) { dismiss() }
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
                    if let problem = Lab.passwordError(current: current, replacement: replacement, repeated: repeated, saved: store.data.password) {
                        feedback = problem; return
                    }
                    completed = true
                    if !store.change({ $0.password = Lab.digest(replacement); $0.loggedIn = false }) { completed = false }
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
