# autopub 仓库规矩（pi / Codex / 任何代理）

先读 `docs/ARCHITECTURE.md`。浏览器操作先跑 `ego-browser skill` 读用法。

## 红线（违反任何一条都算任务失败）

- **禁止真发布、真回复评论**：只用 dry-run。不要设置 `AUTOPUB_ALLOW_LIVE`，不要带 `--live`，不要绕过 `assertLiveAllowed()`，不要在适配器里写「不经闸门直接点发布/发送」的代码路径。
- **禁止读取、导出、复制 cookie 或登录态**；不读 Ego Lite 的 profile 目录；Ego 拒绝的事不绕。
- **禁止登录、扫码、输入密码或验证码**、点「登录」按钮。遇到登录页、验证码、短信、实名核验：截图，返回 `needs_user`，`task.handOff()`，停下来写进交付说明。
- **禁止改动或删除账号里已有的作品、评论、草稿**。dry-run 只能删除自己本次产生的草稿（标题以 `autopub-dryrun-` 开头的）。
- 生产 launchd 已安装时，真站 dry-run 前须确认未来 30 分钟没有本机定时，或由本人先暂停服务；隔离 home 也共用机器级浏览器锁。
- 每个平台在真实网站上的 dry-run 上传最多 **5 次**（防风控）。先用只读的页面检查（snapshot、evaluate 读 DOM）把选择器摸清，再跑完整 dry-run。
- 本机测试视频由 `AUTOPUB_TEST_VIDEO` 指定，dry-run 标题用 `autopub-dryrun-<时间戳>`。
- 不碰用户自己开的标签页；自己的 task space 用完 `finish({ keep: [] })`。
- 不提交 git、不 push；只有契约明确要求提交时才提交（作者用本机 git 全局身份，提交信息不写 AI、不加 Co-Authored-By）。
- 不改 `~/social-auto-upload`（只读参考）。
