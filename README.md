# Ioser · iOS AI 测试工作台

Ioser 是面向 macOS 的 iOS 测试工作台，基于 Electron、React、TypeScript、Midscene iOS SDK 与 WebDriverAgent（WDA）。安装 DMG 后无需另装 Node；完整 Xcode、iOS Runtime 和 iOS Simulator 由使用者准备。

仓库地址：https://github.com/szmingoo/Ioser

## 功能总览

| 模块 | 主要能力 |
| --- | --- |
| 项目设置 | 统一管理模型、模拟器、数据库、MobSF、Figma 连接。文本模型用于生成用例，多模态模型用于界面执行与截图断言；支持 LM Studio 和 OpenAI 兼容服务，凭据加密保存。 |
| 模拟器配置 | 自动发现本机 iOS Simulator，启动设备并为每台实例编译、启动独立 WDA；支持重试 WDA、多设备勾选与并发控制。 |
| 安装升级 | 导入 Simulator 版 `.app`，在多台已启动模拟器上安装或覆盖更新，逐台核验版本和构建号并导出报告。 |
| 卸载应用 | 选择模拟器和已安装应用，逐台核验应用与原数据容器是否移除，可导出 JSON 报告。 |
| 弱网测试 | 对指定服务 IP 自动应用限速和丢包规则，执行所选用例，记录规则核验与清理结果。 |
| 测试用例 | 导入 TXT / Markdown / DOCX / 文字 PDF 生成用例；手工编辑、搜索、批量执行；选择设备和应用后执行，生成 Midscene HTML 报告。 |
| 录制回放 | 通过 MinIO 保存 YAML 脚本；在实时画面中点击、长按、拖动、滚动、输入文字；回放时按目标屏幕换算触点并生成逐步报告。 |
| 稳定性测试 | WDA 可访问性树状态图、未尝试动作优先、Double SARSA 探索、业务规则与 invariant、可选自动登录、WDA 键盘关闭、有上限的恢复；支持录制脚本与定时探索、离线 HTML 报告。 |
| 页面对比 | 读取 Figma 画板并与 iOS 截图、WDA 控件实测比对；按可比区域计算像素差异、热力图与 SSIM，输出按严重程度筛选的差异明细。 |
| 安全扫描 | 调用 MobSF 分析 Simulator `.app`；支持 ATS、隐私权限、Mach-O 防护、dylib/Framework、文件与敏感信息映射，可导出 HTML / JSON / PDF。 |
| 代码扫描 | 代码审查、代码安全检查、代码性能检查；异步任务执行，报告支持 Markdown 美化、变更影响解析和代码块展示，可导出 Word。 |
| 性能采集 | 独立采集应用进程 CPU 与 RSS 内存曲线，记录本机历史；明确区分 Simulator 数据与真实 iPhone 指标。 |
| 版本差异 | 比较两版 Simulator `.app` 的包内文件、Mach-O 架构与符号字节差异，可按路径、符号名、架构筛选并导出离线 HTML。 |
| 数据与报告 | 本地工作空间或可选 PostgreSQL 15+；报告含操作轨迹、截图、状态图、规则统计与结构化证据，支持最近报告清理。 |

## 安装包下载

所有安装包与测试资源位于仓库 `release/` 目录。大文件通过 **Git LFS** 存储；网页下载或克隆后执行 `git lfs pull` 都能获得真实文件。

- 仓库：`https://github.com/szmingoo/Ioser`
- macOS x64 安装包：`release/Ioser-1.0.21-mac-x64.dmg`
- 网页路径：`https://github.com/szmingoo/Ioser/blob/main/release/Ioser-1.0.21-mac-x64.dmg`
- TestLab 测试 App：`release/Ioser-TestLab-1.0.3-x86_64.app`、`release/Ioser-TestLab-1.0.5-x86_64.app`

命令行获取：

```sh
git lfs install
git clone https://github.com/szmingoo/Ioser.git
cd Ioser
git lfs pull
```

安装步骤：

1. 在 macOS 上安装完整 Xcode，首次启动完成组件安装和许可，在 Settings → Components 下载所需 iOS Runtime。
2. 打开 `release/Ioser-1.0.21-mac-x64.dmg`，把 Ioser 拖入“应用程序”。Apple Silicon 机器需已安装 Rosetta 2。
首次启动 Xcode 时完成组件安装和许可确认，并在 Devices and Simulators 中创建模拟器。
3. 从“应用程序”打开 Ioser；在“模拟器配置”启动模拟器，Ioser 会自动编译并启动对应实例的 WDA。
4. 在“模型配置”设置文本模型与多模态模型；本机 LM Studio 可选择并启动已下载模型。
5. 在“安装升级”导入 Simulator 版 `.app`，安装到已启动的模拟器，Bundle ID 会自动回填。
6. 进入“测试用例”“稳定性测试”“页面对比”“安全扫描”“代码扫描”等模块开始测试。

## 快速开始

1. 打开 Xcode 创建并启动 iOS Simulator；Ioser 会自动为每个实例启动独立 WDA，日志位于数据目录 `wda/`。
2. 在“模型配置”分别设置文本模型和多模态模型，分别用于 AI 生成用例与截图/界面分析。
3. 在“测试用例”导入需求生成用例，或手工编写；执行时选择模拟器和已安装应用。
4. 单条“执行”和“执行选中”会弹出目标选择；“运行全部”按已勾选实例和保存的 Bundle ID 分发。
5. “稳定性测试”使用 WDA 可访问性树建立状态图，优先未尝试动作，并支持规则、自动登录、Figma 覆盖和离线报告。探索性测试和稳定性测试的 WDA 探索运行模式均可将自动登录账号和密码留空，直接开始探索。填写两项后，若检测到登录页，会先尝试自动登录。只填写一项时需补齐另一项。
6. 静态安全扫描选择 Simulator `.app`，由 MobSF 独立分析，无需启动 WDA。
7. 代码扫描在本机扫描服务中以异步任务方式运行，完成后可在“查看报告”或“下载 Word”中查看结果。

### 弱网测试

在侧栏打开「弱网测试」，选择 WDA 已就绪的 iOS Simulator、被测应用和弱网档位，填写服务的 IPv4 或 IPv6 地址。可按编号或名称搜索用例，勾选所需用例后点击「开始弱网测试」。

| 档位 | 下载 | 上传 | 双向丢包 |
| --- | ---: | ---: | ---: |
| 带宽受限 | 2048 kbps | 512 kbps | 0% |
| 限速与丢包 | 1024 kbps | 256 kbps | 3% |
| 极弱网络 | 256 kbps | 128 kbps | 8% |

此功能需要 macOS 的非交互管理员授权，使用 PF 和 dummynet。规则按目标 IP 匹配，宿主机上访问同一 IP 的其他应用和模拟器也会受影响。页内报告展示用例进度、规则核验与恢复状态，测试完成后可下载 HTML 报告。需要提前结束时，点击「停止并恢复网络」。失去心跳时，后台进程会尝试清理。

## 运行数据

- 默认数据目录：`~/Library/Application Support/Ioser`，可用 `IOSER_DATA_DIR` 指定其他位置。
- 设备与 WDA 信息、安全扫描、稳定性报告、性能曲线保存在该数据目录下。
- 模型 API Key、数据库密码、MobSF / Figma 凭据通过 macOS Keychain（Electron safeStorage）加密保存。
- 未连接 PostgreSQL 时使用本地工作空间；数据库配置页支持部署本机 Docker 数据库并执行初始化 SQL。

## 源码构建

```sh
npm ci --include=optional
npm run doctor
npm run build
npm start
```

macOS 打包脚本位于 `scripts/pack-mac.mjs`，产物为 `release/Ioser-<版本号>-mac-x64.dmg`。

## 说明

- DMG 内置 Electron、Node 运行时、Midscene 与 WDA 工程，但仍需 Xcode 与 iOS Runtime 才能启动 Simulator 和编译 WDA。
- 模拟器不等于真机；CPU、RSS 与截图数据仅代表 Simulator 环境，不能替代真实 iPhone 性能验证。
- Kea2 / Fastbot 派生模块保留原许可并限定内部使用；MobSF 作为外部服务通过 API 集成。
- 代码扫描报告中的代码块在页面和 Word 中均按等宽字体、底纹和保留缩进的方式展示。
