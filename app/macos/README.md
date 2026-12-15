# 磐石 Stone

「磐石」寓意重在坚持。

外壳只做三件事：显示本机发布页面，在菜单栏提醒待处理事项，把文件选择和外链交给 macOS。任务和账号数据仍由原 CLI 管理。

## 构建和安装

需要 macOS 14 以上、Command Line Tools（`swiftc`、`iconutil`、`codesign`）和 CLI 所需的 Node.js（24 以上）。在仓库根目录执行：

```sh
sh app/macos/build.sh                  # dist/Stone.app，本机架构，临时签名
sh app/macos/install.sh --print        # 只预览，不构建、不写配置、不复制
sh app/macos/install.sh                # 自动构建，不会启动应用或注册登录项
# 或自行选择：
sh app/macos/install.sh --dest "$HOME/Applications" --home "$HOME/.autopub"
```

默认安装到 `/Applications/Stone.app`；不可写时可显式指定 `--dest`，不请求管理员权限。安装脚本会核对同目录旧包 `磐石.app`、`Autopub.app` 的标识，等旧应用退出后将它们移到废纸篓，再安装 `Stone.app`。升级沿用 `io.github.autopub.app` 和原配置（含 `env`）。安装后从访达打开 **磐石**（英文系统显示 **Stone**）。窗口关闭后仍可从石头菜单打开；⌘W 关窗，⌘R 重载，⌘Q 完全退出。菜单的下一条时间始终按北京时间显示。若菜单栏图标被刘海或系统的菜单栏设置隐藏，请先检查可用空间和系统设置。

配置是 `~/Library/Application Support/Autopub/app.json`，包含 `node`、`repo`、`home` 的绝对路径及 `port`（默认 47321）。移动仓库或更换 Node 后重跑安装脚本。默认从仓库加载 `bin/autopub.mjs`；仅测试时把 `serverScript` 改成桩脚本的绝对路径。`AUTOPUB_APP_CONFIG` 可为应用、安装及卸载脚本指定独立配置。用这个变量测试时请从该终端直接运行 `Stone.app/Contents/MacOS/Stone`，访达不会继承终端环境。

## 登录项和卸载

「开机自动启动」指**当前用户登录时**启动应用，采用 `SMAppService.mainApp`。只在本人点击菜单时注册；若系统要求批准，菜单会提示前往「系统设置 → 通用 → 登录项」；失败原因也显示在菜单中。不创建额外的 LaunchAgent。

退出应用后执行：

```sh
sh app/macos/uninstall.sh                         # 检查两个标准 Applications 目录
sh app/macos/uninstall.sh --dest "$HOME/Applications" # 或只检查该目录
```

卸载脚本会核对应用标识，识别 `Stone.app`、`磐石.app`、`Autopub.app` 三个包名。标准安装会先尝试取消登录项；自定义安装为了隔离测试不会操作真实登录项，请按提示手动移除。卸载保留全部 `AUTOPUB_HOME` 数据。标准目录都不再有本应用时才删除默认 `app.json`；使用自定义配置请传入安装时相同的 `AUTOPUB_APP_CONFIG`，避免删除别的安装的配置。

## 排错和隐私

- 「请先运行 app/macos/install.sh」：没有找到配置文件。窗口报告无法连接时，查看 `<home>/logs/app-server.log`，检查端口占用、仓库路径、Node 路径和 APP-01 的 `app-server` 是否就绪。修复后按 ⌘R。不会擅自换端口或杀掉占用端口的进程。
- 菜单「服务未连接」：本轮摘要请求失败，不代表发布已暂停；此时暂停/恢复菜单不可用。每 30 秒刷新。暂停操作未收到确认会在菜单中提示。
- 仅连接配置端口的 `127.0.0.1`。启动先探测带认证的 health，再决定是否启动 Node；退出只结束自己启动的服务。窗口的临时网站数据在会话结束后丢弃，外壳不收集指标，不读浏览器登录态，不输出认证网址。服务日志追加写入，口令脱敏。用户点的外部 HTTP(S) 链接交给 Ego Lite，未安装才使用系统默认浏览器。
- 文件面板只选一份指定类型的文件，取消返回 `null`。文件名和回调 ID 作为 WebKit 的结构化参数传递，不拼接脚本。

## 不碰真实账号的自检

```sh
python3 app/macos/Tests/smoke.py
```

自检会构建、临时安装、启动真实可执行文件及回环桩，验证拥有/复用服务的两种退出路径。另一个测试入口用相同 Swift 类读取离屏窗口中的页面、菜单数字，执行暂停/恢复和含特殊字符的路径回调。`AUTOPUB_APP_OFFSCREEN=1` 只有同时指定 `AUTOPUB_APP_CONFIG` 才有效；此模式不弹主窗口、不改窗口位置和登录项。测试不启动外部浏览器，也不点真实发布或回复。
