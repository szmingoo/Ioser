# 计划测试台 · iOS Simulator

这是 Androider TestLab 的 iOS Simulator 源码，Bundle ID 为 `com.androider.testlab`。

- `1.0.4`：计划和日记存于当前 Simulator 应用容器的本地版本。
- `1.0.5`：改为服务端共享账号与数据。计划和日记通过 FastAPI 的 `/api/v1/plans`、`/api/v1/diaries` 读写；本地只保存服务地址、令牌、用户名和头像。

登录页可配置服务地址，默认 `http://192.168.53.1:8765`。测试账号为 `test`，初始密码为 `123456`。关键操作提供稳定的 accessibilityIdentifier，便于 WDA 定位。

## 构建

在已安装完整 Xcode 和 iOS 16 或更新版本 Runtime 的 Mac 上运行：

```sh
bash ios-testlab/build.sh 1.0.5
bash ios-testlab/build.sh 1.0.4
```

脚本按 Mac 的实际架构生成 Simulator 专用 `.app`，输出到 `release/Androider-TestLab-<版本>-<架构>.app`，并做 ad-hoc 签名和签名校验。

## 预编译包

`packages/` 目录提供 x86_64 Simulator 包：

- `Androider-TestLab-1.0.3-x86_64.app.zip`
- `Androider-TestLab-1.0.4-x86_64.app.zip`
- `Androider-TestLab-1.0.5-x86_64.app.zip`

解压后可用 `xcrun simctl install booted <path-to-app>` 安装到已启动的 Simulator。

## 验收

`build-and-verify.command` 是历史本地版本的完整验收夹具：构建 Ioser DMG，从 DMG 安装 Ioser，再创建专用 iPhone Simulator，通过安装版 Ioser 安装和升级 TestLab，用 WDA 验证登录、计划、头像、日记及密码修改，最后输出逐步截图和 HTML 报告。

```sh
bash ios-testlab/build-and-verify.command
```

传入 `--package-only` 只构建并校验 DMG 与包内依赖。可用环境变量 `IOSER_TESTLAB_DMG` 指定已有 DMG 的绝对路径。
