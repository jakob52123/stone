# 磐石 Stone

「磐石」这个名字寓意重在坚持。

核心采用 ESM，无第三方 npm 依赖。把视频任务按平台分开处理；发布与回复只走 `bin/run-adapter.mjs`，不接触 Cookie。协议见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)，代理操作指引见 [skills/autopub/SKILL.md](skills/autopub/SKILL.md)。已集成文案、核心和抖音、小红书、视频号适配器。其他平台按协议放入 `adapters/<平台>/{login,publish,readback,comments,reply}.js` 即可，不需要在核心注册。没有适配器目录的平台不能启用。

## 桌面应用

窗口与菜单栏共用一个本地服务。Node ≥24，无需安装 npm 包或构建网页：

```sh
node bin/autopub.mjs app-server --port 47321
# 完全离线的演示（用新的空目录，不用生产 home）
node scripts/app-demo.mjs --home "$(mktemp -d)" --port 47322
```

默认 home 为 `~/.autopub`，可用 `AUTOPUB_HOME` 覆盖。演示打印本机地址，不打印口令；普通浏览器首次使用下述带口令的入口（口令取本次演示 home 的 `app/token`），不要分享入口。演示页面的「使用演示素材」可选入片段与制作卡；AI、适配器、服务状态和重启均为本地替身，外链不会打开。正式窗口使用 WKWebView 的 `pickFile` / `openExternal` 消息；普通浏览器可填写绝对路径并打开作品链接。所有排期按北京时间解释。

- **入口与鉴权**：只监听 `127.0.0.1`，占用端口时报错，不换端口。`app/server.json` 记录 `{port,pid,startedAt}`，正常退出删除。`app/` 为 700，口令 `app/token` 为 600。外壳以 `/#token=…` 加载无数据的页面。前端将口令留在当前标签页的 `sessionStorage` 并立即清除 fragment。API 使用 `X-Autopub-Token`；图片、视频、事件流支持由鉴权 API 签发的单资源网址，60 秒过期。不使用 cookie。只接受本端口的 `127.0.0.1` / `localhost` Host；拒绝带其他 Origin 的写入，不提供 CORS。不要将服务反代到公网，不要把口令写入日志。
- **创作工作台 `/`**：资源来自仓库 `app/workbench/`，不执行旧的 `app/workbench.html`。左栏「项目 +」选择真实文件夹，项目行右侧「+」开新会话；普通浏览器手填绝对路径。输入旁可选本机已安装的 Claude Code / Codex / Pi；Enter 发送、Shift+Enter 换行。附件是交给本机 Agent 的绝对路径，不是上传。Agent 以该目录为 cwd 并按当前用户的完整权限执行；只添加信任的项目，不要向会话输入凭据。切 Agent 不转交旧上下文；切回同一 Agent 用它自己的 session id。`工作中` 可停止，停止不撤销已写的文件或外部操作。最多四格，拖标签换位、拖分隔线调宽、⌘⇧Enter 放大/恢复。文本和 Markdown 文件链接可在工作台预览（项目内普通非隐藏文件、最多 128 KiB），其他文件提供定位。CLI 没给出可核实的剩余额度就不画额度；token 用量不是账号配额。
- **存储**：`$AUTOPUB_HOME/workbench/projects.json`、`sessions/<id>.json` 和 `layout.json` 原子替换；CLI 自己的续聊记录由对应 CLI 管理。工作台窗口关闭前后的数据不依赖浏览器缓存。当前输入草稿只在本页内保留。`/panel` 仍是原发布面板；首页的运营巡检 Bot 复用相同的巡检数据、逐条回复/跳过、核对和发布确认流程。运行 `sh app/macos/install.sh` 默认安装到 `/Applications/Stone.app`，详见 [Mac 安装说明](app/macos/README.md)；只构建可运行 `sh app/macos/build.sh`，产物在 `dist/Stone.app`。已运行的旧服务需要由本人退出后重启，才会提供新首页。
- **导出三个 Bot 头像（可选）**：选题、复盘、运营巡检默认显示「选」「复」「巡」字标。在本机对自己持有的定稿原型运行 `node scripts/workbench-avatar.mjs /绝对路径/prototype.html "$AUTOPUB_HOME"`（显式指定实际运行时 home）。脚本将三个墨镜头像写入 `app/assets/` 下的 `bot-xuanti.svg`、`bot-fupan.svg`、`bot-yunying.svg`，另为运营巡检拆出 `bot-yunying-body.svg` 和 `bot-yunying-shades.svg`。脚本不执行原型，重复运行只补缺失文件，不覆盖已有文件。刷新页面后可见。不要把这些素材放进仓库。离线试用时传本次 `mktemp -d` 的目录，不传生产 home。
- **菜单栏**：`GET /api/health`；`GET /api/summary` 返回 `alma`、`tick`、`pausedAll`、`needsYou`、`next`。后者读内存快照，不启动 CLI 或浏览器；后台约 10 秒刷新服务和任务，写操作完成时刷新任务。定时服务按需启动，两次运行之间已加载并等待也视为在线；上次结果看 tick 心跳。`POST /api/pause-all {"paused":true}` 返回 `{"pausedAll":true}`（恢复传 `false`）。
- **暂停语义**：全局标记是 `$AUTOPUB_HOME/data/paused-all`，独立于 `runtime.json` 的 `paused[平台]` 和 `commentsAutoReply`。切换与 tick / CLI 共用 home 写锁；有正在运行的动作时拒绝切换并提示稍后重试，不假称已中断一次点击。暂停成功后不再授权、派发或回复；live tick 只记心跳，保留队列，手动只读核对、预填和标记不回仍可用。取消暂停不解除平台暂停，过期任务仍按原窗口扣留。不撤回已经提交给平台的原生定时作品。
- **窗口操作**：`GET /api/view`、`/api/comments` 提供列表；`POST /api/select` 登记选中的媒体，视频仅以当前选择的不透明 ID 提供，支持 Range，换选即撤销旧入口。预填走 `job create --spec` 和逐平台 `publish --dry-run`，AI 声明沿用核心硬性要求（不可取消）。截图通过受保护的任务接口读取。`POST /api/preflight` 等长操作返回 `202 {id}`，用 `GET /api/tasks/:id` 查阶段、输出尾部和结果。服务端核验所有目标已预填、存在截图，确认凭据一次有效并绑定任务快照；界面显示正式文案与截图后，只有点「确认发布 / 确认排期」才调用授权。仅该子进程（或单条回复的发送子进程）获得 live 环境开关，其他 CLI 不继承。跨 home 的真实浏览器操作仍由原 browser.lock 串行。
- **评论**：自动回复默认关，开启前需明确同意。`comments skip --platform p --post id --comment id` 标记本人选择不回；`comments reply --platform p --post id --comment id --text-file file --live` 只接受这一条的最终文字，不依赖自动回复开关。保留双闸、账号核对、原评论复查、确定性过滤、配额、间隔和发送前台账占位；结果不明不得再发。`comments run` 仍为原来的批量操作，窗口拉取只用 dry-run。

## 依赖

- Node.js ≥24。
- 浏览器操作通过 Ego Lite（`ego-browser`）在用户已登录的浏览器里执行。autopub 不保存、不读取 cookie。
- AI 文案和评论回复调用本机 `claude` 命令行，默认从 `PATH` 查找。

## 安全默认

默认只做 dry-run，不提交作品或发送评论。真站预填仍会上传素材；只想离线试用请用下方假 runner。真发必须同时有 `--live` 和 `AUTOPUB_ALLOW_LIVE=1`，并核对已配置的平台昵称。评论回复有确定性过滤和字数上限，默认最多 30 个字素、1 个 emoji。

## 致谢

平台上传流程参考 [dreammis/social-auto-upload](https://github.com/dreammis/social-auto-upload)（MIT License）。本项目参考其流程与选择器思路，使用 Ego Lite 实现适配器，未复制其代码。

## 用成片和制作卡排期

```sh
# 只检查文案和排期，不写任务，不操作网站
node bin/autopub.mjs job create --video ./成片.mp4 --card ./制作卡.md --dry-copy
# 建任务；--card 也可以是台词稿，时间、平台和封面均可省略
node bin/autopub.mjs job create --video ./成片.mp4 --card ./制作卡.md \
  --at '2030-01-02 20:00' --platforms douyin,tencent --cover ./封面.jpg
```

给 `draftCopy()` 的材料通过 stdin 送给 `claude -p`。模型不能决定 AI 声明、可见范围、定时或发布权限。每端文案通过合规检查后，先打印标题、正文、话题、北京时间和预计定时方式，建任务后最后一行才是 `job-…`。不合规最多重写两轮，再失败整批不建任务。`--dry-copy` 不上传、不建任务，下次调用会重新生成。`bin/copy-draft.mjs` 另提供独立的 JSON 拟稿接口。

`--at` 只接受未来的北京时间。省略时采用下一次 `defaultPublishTime`（今天已到或已过则明天）。默认取配置启用的平台，显式指定也不能绕过停用。`--spec` 不与拟稿参数混用。建任务、预填、授权（含 retry）和发送前均检查同平台其他非 `planned`、非 `cancelled` 目标的同标题或同视频（真实路径或 SHA-256 相同）。抖音、视频号、快手在真上传前另查本账号近 72 小时作品，同标题则 `failed`，回读失败时本机队列保留错误、下次 tick 重查，立即或原生目标暂停并通知。成片按期次用不同文件名导出，覆盖同一路径即使内容已变也会判重。`--allow-duplicate douyin`（多端用逗号分隔）只能放行本人确认的未开始并行任务，不能用来重发已发布作品。放行只认 `created` 事件点名的平台，不能绕过 `failed`、`publishing`、`submitted`、`unknown`、`needs_attention`、`verified_*` 冲突，也不能跳过平台预查或重试对账。**建任务只是 `planned`，不会直接发；平台定时也只是预计方式**。须先完成 dry-run，生产授权后才会提交或排队。

## 先在隔离目录试用

在项目根目录执行。以下只跑假 runner，括号内的环境变量不会留在当前 shell：

```sh
node --test test/
(
  export AUTOPUB_HOME="$(mktemp -d)"
  export AUTOPUB_RUNNER="fake:$PWD/test/fixtures/fake-ok"
  # 旧夹具只取已接入的抖音和小红书
  printf '%s\n' '{"platforms":{"xiaohongshu":{"enabled":true}}}' > "$AUTOPUB_HOME/config.json"
  node -e 'const s=require("./test/fixtures/job-spec.json"); s.targets=s.targets.slice(0,2); console.log(JSON.stringify(s))' > "$AUTOPUB_HOME/job-spec.json"
  printf 'mock video' > "$AUTOPUB_HOME/demo.mp4"
  J=$(node bin/autopub.mjs job create --spec "$AUTOPUB_HOME/job-spec.json") || exit
  node bin/autopub.mjs publish "$J" --dry-run
  node bin/autopub.mjs status "$J" --json
  node bin/autopub.mjs report
  printf '临时目录：%s\n' "$AUTOPUB_HOME"
)
```

样例只用临时假文件；获准的真站测试视频由环境变量 `AUTOPUB_TEST_VIDEO` 指定，建任务时传入 `--video "$AUTOPUB_TEST_VIDEO"`。假截图只是结果中的路径，不生成图像。测试均在临时目录运行；授权后的状态流转用 `node:test` 替身模拟整个 runner，不给测试子进程真实发布开关。Node 26 默认 `spec`；只解析 `# pass` / `# fail` 的脚本请用 `NODE_OPTIONS=--test-reporter=tap` 选择 TAP。

## CLI

`autopub` 指 `node bin/autopub.mjs` 或可执行文件 `./bin/autopub.mjs`，无需安装。`--help`/`-h` 查看用法。省略 `--platform` 表示所有目标或所有启用且未暂停的平台。以下 `--live` 是接口说明，**不是授权**：开发、自检禁止真发布、真回复。正式环境仅由 Claude 主会话安装 launchd；真发须同时具备其提供的 `AUTOPUB_ALLOW_LIVE=1` 和命令开关。`tick` 不会自动授权 `planned` 或 `dry_run_ok`。

| 命令示例 | 结果 |
|---|---|
| `autopub job create --spec ./job.json` | 标准输出只打印 `job-…`（下称 `$J`），lint 提醒写到 stderr |
| `autopub job cancel "$J" --platform douyin` | 取消未开始或有明确未点击证据的单端目标（条件见下），终态 `cancelled`，不操作平台、不需发布授权 |
| `autopub publish "$J" --dry-run` | 上传并预填，保存平台回读值、截图路径，不提交 |
| `autopub publish "$J" --platform douyin --live` | 仅对 `dry_run_ok` 目标授权；立即/原生提交后自动对账一次，本地定时只入队 |
| `autopub status`、`autopub status "$J" --json` | 全部任务或单任务；JSON 对应数组或对象；重点看 `targets[].state/lastError/shots/dryRun/post` |
| `autopub reconcile` | 仅对 `submitted`、`unknown` 调 readback，不发作品 |
| `autopub retry "$J" --platform douyin --force` | 只做一次强制回读检查，不授权、不缓存不存在的结论 |
| `autopub retry "$J" --platform douyin --force --live` | 风险操作：再次回读确认为空，才允许重新授权该目标。不能用于已验证作品 |
| `autopub comments run --platform douyin --dry-run` | 拉评论、分类、模拟填回复，不发送；模拟记录不消耗 live 回复名额 |
| `autopub comments run --live` | 仅 `commentsAutoReply:true` 时可用，回复前每条都核对昵称 |
| `autopub login --platform douyin` | 只读检查当前登录状态和昵称，匹配本人时解除暂停；抖音草稿暂停还须只读确认上传页没有续编提示，不点击登录 |
| `autopub tick`、`autopub tick --live` | 前者只更新 `lastDryTick`，不代表 launchd 健康；只对账、按间隔模拟评论、巡检和出报告；后者先处理到期授权，再对账、维护评论、巡检。每 6 小时检查登录，回复前检查也算一次巡检 |
| `autopub report` | 刷新并输出 Markdown；普通命令也会刷新 `data/report.md` |
| `autopub launchd install --print` | 只打印渲染的 plist 和 bootstrap 命令。不会安装、写 LaunchAgents 或执行 launchctl |

命令报错或未确认成功时可能非零退出。**非零不代表没发出去**，先看 `status`、`report`、`events.jsonl`。批量操作中部分平台成功后，对其余目标指定 `--platform`，不要重建同一任务。

## job spec

```json
{
  "video": "./clip.mp4",
  "cover": null,
  "aiDeclared": true,
  "targets": [{
    "platform": "douyin",
    "title": "雨后散步",
    "desc": "街角的小花开了。",
    "tags": ["散步", "生活"],
    "visibility": "public",
    "scheduleAt": "2030-01-02 20:00",
    "platformExtra": {}
  }]
}
```

`video` 必填；视频、封面必须是普通文件，相对路径以 spec 文件目录为基准。封面默认 `null`。抖音和视频号的 `--cover` **只替换竖版 3:4**，不改横版 4:3 或动态封面；以编辑完成后主表单缩略图来源变化判断 `filled.cover=custom`，不是图片内容比对。未通过带封面真站预填验证前不要用于真发。`aiDeclared` 默认 `true`。`targets` 非空，平台不得重复。每项至少提供 `platform`、非空 `title` 和非空 `tags`。`desc` 默认空字符串、`visibility` 为 `public`（可选 `friends`/`private`）、`scheduleAt` 为 `null`（立即）或未来的北京时间 `YYYY-MM-DD HH:MM`，`platformExtra` 为平台专用对象（B 站按 `category` 名唯一匹配分区，未提供名字时必须显式指定 `tid`）。字数取 Unicode 码点数和 UTF-16 长度中的较大值。`tags` 不带 `#` 或空白，快手和视频号按标题首行、正文、话题及分隔符合计。视频号标题不带 #/@；短标题从正式标题过滤得到或显式提供 `platformExtra.shortTitle`，只接受 6–16 字，不能靠截断通过。手写 spec 和拟稿共用 `lintCopy`；`aiDeclared` 不能关闭。历史四平台字段示例（须过滤未接入平台）见 [test/fixtures/job-spec.json](test/fixtures/job-spec.json)。

## 配置与存储

`AUTOPUB_HOME` 默认 `~/.autopub`。首次普通命令生成 `config.json` 和 `policy.md`（从 [policy.example.md](policy.example.md) 复制，不覆盖已有文件）。配置可只写要改的字段，未知字段报错。示例（其余沿用 `src/config.mjs`）：

```json
{
  "defaultPublishTime": "12:00",
  "commentsAutoReply": false,
  "brand": "示例账号",
  "platforms": {
    "douyin": { "enabled": true, "nickname": "示例账号" },
    "kuaishou": { "enabled": false, "nickname": "示例账号2" },
    "tencent": { "enabled": true, "nickname": "示例账号3" }
  }
}
```

在 `~/.autopub/config.json` 里按实际使用范围设置 `enabled`。默认启用抖音 `douyin`（标题 ≤30 字）、视频号 `tencent`（短标题 6–16 字、5–6 个话题）。小红书 `xiaohongshu`（标题 ≤20 字）与 B 站 `bilibili`（≤80 字）默认停用。快手 `kuaishou` 默认停用，适配器已入库，由本人验收后再打开；B 站仍无适配器，不能启用。已启用而昵称为空的端，tick 跳过并每 6 小时最多提醒一次。

`brand` 和各平台 `nickname` 默认留空。先用 `login --platform …` 查看昵称，再逐个平台填写，不能用 `brand` 代替核对。未填昵称可预填，不能真发或真回复。文案规范写在 `$AUTOPUB_HOME/copy-style.md`，不存在时使用 [copy-style.example.md](copy-style.example.md)，其中 `{brand}` 取账号名或「本账号」。普通 Markdown 全文传给模型，不要写入敏感信息。字数与话题上限只可收紧。文案和任务共用 `src/copy/limits.mjs` 的检查。

- 视频号 `scheduleDays` 取 AP-06 在 12 月实测的 31 天；实际约一个月，适配器还检查页面动态上下限并按浏览器时区换算、回读时间戳，超限不改立即发布。抖音和快手取 13 天（快手页面常量是 13 天，提示文案写 14 天；最早约 1 小时，选择器会把更近的时间夹到 1 小时后），其余平台默认 7 天为策略值，`0` 关闭原生定时。默认 tick 每 10 分钟，评论每 60 分钟。`commentsDailyLimit` 取 1–100，每平台分别计算。`tickMinutes` 只能为 1～15 的整数：本机定时只有 20 分钟开始窗口，还需留出登录与预查时间。它决定模板渲染的 `StartInterval`，改动后须由授权人重新生成并安装。默认模板用绝对路径调用 `tick --live`，包含 live 环境开关，日志在 `$AUTOPUB_HOME/logs/`。不要把测试目录的预览用作正式配置。
- **本机定时**：视频和封面放在 launchd 下的 node 可读目录，避开 `~/Documents`、`~/Desktop`、`~/Downloads` 和 `/Volumes`。终端能读不代表 launchd 有 TCC 权限。`media_unreadable` 请移到非受保护目录，核对后取消旧目标，换路径和未来时刻新建、预填、重新授权。
- `status` 和报告的「上次 tick」是独立心跳（`status --json` 的提示写 stderr）。未运行、失败或超过两轮未更新时检查 `logs/tick.err.log`、plist 中的 Node 路径及 launchd 状态。tick 异常尽量写 `tick_error`、报告和通知；配置损坏时同文 6 小时去重在 `data/tick-error.json`。进程根本没启动时不会主动通知。
- `data/jobs/<id>.json`：一个任务及所有目标；`data/runtime.json`：登录、暂停、上次评论时间。JSON 与报告均用同目录临时文件原子替换。`data/autopub.lock` 防止手动命令与 tick 重叠，按开机时间和 PID 清理旧锁及过期回收标记，不抢占本次开机仍存活的进程，持锁超过一小时提示一次。所有平台串行。真实 runner 还共用 `~/Library/Application Support/autopub/browser.lock`；跨 home 争用时交互命令拒绝，tick 记 `tick_skipped`；持有超过 1 小时或连续跳过超过两轮时通知。live tick 不碰浏览器也会核对到点目标，超过开始窗口就扣留并通知。
- `data/events.jsonl`：只追加的调用开始/结果、状态转换和通知记录，含 `shotDir` 与 `shots`；`data/shots/` 按调用分目录。`data/comments/ledger.jsonl` 只追加评论决定、发送占位、结果。`data/report.md` 列出要你处理的事、发布任务、北京时间今日回复数、疑似广告和登录状态。不要改状态、删台账或在不同测试/生产环境共用数据目录。

## 防重与时序

```text
planned / dry_run_ok / queued（无 attemptAt）--job cancel 指定平台--> cancelled
planned --预填核实--> dry_run_ok --live 授权--> queued --调用前落盘--> publishing
publishing --提交证据--> submitted ┐
publishing --中断/超时/无证据--> unknown ┴--readback--> verified_scheduled | verified_reviewing | verified_published
                                           └--------> needs_attention
needs_attention（明确未点，符合下方窄取消条件）--job cancel--> cancelled
needs_attention（从未命中、无歧义且无提交或点击风险）--显式 force + 本次空回读 + live--> queued
dry_run_ok / queued（媒体、参数或账号变更，或非本机预查失败，尚未尝试发送）--重新 dry-run 撤销旧授权--> planned
queued --平台已有同名作品，未点击--> failed
```

- dry-run 为避免误删同名草稿，实际标题使用 `autopub-dryrun-` 加时间戳（标题短的平台取秒戳末位）；正式标题保存在任务里，live 才使用。视频号短标题两种模式使用同一个真实值。抖音位置须为空，主动选「不同时发布」并回读 `sync`，另开首页核对 `account=ok`；快手只有作品描述，按标题、换行、正文、空格加 `#话题` 拼进同一框，`#` 合计不超过 3，总长不超过 `descMax`（500）。不填地点，`location` 必须是空字符串；取消「作品展示在同城页」，回读 `sameCity=false`。没有「同步到其他 App」时回读 `sync=关闭`，有且无法关掉则失败。另开首页核对 `account=ok`。定时控件缺失或回读对不上直接失败，不改成立即发布。页面提示写北京时间，实际选择器按浏览器本地时间显示，适配器换算后回读，对不上就失败。视频号选「不显示位置」并回读，等待 8 秒仍只有「暂无可用位置」占位时按空位置处理，点击时复核。`filled` 各字段须与传参一致、有截图且 `draftLeft=false`，否则停在 `planned`。成功时记录视频、封面的路径、大小、mtime 和 SHA-256，以及正式文案和发布参数摘要。授权、发送时核对摘要，发送前再检查文案和媒体。变化或未通过校验则暂停该目标，重新预填后须再次授权。真实平台 dry-run 也会上传文件，受仓库次数和授权约束。
- **快手上传扫码**：出现「快手APP，扫码验证」时，autopub 会发一条通知，附账号昵称、北京时间截止时刻和截图路径。到电脑前打开 Ego Lite 的 `autopub kuaishou publish` 任务页，用登录该昵称的快手 App 点「首页左上角 → 更多 → 扫一扫」，扫电脑页上的二维码。最多等 15 分钟；弹框消失后任务自动继续，不用再点发布。若超时，或 runner 剩余时间不足，任务返回 `needs_user`、暂停快手并把页面交给本人。先核对页面和可能留下的草稿，不要重发。
- 授权时绑定配置昵称、授权时间、平台、文案摘要、定时方式和时刻、该端重复许可。派发、发送和重试前复核 `authDigest`；账号配置变化只提醒一次，未尝试的目标须重新预填和授权。登录核对失败暂停平台；上传与点击提交前适配器再核对。拒绝过期授权。距现在 **≥2 小时 20 分且 ≤scheduleDays** 且不在本机夏令时回拨重复小时内用平台原生定时，立即上传；其余有定时的目标等本地 live tick 到点，发送时 `scheduleAt=null`。中断后 `queued/native` 会重算，不满足门槛转本地；本地不转原生。电脑需在线，多平台本机定时按计划时间串行发送，前一平台耗时会挤占后续窗口。迟到超过 20 分钟不再开始上传，为处理预留 10 分钟；超过 30 分钟不再点发布，不保证 30 分钟内公开。中断的立即队列从授权时间算，缺时间视为迟到。未点发布的明确失败立即通知，仍按 `unknown` 对账。
- **过点恢复**：`overdue` 是未开始队列的扣留原因，不是发布结果。本人核对后先 `autopub job cancel "$J" --platform "$P"` 取消被扣的那一端，再改时间用 `job create … --platforms "$P"` 只新建这一端（spec 也只保留这一端）。别把其他已发平台带回来。过点后若已进入 `needs_attention`，本人先核对内容管理。即使过期，也可用 `retry "$J" --platform "$P" --force` 只读核对晚到作品。只有事件中最后一次 `begin` 后最后一条正式发布明确 `failed` 且 `attempted:false`，并且从无点击、命中或歧义，才能按上面的命令取消、改时间新建；不额外现场回读。曾点击、平台确认提交或结果不明的目标不可取消。旧事件只有回读成功标记而没有命中或歧义判定时，无法证明是空列表，按有歧义处理。
- 建任务查重、预填、授权、取消、重试和 tick 派发前核对任务状态与事件重放结果。不一致只隔离该目标，查重仍受保护；`data/jobs/` 的任务文件不可删除、移动，也不要在其中留副本。本人先将整个 `data` 复制到 `data` 之外（例如 `cp -R ~/.autopub/data ~/autopub-backup-<时间>`），再对照 `events.jsonl`、截图和平台内容管理。以事件为准，残行先补换行；仅在证据确凿时补缺失的原 `transition` 行，再用 `status` 核对。补齐并核对无误后，把损坏的残片整行替换为合法 JSON（例如 `{"type":"events_repaired","line":5,"at":"2030-01-02T03:00:00Z"}`，填实际行号与时间）；这是唯一允许的原位改动。损坏的任务 JSON 请从备份恢复。不能证明就保持隔离，绝不能把 JSON 改回 queued 或 planned。重试授权将旧尝试时间存入 `priorAttempts`，本次还没开始就被扣留时可取消。
- 先写 `publishing` 再调用；中断后下一次持锁命令恢复为 `unknown`。对账查询最近 72 小时，视频号优先匹配提交证据的作品 ID，否则按精确标题 + 创建时间（尝试前容差 10 分钟，最长 72 小时）；无创建时间时核对 `publishAt`，即使有创建时间，原生定时也核对平台发表时间是否在目标时间 ±10 分钟内，读不到平台时间转人工。未到点已发布、立即或本机发布却显示定时均转人工。唯一命中写 `post.{id,url,status,publishAt}`。私密目标命中 `private` 视为已发布；多条匹配、拒稿或状态不符转人工。连续至少 3 次且首次至末次至少 30 分钟未找到，转 `needs_attention` 并通知；读取失败不算空列表，打断连续计数。
- 已验证为终态；普通命令和 tick 不重发结果不明的作品。`retry` 只接受从未命中、无歧义的 `needs_attention`。适配器曾确认提交、已点击或可能点击的目标只可回读，绝不重新授权。必选具体平台和 `--force`，先重新回读；失败、非空、曾明确命中/多义、已超 72 小时均拒绝。缺 `--live` 只检查。不要仅因暂时查不到就强制重试。
- 抖音预填或正式上传后草稿残留或遇到续编提示会暂停抖音。快手上传页若出现「还有上次未发布的视频，是否继续编辑？」同样暂停。本人先核实并处理上传页草稿，再 `login --platform douyin` 或 `login --platform kuaishou` 解除。放弃前必须先点继续编辑，确认描述以本次标题开头，且 dry-run 标题以 `autopub-dryrun-` 开头，才能点放弃；对不上或进页面前就有提示，一律不点放弃。
- `needs_user`（含登录过期、昵称不符）持久暂停整个平台，连对账也停止，先让本人接管。人工解决后 `login --platform …` 成功才解除，再 `reconcile`，不是重发。

## 评论与通知

**评论自动回复默认关**：`config.json` 的 `commentsAutoReply` 只接受布尔值。关闭时 `tick --live` 仍读评论、做 AI 判断和硬过滤，合格的仅记 `draft/drafted`，不为回复调登录、不预填、不发送、不占名额，转人工仍通知。报告「AI 拟回复」列最近 24 小时最多 20 条。`comments run --live` 拒绝，`--dry-run` 不受影响。关着时转人工的评论，打开后也不会自动回复；已跳过的也不重判。近 72 小时的合格拟稿会重新判断，不直接发送旧稿。拟稿每轮每作品最多 3 条、同作者 24 小时一条、每轮总数不超过 `commentsDailyLimit`；超出的留给下轮。

交互命令会占用全局锁、挤占发送窗口。每个目标开始前检查：30 分钟内有可派发的本机任务到点或已到点时，拒绝发布预填、原生发布、立即发布和 live 重试；评论预填和正式维护都在到点时让出，不记为已运行。若提示到点尚未发送，请确认 tick 在运行。

只拉近 72 小时、最多 20 个作品的评论。抖音打开回复框前翻完目标作品全部评论（超过 150 页或 60 秒则不发），拒绝同名同文，页面行的 `levelOneCid` 和 `id` 必须同时匹配。按 `platform + postId + commentId` 去重，已回复或不可回复的不发。由 `claude -p` 读取策略、标题和评论，关闭工具、MCP、技能及会话持久化；只收 `{decision,text,reason}` JSON。先按配额和时间预算筛选，每平台最多维护 10 分钟，逐条检查到期本机任务并让出给发布。明显的联系方式或链接直接标疑似广告，合作、报价、侵权、举报、投诉和指令式评论直接交人工，不送模型。真回复的前提是模型没被评论骗。字符过滤不能保证挡住所有拆写；折叠繁简和谐音数字后，连续重合 6 字（低变化重复除外）或共享片段覆盖 8 字也会被拦，正常引用也可能转人工。被拦和转人工的评论，本人要看报告。回复经过 NFKC 字符白名单和引流黑名单检查；命中规则、含控制符、@、#、超长、过量表情（含 `[赞]` 等文字表情）或不可见时转人工；纯表情评论的候选被拦则跳过。被拦原文（前 200 字）及原因仅存台账和报告「被拦的回复」，不发通知。可解析 JSON 围栏；格式无效时记 `retry`，连续三轮才交人工。每平台每轮汇总一条转人工通知，dry-run 不发；同平台同原因读取告警 6 小时内只发一次。`replyMaxChars` 默认 30 个字素、`replyMaxEmoji` 默认 1 个，只可收紧。命令失败、45 秒超时、策略文件不可用则停止本平台本轮处理，不占台账；同平台同原因 6 小时通知一次，dry-run 静默，恢复后清除冷却。台账坏行跳过并报告行号，修复前暂停所有真实回复。视频号回复归属或状态不明不放行；翻页超时保留已取部分并提示。`skip` 广告标记到报告，绝不删除、置顶。每次发送先登录核对昵称，间隔随机 3–8 秒（实际可能因 AI、页面耗时更长）。滚动 24 小时名额包括结果不明的发送；发送前先记 `sending`，超时或崩溃也不重复发送。同平台 24 小时内同作者最多回一次，去标点、符号、表情和句尾语气词后相同的回复不重复发；每轮每作品最多 3 条。真回复未确认成功即结束该平台本轮，`unknown` / `runner_error` 暂停平台，人工核对后用 `login` 解除。macOS 通知失败不影响报告和防重。

`AUTOPUB_NOTIFY_CMD` 指向单个可执行文件，第一个参数是通知正文，超时 5 秒，不通过 shell。使用[飞书桥接](bridge/feishu/README.md)时可将其设为 `bridge/feishu/notify.py` 的绝对路径，并确保运行环境（含 launchd）可执行该文件。在生成 `launchd install --print` 预览前设置，确认 plist 的 EnvironmentVariables 包含该变量；更改后需由本人重新生成安装，launchd 不继承交互 shell。配置命令失败也会回落到 macOS 横幅；超时先 SIGTERM，2 秒后仍未退出则 SIGKILL。两路都未送达时报告显示失败次数，告警下轮重试。可用 `autopub notify --test` 查看两路结果（未尝试为 null），退出 0 表示送达。

默认飞书免打扰为北京时间 **23:00 至次日 09:00**（含 23:00，不含 09:00）。夜里只尝试本机横幅，可补发的提醒按平台、原因和正文去重暂存。09:00 起首次 tick 会合并成一条飞书；飞书命令失败则保留，下轮再试。`status` 和报告显示暂存条数及预计补发时间。快手扫码等不排队的即时提示不会补发；手动 `autopub notify --test` 不受限制。在 `config.json` 设置 `"quietHours": false` 可关闭免打扰，也可用 `"quietHours": "22:30-08:00"` 自定义时段。

## 假 runner 与测试

`AUTOPUB_RUNNER=fake:<目录>` 且显式设置临时 `AUTOPUB_HOME`。每次读取 `<平台>.<动作>.json`；可直接返回对象，按 `dry-run`/`live` 分支，或提供数组（也支持 `{"sequence":[...]}`，耗尽后重复末项，游标存在临时 home）。字符串 `$title` 等取对应 P 参数，`$now` 取当前 ISO 时间。仅 fake 接受 `AUTOPUB_FAKE_NOW` 带时区 ISO 时间。用 `fake-ok` 打底，在临时副本叠加 `fake-unknown`、`fake-missing`、`fake-needs-user`、`fake-wrong-account`。缺失夹具不会回退到真实 runner。

`AUTOPUB_AI_CMD` 和 `AUTOPUB_NOTIFY_CMD` 为单个可执行文件路径，不经过 shell。AI 假命令从 stdin 读提示、stdout 输出 JSON；通知假命令首个参数是正文。fake 未配置时不会调真实 Claude 或弹通知。底层 `node bin/run-adapter.mjs <platform> <action> '<params-json>'` 仅用于只读和预填，拒绝 live。真发和真回复只能走核心授权流程。

**边界**：视频号和抖音已验证真站作品预填、定时和放弃草稿；快手适配器已入库，默停，真站只做 dry-run。未真发或真回复。视频号非空评论字段需真样本复核。B 站适配器尚未入库。稿件进入已验证状态后不追踪后续审核变化。报告按全量本地 JSON/JSONL 生成，未做历史归档或人工事项销账。此项目不提供网页、真登录、自动安装或卸载 launchd。
