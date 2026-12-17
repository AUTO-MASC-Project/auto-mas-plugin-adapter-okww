import { randomUUID } from 'node:crypto'
import type { Context } from 'cordis'
import { store } from '@auto-mas/plugin-sdk/server/features'
import { parseFields } from '@auto-mas/plugin-sdk/server/fields'
import type { Component, Field, Input, UiRegistry } from '@auto-mas/plugin-sdk/server/ui'
import { optionalText, requiredText } from '../../shared/game-plugins/native.ts'
import { cleanPlanDay, migrateOkwwOptions, okwwPlanDayFields, validatePlanDay } from './okww-settings.ts'

// OkwwPlanConfig (plan.py): one set of task overrides per day slot, switching days at 04:00 Beijing time.

export type PlanMode = 'ALL' | 'Weekly' | 'Rotate'
export type OkwwPlan = { id: string; name: string; mode: PlanMode; rotateDays: number; slots: Record<string, Input> }

const collection = 'okww-plans'
export const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const
export const slotKeys = ['ALL', ...weekdays.slice(1), 'Sunday', ...Array.from({ length: 31 }, (_, index) => `Day${index + 1}`)]
const slotNames: Record<string, string> = { ALL: '每天', Monday: '周一', Tuesday: '周二', Wednesday: '周三', Thursday: '周四', Friday: '周五', Saturday: '周六', Sunday: '周日' }
export const slotLabel = (key: string) => slotNames[key] ?? `第 ${key.slice(3)} 天`
const modeLabels: Record<PlanMode, string> = { ALL: '每天相同', Weekly: '按星期', Rotate: '多天轮换' }

/** The day changes at 04:00 Beijing time, which is midnight at UTC+4. */
function gameDay(now: Date) { return new Date(now.getTime() + 4 * 3600_000) }

export function currentSlot(plan: Pick<OkwwPlan, 'mode' | 'rotateDays'>, now = new Date()) {
  if (plan.mode === 'ALL') return 'ALL'
  const day = gameDay(now)
  if (plan.mode === 'Weekly') return weekdays[day.getUTCDay()]
  // Python date.toordinal(): 1970-01-01 is day 719163.
  const ordinal = Math.floor(day.getTime() / 86400_000) + 719163
  return `Day${ordinal % Math.max(1, plan.rotateDays) + 1}`
}

/** Holds the storage while the plugin runs, so the adapter can read plans without its own service. */
export const planStorage: { current?: ReturnType<typeof store> } = {}
export const plans = {
  list: () => planStorage.current?.list<OkwwPlan>(collection) ?? [],
  get: (id: string) => planStorage.current?.get<OkwwPlan>(collection, id),
}

/** Today's overrides of the plan the account is bound to. */
export function planDayFor(account: Input, now = new Date()): { plan: OkwwPlan; slot: string; day: Input } | undefined {
  const id = optionalText(account, 'okwwPlan')
  if (!id) return undefined
  if (!planStorage.current) throw new Error('计划表存储尚未就绪，请稍后重试')
  const plan = plans.get(id)
  if (!plan) throw new Error('账号绑定的 OK-WW 计划表不存在，请重新选择或在托管页导入旧计划表')
  const slot = currentSlot(plan, now)
  return { plan, slot, day: validatePlanDay(plan.slots[slot] ?? {}) }
}

function whole(value: unknown, label: string, min: number, max: number, fallback: number) {
  if (value === undefined || value === null || value === '') return fallback
  const number = typeof value === 'string' ? Number(value) : value
  if (typeof number !== 'number' || !Number.isInteger(number) || number < min || number > max) throw new Error(`${label}需在 ${min}–${max} 之间`)
  return number
}

const labels = new Map(okwwPlanDayFields.map(field => [field.key, field]))

function describe(day: Input) {
  return Object.entries(day).map(([key, value]) => {
    const field = labels.get(key)
    const show = (item: unknown) => field?.options?.find(option => option.value === item)?.label ?? String(item)
    return `${field?.label ?? key}：${Array.isArray(value) ? value.map(show).join('、') : show(value)}`
  }).join('；')
}

// The plan editor keeps a flat list; account sections would push its trailing fields above the day settings.
const dayFields: Field[] = okwwPlanDayFields.map(field => ({ ...field, section: undefined, default: undefined, hint: '留空沿用账号设置。' }))

const planFormFields: Field[] = [
  { key: 'planId', label: '计划表', kind: 'select', options: [{ value: '', label: '新建计划表' }], source: 'okww.plans', hint: '选「新建计划表」创建。账号在「OK-WW 计划表」中绑定后，每次运行按北京时间 04:00 换日取当天的覆写。' },
  { key: 'name', label: '计划表名称', maxLength: 60, hint: '新建时必填，留空则保持原名称。' },
  { key: 'mode', label: '计划模式', kind: 'select', options: (Object.keys(modeLabels) as PlanMode[]).map(value => ({ value, label: modeLabels[value] })), hint: '留空则保持原模式，新建默认按星期。' },
  { key: 'rotateDays', label: '轮换天数', kind: 'number', min: 1, max: 31, step: 1, visibleWhen: { key: 'mode', equals: 'Rotate' } },
  { key: 'slot', label: '要编辑的日期', kind: 'select', required: true, default: 'ALL', options: slotKeys.map(value => ({ value, label: slotLabel(value) })),
    hint: '每天相同模式用「每天」，按星期用周一至周日，轮换模式用第 N 天。保存会替换该日期的全部覆写。刷取目标和 4C 首领目标须整组填写或整组留空。' },
  ...dayFields,
  { key: 'clear', label: '清除该日期的覆写', kind: 'boolean' },
]

export function planComponents(scriptId: string): Component[] {
  const fixed = { scriptId }
  return [
    { type: 'table', title: 'OK-WW 计划表', query: 'okww.plan.table',
      columns: [{ key: 'name', label: '计划表' }, { key: 'mode', label: '模式' }, { key: 'slot', label: '日期' }, { key: 'values', label: '覆写内容' }] },
    { type: 'form', title: '编辑计划表（按天覆写任务设置）', action: 'okww.plan.save', fixed, result: true, fields: planFormFields, submitLabel: '保存计划表' },
    { type: 'form', title: '删除计划表', action: 'okww.plan.delete', fixed, result: true, fields: [
      { key: 'planId', label: '计划表', kind: 'select', source: 'okww.plans', required: true },
      { key: 'confirmed', label: '确认删除（绑定它的账号运行时会报错，需改选）', kind: 'boolean' }], submitLabel: '删除计划表' },
    { type: 'form', title: '导入旧版 OK-WW 计划表', action: 'okww.plan.import', fixed, result: true, fields: [
      { key: 'overwrite', label: '覆盖已导入过的同名计划表', kind: 'boolean' }], submitLabel: '从迁移数据导入' },
  ]
}

const record = (value: unknown): Input => value && typeof value === 'object' && !Array.isArray(value) ? value as Input : {}

/** Converts one migrated OkwwPlanConfig into a plan. Values that no longer fit are dropped, so the day inherits them. */
export function planFromLegacy(id: string, config: Input): OkwwPlan {
  const info = record(config.Info)
  const mode = (['ALL', 'Weekly', 'Rotate'] as const).find(value => value === info.Mode) ?? 'Weekly'
  const slots: Record<string, Input> = {}
  for (const slot of slotKeys) {
    const key = record(record(config[slot]).Key)
    const configs = record(key.Configs)
    const values = cleanPlanDay(migrateOkwwOptions({ Task: { ...key, NativeConfigs: configs, DailyConfig: configs['DailyTask.json'], FarmEchoConfig: configs['FarmEchoTask.json'] } }))
    try {
      if (Object.keys(values).length) slots[slot] = validatePlanDay(values)
    } catch { /* An incomplete target stays with the account. */ }
  }
  const rotateDays = Number.isInteger(info.RotateDays) && (info.RotateDays as number) >= 1 && (info.RotateDays as number) <= 31 ? info.RotateDays as number : 7
  return { id, name: typeof info.Name === 'string' && info.Name.trim() ? info.Name.trim().slice(0, 60) : '旧 OK-WW 计划表', mode, rotateDays, slots }
}

export function registerPlans(ctx: Context) {
  ctx.inject(['mas.storage-core'], scope => {
    scope.effect(() => {
      planStorage.current = store(scope)
      return () => { planStorage.current = undefined }
    })
  })
  ctx.inject(['mas.ui', 'mas.storage-core'], scope => {
    const ui = scope.get('mas.ui') as UiRegistry
    const db = store(scope)
    const table = () => plans.list().flatMap(plan => {
      const mode = modeLabels[plan.mode] + (plan.mode === 'Rotate' ? `（${plan.rotateDays} 天）` : '')
      const days = slotKeys.filter(slot => plan.slots[slot] && Object.keys(plan.slots[slot]).length)
      if (!days.length) return [{ id: plan.id, name: plan.name, mode, slot: '—', values: '尚未设置覆写，沿用账号设置' }]
      return days.map(slot => ({ id: `${plan.id}:${slot}`, name: plan.name, mode, slot: slotLabel(slot), values: describe(plan.slots[slot]) }))
    })
    // Only real plans; the "none" and "new" entries are static options of the fields using this source.
    ui.optionSource(scope, 'okww.plans', { adapter: 'okww', cache: false,
      resolve: () => plans.list().map(plan => ({ value: plan.id, label: plan.name })) })
    ui.scope(scope, undefined, {
      'okww.plan.table': table,
    }, {
      'okww.plan.save': raw => {
        const input = parseFields(planFormFields, raw)
        const planId = optionalText(input, 'planId')
        const existing = planId ? plans.get(planId) : undefined
        if (planId && !existing) throw new Error('计划表不存在')
        const name = optionalText(input, 'name') || existing?.name
        if (!name || name.length > 60) throw new Error('请填写不超过 60 字的计划表名称')
        const mode = (optionalText(input, 'mode') || existing?.mode || 'Weekly') as PlanMode
        if (!(mode in modeLabels)) throw new Error('计划模式无效')
        const rotateDays = whole(input.rotateDays, '轮换天数', 1, 31, existing?.rotateDays ?? 7)
        const slot = requiredText(input, 'slot', '要编辑的日期')
        if (!slotKeys.includes(slot)) throw new Error('日期无效')
        const slots = { ...existing?.slots }
        const day = input.clear === true ? {} : validatePlanDay(input)
        if (Object.keys(day).length) slots[slot] = day
        else delete slots[slot]
        const saved = db.put<OkwwPlan>(collection, { id: existing?.id ?? randomUUID(), name, mode, rotateDays, slots })
        return { message: '计划表已保存', 计划表: saved.name, 日期: slotLabel(slot), 覆写: Object.keys(day).length ? describe(day) : '已清除，沿用账号设置' }
      },
      'okww.plan.delete': input => {
        if (input.confirmed !== true) throw new Error('请确认删除计划表')
        const planId = requiredText(input, 'planId', '计划表')
        if (!plans.get(planId)) throw new Error('计划表不存在')
        db.remove(collection, planId)
        return { message: '计划表已删除' }
      },
      'okww.plan.import': input => {
        const legacy = db.list<{ id: string; legacy?: { type?: unknown; config?: unknown } }>('plans')
          .filter(row => row.legacy?.type === 'OkwwPlanConfig' && row.legacy.config && typeof row.legacy.config === 'object')
        if (!legacy.length) throw new Error('迁移数据中没有旧版 OK-WW 计划表')
        let imported = 0
        for (const row of legacy) {
          if (plans.get(row.id) && input.overwrite !== true) continue
          db.put<OkwwPlan>(collection, planFromLegacy(row.id, row.legacy!.config as Input))
          imported++
        }
        return { message: imported ? `已导入 ${imported} 个计划表，旧账号绑定的计划会自动对应` : '计划表均已导入过，未做改动' }
      },
    })
  })
}
