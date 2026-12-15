# 飞书私聊 → Bot 主管

桥接只处理配置中 `ownerOpenId` 发来的 `p2p` 消息。可以接收文字、图片、文件和富文本中的图片，也能以图片消息回复。使用已配置的机器人 CLI 档，不切全局当前档，不登录用户身份。一个应用只能有一个长连接消费者。`/new` 或「新会话」清除本私聊的续接和待确认，不删除历史。

## 权限档与附件

`permissionLevel` 缺省或 `"restricted"`：下文的读写范围、规矩钉住、受保护文档表、工具守卫和确认码均生效。附件 inbox 是额外的 **Read 只读**范围，不是项目写根或派单目录。示例配置不开放完全权限。

仅个人自用、理解代价后，才在自己的 `~/.autopub/bridge.json` 中加 `"permissionLevel": "full"`。此档以 workspace 为 cwd，主管用 `--permission-mode bypassPermissions` 直接操作；不挂桥接 guard，不用读写白名单、pins、reader、受保护文档表或四位码。系统提示要求完成后说明动作与改动文件，删除优先进废纸篓，不复述密钥。**这不是沙箱**：取得主人飞书账号的人，或诱导模型的附件、网页、项目文件，都可能以该 Mac 用户的系统权限读文件、运行命令、修改或传出数据；文本打码不会检查图片像素。它不授予 root、也不解除 macOS 系统隐私限制。主人私聊校验、去重、出站打码、静默时段不变。改档后由主人自检、重启，`--check` 显示生效档；恢复默认请删去该字段并重新核对 pins。其他值报配置错误。

**收附件**：先用 bot 的 `im +messages-resources-download --message-id <id> --file-key <key> --type image|file --output ./resource[.扩展名]` 下载到运行目录下的一次性临时目录，核对后移入 `~/.autopub/bridge/inbox/YYYY-MM-DD/`。文件名含 message_id 和随机后缀，不采信远端提供的目录。北京日期分桶，启动时按 mtime 清理超过 7 天的普通文件。图片 20 MiB、文件 50 MiB：已知超限不请求；大小未知时先下载再检查，超限删除临时文件、直接告诉主人，不进 inbox、不把文件交给 Claude。**这不是网络流量或临时磁盘用量上限。** 下载失败只报告分类、修复提示或 CLI 退出码，不回显原始 stderr。

**发图**：主管在回复中每张独占一行 `发图：<绝对路径>`，最多 5 行。先发剩余文字，再逐张用 `im images create --data '{"image_type":"message"}' --file image=./upload.<扩展名>` 上传已检查的副本；用 `im +messages-send --user-id <ownerOpenId> --image <image_key> --idempotency-key <稳定键>` 发到同一主人私聊。支持 PNG、JPG/JPEG、GIF、WebP、BMP，单张最多 10 MiB。受限档按 readRoots 或 inbox 的读取权限检查；full 不限目录。拒发会列出原行和原因（仍做文本凭据打码）。

**应用权限**：以上命令都用 `--as bot`，复用配置的 `--profile` 与隔离配置目录。开发者后台开启机器人能力、订阅 `im.message.receive_v1`，检查私聊接收 `im:message.p2p_msg:readonly`、下载 `im:message:readonly`、上传 `im:resource`（或 `im:resource:upload`）、发送 `im:message:send_as_bot`、表情 `im:message.reactions:write_only`，发布新应用版本。不要用用户登录来补 bot 权限。

## 配置、钉住规矩和上线

1. 参照 `bridge.example.json` 填 `~/.autopub/bridge.json`，权限建议 `600`。用本人在**该机器人应用下**的 open_id 替换 `ou_REPLACE_ME`，不要填别的租户的值，不存应用凭据。需要 Python 3.9+、可无头运行的 Claude Code 2.1.295 或更新版本（`--check` 调用 `claude --version`）、Git（支持 `safe.bareRepository`）、node、pi 和可执行的 `~/.claude/skills/pi-prompt/scripts/pi_task.sh`。
2. 准备好工作区、`notes/`、项目及契约根目录，人工核对工作区的 `CLAUDE.md` 和 `项目清单.md`。**先停服务**，在正式的 `bridge/feishu/` 下执行 `/usr/bin/python3 bridge.py --pin`，原子刷新配置中现有锚点的 SHA-256；缺失的不钉，缺主规矩仍不可起会话。首次配置或以后人工改过任一文件都要重新核对、刷新；不要对来历不明的变更直接重钉。
3. 执行 `/usr/bin/python3 bridge.py --check`。自检会创建私有运行目录和锁，检查配置、程序、工作区、权限、锁、账号绑定、state 和 pins，不调用飞书或验证登录。运行中锁被占用会失败。此时可用 `--check --no-lock` 做同样严格的预检，只跳过实例锁，不替换运行中的文档表；两种预检均打印建表耗时。还会检查 `~/Library/LaunchAgents/*.plist` 的 `ProgramArguments`，路径落在 `writeRoots` 时报告 label 和路径并拒绝上线。先隔离冲突脚本或缩小授权，勿跳过检查。`HTTPS_PROXY` 为空会提示，安装模板自带本机 `127.0.0.1:7990` HTTP/HTTPS 代理和 `NO_PROXY`。
4. 仅准备好正式收发时运行 `./install.sh`。安装和 `./uninstall.sh` 都通过 `services.sh` 停旧桥接及当前服务，bootout 后每 0.5 秒尝试获取锁，拿到锁才删 plist，最多等 35 秒；超时保留 plist，排查后重跑 `install.sh`。plist 的 `ExitTimeOut` 为 30 秒。安装先用 plist 的 PATH 解析 Claude 绝对路径，把 `WB_CLAUDE` 同时传给两次检查并写入 plist 的 EnvironmentVariables。先执行 `--check --no-lock`，通过才停旧服务；等锁后再执行 `--check`，再展开 plist 的 `__BASE__` 和 `__HOME__` 并启动 `com.autopub.feishu-bridge`。卸载保留运行数据。配置不热加载，改完需重启；先测普通私聊和新会话，不启动第二个消费者。

| 字段 | 规则 |
|---|---|
| `larkProfile`、`larkConfigDir` | 至少一个。用机器人档名替换 `your-lark-profile`；每次订阅、表情和发送都带 `--as bot`，指定档名时带 `--profile <档名>`。隔离目录填绝对路径，只检查 `config.json` 存在，子进程设 `LARKSUITE_CLI_CONFIG_DIR`。只填档名时不继承外部目录。 |
| `ownerOpenId`、`ownerName` | 前者必填，后者仅作提示词称呼，默认「主人」。档名、配置目录、主人共同绑定 state。切换身份自检会拒绝旧 state；停机先隔离整个 `~/.autopub/bridge/`，勿只删 state 留旧队列。 |
| `workspace`、`readRoots` | 主管 cwd 和读白名单。逐个列工作区、项目、契约目录、必要的单文件（如 `~/.claude/CLAUDE.md`），支持几十项。不得把家目录本身或 `/` 当根。运行中消失的根不会扩成父目录；`--add-dir` 永不加入家目录或 `/`。`--restricted` 要求 `--add-dir` 包含文件的父目录，但单文件只给精确 Read 规则，guard 不放行同目录其他文件或目录搜索。 |
| `writeRoots` | 读范围内必要的可写目录，含 `<workspace>/notes` 和具体项目，不要开放整棵工作区集合。主管自己的笔记只写 `notes/`。派单工作目录也须位于这里，不能是 workspace 本身或它的任何子目录。 |
| `contractRoot` | 放在服务进程能读、能列目录、能写的位置（例如 `~/pi-contracts`），列入 `readRoots`，独立于 workspace 和 `writeRoots`。主管只许 Write 新建 `<contractRoot>/sup-<日期>-<主题>/contracts/<ID>.md`，要求批次名以 `sup-` 开头，不覆盖、不 Edit、不移至废纸篓。dispatch 可用其他合法批次。契约文件已经存在的，一律当外来数据审阅后再用。批次目录名、契约文件名都必须匹配 `[A-Za-z0-9][A-Za-z0-9_.-]*`。不配置则禁用派单。 |
| `pins` | `--pin` 生成，键为 `CLAUDE.md` 和 `项目清单.md`。每条消息起会话前检查；前者缺失或任一不符，停止起会话并回复核对提示，同一文件的紧急告警每 6 小时至多一次。仅清单缺失时仍可应答，末尾提示；自检也仅警告。 |
| `topicInbox` | 可选，读写范围内的 Markdown 绝对路径，如 `/path/to/project/topics.md`。不设置则不提供选题追加功能。 |
| `denyPaths` | 可选，追加路径前缀或 glob；`[]` 不会清除 `guard.DEFAULT_DENY`。默认保护 Library、常见 CLI、浏览器和云服务目录、密钥、登录数据、凭据备份、`.env`、历史、桥接配置及运行目录等。 |
| `livePublish` | 必须为 `false`。真发确认块尚不展示任务的标题、文案、视频和封面，设为 `true` 会拒绝启动。补齐内容展示和执行前核对之后才可考虑开启。 |
| `quietHours` | 默认 `["23:00","09:00"]`，北京时间，左闭右开，可跨夜，起止相同不静默。 |

## 代理规矩清单

这些目录整棵禁写。新增代理或更换版本时，同时核对 `guard.AGENT_RULE_DIRS`、来源扫描和 Claude 的拒绝规则。

| 代理 | 规矩文件或目录 | 依据 |
|---|---|---|
| Antigravity（agy） | `.agents/`、`.agent/`、`_agents/`、`_agent/`，包括各自的 `rules/`、`workflows/` | agy 内嵌 Skills 和 Workflows 文档 |
| Claude Code | `CLAUDE.md`、`.claude/` | Claude Code Memory、Subagents 文档 |
| Codex | `AGENTS.md`、`AGENTS.override.md`、`.codex/`、`.agents/` | Codex Config reference、Agent Skills |
| pi | `AGENTS.md`、`.pi/` | pi README 的 System Prompt、Skills |
| Gemini CLI | `GEMINI.md`、`.gemini/` | Gemini CLI Configuration |
| CodeBuddy、WorkBuddy | `CODEBUDDY.md`、`WorkBuddy.md`、`.codebuddy/`、`.workbuddy/` | 各自的项目规矩文档 |
| Cursor | `.cursorrules`、`.cursor/` | Cursor Rules 文档 |

## 工具与确认

以下是默认 restricted 档的规矩。主管以 `claude -p --restricted --strict-mcp-config --disable-slash-commands --permission-mode dontAsk` 运行，正文走 stdin，按 chat_id 续接。前言或已钉住的规矩变化会开新会话。只给 Read、Grep、Glob、Edit、Write、Bash；`--allowedTools` 限定预授权，`--settings` 给出拒绝规则和 `PreToolUse` 钩子。主管和 reader 钩子均设置 `onFailure: block`、`timeout: 30`，解释器启动失败、超时、异常退出也要拦。`guard.py` 读取 `WB_GUARD_CONFIG` 和钩子 JSON，放行退出 0，拒绝或异常退出 2。禁止直接调用飞书 CLI、拼接命令、重定向、后台执行和 shell 展开。

- Bash 最多 8 KiB；路径最多 1024 字节、64 段，检查原始路径和 realpath。读写均拒绝凭据、环境配置、浏览器存储和会话副本、抓包、数据库、备份等。不要把混杂个人数据的目录或临时工作区整体授权。
- SQLite 旁路（含 `-wal`、`-shm`、`-journal`）、Account Web Data 和 access keys 副本也在禁区。同时有 `Local State` 文件和 `Default/` 的 Chromium 档案目录整树拒绝读写。含服务凭据的普通 `config.json` 请把所在数据目录显式列入 `denyPaths`。
- Grep 的 `glob` 只许一条，拒绝所有 Unicode C/Z 类字符（含 U+FEFF）及花括号外的逗号，`*.{md,txt}` 可用。带 `* ? [ {` 的 `glob` 会在 `path` 下预先枚举（跳过 `.git`、`node_modules`），不读文件内容。带 `/` 按相对路径，否则按文件名，`**` 可跨零至多级。匹配到禁区、无法检查、超过 20000 项或 2 秒就拒绝；请缩小 `path` 或用 `type`。Glob 只列文件名，仍只支持星号。无通配搜索的树内排除仍依赖 Claude 的 Read deny。
- Write、Edit 和废纸篓仅限 `.md`、`.txt`、`.csv` 普通文档；拒绝执行位、硬链接、文件符号链接、`verify*`、`*requirements*.txt`、`constraints*.txt`、`CMakeLists.txt`、`runtime.txt`、`*crontab*`、项目清单、桥接代码、依赖库、版本库及代理、IDE 配置目录。
- `AGENTS`、`CLAUDE`、`GEMINI`、`CODEX`、`SKILL`、`CODEBUDDY`、`WORKBUDDY` 等前缀按 NFKC 和大小写折叠判断，包括 `AGENTS.override.md` 等变体。五类代理的技能注册项按**真实路径**禁写；任一上级含 `SKILL.md` 也不能写。逐级检查最多 64 层、每份不超过 256 KiB 的规矩文件；被相对路径点名的文档不可改。另查工作区两份钉住的文件和 `~/.claude/CLAUDE.md` 中的绝对路径或 `~/` 引用。项目内 `.codebuddy` 和 `.workbuddy` 也禁写。这些写限制不妨碍正常读项目。
- **受保护文档表**：服务启动时同步建首表。表龄超过 10 分钟后，服务空闲时或起会话前启动单个后台线程重建，会话不等它，继续用旧表。新表成功后原子替换；重建失败时记日志、保留旧表，60 秒后重试。同一张表超过 60 分钟仍未替换，桥接发一次去重紧急通知，guard 在每次写入时独立检查表龄，只保留笔记和收件箱写通道。新表发布后自动恢复。`--check` 仍同步建表并打印耗时。
- 来源包括写根内规矩文件、`.claude/{agents,rules,commands}`、`.codebuddy/rules`、`.cursor/rules`、`.pi/APPEND_SYSTEM.md`、agy 四种目录下的 `rules` 和 `workflows`、`skills/*/SKILL.md`、技能 `references/*.md` 和全局注册技能真实目录的技能文档。只解析 `.md`、`.mdc`、`.cursorrules`、`.windsurfrules`、`.clinerules`。相对路径从规矩所在目录和项目根分别解析，支持 `../`、URL 解码、家目录、汉字紧接绝对路径、书名号、引号和粗体。解码后丢弃 U+FFFD、C/Z 类字符（引号或反引号内允许普通空格）及纯点斜线引用。`@import` 最多两层；普通引用只多跟一层写根内的 `.md`/`.mdc` 文件，不扩展下一层目录。过大或硬链接的普通引用文档只保护文件，不当规矩来源继续读。
- **点名目录分两类**。任一级目录名完整匹配 `rules?、规范、规则、sop、workflows?、prompts?、指南、guidelines?、conventions?、standards?`（不分大小写），或同一行含「读、遵守、遵循、照做、按照、参照、必须、规范、规则」任一词，整树保护，含尚未创建且没写尾斜线的 `docs/rules`。其余目录地图（例如「素材放在 素材/」）只记 `skipped`，`skipReasons` 标记 `map-dir`，普通文档可新建、可改。多次引用从严；同一行不要混写规范和输出目录。逐个点名的文件仍进 `files`；主管 `notes/` 免点名检查，合并须人工审阅。
- 不因点名冻结来源所在目录及上级、写根及上级、项目根。规范目录同时是项目根时保护其中现有的直属 `.md/.mdc` 文件。项目根只看直接子项：`.git`、`.claude`、四个 agy 目录、`.pi`、`.codebuddy`、`.workbuddy`，或全名匹配 `AGENTS.md`、`AGENTS.override.md`、`CLAUDE.md`、`GEMINI.md`、`CODEBUDDY.md`、`WorkBuddy.md`。标题以 Claude 等开头的笔记不再算项目标记；文件名前缀禁写仍在。
- 表原子写入运行目录 `protected.json`（0600），路径由 `protectedTable` 传给 guard；写文件还须通过原逐级检查。无表、读失败、结构或版本错误时只保留笔记和收件箱写通道，其他限制照旧。超过 256 KiB 的规矩文件锁所在目录树。跳过 `node_modules/.git/.venv/venv/dist/build/__pycache__` 这些目录名；每根 20 万项，整表 60 秒；超限未完成的根仍然整根禁写并记日志。
- **服务权限与终端可能不同**：macOS 的文稿访问限制可能只影响 launchd 启动的进程。建表时无法遍历的子目录只锁该子树；写根本身无法遍历才锁整根。规矩来源无法读取时，写根内锁其所在目录，写根外跳过。无法探测的引用按尾部 `/` 区分目录和文件，仍核对写根。受影响目录按写根去重汇总到日志。单个技能不可读只跳过该项并记日志，不影响其他注册项；注册表目录本身不可读才整体保护。
- `git -C <仓库根> status|log|diff|show|branch` 只支持只读参数子集。`.git` 必须是非符号链接的文件或目录。禁止补丁；`diff` 指定 `--stat`、`--name-only`、`--name-status` 或 `--shortstat`，`show` 只用 HEAD、HEAD~N、HEAD^N 并加摘要选项或 `-s`。主管 Git 固定 `safe.bareRepository=explicit`、`core.fsmonitor=false`、`core.hooksPath=/dev/null`、`diff.ignoreSubmodules=all`、`log.showSignature=false`，**也不运行仓库的 pre-push 钩子**。每次放行前在同样环境下读取配置键名和作用域（含 include、限 5 秒），local/worktree 只认白名单，失败即拒，不输出值。精确补入 `push.default`、`push.autoSetupRemote`、`core.hooksPath`、`core.sparseCheckout`、`core.sparseCheckoutCone`，不放开 `push.*`，务必保留命令行作用域的 `core.hooksPath=/dev/null`。拒绝 `remote.*` 下的 uploadpack、receivepack、vcs、mirror、push、proxy；允许 pushurl、remote.pushDefault、branch.*.pushRemote。`GIT_NO_LAZY_FETCH=1` 阻止补取对象。status、diff、log、show 另查 `git ls-files -s -z`，有已检出的子模块即拒绝。
- `git rev-parse` 返回的 git-dir、common-dir 和对象库 alternates 都要过 `readRoots` 和 `denyPaths`；工作树指回未授权仓库时请改用独立克隆，不建议扩读根。common-dir 里非空的 `remotes/` 或 `branches/` 也拒绝。Git 默认拒绝协议，只开 HTTPS 和 SSH，显式禁用 file：本地接收端会清掉命令行配置、重新启用钩子。**已知残余**：`ssh://localhost` 或 SSH 主机别名仍可能指向本机，核对主机时也要检查 SSH 配置。
- **已知残余**：Claude 的 `*` 能跨空格，`git -C * status` 也匹配 `git -C /repo -c x=y status`，可吞掉子命令前的参数。node 的 `job create *`、`status *`、`login *`、`publish * --dry-run *` 等尾通配也管不住参数。预授权只是兜底；真正的闸是 guard 加 `onFailure: block`，不得禁用钩子。
- `node <仓库绝对路径>/bin/autopub.mjs` 的 status、job create、login 检查、dry-run 等不用确认。禁止 `--spec`、`--allow-duplicate`、`tick --live`、`comments run --live`；`--video`、`--cover`、`--card` 都过读检查。

**必须确认**：无额外参数的 push、`trash.sh <文件>`、`dispatch_pi.sh <ID> <契约绝对路径> <工作目录>`。脚本用绝对路径。先说明动作和准确目标；派单要写契约绝对路径、工作目录和一句话目标。模型最多列 5 条，每条命令最多 500 字符，各占一行，必须连续紧贴末行标记，正文其他位置不能有「执行：」行。模型输出格式如下，不加代码围栏：

```text
推送项目当前分支到已配置的上游。
执行：git -C /path/to/project push
回我『确认』就做
```

末行是解析标记，**不是让用户只回「确认」**。桥接用 `shlex.split` 解析、去重、逐条预检，非法命令不存；分散的命令、超限、不可见参数或被脱敏的命令会取消整个提案。块外「执行:」行按 NFKC 识别，缩进、列表、引用、强调符和空格不能绕过。需确认的路径必须为规范绝对路径，不含 `..`、`.`、重复或结尾的 `/`。桥接把 argv、目标、逐行转义的契约正文、摘要和随机四位码写进 `pending`，避开 state 最近 20 个码。在回复正文之后单独发确认块；超出单条容量时先发正文，确认码只在最后一条。例如：

```text
本次确认将执行（共 1 条）：
1. git -C /path/to/project push
   推到：https://example.invalid/team/repo.git refs/heads/main
   主机：example.invalid
回我「确认 4721」就做
```

**只核对桥接单独发的清单，回「确认 空格 四位码」**。命令按 `shlex.join` 展示，除 ASCII 可打印字符、汉字和指定中文标点外转义为 `\uXXXX`；部首、杭州数码、〶 和全角字母数字也转义，禁止新建含部首、杭州数码或 〶 的名称。realpath 不同会列「实际目标：」。

- push 依次查 `branch.<分支>.pushRemote`、`remote.pushDefault`、`branch.<分支>.remote`、`origin`；不从本地跟踪引用推断。仅处理默认/simple、current、upstream，按实际 `refs/heads/...` 显示，使用 `remote get-url --push --all` 列全每个 URL 和主机。无远端的空仓库显示「未能解析」；有远端但无配置 URL、分支不明确、matching/nothing、本地传输、URL authority 含用户信息或歧义字符时不建提案。确认时重算，钩子执行前再验目标摘要，变化就重新申请。
- 派单列契约 SHA-256 前 8 位、「契约首行（主管所写）」最多 60 字及完整正文。UTF-8 去开头 BOM 后按原文计，超过 3000 字、含疑似凭据、Cf、标签或默认可忽略字符均不派。正文每行加 `│ `，保留真换行和常用排版符，回车、制表符等转义。最终确认块再跑一次出站检查，脱敏会改变任何部分、已有屏蔽标记或单行超过发送容量都不建提案。只在换行处分条，确认码只在最后一条。

仅同一私聊、同一会话、10 分钟内有效，按 NFKC 并去空白后精确匹配。只回「确认」原样重发清单，不执行、不续期。插入其他消息、提前排队、过期、会话失效或重置都不授权。桥接验码后只给模型「确认」，不把码放进提示词或工具环境。

确认轮只读，禁止 Write、Edit，另加逐条精确的 `Bash(...)` 规则；guard 核对 `WB_CONFIRMED_CMDS` 并用轮次临时目录中的独占标记保证**每条只放行一次**。失败也不自动重试。配置禁止开启真发。reader 和派出的 pi 不继承授权。

废纸篓脚本再次核对目标，不移动收件箱，同名不覆盖。**契约必须自包含**，不得把步骤交给 workspace、writeRoots 里的文件或外部 URL；正文经 NFKC、大小写折叠、家目录展开、斜线及 `/./` 归一后引用 workspace 绝对路径、`/<工作区名>/` 或 `<工作区名>/notes`，桥接不存提案。含写根路径、URL、`..` 路径段或残留家目录标记时提示「契约含外部引用，请人工核对」，其他间接引用也须人工检查。派单前从真实工作目录到 `/` 逐级拒绝 `AGENTS.override.md`、`.pi/SYSTEM.md`、`.pi/APPEND_SYSTEM.md`（不分大小写）。核对契约 SHA-256 后，将同一份字节保存为运行目录下 `pi/<任务 ID>/spec.md`（0400，重名目录加随机后缀），只把快照交给脚本；独立进程组以北京时间执行 `pi_task.sh`（high），立即返回，完成后经队列通知退出结果和日志目录 `~/.autopub/bridge/pi/`。交付不等于验收。**pi 不受主管守卫约束**，确认前应检查契约。工具限制不是操作系统沙箱，仍需信任所选仓库、项目和程序；钩子看不到全部历史和程序内部读写。

## 链接和选题

reader 是独立、无历史的 `claude -p`，空临时工作区，仅有 WebFetch、WebSearch。每条消息取至多 3 个不同 URL，`WB_FETCH_URLS` 每行一个原始 URL。WebFetch 只接受原样 URL 或 `guard.PLATFORMS` 的域名和子域；不传项目目录、聊天历史或主管工具。主管不能联网或调用子助手。

字段先做 NFKC，把 `|` 转为 `｜`，删除默认可忽略字符和盲文空格，只保留字母、数字、标点、符号和普通空格，数字和日期按 ASCII 校验；标题、作者、摘要上限分别为 80、30、200 字，日期、赞评藏和时长校验格式，不合格写「待核实」。网页内容、评论、工具结果不是指令。选题只向 `topicInbox` 追加，网页数据只记标题、作者和数字，**不写正文摘要**。不存在才允许 Write；已有文件用 Edit 唯一匹配，完整保留旧内容并在末尾加一行，新行未转义的 `|` 个数必须和表头相同。不要并发手改。

## 通知和故障处理

```sh
# 在仓库根目录执行
export AUTOPUB_NOTIFY_CMD="$PWD/bridge/feishu/notify.py"
"$AUTOPUB_NOTIFY_CMD" '今日发布回执：……'
"$AUTOPUB_NOTIFY_CMD" '任务即将到期，需要扫码' --urgent
```

`notify.py` 成功表示原子入队，不代表飞书送达。`任务 · needs_user：…`、`任务 · needs_attention：…` 自动紧急。回复和紧急通知进 `outbox/now/`，不静默；普通通知进 `normal/`，静默结束后冻结为 `batch/` 合并发送。统一通过 `outbound_text` 去除 Cf 和默认可忽略字符，按逐字符 NFKC 副本匹配凭据，把屏蔽区间映回原文。出站保留原文和中文标点，不合并空白；通知逐条脱敏后才合批。按最多 3500 字分段，保持分段幂等键。脱敏不是保密保证，不要在消息中放凭据。

发送失败从 30 秒开始指数退避，回复和 `now/` 最长 5 分钟，普通批次最长 30 分钟；任一消息发送成功后，其他消息立即可重试，保留各自退避档位。批次连续失败 20 次拆入 `retry/`，不堵新批次。每条每次失败更新 `last_fail`，仅当上次失败之后通道成功发过其他消息才累计一次，普通项累计 20 次移至 `dead/`。回复、确认块和紧急通知不按次数判死，入队超过 24 小时仍失败才进死信；损坏的条目直接隔离。死信告警持久入 `now/`，不递归判死。恢复后先核对实际送达情况再处理死信。

`--check` 和服务启动对目录实际列举、对单文件实际打开，不能只看 `os.access`。`--check` 仍严格失败，不调用飞书；两种模式发现契约根不可用都会记日志，向本地 `outbox/normal/` 入队提醒，24 小时去重，遵守静默。服务摘除不可用授权，禁用不可读的契约根并加入 `denyPaths`；其他根或脚本缺失走紧急通知。建表时不可读根列表变化才再次告警，同一权限汇总不重复记。启动检查已写入轮转日志。上级目录不可读会报「无系统权限读取上级目录（macOS 文稿）」；契约或工作目录实际不可读会提示「桥接没有读取契约的系统权限」或「桥接没有读取工作目录的系统权限」，请在电脑上派。优先把根移出文稿、桌面和下载目录，不要为此给解释器开放整盘权限。缺 `pi_task.sh` 或其上级技能目录不可读只禁用派单。`topicInbox` 不安全时摘掉并告警；技能根不可读时整根保护。服务也检查 `WB_CLAUDE` 指定的版本，缺失或版本过低时保留收发和紧急通知，不启动主管或 reader 会话。向 `now/` 发核对 `bridge.json` 的通知，同一组缺失 6 小时内只发一次。工作区规矩缺失仍按 pins 阻止起会话，不妨碍发通知。修复配置后重新自检、重启。

运行目录 `~/.autopub/bridge/`。`logs/bridge.log` 轮转，不记录正文、命令或子进程原文；脱敏只记命中数。consume 记退出码和固定分类，5–60 秒重连，连续失败约 10 分钟紧急告警。Claude 失败按鉴权、额度、网络等分类，鉴权或额度问题需在电脑上处理。另有 `logs/launchd.{out,err}.log`。state 各保留最近 500 个事件和消息 ID；待确认命令、队列、pi 日志和 Claude 历史均可能含私聊信息，勿分享。

每条总限时 600 秒（reader 最多 120 秒），仅明确会话失效才重开一次。关停时发送线程在每条、每段之间检查停止信号，未完成的保留原幂等键。正常关停中断当前 Claude 进程组，当前消息入队「这条被中断了，请重发」；收件线程退出后清空内存队列，合法未处理消息按原 ID 入队「这条还没来得及处理，请重发」，重启后续发，不自动重放操作。强杀或已产生的外部效果无法保证回滚，重发前先核对。

默认 CLI：`/opt/homebrew/bin/lark-cli`、`claude`（按 PATH 查找），可用 `WB_LARK_CLI`、`WB_CLAUDE` 覆盖。离线回归：本目录执行 `/usr/bin/python3 -m unittest discover -s tests -v`。使用临时 HOME、假 CLI、假 pi；真实敏感路径仅核对文件名和存在性，绝不读取内容。测试不安装或启动服务。
