<div align="center">

# 📋 dsh-task-board

**一条调用，把一文件夹的任务卡摆成看板**
**哪张没开工 · 哪张在跑 · 哪张做完 · 哪张卡住 —— 也能只看其中一堆**

[![Platform](https://img.shields.io/badge/platform-cross--platform-0078d4)](https://github.com/Godward-Bound/dsh-task-board)
[![License](https://img.shields.io/badge/license-MIT-3fb950)](LICENSE)
[![Dependencies](https://img.shields.io/badge/dependencies-zero-3fb950)](https://github.com/Godward-Bound/dsh-task-board)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A518-8a63d2)](https://nodejs.org)
[![DSH](https://img.shields.io/badge/DSH-%E2%89%A50.2.2--rc.1%20%3C0.5.0-8a63d2)](https://github.com/deepseek-ai/deepseek-harness)

**简体中文** · [English](README.en.md)

</div>

---

DSH 插件（Host-only，无界面）：注册一个只读工具 `task_board`。零依赖、跨平台、不改磁盘上任何文件。

「任务卡」= 一个 Markdown 文件，写一条给 agent 的一次性任务指令。卡一多，「跑没跑、卡在哪、结果在哪」就只能靠人翻目录——这个工具把它变成一句话。

## 📦 安装

在 DSH 会话里：

```bash
dsh plugin --profile desktop add github:Godward-Bound/dsh-task-board
```

> 桌面版没有 `dsh` 命令时，也可以走 DSH 的 **Settings → Plugins** 搜索安装，或让 agent 调 `plugin_manager install_bundle`，target 传本仓库地址。

> 想锁定版本就用 `github:Godward-Bound/dsh-task-board#<commit-sha>`。官方发布文档建议锁 commit，避免上游后续推送悄悄改变实际运行内容。

> `desktop` 换成你的 profile 名。

## 📋 用法

工具名 `task_board`：

| 调用 | 得到什么 |
|:--|:--|
| `task_board(what=list)`（默认） | 全量一张表，按最后改动倒序，末尾一行汇总 |
| `task_board(what=list, filter=…)` | 只看一堆：`todo` 未开工 / `doing` 在跑 / `done` 做完 / `stuck` 卡住（v0.3.0 起） |
| `task_board(what=detail, name=…)` | 单卡：目标、状态、报告前 20 行、没打勾的验收项 |
| `task_board(what=stale)` | 超过 `staleDays` 天没动、又没报告的卡——「写完了没人跑」那堆 |
| `task_board(what=template)` | 一张可直接落盘的卡骨架——空看板从这里开始 |

「谁卡住了」就 `task_board(what=list, filter=stuck)`；「哪些还没动」就 `filter=todo`。筛出来的表末尾标着 `（筛选：做完）`，汇总行只数筛后的那几张。

状态怎么归堆（先看卡住，再看做完，再看未开工，都不命中算在跑）：

| 堆 | 状态行里出现 | 筛选时也认 |
|---|---|---|
| 卡住 | `卡住` `阻塞` `block` | `stuck` `blocked` |
| 做完 | `做完` `完成` `待核对` `done` `merged` | `done` `完成` |
| 未开工 | `未开工` | `todo` `pending` |
| 在跑 | 其余全部 | `doing` `running` |

## ⌨️ 斜杠命令

宿主侧直接执行，**不产生模型消息、不烧 token**：

| 命令 | 作用 |
|---|---|
| `/board [list\|stale\|detail\|template] [筛选\|天数\|卡名]` | 跑一遍 `task_board`，默认 `list` |

```text
/board                  全部卡
/board list 做完         只看做完的（也认 todo / doing / done / stuck）
/board list 卡住         谁卡住了
/board stale 7           超过 7 天没动又没报告的卡
/board detail <卡名>     单张卡（卡名可带空格）
/board help              用法
```

筛选词不认识时给一句「可用：…」的引导，不返回空表。

> headless / 老宿主没有 commands 服务时会自动跳过，`task_board` 工具本身不受影响。

## 🌅 新会话自动注入

每个新会话的第一轮请求会自动注入一段**看板快照**（一次性，之后不再重复）：卡总数与未开工 / 在跑 / 做完 / 卡住分布（按状态行 + 推断归类）。卡目录没就绪时会留到下次再注入。磁盘与端口由 env-doctor 的注入段负责。

| 键 | 默认 | 作用 |
|---|---|---|
| `autoInject` | `true` | 关掉后新会话不再注入 |
| `autoInjectChars` | `600` | 注入文本预算，超长截断加 `…` |
| `autoInjectOrder` | `900` | 注入段在系统提示里的排序 |

每次成功注入都会在日志里留一行 `auto-inject session=<id> chars=<n>`。

## 🖥 输出示例

`task_board(what=list)` 的真实格式（卡名做了替换）：

```text
卡名                 状态             最后改动     报告
重构登录页-20261121  未开工           11-21 21:46   -
修复构建-20261121    有报告，待核对?  11-21 03:00   插件-修复构建-20261121.md
写周报               有报告，待核对?  11-21 02:55   周报-20261121.md

共 3 张卡 · 有报告 2 · 未开工 1
```

> 状态后缀 `?` = **推断**出来的（卡里没写状态行，靠报告文件在不在猜的）。照抄卡面的状态不带 `?`——看板不把猜的和事实混在一起。

## 🗂 卡的格式

- **文件名**：`_任务卡-<名字>.md`（可用 `filePattern` 换成你自己的约定），放进卡目录。
- **头部状态行**：`> 状态：未开工`——或 `在跑`、`做完，见 _reports/xxx.md`。
- `## 0 一句话目标` 段的首行 = 看板上显示的目标。
- `## 验收` 段里的 `- [ ]` 行 = 未打勾的验收项。
- `## 输出`（或 `## 交付`）段里第一个 `.md` 路径 = 报告位置，`detail` 会预览前 20 行。

不知道怎么起手就调 `task_board(what=template)`——它打出来的骨架原样存成文件就能用。

## ⚙️ 配置

| 键 | 默认 | 作用 |
|:--|:--|:--|
| `workspaceRoot` | 空 = 跟随当前工作区（cwd） | `cardsDir` 为相对路径时的解析锚点 |
| `cardsDir` | `tasks` | 卡目录（相对 `workspaceRoot`，绝对路径也认） |
| `filePattern` | `^_任务卡-.+\.md$` | 文件名过滤正则（字符串形式，不带首尾斜杠） |
| `staleDays` | `3` | `stale` 的天数线 |
| `autoInject` | `true` | 新会话开场注入开关 |
| `autoInjectChars` | `600` | 注入文本预算（超长截断） |
| `autoInjectOrder` | `900` | 注入段在系统提示里的排序 |

卡目录不存在时，返回「试过哪些路径 + 怎么改 config」的引导，不抛异常；`filePattern` 不是合法正则也一样。

## ✅ 兼容的 DSH 版本

在 **0.2.2-rc.5** 与 **0.4.0-rc.1** 上实测通过。`package.json` 里声明了 `engines.dsh: ">=0.2.2-rc.1 <0.5.0-0"`——0.4 起启动器按这个范围拦截插件，范围外的版本直接不加载。

v0.3.0 为适配 0.4 做的事（在 0.2.2 上同样生效）：响应宿主的取消信号（`exec.signal` / `invocation.signal`）；工具卡片有了标题（「任务看板 · 做完」这类）；`list` 新增按状态筛（`filter` 参数与 `/board list <筛选>`）。

## 📄 License

[MIT](LICENSE) © 2026 Godward-Bound
