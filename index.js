/**
 * dsh-task-board —— 任务卡看板
 *
 * 一条调用列出卡目录（Config.cardsDir，默认 `tasks/`）下所有任务卡的状态：
 * 哪张没开工、哪张在跑、哪张做完、哪张卡住。可以按状态筛（v0.3.0：list 带筛选）。
 *
 * 边界：
 *   · 只读。不改任何卡、不写任何文件。
 *   · 只用 Node 内置模块，零依赖。
 *   · 状态判定按优先级，命中即停：
 *       1. 卡里 `> 状态：` 行 → 照抄（事实）
 *       2. 没状态行但报告文件在 → `有报告，待核对`（推断，渲染加 `?`）
 *       3. 都没有 → `未开工`（推断，渲染加 `?`）
 *   · 四个桶（classify）：未开工 / 在跑 / 做完（含「待核对」）/ 卡住（卡住、阻塞、block）
 *
 * 适配：DSH 0.2.2-rc.5 与 0.4.0-rc.1 实测。用到的宿主接口在两版里形状一致：
 *   tools.register、commands.register、agent/created · agent/disposed、systemPrompt.context。
 *   0.4 起启动器按 package.json 的 engines.dsh 拦截不兼容插件，范围写在那里。
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, join, basename } from 'node:path'
import { registerBoardCommand } from './lib/command.js'
import { loadSchemastery } from './lib/schemastery.js'

export const name = 'dsh-task-board'

/* ───────────────────────── 配置 ───────────────────────── */

const DEFAULTS = {
  /** 工作区根：cardsDir 为相对路径时相对它解析。留空 = 跟随当前工作区（cwd）。 */
  workspaceRoot: '',
  /** 卡目录，相对 workspaceRoot（绝对路径也认）。 */
  cardsDir: 'tasks',
  /** 卡文件名过滤正则（字符串形式，不带首尾斜杠）。默认兼容 `_任务卡-*.md` 命名约定。 */
  filePattern: '^_任务卡-.+\\.md$',
  /** stale 的天数线。 */
  staleDays: 3,
  /** 新会话开场注入（一次性、便宜数据——一趟卡目录同步扫描）：autoInject=false 关闭；
   *  autoInjectChars=注入文本预算（超长截断加 …）；autoInjectOrder=段落在系统提示里的排序。 */
  autoInject: true,
  autoInjectChars: 600,
  autoInjectOrder: 900,
}

/** Config 的 schemastery（宿主共享包，兜底加载见 lib/schemastery.js）。 */
const { z, from: SCHEMA_FROM, tries: SCHEMA_TRIES } = await loadSchemastery()

export const Config = z
  ? z.object({
      workspaceRoot: z.string().default(DEFAULTS.workspaceRoot),
      cardsDir: z.string().default(DEFAULTS.cardsDir),
      filePattern: z.string().default(DEFAULTS.filePattern),
      staleDays: z.number().default(DEFAULTS.staleDays),
      autoInject: z.boolean().default(DEFAULTS.autoInject),
      autoInjectChars: z.number().default(DEFAULTS.autoInjectChars),
      autoInjectOrder: z.number().default(DEFAULTS.autoInjectOrder),
    })
  : undefined

/* ───────────────────────── 状态分桶与筛选 ───────────────────────── */

/** 四个桶的中文名，也是筛选时认的中文写法。 */
export const BUCKETS = ['未开工', '在跑', '做完', '卡住']

/** 状态文本 → 桶。顺序即优先级：先看卡住，再看做完，再看未开工，其余都算在跑。 */
export function classify(status) {
  const st = String(status ?? '')
  if (/卡住|阻塞|block/i.test(st)) return '卡住'
  if (/做完|完成|待核对|done|merged/i.test(st)) return '做完'
  if (/未开工/.test(st)) return '未开工'
  return '在跑'
}

/** 筛选词 → 桶（大小写不敏感）。all 与空都表示不筛。 */
const FILTERS = [
  ['all', 'all'], ['*', 'all'], ['全部', 'all'], ['所有', 'all'],
  ['未开工', '未开工'], ['todo', '未开工'], ['pending', '未开工'], ['not_started', '未开工'],
  ['在跑', '在跑'], ['doing', '在跑'], ['running', '在跑'], ['in_progress', '在跑'],
  ['做完', '做完'], ['完成', '做完'], ['done', '做完'],
  ['卡住', '卡住'], ['stuck', '卡住'], ['blocked', '卡住'],
]

/** 解析筛选词。合法 → 桶或 'all'；非法 → null（调用方报错并列出可选项）。 */
export function resolveFilter(input) {
  const q = String(input ?? '').trim().toLowerCase()
  if (!q) return 'all'
  const hit = FILTERS.find(([key]) => key.toLowerCase() === q)
  return hit ? hit[1] : null
}

const FILTER_HINT = 'all（全部）/ 未开工 / 在跑 / 做完 / 卡住（也认 todo、doing、done、stuck）'

/* ───────────────────────── 纯逻辑（_internals 供外部单测） ───────────────────────── */

/** 取消时抛给宿主的原因：优先 signal.reason，否则标准 AbortError（DSH 0.4 契约）。 */
function abortError(signal) {
  const reason = signal?.reason
  if (reason instanceof Error) return reason
  const e = new Error('The operation was aborted')
  e.name = 'AbortError'
  return e
}

const throwIfAborted = (signal) => {
  if (signal?.aborted) throw abortError(signal)
}

/** 显示宽度：CJK/全角算 2，其它算 1。对齐表格够用。 */
function charWidth(ch) {
  const code = ch.codePointAt(0)
  if (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe4f) ||
    (code >= 0xff00 && code <= 0xffef) ||
    code >= 0x20000
  ) return 2
  return 1
}

function displayWidth(s) {
  let w = 0
  for (const ch of String(s)) w += charWidth(ch)
  return w
}

/** CJK 感知的 padEnd。 */
function padEndW(s, width) {
  s = String(s)
  const pad = width - displayWidth(s)
  return pad > 0 ? s + ' '.repeat(pad) : s
}

/** 列宽上限内的截断：超过 maxW 的部分换成 …。防止一行超长的卡名/状态（实测见过
 *  298 列的状态行）把整表撑过 4KB、截断时把汇总行挤掉（2026-11-30 修）。 */
function truncW(s, maxW) {
  s = String(s)
  if (displayWidth(s) <= maxW) return s
  let w = 0, out = ''
  for (const ch of s) {
    const cw = charWidth(ch)
    if (w + cw > maxW - 1) break
    out += ch
    w += cw
  }
  return `${out}…`
}

/** 超过 maxBytes 就按整行截断，尾部留标记。 */
function capBytes(s, maxBytes = 4096) {
  if (Buffer.byteLength(s, 'utf8') <= maxBytes) return s
  const suffix = '\n…（超出 4KB，截断）'
  const budget = maxBytes - Buffer.byteLength(suffix, 'utf8')
  let out = ''
  for (const line of s.split('\n')) {
    const candidate = out ? `${out}\n${line}` : line
    if (Buffer.byteLength(candidate, 'utf8') > budget) break
    out = candidate
  }
  return out + suffix
}

/** 解析 cardsDir：绝对路径直接用；相对的依次试 workspaceRoot、process.cwd()。 */
function resolveCardsDir(cfg) {
  const tried = []
  const raw = String(cfg.cardsDir || DEFAULTS.cardsDir)
  if (isAbsolute(raw)) {
    tried.push(raw)
    if (existsSync(raw)) return { dir: raw, tried }
    return { dir: null, tried }
  }
  const root = String(cfg.workspaceRoot || DEFAULTS.workspaceRoot)
  const candidates = [join(root, raw), join(process.cwd(), raw)]
  for (const c of candidates) {
    tried.push(c)
    if (existsSync(c)) return { dir: c, tried }
  }
  return { dir: null, tried }
}

/** 从一段 markdown 里抓 `## …输出` / `## …交付` 段落（含 `## 8 输出`、`## 0. 一句话目标` 编号变体）。 */
function sectionOf(lines, headingRe) {
  const hits = []
  let current = null
  for (const line of lines) {
    const m = /^#{1,3}\s+(.*)$/.exec(line)
    if (m) {
      if (current) hits.push(current)
      current = headingRe.test(m[1].trim()) ? [] : null
    } else if (current) {
      current.push(line)
    }
  }
  if (current) hits.push(current)
  return hits
}

/** 抓段落里第一个 `.md` 路径（可带 `X:\` 盘符前缀；行尾标点剥掉）。 */
function firstMdPath(sectionLines) {
  const re = /(?:[A-Za-z]:[\\/])?[^\s`'"|<>：:，。；、！？（）()\[\]）]+\.md/g
  for (const line of sectionLines) {
    const m = re.exec(line)
    if (m) return m[0].replace(/[）)。，；、.]$/, '')
  }
  return null
}

/** 报告相对路径 → 绝对路径（相对 workspaceRoot；绝对路径原样）。 */
function resolveReport(reportRel, cfg) {
  if (!reportRel) return null
  if (isAbsolute(reportRel)) return reportRel
  return join(String(cfg.workspaceRoot || DEFAULTS.workspaceRoot), reportRel)
}

/** 状态行：`> 状态：…`，支持全角/半角冒号。只在头部 40 行找。 */
function statusLineOf(headLines) {
  for (const line of headLines) {
    const m = /^>\s*状态[：:]\s*(.+?)\s*$/.exec(line)
    if (m) return m[1]
  }
  return null
}

/** `## 0 一句话目标` / `## 目标` 段落的首行（= 目标一句话）。 */
function goalOf(lines) {
  const sections = sectionOf(lines, /^(?:\d+[.、]?\s*)?(?:一句话目标|目标)\s*(?:[（(].*)?$/)
  for (const sec of sections) {
    for (const line of sec) {
      const t = line.trim()
      if (!t) continue
      if (/^#{1,3}\s/.test(t)) continue
      return t
    }
  }
  return null
}

/** 未打勾的验收项：`- [ ]` 开头的行。 */
function uncheckedOf(lines) {
  const out = []
  for (const line of lines) {
    const m = /^\s*[-*]\s*\[ \]\s*(.+?)\s*$/.exec(line)
    if (m) out.push(m[1])
  }
  return out
}

/** 扫一张卡。full = 整卡文本（报告路径常在 40 行外，交付/输出段扫全文）。 */
function readCard(file, cardsDir, cfg) {
  const raw = readFileSync(join(cardsDir, file), 'utf8')
  const lines = raw.split(/\r?\n/)
  const head40 = lines.slice(0, 40)
  const st = statSync(join(cardsDir, file))

  // 报告路径：输出段优先（末段更"最终"），其次交付段；同段落按文档顺序取第一个。
  const outSections = sectionOf(lines, /^(?:\d+[.、]?\s*)?输出/)
  const deliverSections = sectionOf(lines, /^(?:\d+[.、]?\s*)?交付/)
  const reportRel = firstMdPath(outSections[0] ?? []) ?? firstMdPath(deliverSections[0] ?? [])

  const reportAbs = resolveReport(reportRel, cfg)
  const reportExists = Boolean(reportAbs && existsSync(reportAbs))

  // 状态判定：命中即停。推断出来的渲染时加 `?`。
  let status, inferred
  const stated = statusLineOf(head40)
  if (stated) {
    status = stated
    inferred = false
  } else if (reportExists) {
    status = '有报告，待核对'
    inferred = true
  } else {
    status = '未开工'
    inferred = true
  }

  return {
    file,
    name: file.replace(/^_任务卡-/, '').replace(/\.md$/, ''),
    status,
    bucket: classify(status),
    inferred,
    reportRel,
    reportAbs,
    reportExists,
    mtime: st.mtime,
    lines,
  }
}

/** 扫整个卡目录，mtime 倒序。卡文件名按 Config.filePattern 过滤，正则编译失败抛 EBADFILEPATTERN。 */
function listCards(cardsDir, cfg) {
  let fileRe
  try {
    fileRe = new RegExp(String(cfg.filePattern ?? DEFAULTS.filePattern))
  } catch (e) {
    const err = new Error(`filePattern 不是合法正则：${e?.message ?? e}`)
    err.code = 'EBADFILEPATTERN'
    throw err
  }
  const files = readdirSync(cardsDir).filter((f) => fileRe.test(f))
  const cards = files.map((f) => readCard(f, cardsDir, cfg))
  cards.sort((a, b) => b.mtime.getTime() - a.mtime.getTime())
  return cards
}

/** `MM-DD HH:mm`。 */
function fmtTime(d) {
  const p = (n) => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

function renderList(cards, filter = 'all') {
  if (!cards.length) return '卡目录里没有匹配 filePattern 的卡。想要一张能直接落盘的卡骨架：what=template。'
  const wName = Math.min(Math.max(displayWidth('卡名'), ...cards.map((c) => displayWidth(c.name))), 44)
  const wStatus = Math.min(Math.max(displayWidth('状态'), ...cards.map((c) => displayWidth(truncW(c.status + (c.inferred ? '?' : ''), 28)))), 28)
  const header = `${padEndW('卡名', wName)}  ${padEndW('状态', wStatus)}  最后改动     报告`
  const rows = cards.map((c) => {
    const st = truncW(c.status + (c.inferred ? '?' : ''), wStatus)
    const name = truncW(c.name, wName)
    const report = c.reportExists ? basename(c.reportAbs) : '-'
    return `${padEndW(name, wName)}  ${padEndW(st, wStatus)}  ${fmtTime(c.mtime)}   ${report}`
  })
  const withReport = cards.filter((c) => c.reportExists).length
  const notStarted = cards.filter((c) => c.bucket === '未开工').length
  const scope = filter === 'all' ? '' : `（筛选：${filter}）`
  return [header, ...rows, '', `共 ${cards.length} 张卡${scope} · 有报告 ${withReport} · 未开工 ${notStarted}`].join('\n')
}

function renderDetail(card, cfg) {
  const st = card.status + (card.inferred ? '?' : '')
  const parts = [`卡：${card.name}`, `状态：${st}（桶：${card.bucket}）`]
  const goal = goalOf(card.lines)
  if (goal) parts.push(`目标：${goal}`)

  if (card.reportRel) {
    parts.push(`报告：${card.reportRel}${card.reportExists ? '' : '（文件不存在）'}`)
    if (card.reportExists) {
      const head = readFileSync(card.reportAbs, 'utf8').split(/\r?\n/).slice(0, 20)
      parts.push('报告前 20 行：', ...head)
    }
  } else {
    parts.push('报告：卡里没写输出/交付段，找不到报告路径')
  }

  const unchecked = uncheckedOf(card.lines)
  parts.push(unchecked.length ? `验收未打勾 ${unchecked.length} 项：` : '验收：全部打勾（或没写验收表）')
  for (const item of unchecked.slice(0, 15)) parts.push(`  [ ] ${item}`)
  if (unchecked.length > 15) parts.push(`  …还有 ${unchecked.length - 15} 项`)
  return parts.join('\n')
}

function renderStale(cards, staleDays) {
  const cutoff = Date.now() - staleDays * 86_400_000
  const stale = cards.filter((c) => c.mtime.getTime() < cutoff && !c.reportExists)
  if (!stale.length) return `没有超过 ${staleDays} 天没动、又没报告的卡。（这类是「写完了没人跑」）`
  const wName = Math.min(Math.max(displayWidth('卡名'), ...stale.map((c) => displayWidth(c.name))), 44)
  const rows = stale.map(
    (c) => `${padEndW(truncW(c.name, wName), wName)}  ${fmtTime(c.mtime)}   已搁置 ${Math.floor((Date.now() - c.mtime.getTime()) / 86_400_000)} 天`,
  )
  return [`卡名${' '.repeat(wName - 4)}  最后改动     搁置`, ...rows].join('\n')
}

/** 卡名查找：精确 → 唯一包含 → 都没有就报错并列出可选名。 */
function findCard(cards, query) {
  const q = String(query ?? '').trim()
  if (!q) return { card: null, error: '缺 name。用 what=list 先看有哪些卡名。' }
  const exact = cards.filter((c) => c.name === q)
  if (exact.length === 1) return { card: exact[0] }
  const fuzzy = cards.filter((c) => c.name.includes(q))
  if (fuzzy.length === 1) return { card: fuzzy[0] }
  const names = cards.map((c) => c.name).join(' / ')
  return { card: null, error: exact.length > 1 ? `卡名 ${q} 命中多张，用完整卡名。现有：${names}` : `没找到卡「${q}」。现有：${names}` }
}

/** 空看板的出口：输出一张可直接落盘的卡骨架（Markdown 原文）。 */
function cardTemplate(cfg) {
  const dir = String(cfg.cardsDir || DEFAULTS.cardsDir)
  const today = new Date().toISOString().slice(0, 10)
  return [
    '# 任务卡 · <名字> · ' + today,
    '',
    '> 状态：未开工',
    '',
    '> 文件名约定：`_任务卡-<名字>.md`，放进卡目录（当前 Config.cardsDir = `' + dir + '`）。',
    '> 状态行写法：`> 状态：未开工` / `> 状态：在跑` / `> 状态：做完，见 _reports/xxx.md` / `> 状态：卡住，原因…`。',
    '',
    '## 0 一句话目标',
    '',
    '（一句话说清这张卡要做什么、做到什么程度算完）',
    '',
    '## 验收',
    '',
    '- [ ] 验收项一：跑什么命令、期望什么输出',
    '- [ ] 验收项二',
    '',
    '## 输出',
    '',
    '报告写 `_reports/<任务名>-' + today + '.md`，把路径写在 `## 输出` 段里，看板的 detail 才能找到报告。',
  ].join('\n')
}

/** 工具与 /board 命令共用的同一条实现路径（one operation, two callers）。
 *  what=list 时 arg 是筛选词（未开工/在跑/做完/卡住/all，默认 all）；
 *  what=stale 时 arg 是天数线（不填用 Config.staleDays）；what=detail 时 arg 是卡名。
 *  返回 { report, isError }：isError=true 的 report 是引导/错误文本，
 *  命令层据此转 kind:'error'；工具层忽略它、照旧把文本当 report 返回。 */
export function runBoard(cfg, what, arg, opts = {}) {
  throwIfAborted(opts.signal)
  what = String(what ?? 'list')
  if (what === 'template') return { report: cardTemplate(cfg), isError: false }
  if (what === 'list') {
    const filter = resolveFilter(arg)
    if (filter === null) return { report: `不认识的筛选词「${String(arg ?? '').trim()}」。可用：${FILTER_HINT}`, isError: true }
    arg = filter
  }
  if (what === 'stale' && arg != null && String(arg).trim() !== '') {
    const days = Number(String(arg).trim())
    if (!Number.isFinite(days) || days <= 0) return { report: `stale 的天数要是正整数，收到「${String(arg).trim()}」`, isError: true }
    arg = days
  }
  const { dir, tried } = resolveCardsDir(cfg)
  if (!dir) {
    return {
      report: `卡目录不存在。试过：${tried.join(' ; ')}。改 Config cardsDir / workspaceRoot（卡骨架模板：what=template）。`,
      isError: true,
    }
  }
  let cards
  try {
    cards = listCards(dir, cfg)
  } catch (e) {
    if (e?.code === 'EBADFILEPATTERN') {
      return { report: `${e.message}。Config.filePattern 例：^_任务卡-.+\\.md$`, isError: true }
    }
    return { report: `扫卡目录失败：${e?.message ?? e}`, isError: true }
  }
  if (what === 'detail') {
    const { card, error } = findCard(cards, arg)
    if (error) return { report: error, isError: true }
    return { report: capBytes(renderDetail(card, cfg)), isError: false }
  }
  if (what === 'stale') {
    const days = typeof arg === 'number' ? arg : (Number(cfg.staleDays) > 0 ? Number(cfg.staleDays) : DEFAULTS.staleDays)
    return { report: capBytes(renderStale(cards, days)), isError: false }
  }
  if (what !== 'list') {
    return { report: `不认识的 what「${what}」。可用：list / detail / stale / template。`, isError: true }
  }
  const shown = arg === 'all' ? cards : cards.filter((c) => c.bucket === arg)
  return { report: capBytes(renderList(shown, arg)), isError: false }
}

export const _internals = {
  charWidth, displayWidth, padEndW, truncW, capBytes, resolveCardsDir,
  sectionOf, firstMdPath, resolveReport, statusLineOf, goalOf, uncheckedOf,
  readCard, listCards, renderList, renderDetail, renderStale, findCard, fmtTime, cardTemplate,
  classify, resolveFilter,
}

/* ───────────────────────── 开场注入与常驻提示 ───────────────────────── */

/** 新会话开场注入的便宜快照：卡目录一趟同步扫描（<1s、不起子进程），只数卡与状态分布。
 *  磁盘 / 端口归 env-doctor 的注入段——跨包不重复实现同一逻辑。 */
function buildStartupSnapshot(cfg) {
  try {
    const { dir } = resolveCardsDir(cfg)
    if (!dir) return ''
    const cards = listCards(dir, cfg)
    if (!cards.length) return ''
    const count = { 未开工: 0, 在跑: 0, 做完: 0, 卡住: 0 }
    for (const c of cards) count[c.bucket] += 1
    return [
      `【任务看板】共 ${cards.length} 张卡：未开工 ${count['未开工']} · 在跑 ${count['在跑']} · 做完 ${count['做完']} · 卡住 ${count['卡住']}`,
      '要看板打 /board（/board list 做完 只看做完的；/board list 卡住 只看卡住的）。',
    ].join('\n')
  } catch { /* 组装期任何异常都返回空，绝不让注入毁掉请求 */ }
  return ''
}

/** 监听 agent/created、agent/disposed：每个新会话注入一次看板快照（返回非空文本才记
 *  「给过」，卡目录没就绪时留着下次再试）。挂在 **agent 作用域**（root 上没有
 *  systemPrompt 服务——真宿主实测，报告 §7.3）。注册到 agent.ctx 的 effect 自己
 *  另存 disposer（键 sessionId）——别人 dispose agent.ctx 不代表这张表干净了。
 *  注：「何时调工具」的常驻提示由 env-doctor 独占（报告 §7.4 定稿），本插件不含。 */
function watchAgentsForInjection(root, { cfg, log, buildSnapshot }) {
  if (typeof root.on !== 'function') { log('宿主 ctx 没有 .on，跳过开场注入监听'); return null }
  const injected = new Set()
  const perSession = new Map()
  const offCreated = root.on('agent/created', (payload) => {
    try {
      const agent = payload?.agent
      const sid = String(agent?.id ?? '')
      if (!sid || typeof agent?.ctx?.effect !== 'function') return
      const dispose = agent.ctx.effect(() => agent.ctx.systemPrompt.context({
        name: 'task-board:snapshot',
        order: cfg.autoInjectOrder,
        interpolate: false,
        text: () => {
          try {
            if (!cfg.autoInject || injected.has(sid)) return ''
            let text = buildSnapshot()
            if (!text) return ''
            if (text.length > cfg.autoInjectChars) text = `${text.slice(0, cfg.autoInjectChars)}…`
            injected.add(sid)
            log(`auto-inject session=${sid} chars=${text.length}`)
            return text
          } catch (e) {
            log(`注入渲染失败：${e?.message ?? e}`)
            return ''
          }
        },
      }), `task-board.inject.${sid}`)
      if (typeof dispose === 'function') perSession.set(sid, dispose)
    } catch (e) { log(`agent/created 处理失败：${e?.message ?? e}`) }
  })
  const offDisposed = root.on('agent/disposed', (payload) => {
    try {
      const sid = String(payload?.agent?.id ?? '')
      perSession.get(sid)?.()
      perSession.delete(sid)
      injected.delete(sid)
    } catch { /* 清理失败不影响主流程 */ }
  })
  return () => {
    try { if (typeof offCreated === 'function') offCreated() } catch { /* 忽略 */ }
    try { if (typeof offDisposed === 'function') offDisposed() } catch { /* 忽略 */ }
    for (const d of perSession.values()) { try { d?.() } catch { /* 忽略 */ } }
    perSession.clear()
    injected.clear()
  }
}

/* ───────────────────────── 插件入口 ───────────────────────── */

const WHAT_LABEL = { list: '全部', detail: '单卡', stale: '搁置', template: '卡骨架' }
/** 工具 filter 枚举 → 中文（卡片标题用）。 */
const FILTER_LABEL = { all: '全部', todo: '未开工', doing: '在跑', done: '做完', stuck: '卡住' }

export function apply(ctx, config = {}) {
  const cfg = { ...DEFAULTS, ...(config || {}) }
  const disposers = []
  const log = (m) => { try { console.log(`[task-board] ${m}`) } catch { /* 日志失败不影响功能 */ } }
  if (z) log(`schemastery 已加载（${SCHEMA_FROM}）`)
  else log(`schemastery 没找到，Config 面板不可用（走 patch config，功能不降级）：${SCHEMA_TRIES.slice(-2).join('；')}`)
  try {
    ctx.inject(['tools'], (inner) => {
      try {
        inner.tools.register({
          name: 'task_board',
          description:
            '看工作区任务卡看板：哪张没开工、哪张在跑、哪张做完、哪张卡住。'
            + 'what=list（默认）一张表，可带 filter 按状态筛；what=detail 传 name 看单张卡的目标、状态、报告开头和没打勾的验收项；'
            + 'what=stale 列超过 staleDays 天没动、又没报告的卡（「写完了没人跑」）；'
            + 'what=template 输出一张可直接落盘的卡骨架（空看板时从这里开始）。只读，不改卡。',
          parameters: {
            type: 'object',
            properties: {
              what: {
                type: 'string',
                enum: ['list', 'detail', 'stale', 'template'],
                description: '看板动作，默认 list。',
              },
              name: {
                type: 'string',
                description: 'what=detail 时要看的卡名（文件名去掉 _任务卡- 前缀和 .md 后缀）。',
              },
              filter: {
                type: 'string',
                enum: ['all', 'todo', 'doing', 'done', 'stuck'],
                description: 'what=list 时按状态筛：todo 未开工 / doing 在跑 / done 做完（含待核对）/ stuck 卡住；默认 all。看「哪些没做完」用 todo，「谁卡住了」用 stuck。',
              },
            },
            required: [],
          },
          output: {
            schema: {
              type: 'object',
              additionalProperties: false,
              required: ['report'],
              properties: { report: { type: 'string' } },
            },
            render: (_args, value) => [{ type: 'text', text: String(value?.report ?? '') }],
          },
          // 工具卡片的待处理态标题（宿主本地呈现；不进模型）
          presentCall: (args) => ({
            card: 'generic',
            title: args?.what === 'detail' && args?.name
              ? `任务看板 · ${String(args.name).slice(0, 40)}`
              : args?.what === 'list' || args?.what == null
                ? `任务看板 · ${FILTER_LABEL[args?.filter] ?? FILTER_LABEL.all}`
                : `任务看板 · ${WHAT_LABEL[args?.what] ?? WHAT_LABEL.list}`,
            kind: 'read',
          }),
          // 与 /board 命令共用 runBoard（one operation, two callers）；isError 只给命令层用
          execute: async (args, exec) => {
            const what = String(args?.what ?? 'list')
            const arg = what === 'detail' ? args?.name : what === 'list' ? args?.filter : undefined
            const r = runBoard(cfg, what, arg, { signal: exec?.signal })
            return { report: r.report }
          },
        })
      } catch (e) { log(`工具注册失败：${e?.message ?? e}`) }
    })
    const cmd = registerBoardCommand(ctx, { runBoard: (what, arg, opts) => runBoard(cfg, what, arg, opts), log })
    if (cmd) disposers.push(cmd)
    else log('没注册命令：宿主没有 commands 服务')
    const watch = watchAgentsForInjection(ctx, { cfg, log, buildSnapshot: () => buildStartupSnapshot(cfg) })
    if (watch) disposers.push(watch)
  } catch (e) { log(`apply 失败（已吞掉，功能可能不全）：${e?.message ?? e}`) }
  return () => { for (const d of disposers.reverse()) { try { d?.() } catch { /* 忽略 */ } } }
}
