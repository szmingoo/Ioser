# 计划测试台 · iOS Simulator

这是 Androider TestLab 1.0.2 的离线 SwiftUI 版本。Bundle ID 为 `com.androider.testlab`，首次登录使用测试账号 `test` 和初始密码 `123456`。账号、头像、计划和日记均存在当前 Simulator 的应用容器里。

计划支持新建、编辑、删除、放弃修改确认和日期选择。日记保存完整正文，列表显示前 30 个字符。个人页支持内置头像、从系统相册选图、修改密码、退出登录和恢复初始测试数据。关键操作提供稳定的可访问性标识，便于 WDA 定位。

在已安装完整 Xcode 和 iOS 16 或更新版本 Runtime 的 Mac 上运行：

```sh
bash test-ios/build.sh 1.0.2
```

脚本按 Mac 的实际架构生成 Simulator 专用 `.app`。同一脚本可构建旧版夹具 1.0.1，它有相同 Bundle ID 和兼容的数据格式，用于验证覆盖安装。

```sh
bash test-ios/build-and-verify.command
```

验收脚本构建并校验 Ioser DMG，从 DMG 安装 Ioser 到本次验收目录，再创建专用 iPhone Simulator。它通过安装版 Ioser 安装和升级 TestLab，使用同一 WDA 测试登录、计划、头像、日记及密码修改，最后验证稳定性规则、逐步截图和 HTML 报告。构建日志和验收结果保存在 `release/testlab-*/`。本流程按实际宿主架构运行，Apple Silicon 和 Intel 需要分别验收。

传入 `--package-only` 会构建并挂载 DMG，使用其中的 Ioser 可执行文件验证包内依赖，并通过 `sharp` 实际读写 PNG。
可用环境变量 `IOSER_TESTLAB_DMG` 指定已有 DMG 的绝对路径执行同样的检查或完整模拟器验收。
