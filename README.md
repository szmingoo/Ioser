# Ioser · iOS AI 测试工作台

参考 Androider 的 Electron / React 界面与功能实现，运行目标为 **macOS + Xcode iOS Simulator + Simulator 版 `.app`**。
功能用例使用 Midscene iOS SDK，稳定性测试使用 Appium WebDriverAgent（WDA）与本项目的状态图探索器。

当前代码已进行 Windows 上的类型检查、构建、协议测试和 Electron 界面测试。
**当前环境没有 macOS；真实 Simulator、Xcode 编译 WDA、真实模型操作和 DMG 安装尚未验收。**
双架构构建配置不等同于已完成两种 Mac 的运行验证。

## 功能

- 沿用 Androider 的导航、用例列表、编辑弹窗、模型配置、执行进度、报告与数据库界面。
- 已同步 Androider 最新源码的导航交互：点击侧栏空白处或聚焦侧栏后按 Enter / 空格收放，记住状态，收起后悬停显示名称；MobSF 和 ZAP 连接配置独立放在“项目设置”中。
- 安全扫描使用独立 MobSF 服务，选择 Simulator `.app` 后自动封装送检；支持风险筛选、证据搜索、扫描历史、HTML、原始 PDF 和 JSON 导出。
- 数据库、MobSF 和 ZAP 配置页可以部署本机 Docker 服务并在验证后保存连接。安全扫描页可离线导入 ZAP JSON 报告并导出 HTML 或 JSON 摘要。
- 对照 Androider 1.0.27 更新了统一模型配置，以及静态分析与运行检查的组合流程。iOS 运行检查使用 WDA Explorer。
- 对照 Androider 1.0.28 同步探索测试的必填自动登录：启动前识别登录页并填入账号密码，登录未完成则停止；凭据表单不会交给随机事件。
- 对照 Androider 最新源码同步 Figma 验证画板链接持久化与 MobSF/Figma 启动自动连接检查；令牌与 API Key 只保存在本机工作空间，不写入数据库。
- 导入 TXT、Markdown、DOCX、文字 PDF 需求，AI 生成用例；支持手工编写、导入导出、搜索和批量执行。
- 自动发现本机可用 iOS Simulator，启动设备、编译并启动每台设备独立的 WDA 服务。
- “安装升级”可勾选多台已启动的模拟器，支持安装、覆盖更新和确认卸载，逐台显示结果。模拟器实例显示 Xcode 提供的机型及设备类型标识。
- 每台勾选设备执行完整的所选用例，设备间并发，同一设备顺序执行；支持停止、超时、实时日志和 Midscene HTML 报告。
- 独立采集应用进程 CPU、RSS 内存和曲线，保存本机历史。
- 稳定性探索支持状态图、未尝试动作优先、未探索路径导航、Double SARSA、历史动作模型和有上限的重启恢复。
- 探索性测试固定验证“新建、保存、编辑、删除”四类业务操作：从 iOS 无障碍标签识别对应控件，成功执行后在日志和报告中标注已验证/未验证；与 Androider 一致，不再显示该开关。Android 版由 Kea2 桥接识别，Ioser 由 WDA Explorer 识别。
- 支持可选 JSON 业务规则与只检查不操作的 invariant，规则按应用保存，可从脚本库复用。
- 逐步截图默认关闭，开关位于“稳定性测试 → 测试配置”底部、性能采集选项下方，与 Androider 一致。
- 开启逐步截图后，保存探索前后页面、计划操作位置和规则操作截图；关闭时不采集图片，保留失败明细与结构化证据。
- 支持本地文件存储与可选 PostgreSQL，凭据使用 Electron safeStorage（macOS Keychain）加密。

## 在 Mac 上准备环境

需要完整 Xcode，单独的 Command Line Tools 不包含 iOS Simulator。
首次打开 Xcode 完成组件安装和许可确认，在 Settings → Components 下载兼容的 iOS Runtime，
在 Devices and Simulators 中创建模拟器。

使用与 Mac 芯片匹配的 Node.js 24，然后在项目根目录运行：

```sh
npm ci --include=optional
npm run doctor
npm start
```

若 Electron 二进制未被 npm 安装脚本下载，运行 `node node_modules/electron/install.js` 后重试。
安装后的 DMG 应用内置 Electron、Node 运行时、Midscene 与 WDA 工程；使用者仍需准备完整 Xcode 和 iOS Runtime。

## 使用

1. 在“模型配置”填写支持文本和图片输入的模型连接。用例生成、Midscene 执行和 UI 对比共用已保存的连接。连接 LM Studio 时，“读取列表”会显示已加载的聊天模型。“测试连接”通过一张测试图片检查模型能否识别图像。读取旧版双模型配置时优先沿用执行模型，首次保存时将原配置备份为 `settings.json.legacy-models-backup`。
2. 在“模拟器配置”检测设备，点击“启动模拟器”，再点击“启动 WDA”。首次编译可能需要几分钟，日志位于数据目录 `wda/`。
3. 从侧栏“测试用例”下方进入“安装升级”，选择已启动的 Simulator，导入 Simulator 版 `.app` 并点击“安装升级”。应用安装后自动填写被测应用 Bundle ID。应用管理可在启动 WDA 前进行。
4. 编写或生成用例，勾选已连接设备，执行并查看进度、截图和报告。
5. “稳定性测试”选择设备、已安装应用和参数；普通用例执行与稳定性探索互斥。
6. 在“项目设置 → MobSF 连接配置”保存并测试服务连接，再到“安全扫描”选择 Simulator `.app`；静态扫描独立运行，不需要启动模拟器或 WDA。

### 录制回放

1. 在“项目设置 → MinIO 连接配置”部署本机服务，或填写现有 S3 服务地址、存储桶、对象前缀和密钥。
2. 在“录制回放”选择已启动 WDA 的 iOS Simulator 和已安装应用。点击“开始录制”，可以在实时画面点击、长按、拖动、滚动或输入文字，也可以缩放预览及拖动对话框四角。
3. 停止录制并命名后，Ioser 会把 YAML 同步到 MinIO。脚本列表支持分页、查看、搜索和编辑 YAML，以及更名和重试上传。录入的文字会写入脚本，请使用测试数据。
4. 回放时选择目标模拟器和应用。脚本按目标窗口尺寸换算触点，目标屏幕需与录制时保持同一方向。可查看实时画面、停止回放并打开逐步报告。

### UI 对比与探索性测试

在“项目设置 → Figma 连接配置”保存访问令牌。读取画板需要 `file_content:read`，读取文件夹还需要 `folders:read`。验证用画板链接会随令牌保存在本机。

在“UI 对比”选择用例、已连接 WDA 的模拟器及该模拟器上已安装的应用，再粘贴画板链接。用例执行结束后，统一模型根据 Figma 设计图和 iOS 截图输出按严重程度筛选的差异明细。WDA 提供可唯一匹配控件的文案、相对位置与尺寸实测。

结果包含按比例缩放的差异图和原像素热力图。原像素按共同左上角对齐，颜色容差为 16/255，同时报告重叠区域的 SSIM，以及设计区域和 4×4 网格的差异明细。通过“历史记录”可查看旧结果并下载包含图片和实测数据的离线 HTML 报告。对比历史、图片和报告独立保存在 `visual-comparisons`。

“探索性测试”默认时长上限为 20 分钟，设为 0 可取消时长上限。达到事件上限、时长上限或连续 100 个事件未发现新界面时结束。填写 Figma 文件夹、文件、页面或画板链接后，系统在探索中匹配画板，将难以区分的目标标记为“待确认”，全部确认覆盖时提前结束。报告含设计图和匹配证据。覆盖模式会采集匹配所需截图，逐步截图开关控制操作轨迹中的截图。

探索测试的自动登录账号和密码均为必填。开始后先读取 WDA 可访问性树：发现账号／密码输入框及登录、提交、进入等按钮时，自动填入凭据并提交；已经处于已登录状态则跳过；应用运行中出现同样表单（如会话过期）会重新引导。登录超时、提交后仍停留在登录页或明确报错时，本次测试停止并记录原因。凭据只用于本次登录，不写入测试报告，不随表单草稿保存到本地，也不会通过界面状态广播回传；主进程只把它保存在本机测试记录中。登录识别基于无障碍标签与控件名称的规则，自绘、WebView、验证码或 OAuth 页面不能保证识别，需要按具体应用补充规则。

可用 iOS 版本和机型取决于当前 Mac、Xcode 和已安装 Runtime。
真机版 `.app`、IPA、ZIP 不支持导入，不能通过改后缀转换。
Apple Silicon 默认使用 arm64 Simulator 应用；Intel 使用 x86_64。
程序也会识别 Rosetta 下的实际 Apple Silicon 硬件，避免仅按 Electron 进程架构判断。
安装前校验构建平台、Mach-O、架构和最低 iOS 版本。同 Bundle ID 使用覆盖安装，保留应用数据。卸载只列出可管理的用户应用，确认后删除所选模拟器内的应用及本地数据。

Simulator 并不具备全部真机硬件能力。CPU 按相邻采样的累计 CPU 时间增量除以时间间隔和主机核心数计算，
首个采样及进程变化时重置基线；旧版 ps 估计值历史会在界面单独标注。内存使用 RSS，以 Mac 物理内存为分母。
目前统计该应用的 Simulator 启动进程，未汇总独立扩展与 WebKit 服务的资源占用。
这些数值不能代表真实 iPhone 性能；存储字段 `memoryPssMb` 仅为兼容已有 UI，iOS 下内容是 RSS。

## MobSF 安全扫描

已对照 Androider 1.0.14 的安全扫描实现，复用其页面位置（测试用例之后）、进度、日志、筛选、历史与报告交互。
服务地址、API Key、连接测试与部署说明统一位于“项目设置 → MobSF 连接配置”；安全扫描页显示服务摘要，支持一键跳转。
切换配置页面后，已选 `.app` 在当前进程中保留。扫描中允许查看配置，结束后可修改；后台也拒绝扫描中的连接修改。
MobSF v4.6.4 的 iOS 报告与 APK 不同，Ioser 独立映射 `bundle_id` / `app_version`、ATS、隐私权限、二进制规则、
主程序 Mach-O 防护、dylib / Framework、文件与疑似敏感信息；完整原始内容保留在 JSON / PDF 中。

Mac 上启动 Docker Desktop，在“项目设置 → MobSF 连接配置”点击“部署环境”。Ioser 验证本机服务后会自动填写并加密保存地址与 API Key。

也可使用命令行部署：

```sh
npm run setup:security
```

安装 DMG 后，也可以直接运行随应用附带的脚本，不需要另装 Node：

```sh
sh "/Applications/Ioser.app/Contents/Resources/security-service/scripts/setup-mobsf.sh"
```

服务默认仅监听 `http://127.0.0.1:18001`，独立容器及卷，不复用 Androider 的数据。
固定使用官方 `opensecurity/mobile-security-framework-mobsf:v4.6.4` 多平台镜像，Docker 自动选择 Intel / Apple Silicon 对应架构。
部署脚本生成随机 API Key，保存于 `~/Library/Application Support/Ioser/mobsf-service.env`（权限 600）。
进入“项目设置 → MobSF 连接配置”会导入首次部署凭据并使用系统凭据加密保存，已有配置不会被覆盖。也支持手动配置自己的 MobSF 服务。
点击“保存并测试连接”，再到“安全扫描”选择 `.app` 并开始扫描。

Ioser 在自己的数据目录复制 `.app`，检查外部/循环链接与展开大小，生成 `Payload/<名称>.app` 的临时分析归档，
调用 MobSF `/api/v1/upload` → `/scan` → `/report_json` / `/download_pdf`，通过 `/scan_logs` 接收日志。
这是对官方 iOS 解包入口的适配，不是修改后缀；用户仍只导入 `.app`。原应用保持不变，结束、取消或下次启动时清理本机临时输入。
MobSF 服务端会保留收到的归档及分析数据。“取消等待”停止本机等待，服务端可能继续分析。
扫描历史和报告位于 Ioser 数据目录的 `security/scans`，不写入 PostgreSQL；PDF 下载失败时 HTML / JSON 仍可用。

扫描只反映 Simulator 构建，不等同于 App Store 发布包验证。签名、加密相关结果在 Ioser 中归为“待确认”，保留原始评级作为证据；
原始 MobSF PDF 保持其原始评级。部分多架构 Mach-O 检查只覆盖默认切片，源代码规则和运行时网络、Keychain、动态行为未检测。
在“安全扫描 → 扫描方式”选择“MobSF + WDA 运行检查”，选择已连接 WDA 的 Simulator 和已安装的用户应用。Ioser 从该 Simulator 读取应用包交给 MobSF，然后用 WDA Explorer 记录页面状态、应用意外退出、WDA 超时和规则结果。可设置探索时长、事件上限、Figma 覆盖目标和 JSON 规则脚本。

组合扫描历史可分别打开 MobSF 静态报告和 WDA 运行报告。停止运行检查时会保留已经生成的报告；当静态分析和运行检查只有一项成功时，记录标记为“部分完成”并保留该阶段的报告，与 Androider 1.0.27 一致。已有的 ZAP 告警可在同一页面查看。

真实 MobSF 联调：

```sh
npm run build
npm run test:security
```

测试使用独立的临时官方容器与随机凭据，结束后清理容器及匿名卷，不修改已有服务。
Mac 上分别用 Xcode 编译 ARM64 / x86_64 UIKit `.app`，走原生校验和封装；其他平台使用独立构造的合成 Mach-O 数据验证静态分析链路。
当前已在 Windows 上验证两个架构的真实 MobSF 扫描、HTML / JSON / PDF、Electron 结果筛选、导出和凭据加密；
Mac 原生校验 / ditto 封装、双架构应用运行及 DMG 安装仍待 Mac 实测。

参考官方 [iOS 分析入口](https://github.com/MobSF/Mobile-Security-Framework-MobSF/blob/v4.6.4/mobsf/StaticAnalyzer/views/ios/ipa.py)、
[iOS 报告结构](https://github.com/MobSF/Mobile-Security-Framework-MobSF/blob/v4.6.4/mobsf/StaticAnalyzer/views/ios/db_interaction.py)、
[Mach-O 检查](https://github.com/MobSF/Mobile-Security-Framework-MobSF/blob/v4.6.4/mobsf/StaticAnalyzer/views/common/binary/macho.py)、
[双架构镜像构建](https://github.com/MobSF/Mobile-Security-Framework-MobSF/blob/v4.6.4/.github/workflows/docker-release.yml)。
核对版本对应提交 `9e15fccef0dc3f8843ca94664300771c8faf1d48`。MobSF 使用 GPL-3.0，通过外部服务 API 集成；DMG 不内嵌其服务端代码或镜像。
详细操作见 [部署说明](docs/mobsf-setup.html)。

## ZAP 接口检查与报告导入

在“项目设置 → ZAP 连接配置”点击“部署环境”，本机服务可访问后会自动保存地址和 API Key。也可以手动填写已有 ZAP 服务。
附带的 ZAP 2.17.0 镜像配置使用独立的数据卷，默认回环端口 `18082`，健康检查端口与监听端口一致。连接测试读取版本接口。

在“安全扫描”选择“ZAP 接口检查”，选已启动的 Simulator、已安装应用和指定接口 URL。ZAP 只对该接口发送 HEAD 和 OPTIONS，检查传输协议、响应头和允许的方法。可填写鉴权 Header 或导入 HTTP Basic JSON。鉴权请求使用 HTTPS 或本机回环，Ioser 本地报告省略鉴权信息和 URL 查询参数。
Mac DMG 会附带 Compose 配置、部署脚本和说明。命令行部署方式如下。

```sh
npm run setup:zap
# 安装版：
sh "/Applications/Ioser.app/Contents/Resources/security-service/scripts/setup-zap.sh"
```

在“安全扫描”点击“导入 ZAP 报告”，选择 Traditional JSON Report 或 Traditional JSON Report with Requests and Responses。
文件须为 UTF-8，大小不超过 20 MB。导入可离线完成。结果支持风险等级筛选、搜索、查看受影响地址和修复建议、导出独立 HTML 或 JSON 摘要。
摘要省略请求响应原文及 URL 的查询参数。旧版 ZAP 扫描历史仍可打开，未结束记录显示为中断。
如历史记录提示旧版留有代理恢复记录，请到 macOS 网络设置核对。详见 [ZAP 部署说明](docs/zap-setup.html)。

## 稳定性探索与规则

探索器使用实时可访问性树建立页面状态图，每次操作后重新观察，优先尝试未探索动作。
当前页面动作已尝试时，使用已观察转移寻找可达的未探索路径，并逐步校验；没有可用路径时使用
从 Fastbot3 移植的五步 Double SARSA 双 Q 表更新与 Gumbel 采样选择动作。
奖励结合历史转移、循环降权、去向多样性和目标页面的动作期望。支持点击、列表项长按、
文本输入（英文数字、中文、测试邮箱），以及多个滚动区域的四向滑动。

时间变化和输入框内容不会单独制造新状态。持续原地循环、长期没有新路径和目标应用意外退出
会触发恢复；每次测试最多恢复 5 次，达到上限后明确失败，不无限重试。
状态图默认最多 2000 个状态、20000 条转移，达到上限时停止并记录原因。
随机种子和真实操作轨迹会保留，但固定种子无法消除网络、动画与业务数据变化。

Kea2 的构建记录指向 Fastbot3 提交 `177807df60a8281921435462fe7b98910ad5fcfc`。
本项目保留对应 C++ 源码并把其中的双 Q 更新、学习率、采样及奖励辅助逻辑适配为 TypeScript，
再接入 WDA 页面状态与前沿搜索；没有运行 Android 原生库或 Fastbot iOS 预编译框架。
这不是完整 Fastbot Android 引擎的跨平台复刻。
来源及适配差异见 [third_party/fastbot3/ORIGIN.md](third_party/fastbot3/ORIGIN.md)。其他参考：

- [Fastbot2 论文](https://chao-peng.github.io/publication/ase22/ase22.pdf)
- [DroidBot 的输入策略](https://github.com/honeynet/droidbot/blob/master/droidbot/input_policy.py)
- [DroidBot 的 UTG](https://github.com/honeynet/droidbot/blob/master/droidbot/utg.py)
- [Stoat](https://github.com/tingsu/Stoat)

登录由上面的必填自动登录引导处理；验证码、特定数据和复杂业务入口仍应通过规则准备。无可访问控件的自绘页面可能无法完整探索，自动登录也可能无法识别此类表单。
有限时长内不能保证全部业务页面或源码覆盖。

规则格式见 [examples/stability/login.json](examples/stability/login.json)。支持 `tap`、`input`、`swipe`、`wait`，
`expect` 支持控件存在或不存在。`when` 支持单个标签或数组（全部满足）。
`kind` 默认为 `property`；`invariant` 的 `actions` 必须为空，只做断言。
业务规则可配置 `probability`（0 < p ≤ 1）和 `maxTries`（正整数）。
控件以可访问性 label、name 或 value 精确匹配。规则内容需与目标应用实际控件相符。

调度适配自 Kea2 `KeaTestRunner.run/getCheckableProperties`：在同一页面快照检查所有不变量与前置条件，
使用共享概率阈值筛选，随机选一条业务规则执行。执行后先检查结果页面，再继续探索。
为防止规则饿死探索，同一轮不重复运行相同“规则 + 页面状态”，连续规则最多 100 次。
不变量检查次数和中断另有真实记录，避免用“执行数减失败数”推算而把中断算作通过。

每个 Bundle ID 的历史动作转移保存到 `stability-models/<Bundle ID>.json`，下次运行自动复用；
每次运行的状态发现数与动作次数独立统计。模型损坏或版本不符会记录原因并重新学习。
该 JSON 不读取或覆盖 Kea2 的 Android `.fbm` 模型。来源见 [third_party/kea2-core/ORIGIN.md](third_party/kea2-core/ORIGIN.md)。

未触发、中断、断言失败与执行错误分别记录；未触发和中断不会计为通过。
Kea2 Python 规则不能直接导入。

与 Androider 仍有差距的项目包括：完整 Python 规则及自定义选择器/分支/共享状态、
已确认的 iOS 崩溃堆栈与应用卡死诊断、独立扩展/WebKit 进程的资源汇总。
当前的意外退出记录和 WDA 超时不是这几项能力的等价实现。

对照 Androider 1.0.12 当前源码核对后，已补回无 label 列表单元格的子控件文字识别、
CPU 采样基线、稳定性中断计数恢复、最近日志有界读取和广播去除规则源码。
缺失的已结束报告可由原始证据重新生成。异常退出时尚未完成的规则计为中断，不计通过。
用例编辑/导入导出/AI 生成、提示词编辑、模型配置、并发调度/停止/超时、执行进度、
最近报告清理、数据库同步和规则脚本库的通用链路保留；Android 数据迁移与 Windows 便携安装行为不适用于新的 macOS 工作空间。

## 报告

主报告直接移植 Kea2 1.2.4 的 HTML 模板，保留布局、颜色、趋势图、截图横向浏览、搜索、分页、排序、
规则类型筛选、错误折叠和多错误标签页交互。Bootstrap、图标和 Chart.js 随报告保存，打开报告无需访问 CDN。
概览统计异常规则种类，表格保留失败次数和错误次数；业务规则执行趋势按触发过的不同规则累计。
关闭逐步截图也保留违规列表。探索前截图上的红、蓝、绿框分别表示计划点击/输入、长按、滚动区域，
操作后截图保留真实结果。标记由网页叠加绘制，原始 PNG 不被修改。

iOS 没有可直接等同 Android Activity 的页面总数，因此使用页面状态发现数和状态转移趋势，
不伪造覆盖百分比。“应用意外退出”和“WDA 超时”分别记录，不能直接等同于已确认崩溃或 Android ANR。

每个会话目录包含：

- `index.html` / `bug_report.html`：Kea2 模板主报告。
- `details.html` / `events.html`：完整操作轨迹、截图与性能曲线。
- `steps.jsonl`：逐事件的动作、状态变化、规则结果与截图关联。
- `screenshots/`：开启逐步截图时采集的真实图片；失败会记录原因，不借用其他步骤图片。
- `graph.json`、`rules-statistics.json`、`performance.json`：结构化证据。

Kea2 与 Fastbot 派生部分保留原许可和来源声明，**当前仅适用于其许可允许的内部使用**。
项目标记为 private / UNLICENSED，不以 MIT 许可覆盖第三方限制；DMG 随包保留许可。
详见 [assets/reports/NOTICE.md](assets/reports/NOTICE.md) 及 `third_party/` 中的许可文件。

## 数据与数据库

macOS 默认数据目录为 `~/Library/Application Support/Ioser`，也可通过 `IOSER_DATA_DIR` 指定独立目录。
开发者原项目的模型密钥、数据库密码、用例、APK 和报告不会随源码或 DMG 导入。

可使用自己的 PostgreSQL 15+ 数据库：在“数据库配置”保存连接信息，点击“执行 SQL”初始化，
然后“连接并使用”。表前缀为 `ioser_`，与 Androider 独立；未连接数据库时使用本地工作空间。

安装并启动 Docker Desktop 后，可在“项目设置 → 数据库配置”点击“部署环境”。首次启动的容器会自动执行初始化 SQL。
Ioser 验证数据库连接后加密保存连接信息，再点击“连接并使用”载入数据库工作空间。当前连接公司数据库时，先断开再部署本机服务。
已同步 Androider 的 PostgreSQL 16 迁移：本机部署使用官方多平台 `postgres:16-alpine` 镜像（Docker 自动选择 Intel / Apple Silicon 架构）和 `ioser-postgres16-data` 数据卷，数据目录为 `/var/lib/postgresql/data`。旧版本（PostgreSQL 18）的数据卷不会被静默复用；部署时会检查现有容器镜像和数据卷，若检测到旧配置，需先做逻辑备份并恢复到 PostgreSQL 16，再部署环境。初始化 SQL 挂载失效时再次点击“部署环境”可重建挂载并复用原数据卷。
开发环境也可运行 `npm run setup:db`。
使用独立的 `ioser-postgres` 容器和数据卷，数据库/用户名为 `ioser`，随机密码写入本项目 `.env`。
默认回环端口 15432，可在 `.env` 配置 `IOSER_DB_PORT`，并在界面填写同一端口。
已有 .env 内容和密码会保留。当前仅核对脚本和隔离配置，未在本环境启动此容器。

## 检查与打包

```sh
npm run typecheck
npm test
npm run build
npm run test:ui
npm run test:ios
npm run pack
```

`test:ios` 必须在 Mac 上执行，会编译独立测试 `.app`、安装到一个 Simulator、启动本项目 WDA 并验证探索、截图与报告，
最后清理自己的测试应用和进程。可用 `IOSER_SIMULATOR_UDID` 指定目标设备。
该脚本已加入源码，当前 Windows 环境尚未执行它，也未验证其 Objective-C 夹具的 Xcode 编译。
协议与图算法测试使用明确标注的测试夹具，不能当作真实 iOS 或模型验收。

默认按当前 Node 原生架构构建 DMG，输出到 `release/`：

- Apple Silicon：`npm run pack:arm64` → `Ioser-1.0.0-mac-arm64.dmg`
- Intel：`npm run pack:x64` → `Ioser-1.0.0-mac-x64.dmg`

在对应架构的 Mac 上执行 `npm ci --include=optional` 安装依赖。打包时会用 Electron 检查包内的模块解析，
并实际通过 `sharp` 读写 PNG。运行 `bash test-ios/build-and-verify.command --package-only` 可进一步挂载
生成的 DMG，用其中的 Ioser 可执行文件验证模块和原生库。
Windows 可检查、构建源码并预览桌面 UI，不能运行 iOS Simulator 或生成实际 DMG。
构建脚本会明确拒绝 Windows 打包。正式外部分发还需要配置 macOS 应用签名和公证。
