# dsh-task-board · 任务卡看板

## 它做什么

工作区的卡目录（Config.cardsDir）下每张卡是一个 Markdown 文件，一条写给 agent 的一次性任务指令。
卡多了之后「跑没跑、跑到哪、结果在哪」只能靠人翻目录。这个工具一条调用把现状摆成一张表。

## 工具 `task_board`

| 参数 | 值 | 行为 |
| --- | --- | --- |
| `what` | `list`（默认） | 一张表，按 mtime 倒序 + 汇总行；可带 `filter` 按状态筛 |
| `what` | `detail` | 传 `name`：目标一句话、状态、报告前 20 行、没打勾的验收项 |
| `what` | `stale` | 超过 `staleDays` 天没动、又没报告的卡（「写完了没人跑」） |
| `what` | `template` | 输出一张可直接落盘的卡骨架（空看板时从这里开始） |
| `filter` | `all` / `todo` / `doing` / `done` / `stuck` | 仅 `what=list`：全部 / 未开工 / 在跑 / 做完（含待核对）/ 卡住；默认 `all` |

例：`task_board(what=list, filter=stuck)` 看「谁卡住了」；`task_board(what=list, filter=todo)` 看「哪些还没动」。

## 四个桶（筛选与开场快照共用）

状态文本按下表归类，先看卡住、再看做完、再看未开工，都不命中算在跑：

| 桶 | 命中 | 筛选时也认 |
| --- | --- | --- |
| 卡住 | `卡住` `阻塞` `block` | `stuck` `blocked` |
| 做完 | `做完` `完成` `待核对` `done` `merged` | `done` `完成` |
| 未开工 | `未开工` | `todo` `pending` `not_started` |
| 在跑 | 其余全部（含状态行写得不规范的卡） | `doing` `running` `in_progress` |

筛出来的表末尾写 `（筛选：做完）`，汇总行只数筛后的那几张。筛选词不认识时给一句「可用：…」的引导，不返回空表。

## 卡的格式

- 文件名：`_任务卡-<名字>.md`（可用 `filePattern` 改成你自己的命名约定）。
- 头部一行状态：`> 状态：未开工`（或 `在跑` / `做完，见 _reports/xxx.md`）。
- `## 0 一句话目标` 段的首行 = 看板上显示的目标。
- `## 验收` 段里的 `- [ ]` 行 = 未打勾的验收项。
- `## 输出`（或 `## 交付`）段里的第一个 `.md` 路径 = 报告位置。

不确定怎么起手就调 `what=template`，拿到的骨架可以直接写进文件。

## 状态判定（优先级，命中即停）

1. 卡头 40 行里有 `> 状态：…` 行 → **照抄正文，不解释**（这是事实）。
2. 没有状态行，但卡里输出/交付段写的第一个 `.md` 报告文件**确实存在** → `有报告，待核对`（推断）。
3. 都没有 → `未开工`（推断）。

**推断出来的状态渲染时加 `?` 后缀**——看板不把推断混成事实。要消除 `?`，往卡里补一行
`> 状态：做完，见 _reports\xxx.md`（补状态行是写操作，不在本工具职责内）。

## Config

| 项 | 默认 | 说明 |
| --- | --- | --- |
| `workspaceRoot` | 空 = 跟随当前工作区（cwd） | 相对路径的解析锚点 |
| `cardsDir` | `tasks` | 卡目录，相对 `workspaceRoot`（绝对路径也认） |
| `filePattern` | `^_任务卡-.+\.md$` | 卡文件名过滤正则（字符串，不带首尾斜杠） |
| `staleDays` | `3` | stale 的天数线 |
| `autoInject` | `true` | 新会话开场注入开关 |
| `autoInjectChars` | 600 | 注入文本预算（超长截断加 `…`） |
| `autoInjectOrder` | 900 | 注入段在系统提示里的排序 |

## 斜杠命令与开场注入

- `/board [list|stale|detail|template] [筛选|天数|卡名]`：宿主侧直接执行 `task_board` 的**同一条实现路径**（`runBoard`，工具与命令共用），结果不进模型历史、不烧 token。detail 缺卡名、卡不存在、筛选词不认识都会给 error 文本而不是抛异常。headless / 老宿主没有 commands 服务时自动跳过（日志一行），工具不受影响。

  ```
  /board                  全部卡（= /board list）
  /board list 做完         只看做完的（也认 todo / doing / done / stuck）
  /board list 卡住         谁卡住了
  /board stale 7           超过 7 天没动又没报告的卡
  /board detail <卡名>     单张卡（卡名可带空格）
  /board help              用法
  ```
- **新会话开场注入**（默认开，`autoInject=false` 关）：每个新会话第一轮注入一段看板快照——卡总数与 未开工 / 在跑 / 做完 / 卡住 分布（按状态行关键字 + 推断归类）。卡目录没就绪就留到下次再注入；磁盘与端口由 env-doctor 的注入段负责（跨包不重复实现同一逻辑）。每次成功注入在日志留 `auto-inject session=<id> chars=<n>`。
- **常驻提示**：本插件**不含**——「何时调工具」的提示段由 env-doctor 独占（2026-11-22 lead 独立验收定稿，报告 §7.4：避免同装时触发词重复）；单独安装本插件时，主动调用依赖模型对工具描述的自判。

## 实现边界

- 只用 Node 内置模块，零依赖；纯 `readFileSync`/`statSync`，不起子进程，单次调用 < 1 秒。
- 只读：不写卡、不写报告、不建目录。
- 返回文本超 4KB 按整行截断（detail 报告预览 20 行也可能触发）。
- 状态行只在头部 40 行找；报告路径扫输出/交付**全文**——因为交付段实际常落在 40 行外，按 40 行抓常常一个都抓不到，故放宽为整卡。
- 目标一句话取 `## 0 一句话目标` / `## 0. 一句话目标` / `## 目标` 段首行；
  报告路径取 `## 8 输出` / `## 输出` / `## 5 交付` / `## 输出（四段）` 等变体段里的第一个 `.md`。
- 卡目录不存在时返回「怎么改 config」的引导而不是异常；`filePattern` 编译失败同理。

## 兼容的 harness 版本

在 **0.2.2-rc.5** 与 **0.4.0-rc.1** 上实测通过。`package.json` 声明 `engines.dsh: ">=0.2.2-rc.1 <0.5.0-0"`——0.4 起启动器按这个范围拦截插件。

0.3.0 为适配 0.4 做的事（0.2.2 上同样生效，不降级）：

- **取消信号**：DSH 0.4 契约要求异步工作响应 `exec.signal`（命令侧是 `invocation.signal`）。扫描前先看一眼，取消时抛 `signal.reason`（没有就抛 `AbortError`）。
- **工具卡片标题** `presentCall`：「任务看板 · 全部 / 未开工 / 在跑 / 做完 / 卡住 / 单卡名 / 搁置 / 卡骨架」，宿主本地呈现，不进模型。
- **按状态筛**（`filter` 参数与 `/board list <筛选>`）：见上「四个桶」。
- `Config` 的 schemastery 改为与 env-doctor 同一套兜底加载（`lib/schemastery.js`），加载来源写进启动日志。

用到的宿主接口在两版里形状一致：`tools.register`（原生 ToolDefinition）、`commands.register`、`agent/created` · `agent/disposed`、`systemPrompt.context`。
