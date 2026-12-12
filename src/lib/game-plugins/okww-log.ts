import type { AdapterTaskEvent, LogObserver, RunResult, TaskLogParser } from '@auto-mas/plugin-sdk/server/run-lifecycle'

// Ported from the upstream OK-WW adapter (push_log.py, tools/task_logs.py and the result checks in AutoProxy.py).
// Everything here is a pure function of log text. Rules match both the English source text and the Chinese UI text.

export const successLine = /Successfully Executed Task, Exiting Game and App!/u
export const dailySuccessLine = /Daily Task Completed/u
export const gameUpdatedLine = /游戏更新成功, 游戏即将重启/u
// Not in the original: the source build prints it when a task cannot start at all.
export const startFailedLine = /Start task failed:/u

const errorLine = /\b(?:(\w+):)?info_set 错误(?=[ \t\r\n]|$)[ \t]*([^\r\n]*)/u
const errorPrefix = 'OK-WW：'
export const echoConfigError = '选择“传送并刷取4C声骸”时，必须在刷取声骸任务中启用“传送至首领”。'
export const taskFailedMessage = 'OK-WW 任务执行失败，请查看脚本日志'

/** The reason shown for an upstream error line. Native multi-account errors may contain login identifiers and are replaced. */
export function errorStatus(line: string): string | undefined {
  const error = errorLine.exec(line)
  if (!error) return undefined
  let detail = error[2].trim()
  if (detail.startsWith('账号列表中未找到 ')) detail = '登录列表中未找到目标账号'
  else if ((error[1] === 'MultiAccountConfigTask' || error[1] === 'MultiAccountDailyTask') && detail !== echoConfigError) {
    detail = '原生多账号任务失败，请查看本地脚本日志'
  }
  return detail ? errorPrefix + detail : undefined
}

const onetimeStarted = /TaskExecutor:get (?:queued|one enabled) onetime_task (.+)/u
const taskStopped = /TaskExecutor:(.+?) exception stopped(?:\s|$)/u

/** Follows the current one-time task. `failure` is set once OK-WW reports that this task stopped with an exception. */
export class TaskFailureTracker {
  private task?: string
  private detail = ''
  failure?: string

  line(text: string) {
    const started = onetimeStarted.exec(text)
    if (started) {
      this.task = started[1].trimEnd()
      this.detail = ''
      return
    }
    const stopped = taskStopped.exec(text)
    if (stopped) {
      if (stopped[1] === this.task) this.failure = errorStatus(this.detail) ?? taskFailedMessage
      this.detail = ''
      return
    }
    if (this.task !== undefined && text.includes(':info_set 错误')) this.detail = text
  }
}

export type Verdict = { kind: 'success' } | { kind: 'failure'; message: string; retry: boolean }

/** Watches the log for the end of an OK-WW run, in the order the original checks it. */
export class RunVerdict {
  private readonly tasks = new TaskFailureTracker()
  verdict?: Verdict
  private readonly exitLineOnly: boolean

  constructor(exitLineOnly: boolean) { this.exitLineOnly = exitLineOnly }

  line(text: string) {
    this.tasks.line(text)
    if (this.verdict?.kind === 'failure') return
    if (gameUpdatedLine.test(text)) this.verdict = { kind: 'failure', message: '游戏更新成功，即将重启任务', retry: true }
    else if (this.tasks.failure) this.verdict = { kind: 'failure', message: this.tasks.failure, retry: this.tasks.failure !== errorPrefix + echoConfigError }
    else if (startFailedLine.test(text)) this.verdict = { kind: 'failure', message: errorPrefix + text.slice(text.search(startFailedLine)).slice(0, 300), retry: true }
    else if (successLine.test(text) || (!this.exitLineOnly && dailySuccessLine.test(text))) this.verdict = { kind: 'success' }
  }
}

// Node details (push_log.py). Rules produce markers; NodeTracker resolves them like okww_resolve.

const dailyError = String.raw`\bDailyTask:info_set (?:错误|錯誤)`
const dailyErrorWithReason = new RegExp(dailyError + String.raw`[ \t]+(\S.*)$`, 'u')
const staminaFinished = /BaseWWTask:current stamina: (-?\d+) (?:not enough to continue|must_use completed, no need to use back_up)$/u

type Rule = [RegExp, (match: RegExpExecArray) => string[]]
const fixed = (...markers: string[]) => () => markers

// Order matters: one line matches only the first rule, and the battle pass failure has to come before its start marker.
const rules: Rule[] = [
  [/ok:OK start/u, fixed('启动')],
  [/opened gray_book_boss|已打开残象探寻/u, fixed('梦魇巢穴')],
  [/领取每日奖励|claim daily reward/u, fixed('活跃奖励')],
  [/领取邮件|claim mail/u, fixed('邮件')],
  [/检查每周乐园|check weekly garden/u, fixed('每周乐园')],
  [/检查已弃置声骸|check discarded echo/u, fixed('合并声骸')],
  [/每日任务已完成，开始传送并刷取4C声骸|Daily task completed, start teleport to farm 4C echo/u, fixed('4C_STARTED')],
  [/All full batches of discarded Echoes have been merged\.|所有满批次的已弃置声骸均已合成/u, fixed('MERGE_DONE')],
  [/info_set Teleport to Tacet Suppression/u, fixed('STAMINA_TARGET:无音区')],
  [/info_set Teleport to Forgery Challenge/u, fixed('STAMINA_TARGET:凝素领域')],
  [/info_set Target Simulation Challenge/u, fixed('STAMINA_TARGET:模拟领域')],
  [dailyErrorWithReason, match => [`⚠ 异常: 每日任务（${match[1]}）`]],
  [new RegExp(dailyError + '$', 'u'), fixed('⚠ 异常: 每日任务（脚本报告异常）')],
  [/FarmEchoTask:(?:选择目标失败[!！]|Target enemy failed, please disable Nvidia\/AMD Filter or Sharpening!)/u, fixed('⚠ 异常: 4C声骸（选择战斗目标失败）')],
  [/farm 4c: exceeded recovery retries|四费声骸刷取：超过恢复重试上限/u, fixed('❌ 失败: 4C声骸')],
  [/farm_tacet: exceeded recovery retries|farm_domain: exceeded recovery retries|无音区刷取：超过恢复重试上限|副本刷取：超过恢复重试上限/u, fixed('STAMINA_FAILED')],
  [/nightmare nest unreachable, skip this run|梦魇巢穴无法到达，跳过本次/u, fixed('⚠ 异常: 梦魇巢穴（部分巢穴无法到达）')],
  [/nightmare nest: died .* times, skip this run|梦魇巢穴：阵亡 .* 次，跳过本次/u, fixed('⚠ 异常: 梦魇巢穴（部分巢穴阵亡过多）')],
  [/TaskExecutor:(?:📅\s*)?(?:每日任务|Daily Task) exception stopped/u, fixed('DAILY_FAILED')],
  [/正在返回登录界面|Switching back to login screen/u, fixed('切换账号')],
  [/(?:先约电台|battle pass).*(?:已结束|maybe ended)/u, fixed('BATTLE_PASS_ENDED')],
  [/NightmareNestTask Failed|梦魇巢穴任务失败/u, fixed('❌ 失败: 梦魇巢穴')],
  [/GardenTask Failed|乐园任务失败/u, fixed('❌ 失败: 每周乐园')],
  [/MergeEchoTask Failed|声骸合成任务失败/u, fixed('❌ 失败: 合并声骸')],
  [/can not open bag with hotkey|无法使用快捷键/u, fixed('❌ 失败: 合并声骸')],
  [/Must have 1000 discarded Echo to Run|需要至少 1000 个已弃置声骸才能运行/u, fixed('NO_DISCARDED_ECHO')],
  [/click drop down no effect|点击下拉列表无效/u, fixed('❌ 失败: 切换账号')],
  [/账号选择失败|Account selection failed/u, fixed('❌ 失败: 切换账号')],
  [/切换账号失败|Failed to switch account/u, fixed('❌ 失败: 切换账号')],
  [/多账号每日任务 exception stopped|Multi Account Daily Task exception stopped/u, fixed('❌ 失败: 多账号每日任务')],
  [/每周乐园(?:任务)?已完成|weekly garden already completed/u, fixed('⏭ 跳过: 每周乐园')],
  [/先约电台|battle pass/u, fixed('先约电台')],
  [/乐园任务完成|Garden task completed/u, fixed('✅ 成功: 每周乐园')],
  [staminaFinished, match => ['体力刷本', `体力当前:${match[1]}`]],
  [/current_stamina (\d+)/u, match => [`体力当前:${match[1]}`]],
  [/每日任务已完成$|Daily Task Completed$/u, fixed('✅ 成功: 每日完成')],
  [/登录成功|Login successful/u, fixed('✅ 成功: 登录')],
]

/** Markers for one log line, from the first rule that matches. */
export function lineMarkers(line: string): string[] {
  const text = line.replace(/\r$/u, '')
  for (const [pattern, produce] of rules) {
    const match = pattern.exec(text)
    if (match) return produce(match)
  }
  return []
}

const rank = { success: 1, skipped: 2, failed: 3 } as const
type NodeStatus = keyof typeof rank
const statusOf: Record<string, NodeStatus> = { '✅ 成功': 'success', '⏭ 跳过': 'skipped', '❌ 失败': 'failed' }
export const statusLabels: Record<NodeStatus, string> = { success: '成功', skipped: '跳过', failed: '失败' }
const reasonMarks: Record<string, [string, NodeStatus, string]> = {
  NO_DISCARDED_ECHO: ['合并声骸', 'skipped', '已弃置声骸不足 1000'],
  BATTLE_PASS_ENDED: ['先约电台', 'skipped', '已结束'],
}

export type NodeResult = { name: string; status: NodeStatus; reason?: string }

/** Aggregates node states (failed > skipped > success) for the latest OK-WW session, like okww_resolve. */
export class NodeTracker {
  private order: string[] = []
  private states = new Map<string, NodeStatus>()
  private marks = new Set<string>()
  private warningSet = new Set<string>()
  private stamina?: number
  private echoStarted = false
  private mergeCompleted = false
  private staminaNode = '体力刷本'

  private mark(status: NodeStatus, node: string) {
    const index = this.order.indexOf(node)
    if (index >= 0) this.order.splice(index, 1)
    this.order.push(node)
    const previous = this.states.get(node)
    if (!previous || rank[status] >= rank[previous]) this.states.set(node, status)
  }

  line(text: string) {
    for (const marker of lineMarkers(text)) this.marker(marker)
  }

  private marker(input: string) {
    let marker = input
    if (marker.startsWith('⚠ 异常:')) { this.warningSet.add(marker); return }
    if (marker === '启动') {
      this.order = []
      this.states.clear()
      this.marks.clear()
      this.warningSet.clear()
      this.stamina = undefined
      this.mergeCompleted = false
      this.echoStarted = false
      this.staminaNode = '体力刷本'
    }
    if (marker.startsWith('STAMINA_TARGET:')) { this.staminaNode = `体力刷本（${marker.slice(15)}）`; return }
    if (marker === 'STAMINA_FAILED') { this.mark('failed', this.staminaNode); return }
    if (marker === '体力刷本') marker = this.staminaNode
    if (marker === '合并声骸') this.mergeCompleted = false
    if (marker === 'MERGE_DONE') { this.mergeCompleted = true; this.mark('success', '合并声骸'); return }
    if (marker === 'DAILY_FAILED') {
      this.mark('failed', '每日完成')
      if (this.echoStarted) this.mark('failed', '4C声骸')
      this.echoStarted = false
      return
    }
    if (marker === '4C_STARTED') { this.echoStarted = true; this.mark('success', '4C声骸'); return }
    if (marker === '✅ 成功: 每日完成' && this.echoStarted) {
      this.mark('success', '4C声骸')
      this.echoStarted = false
    }
    if (marker.startsWith('体力当前:')) {
      const value = Number(marker.slice(5))
      if (Number.isInteger(value)) this.stamina = Math.max(0, value)
      return
    }
    if (marker in reasonMarks) { this.marks.add(marker); return }
    const explicit = /^(✅ 成功|⏭ 跳过|❌ 失败): (.*)$/u.exec(marker)
    if (explicit) { this.mark(statusOf[explicit[1]], explicit[2]); return }
    for (const key of [...this.marks]) if (reasonMarks[key][0] === marker) this.marks.delete(key)
    this.mark('success', marker)
  }

  get nodes(): NodeResult[] {
    const forced = new Map([...this.marks].map(key => [reasonMarks[key][0], reasonMarks[key]] as const))
    return this.order.map(name => {
      const state = this.states.get(name)!
      const reason = forced.get(name)
      if (reason) return { name, status: reason[1], reason: reason[2] }
      if (name === '合并声骸' && !this.mergeCompleted && state !== 'failed') return { name, status: 'skipped' as const }
      return { name, status: state }
    })
  }

  get remainingStamina() { return this.stamina }
  get warnings() { return [...this.warningSet].map(text => text.slice('⚠ 异常: '.length)) }
  get failed() { return this.nodes.filter(node => node.status === 'failed').map(node => node.name) }
}

export function nodeSections(tracker: NodeTracker): NonNullable<RunResult['sections']> {
  const sections: NonNullable<RunResult['sections']> = []
  const rows = tracker.nodes.map(node => ({ label: node.name, value: statusLabels[node.status] + (node.reason ? `（${node.reason}）` : '') }))
  if (rows.length) sections.push({ title: '节点详情', rows })
  const stamina = tracker.remainingStamina
  if (stamina !== undefined) sections.push({ title: '体力', rows: [{ label: '剩余体力', value: stamina }] })
  const warnings = tracker.warnings
  if (warnings.length) sections.push({ title: '运行中提示', rows: warnings.map((text, index) => ({ label: `提示 ${index + 1}`, value: text.slice(0, 500) })) })
  return sections
}

/** Accumulates node results and remaining stamina for the run summary. */
export function observeLog(): LogObserver {
  const tracker = new NodeTracker()
  return {
    line(text) { tracker.line(text) },
    finish(outcome): RunResult | undefined {
      const sections = nodeSections(tracker)
      if (!sections.length) return undefined
      const failed = tracker.failed
      const result: RunResult['outcome'] = outcome === 'error' ? 'failed' : failed.length || outcome === 'cancelled' ? 'incomplete' : 'completed'
      const stamina = tracker.remainingStamina
      const parts = [failed.length ? `未完成节点：${failed.join('、')}` : '', stamina === undefined ? '' : `剩余体力 ${stamina}`].filter(Boolean)
      return { outcome: result, ...(parts.length ? { summary: parts.join('；') } : {}), sections }
    },
  }
}

// Timeline events. Stateless: every line maps to its own events.

const nodeId = (name: string) => `node:${name.replace(/（.*$/u, '')}`

export const parseTaskLog: TaskLogParser = line => {
  const started = onetimeStarted.exec(line)
  if (started) return { id: 'task', label: `OK-WW 任务 ${started[1].trim().slice(0, 60)}`, status: 'started' }
  if (successLine.test(line) || dailySuccessLine.test(line)) return { id: 'task', label: 'OK-WW 任务', status: 'completed' }
  const stopped = taskStopped.exec(line)
  if (stopped) return { id: 'task', label: 'OK-WW 任务', status: 'failed', message: `${stopped[1].trim().slice(0, 60)} 异常终止` }
  if (gameUpdatedLine.test(line)) return { id: 'game-update', label: '游戏更新', status: 'completed', message: '游戏更新成功，即将重启' }
  const events: AdapterTaskEvent[] = []
  for (const marker of lineMarkers(line)) {
    if (marker === '启动') events.push({ id: 'startup', label: '启动 OK-WW', status: 'completed' })
    else if (marker === '4C_STARTED') events.push({ id: 'node:4C声骸', label: '4C声骸', status: 'started' })
    else if (marker === 'MERGE_DONE') events.push({ id: 'node:合并声骸', label: '合并声骸', status: 'completed' })
    else if (marker.startsWith('STAMINA_TARGET:')) events.push({ id: 'node:体力刷本', label: `体力刷本（${marker.slice(15)}）`, status: 'started' })
    else if (marker === 'STAMINA_FAILED') events.push({ id: 'node:体力刷本', label: '体力刷本', status: 'failed', message: '超过恢复重试上限' })
    else if (marker === '体力刷本') events.push({ id: 'node:体力刷本', label: '体力刷本', status: 'completed' })
    else if (marker === 'NO_DISCARDED_ECHO') events.push({ id: 'node:合并声骸', label: '合并声骸', status: 'skipped', message: '已弃置声骸不足 1000' })
    else if (marker === 'BATTLE_PASS_ENDED') events.push({ id: 'node:先约电台', label: '先约电台', status: 'skipped', message: '已结束' })
    else if (marker.startsWith('体力当前:')) {
      const value = Number(marker.slice(5))
      if (Number.isInteger(value)) events.push({ id: 'stamina', label: '读取体力', status: 'completed', detail: { 体力: Math.max(0, value) } })
    } else if (marker === 'DAILY_FAILED' || marker.startsWith('⚠ 异常:')) continue
    else {
      const explicit = /^(✅ 成功|⏭ 跳过|❌ 失败): (.*)$/u.exec(marker)
      const name = explicit ? explicit[2] : marker
      const status = explicit ? ({ success: 'completed', skipped: 'skipped', failed: 'failed' } as const)[statusOf[explicit[1]]] : 'completed'
      events.push({ id: nodeId(name), label: name, status })
    }
  }
  return events.length ? events : undefined
}
