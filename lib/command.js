import { serviceOf } from './shared.js'

/** /board 斜杠命令：宿主侧直接执行，不产生模型消息、不烧 token。
 *  拿不到 commands 服务就安静跳过（headless / 老宿主），只记一行日志——
 *  不要把 'commands' 写进 inject 数组，那会让 headless 环境整棵树挂。
 *  runBoard 由 index.js 传入（绑定好 cfg 的版本）：工具与命令共用同一条实现路径
 *  （one operation, two callers）。
 *
 *  用法（v0.3.0 起支持按状态筛）：
 *    /board                     = /board list
 *    /board list [筛选]         筛选：all / 未开工 / 在跑 / 做完 / 卡住（也认 todo、doing、done、stuck）
 *    /board stale [天数]        不填用 Config.staleDays
 *    /board detail <卡名>       卡名可带空格
 *    /board template            卡骨架
 *    /board help                用法 */
const USAGE = [
  '用法：',
  '  /board                      全部卡（= /board list）',
  '  /board list [筛选]          筛选：all / 未开工 / 在跑 / 做完 / 卡住（也认 todo、doing、done、stuck）',
  '  /board stale [天数]         超过 N 天没动又没报告的卡（不填用 staleDays）',
  '  /board detail <卡名>        单张卡（/board list 看卡名）',
  '  /board template             卡骨架',
].join('\n')

export function registerBoardCommand(ctx, { runBoard, log } = {}) {
  const commands = serviceOf(ctx, 'commands')
  if (!commands || typeof commands.register !== 'function') {
    log?.('没注册命令：宿主没有 commands 服务')
    return null
  }
  return commands.register({
    name: 'board',
    description: '任务卡看板：list 全量表（可按状态筛）/ stale 过期卡 / detail 单卡 / template 卡骨架',
    input: { hint: '[list|stale|detail|template] [筛选|天数|卡名]' },
    handler(invocation) {
      const parts = String(invocation?.rawInput ?? '').trim().split(/\s+/).filter(Boolean)
      const what = (parts[0] || 'list').toLowerCase()
      const rest = parts.slice(1).join(' ')
      if (what === 'help' || what === '-h' || what === '--help') return { kind: 'success', text: USAGE }
      if (!['list', 'stale', 'detail', 'template'].includes(what)) {
        return { kind: 'error', text: `不认识的「${what}」。\n${USAGE}` }
      }
      if (what === 'detail' && !rest) {
        return { kind: 'error', text: '用法：/board detail <卡名>（/board list 看全部）' }
      }
      // 0.4 的 invocation 带 signal（用户中止）：传下去，扫描/读盘前先看一眼
      const opts = { signal: invocation?.signal }
      return Promise.resolve()
        .then(() => runBoard(what, rest, opts))
        .then((r) => ({ kind: r.isError ? 'error' : 'success', text: r.report }))
        .catch((e) => ({ kind: 'error', text: `/board 出错：${String(e?.message ?? e)}` }))
    },
  })
}
