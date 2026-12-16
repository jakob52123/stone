---
name: autopub
description: Claude 为账号主人把成片和制作卡变成多平台排期，核对发布、评论与需本人处理的事项。用于「收进选题库」「把这条发了」「明天中午发」「评论区怎么样」。
---

# Claude 操作手册

在仓库根目录执行，下文 `autopub` 指 `node bin/autopub.mjs`。先读 `AGENTS.md` 和 `docs/ARCHITECTURE.md`。操作网站前先跑 `ego-browser skill`，只用 Ego Lite，不碰用户标签页、Cookie 或登录态，不改用别的浏览器。

**授权边界**：只有账号主人明确授权后，才可在正式环境真发和回复评论。真发由 launchd 中的 `AUTOPUB_ALLOW_LIVE=1` 和命令的 `--live` 双闸控制，只有 Claude 主会话安装 launchd。这里的授权不是开发或测试许可：仓库开发、自检只有 dry-run，不能手动设置开关、执行 live、安装或加载服务。`autopub launchd install --print` 只有预览效果。

回答发布状况前先看 `autopub status` 的「上次 tick」，不是报告更新时间。没有心跳、失败或超过两倍 `tickMinutes` 未更新时，查 `logs/tick.err.log`、launchd 状态与 plist 的 Node 路径；预览时确认通知命令 `AUTOPUB_NOTIFY_CMD` 已带入 plist。

核对 `~/.autopub/config.json` 中各平台的 `enabled` 和 `nickname`，确认目标适配器已到位。昵称未填时可用 `login` 查看实际昵称，真发必须完全匹配。不向停用平台补发。

## 「收进选题库」

用户在飞书发来链接或一句想法，明确说要收进选题库时，执行 `autopub topic add "<链接或一句话>"`。把原文作为一个独立的 argv 参数传入，不拼接成 shell 代码。相同链接返回已有选题，按返回的标题和状态答复。查看选题用 `autopub topic list`。只收录，不打开链接、不开会话、不发布。

## 「把这条发了」

1. `autopub status --json`、`autopub report`：按视频绝对路径和平台查重，看「要你处理」和登录状态。已有任务继续查状态，不能另建替身。建任务、预填、授权和发送时都检查同平台其他非 planned、非 cancelled 的同标题或同视频任务；抖音、视频号、快手真上传前必查本账号近 72 小时作品，同标题不发。成片按期次用不同文件名导出，同路径覆盖或同内容改名都会判重。建任务的 `--allow-duplicate <平台>[,<平台>]` 只能放行本人确认的未开始并行任务，不能绕过 failed、可能已发或已验证的目标和平台预查。找出当前一期成片、制作卡或台词定稿，保留投稿人署名；多版不明、缺素材、账号或范围不清才问账号主人。
2. 不指定时刻，排下一次北京时间 `defaultPublishTime`（默认 12:00），不是立即发。执行：

   ```sh
   autopub job create --video "$VIDEO" --card "$CARD" --platforms douyin,tencent
   ```

   有封面才加 `--cover "$COVER"`。只要草稿加 `--dry-copy`，不会建任务，下一次会重新生成。需要固定人工稿或明确立即发，用单独的 `autopub job create --spec "$SPEC"`（立即为 `scheduleAt: null`）。
3. 核对各端标题、正文、话题、定时方式、风险提示；最后一行 `job-…` 记为 `J`。快手和视频号首行、正文、话题合计限长。快手只有作品描述：标题、换行、正文、` #话题`，话题连同正文里的 `#` 不超过 3，总长不超过 descMax（500）。定时最早约 1 小时、最晚 13 天（页面提示写 14 天），选择器显示浏览器本地时间，回读对不上或控件缺失则失败，不改成立即发布。不填地点，`location` 为空、`sync` 为「关闭」、`account=ok`，并取消「作品展示在同城页」，`sameCity=false`。上传若出现扫码验证，autopub 会通知本人（含北京时间截止时刻和截图路径）。请本人到电脑前打开 Ego Lite 的 `autopub kuaishou publish` 页，用登录通知所列昵称的快手 App 点「首页左上角 → 更多 → 扫一扫」，扫页面上的码。最多等 15 分钟，弹框消失后自动继续；超时或 runner 剩余时间不足即 `needs_user`，暂停快手、交接页面，先核对草稿，不要重发。继续编辑横幅要先核对描述再放弃，只放弃本次 `autopub-dryrun-` 草稿。视频号标题不含 #/@，短标题过滤后须 6–16 字，两种模式均用正式短标题。AI 声明必须为 true。不把「通过 lint」当成画面合规，涉及仿冒、敏感真人、署名或权利不明先停下。失败不修改规则硬过。
4. 已暂停的平台先按「什么时候停」处理，不直接跑 login。逐端 `autopub login --platform "$P"` 只读核对昵称；再 `autopub publish "$J" --platform "$P" --dry-run`，`autopub status "$J" --json` 查 `state=dry_run_ok`、`dryRun.filled`、`draftLeft=false`、`shots`。预填标题应为 `autopub-dryrun-<时间戳>`，另核正式标题、AI 声明、可见性、定时和话题。抖音、视频号只换 3:4 竖封面；传封面时必须由适配器回读到 `dryRun.filled.cover=custom`，读不到就不发，不能拿截图替代。带封面预填尚未跑通的平台不带封面真发，若用户要求封面则停下说明。抖音 `location` 必须为空、`sync` 为「不同时发布」、`account=ok`；快手 `location` 必须为空、`sync` 为「关闭」、`account=ok`、`sameCity=false`；视频号应为「不显示位置」或确认无位置。文案、参数摘要或媒体指纹不符需重新预填并重新授权。真站预填也会上传，开发验证仅限 `AUTOPUB_TEST_VIDEO` 指定的获准视频，先只读检查，每平台至多 5 次，任务规定更少时取更少。只可清理本次明确匹配的测试草稿。
5. **仅限已授权生产执行器**：对核实的 `dry_run_ok` 目标执行 `autopub publish "$J" --platform "$P" --live` 完成授权。`planned`、`dry_run_ok` 都不是已排队；launchd 的 `tick --live` 不会替它们授权。生产执行器未接通就报告卡点，不能在开发 shell 补开关。用 `autopub status "$J"` 报告各平台状态、北京时间和作品链接；只在 `verified_published` 才说已发布。

## 「明天中午发」

按北京日期算明天，不用本机时区的日历。查重及后续核对同上，建任务命令换为：

```sh
AT=$(node --input-type=module -e 'import { bj, DAY } from "./src/time.mjs"; console.log(bj(Date.now()+DAY).slice(0,10)+" 12:00")')
autopub job create --video "$VIDEO" --card "$CARD" --at "$AT" --platforms douyin,tencent
```

距现在 ≥2 小时 20 分且在平台上限内（抖音 13 天，视频号 31 天）通常显示 `native`，生产授权时重新计算，平台回读 `verified_scheduled` 才是定时成功。成片和封面放到 launchd 可读目录，避开文稿、桌面、下载和 `/Volumes`；`media_unreadable` 先核对 TCC 权限，换路径后取消旧目标、改时间新建并重新授权。`local` 是本机定时，授权后 `queued`，到点由在线电脑下一次 tick 发送；定时过期拒绝新授权。本机夏令时重复小时走 `local`。多平台本机定时按时间串行，预查回读失败下轮再试；迟到超过 20 分钟不再上传，超过 30 分钟不再点发布，不保证 30 分钟内公开。授权绑定账号和参数，变化需重做预填与授权。`overdue` 未开始时，本人核对后先 `autopub job cancel "$J" --platform "$P"` 取消被扣的一端，再改时间用 `job create … --platforms "$P"` 仅新建这一端，spec 也只保留这一端。通常只取消 planned、dry_run_ok 或无 attemptAt 的 queued，终态 cancelled，不需发布授权。进入 `needs_attention` 后请本人核对内容管理。即使过期也可 `autopub retry "$J" --platform "$P" --force` 只读检查晚到作品。只有事件中最后一次 begin 之后最后一条正式发布明确 failed 且 attempted=false，并能确认无点击、无命中、无歧义时，才可按上述步骤取消并改时间新建。任务文件和事件对不上，只隔离该目标。本人先将整个 data 复制到 data 之外备份，不要移动任务或在 data/jobs 留副本。备份后对照平台、截图与 `events.jsonl`，以事件为准，补换行或有确证的缺失 `transition` 行，再用 status 核对；确认事件补齐后，唯一允许的原位改动是将残片整行替换为含实际 line 和 at 的 `events_repaired` JSON。绝不能把 JSON 改回 queued 或 planned。立即发布中断超过 30 分钟或授权时间不明也不补发。原生定时读不到平台时间转人工。`verified_reviewing` 只表示审核中。

## 「评论区怎么样」

`config.commentsAutoReply` 默认 false：`tick --live` 读评论、AI 判断并硬过滤，只记拟稿（报告「AI 拟回复」），不为回复核登录、不预填、不发送、不占名额，转人工照常通知。`comments run --live` 拒绝，dry-run 不受影响。关着时转人工的评论，打开后也不会自动回复；已跳过的不重判，72 小时内的合格拟稿重新判断，不直接发送旧稿。

先 `autopub report`，看更新时间、今日回复数、疑似广告、要你处理和登录状态。需要最新情况时 `autopub comments run --platform "$P" --dry-run` 再 `autopub report`（逐端，省略平台会查全部已启用端）。这是预填预览，不是真回复。交互命令会占用全局锁和发送窗口，评论预填也要给本机任务让路；每个目标开始前检查，30 分钟内有可派发的本机定时到点或已到点时，拒绝发布预填、原生发布、立即发布和 live 重试，请稍后再试。评论让路时不记为已运行，不能当成没有新评论。结合 `data/comments/ledger.jsonl` 的 `mode/status` 区分模拟和实际，按平台概括代表性反馈、已回复和待处理，别把近 72 小时最多 20 条作品的样本说成全量。

正式环境由 tick 依 `policy.md` 处理：`reply` 每条 ≤30 字、最多 1 个 emoji，按 `replyMaxChars` / `replyMaxEmoji` 可再收紧。明显的联系方式、链接、商务权益类及指令式评论先分流，不送模型。文字表情也计入 emoji。真回复的前提是模型没被评论骗，字符过滤不能保证挡住所有拆写。折叠后连续重合 6 字（低变化重复除外）或共享片段覆盖 8 字会被拦，正常引用也可能转人工。被拦和转人工的评论，本人要看报告。回复须过字符白名单及引流检查，被拦原文只看本地报告「被拦的回复」及台账，不转发到通知；纯表情评论候选被拦时跳过。模型调用失败保留到下轮，同平台同原因六小时内只通知一次，恢复后重置，解析失败连续 3 轮才转人工；台账坏行修复前全平台停止真实回复。每次先核昵称，间隔随机 3–8 秒，滚动 24 小时每平台最多 100 条或配置更低上限。`skip` 广告只标记，不删除、不置顶。`escalate`（商务、争议、隐私、投诉或无法判断）带作品标题前 12 字、评论原文和可用的单作品链接交账号主人。同平台滚动 24 小时同作者最多一次、同一句不重复发，每作品每轮最多 3 条。转人工每平台每轮汇总一次，dry-run 静默。真回复失败立即结束该平台本轮，`unknown` / `runner_error` 需人工核对后用 `login` 解除暂停。`sending` 中断、结果不明不补回。

## 什么时候停

- 登录失效、昵称不符、验证码、短信、实名或 `needs_user`：立即停该平台，给账号主人原因和截图路径，适配器截图并 `task.handOff()`；不点登录、不扫码、不代输。本人处理后才 `autopub login --platform "$P"`，匹配后 `autopub reconcile`。
- 非零退出不代表没发。`unknown` / `submitted` 只跑 `autopub reconcile`，查 `status`、`report` 和 `${AUTOPUB_HOME:-$HOME/.autopub}/data/events.jsonl`；不盲重发。多条同名、拒稿或连续 ≥3 次且跨度 ≥30 分钟未找到 → `needs_attention`。附任务号、平台、标题、时间、链接和截图问账号主人。仅未过期、从未命中、无歧义且无提交或点击风险的 `needs_attention` 可由本人确认后重新授权；已确认提交或可能点过的目标禁止重发，点击发表后遇核验请先查内容管理，禁止再点发表。禁止自动 `retry`、改状态文件或删台账。
- 抖音留有未发布草稿或续编提示会暂停后续派发，须本人核对并处理上传页草稿后再 `login --platform douyin`，只读检查上传页没有续编提示才解除，不擅自放弃已有草稿。
- 缺适配器、文案重写仍不合规、页面回读不符、草稿残留、截图缺失也停，说明哪一端受影响，不把失败的定时降级成立即发送。

个人文案规范写在 `~/.autopub/copy-style.md`。
