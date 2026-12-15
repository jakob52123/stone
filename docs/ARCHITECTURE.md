# autopub 架构与接口（12-14 定，各并行任务都按这份对接）

目标：AI 全自动发布 + 定时发布 + 评论区维护，高自主，尽量轻量、复用开源。

## 为什么在 Ego Lite 里执行

- 账号主人自行在 Ego Lite（Chromium）里登录目标平台。
- Ego Lite 明确禁止通过 CDP 读 cookie（`Reading cookies is not allowed`），所以不能把登录态搬进 social-auto-upload 自己开的浏览器。**不许绕过**（不读 Ego 的 profile 文件、不解密 Cookies 库）。
- 因此：发布、回读、评论都写成 `ego-browser nodejs` 脚本，在用户已登录的真浏览器里跑；同一浏览器指纹，风控最低，也不用扫码。
- 平台上传流程与选择器思路参考 `dreammis/social-auto-upload`（MIT）的 `uploader/<平台>_uploader/main.py`。它是 Python + Playwright；我们这里是 ego-browser 的自定义 API（先跑 `ego-browser skill` 读用法，不是 Playwright，不要臆造 `locator()` 之类方法）。

## 目录

```
bin/autopub.mjs            CLI（AP-01）
bin/run-adapter.mjs        最小 runner（Claude 已写好，可被 AP-01 重构，但协议不许变）
adapters/_lib/prelude.js   每个适配器脚本前自动拼接：emit / sleep / gotoSafe / shot / assertLiveAllowed / isLive
adapters/<platform>/{login,publish,readback,comments,reply}.js   各平台适配器（AP-02..05）
src/                       核心：任务、状态机、调度、对账、评论维护、通知、报告（AP-01）
skills/autopub/SKILL.md    给 Claude / Codex / Pi 用的操作说明（AP-01）
test/                      node:test
```

platform 取值：`douyin` `xiaohongshu` `kuaishou` `bilibili` `tencent`（视频号，后做）。

## 适配器协议（所有平台一致）

- 核心注入配置昵称 `P.expectedNickname`，已授权发布固定传入 `authorizedNickname`，runner 重新读取配置并拒绝不一致。授权、队列发送及每次回复前核对登录昵称；发布适配器 live 下必须在上传前和提交前各核一次页面昵称，缺失或不符即拒绝。昵称只取配置。未配置昵称时 `login` 可读当前昵称，允许 dry-run，但拒绝真发和真回复。
- runner 拼接：`const P = {...};` + `const SPACE_NAME = "autopub <platform> <action> [jobId]";` + prelude + 适配器正文，经 stdin 交给 `ego-browser nodejs`。
- 适配器开头：`const task = await taskSpace(SPACE_NAME); const page = (await task.pages())[0];`
- 结尾必须 `emit({...})` 恰好一次（最后一行 `AUTOPUB_RESULT <json>`），然后 `await task.finish({ keep: [] })`。
- 需要用户动手（登录过期、验证码、短信、实名核验）：截图，`emit({ ok:false, status:"needs_user", reason, shots })`，再 `await task.handOff()`，**不 finish**。
- 出错：`emit({ ok:false, status:"failed", error, shots })` 后 finish。不吞异常、不无限重试；所有等待都要有总超时。
- 截图：`await shot(page, "<步骤名>")` 存到 `P.shotDir`；结果里 `shots` 列出路径。
- 读数据优先用页面自己的接口：在页面里 `page.evaluate(() => fetch(url, { credentials: "include" }).then(r => r.json()))` 调该站创作者中心自己用的接口（浏览器自动带登录态），接口地址可以从页面网络请求里观察。**不许读 `document.cookie`、不许拿 csrf 之类的 cookie 值拼请求**；需要 csrf 的写操作一律走页面 UI 点按钮。
- 只读及预填：`node bin/run-adapter.mjs <platform> <action> '<P 的 JSON>'`。命令行拒绝 live。只有核心 import 的 `runAdapter` 能受理真发和真回复，且必须与配置昵称相符，不信任传参。

### login
- P：`{ shotDir }`
- 结果：`{ ok, loggedIn, nickname, url }`

### publish
- P：
  ```
  { jobId, video: "/abs/x.mp4", cover: "/abs/c.jpg"|null,
    title, desc, tags: ["话题1", ...],
    scheduleAt: "YYYY-MM-DD HH:MM"（北京时间）| null（立即）,
    notAfter: 本机定时 + 30 分钟的 epoch 毫秒，其他为 null,
    aiDeclared: true（勾「内容由 AI 生成」或平台等价声明）,
    visibility: "public"|"private"|"friends",
    platformExtra: {}（视频号 shortTitle、B 站 category 或显式 tid 等）,
    mode: "dry-run"|"live", shotDir }
  ```
- dry-run：上传视频、填完全部字段（含定时、AI 声明、可见范围），**从页面读回**实际填进去的值，截图，然后放弃：不点发布，离开页面；平台若自动存了草稿，删掉本次草稿（只删标题等于本次 P.title 的那一条）。
- live：先 `assertLiveAllowed()`；点一次发布，等成功证据（跳转到内容管理页、成功提示）；**发布按钮最多点一次**，等不到证据就返回 `unknown`，绝不重点。
- 结果：
  ```
  { ok, status: "dry_run_filled"|"submitted"|"unknown"|"needs_user"|"failed",
    attempted: boolean,
    filled: { title, desc, tags, scheduleAt, aiDeclared, visibility, location?, sync?, account?, sameCity?, shortTitle?, cover?: 'custom' },   // 从页面读回
    draftLeft: false, evidence: { url, message }, shots: [...] , error? }
  ```

- 自定义封面替换后复核主表单缩略图来源发生变化，提交前再次核对。指定封面缺 `filled.cover='custom'` 不放行。快手封面点「封面设置」里的默认封面入口，不用 PK 封面。
- 快手没有单独标题框。作品描述是 `title`、换行、`desc`、再加 ` #话题`，`#` 与话题合计不超过 3，总长不超过 `descMax`。`filled.title` 是描述第一行，`filled.desc` 和 `filled.tags` 必须与参数一致。封面点左侧默认封面，在弹窗里切「上传封面」，确认后缩略图地址必须变化，`filled.cover='custom'`。作者声明选「内容为AI生成」，`filled.aiDeclared=true`。查看权限回读 `filled.visibility`。不添加地点，`filled.location` 必须是空字符串。「作品展示在同城页」必须取消勾选，`filled.sameCity=false`；另外两个互动勾选保持页面默认。没有同步到其他 App 的开关时 `filled.sync` 为「关闭」；有且关不掉则失败。另开首页用 `.user-info-name` 核对昵称，`filled.account=ok`。定时输入框是只读的，要点开日期面板选日期和时分，回读对不上就失败，不改成立即发布。上传前若已有「继续编辑」横幅则 `draftBlocked`，不点放弃。本次上传后先在表单上核对描述以 `autopub-dryrun-` 开头，再点「取消」（没有二次确认，会回到上传页并留下继续编辑），然后点「放弃」；对不上就不点放弃。
- 抖音 `filled.location` 必须为空字符串，主动选 `sync=不同时发布`，另开创作者首页核对 `account=ok`（含预填）；视频号主动选「不显示位置」，回读不显示或空字符串，8 秒后仍只有「暂无可用位置」占位视为空，点击时同一页面回调复核。未知控件不放行。视频号短标题用正式文案推导并在预填时验证。点击后遇验证保留 `needs_user` 并标 `attempted:true`；live 发布交接除非显式 `attempted:false`，核心统一提示勿再点发表；核心先落盘 `attempted` 与 `unknown` 再暂停通知，中断从 adapter 事件恢复，只对账不重发。未点击失败立即通知，抖音只按标题核对并放弃本次上传的草稿，失败报告 `draftLeft`。
- B 站适配器接入时将页面返回的 `type_list` 传给 prelude 的 `resolveBilibiliTid(typeList)`：按 `category` 精确匹配唯一分区，无名字时只接受显式 `tid`，无默认值。回读 `filled.category` 和 `filled.tid`。快手、视频号的描述框按标题、换行、正文、空格分隔的 `#话题` 合计长度。

### readback
- P：`{ title, sinceHours: 72, shotDir, evidenceId? }`（视频号优先按提交 ID 核对，不命中再用标题和时间）
- 打开内容管理页，按标题找作品（找最近 sinceHours 内的）。
- 结果：`{ ok, posts: [{ id, url, title, status: "scheduled"|"reviewing"|"published"|"rejected"|"private"|"unknown", publishAt, createdAt }] }`，没找到给空数组。

### comments
- P：`{ sinceHours: 72, maxPosts: 20, shotDir }`
- 只读：列出自己作品下的评论。
- 结果：`{ ok, partial?: bool, comments: [{ postId, postTitle, postUrl, commentId, author, text, time, replied: bool, replyable: bool }] }`

### reply
- P：`{ postId, commentId, text, mode: "dry-run"|"live", shotDir }`
- dry-run：找到这条评论、点回复、填好文字、截图，然后清空输入框退出，**不发送**。
- live：`assertLiveAllowed()` 后发送一次，回读到自己的回复出现才算 `replied`。点击后遇核验，交接及暂停通知必须提示「已点击发送一次，请先到评论管理核对是否已回复，勿再点发送」。
- 结果：`{ ok, status: "dry_run_filled"|"replied"|"unknown"|"needs_user"|"failed", shots }`

## 真发布闸门（硬规矩）

- runner 只有在 **命令带 `--live` 且环境变量 `AUTOPUB_ALLOW_LIVE=1`** 时才给 `P.allowLive=true`。
- 开发、测试一律 dry-run。设置 `AUTOPUB_ALLOW_LIVE` 的只有 Claude 主会话。

## 核心（AP-01）要点

- 数据目录 `~/.autopub/data/`：`jobs/<id>.json`、`events.jsonl`（只追加）、`comments/`、`shots/`、`report.md`。
- 跨任务按平台检查非 planned、非 cancelled 的同标题、同 realpath 或视频哈希；预填、授权（含重试）、发送重复检查。按期次使用不同文件名。本人确认未开始的并行任务才可在建任务时传 `--allow-duplicate <平台>[,<平台>]`。只认 created 事件的 `allowDuplicate` 平台映射，不能放行 failed、publishing、submitted、unknown、needs_attention、verified_*。抖音、视频号和快手上传前始终查 72 小时内同标题作品，命中则 `queued → failed`，读取失败时 local 记错下轮重试，其他 hold。
- 每个发布目标的状态机：`planned → dry_run_ok → queued → publishing → submitted → verified_scheduled|verified_published|verified_reviewing`；`publishing` 中断或无证据 → `unknown` → 对账（readback）→ 找到即 verified，多次（≥3 次、跨 ≥30 分钟）仍找不到 → `needs_attention`。**unknown / submitted 状态绝不自动重发**。
- `replay` 按目标重放 transition、正式发布结果和回读事实。状态不一致只隔离该目标，冲突仍受保护，派发和对账跳过并每 6 小时告警，报告与 status 独立核对。事件残行先补换行再追加，坏行记 events_warning 并进报告（不推送）；备份、补齐并核对后只将坏行替换为含实际行号和时间的 events_repaired 记录。已提交、点过或可能点过的目标只读核对，不重新授权；retry 授权把旧 attemptAt 移到 priorAttempts。
- `job cancel <job> --platform <p>` 通常取消未开始的 planned、dry_run_ok 或无 attemptAt 的 queued，写终态 cancelled，无须发布授权。本人核实后先 `job cancel` 被扣的那一端，改时间再用 `--platforms <那一端>` 新建。needs_attention 即使过期也可只读 retry；仅事件中从未命中、无歧义、无点击且最后一次 begin 后最后一条正式发布为 failed、attempted=false 时可取消，记录 reason=never_clicked。抖音遇续编或草稿残留暂停平台。快手遇继续编辑同样暂停，只放弃描述以本次 dry-run 标题开头的草稿。
- 定时：时间一律北京时间（`Asia/Shanghai`），不依赖本机时区，禁止用本地 `new Date()` 直接比较。
  - 平台原生定时：scheduleAt ≥ 现在 + 2 小时 20 分钟且不超平台上限、不在本机回拨重复小时内 → 现在上传，填平台定时。抖音和快手默认 13 天，视频号默认 31 天。快手页面最早约 1 小时、最晚是现在加 13 天（提示文案写 14 天）；控件按浏览器本地时间显示，回读必须换算成北京时间，控件缺失则失败，不改成立即发布。上传出现「快手APP，扫码验证」时截图，向核心传入的 `P.needScanFile` 写一行 ISO 时间和截图路径（未传则不写）。核心每 3 秒检查 `$AUTOPUB_HOME/data/need-scan-kuaishou`，本次首次出现即通知，运行前后清除残留。适配器在原页最多等 15 分钟，弹框消失后清标记继续，超时 `needs_user`；扫码和清理期限都不晚于 `P.killAt` 前 60 秒。
  - 本地定时：不满足上面条件 → 任务排队，`tick` 到点后立即发布。过期拒绝授权；按定时升序串行，距截止不足 10 分钟不再 begin，三个适配器上传、提交前均检查 `notAfter`（定时 + 30 分钟）。持锁后，30 分钟内有可发送本机队列到点或已到点时，拒绝发布预填、原生发布、立即发布和 live 重试；评论含预填均让出窗口。中断的立即队列按 `authorizedAt` 判断迟到，缺失则暂停。中断的原生队列重新计算；原生对账无法读取平台时间时转人工。预填成功绑定 `copyDigest`，授权写入 `authorizedNickname`、`authDigest`（文案摘要、delivery、scheduleAt、平台、该端重复许可、授权昵称和时间）；派发、发送及 retry 重算，摘要或账号变化扣留。发送前再过 lint 和视频、封面指纹。
- `tick`（launchd 默认每 10 分钟，上限 15 分钟）：到点的本地定时任务 → 发布；submitted/unknown → 对账；评论维护；每 6 小时登录巡检；写报告。每个 home 持写锁，真实浏览器命令另持跨 home 的 browser.lock。浏览器锁持续占用超过一小时或连续跳过超过两轮，在 tick 所在 home 提醒；live 跳过期间也处理过点扣留。只有 live 开始和结束写 lastTick，非 live 写 lastDryTick，异常写 tick_error，配置损坏独立通知。
- 评论维护：每平台 10 分钟预算，本地到点让出，配额耗尽仍分流投诉和广告。commentsAutoReply 默认 false，定时维护只拟稿，不调回复适配器；拟稿和发送独立去重。台账损坏标注行号并停止真实回复；读取失败或部分读取通知。拉新评论 → 去重（本地台账，回复过的绝不再回）→ 原文广告及商务争议分流 → AI 判断（`claude -p`，按 `~/.autopub/policy.md` 的人设与规则）→ `reply` / `skip` / `escalate`（转人工，通知）。**不做删除和置顶**（12-14 调研：开源里没有可靠实现，垃圾广告只标记给人看）。
  - 指令式评论直接转人工。AI 故障不记决定，下一轮再判；坏 JSON 记 retry，连续三轮才升级。真实转人工通知每平台每轮一条，带标题前 12 字；读取及 AI 失败同原因冷却 6 小时，AI 恢复清除冷却。回复必须经 NFKC 字符白名单与黑词过滤，默认最多 30 字素、1 个 emoji；拦截则转人工（纯表情评论跳过），候选与原因只进台账和本地报告。回复与评论按繁简和谐音数字折叠，重合连续 6 字（低变化重复除外）或三字以上片段覆盖 8 字即拦截。抖音打开回复框前翻完整作品评论排除同名同文（超过 150 页或 60 秒不发），估算回读超过 15 秒不发；复核和回读从目标 cursor 前三页开始，十页未命中再从头翻，发送后独立回读 25 秒，并核对行 React `levelOneCid` 及 `id` 与接口 `cid` 一致。
  - 节奏（借鉴 ajydxw/douyin-comment-auto-reply 与 CSDN 实战）：每平台每 24 小时最多 100 条回复（policy 可调低），同作者、同一回复限一次，每作品每轮限 3 条。真回复失败停止本轮该平台，结果不明另暂停平台。两次发送间隔随机 3～8 秒；发送前核对当前登录账号昵称等于配置里的本人账号；遇到滑块、验证码立即停该平台并通知，不重试。
- 通知：macOS 通知 + 报告；登录过期、needs_user、needs_attention、escalate 都要通知。
