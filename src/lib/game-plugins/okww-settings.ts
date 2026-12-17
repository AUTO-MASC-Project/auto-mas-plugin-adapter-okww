import type { ContractException } from '@auto-mas/plugin-sdk/server/adapters'
import type { Field, FieldCondition, FormSection, Input } from '@auto-mas/plugin-sdk/server/ui'

type OptionValue = string | number | boolean | string[]

/** The `echoBoss` names are written into the plugin; OK-WW has no readable boss list (docs/contracts/options.md §2.10). */
export const echoBossException: ContractException = {
  kind: 'option.hardcoded',
  summary: '「指定首领」的可选首领列表写在插件里，OK-WW 新增首领后需要更新插件才能选到。',
  reason: 'OK-WW 配置只保存英文首领名，脚本没有可读的名称表。',
  scope: ['echoBoss'],
}

type Setting = {
  field: Field
  file: string
  native: string
  read(value: unknown): OptionValue
}

function select(file: string, native: string, key: string, label: string, entries: [string, string][]): Setting {
  const options = entries.map(([value, label]) => ({ value, label }))
  return { field: { key, label, kind: 'select', options, hint: '留空沿用原生配置。' }, file, native, read(value) {
    if (typeof value !== 'string' || !options.some(option => option.value === value)) throw new Error(`${label}无效`)
    return value
  } }
}

function toggle(file: string, native: string, key: string, label: string): Setting {
  const setting = select(file, native, key, label, [['yes', '启用'], ['no', '关闭']])
  return { ...setting, read: value => setting.read(value) === 'yes' }
}

function number(file: string, native: string, key: string, label: string, min: number, max: number): Setting {
  return { field: { key, label, kind: 'number', min, max, step: 1, hint: '留空沿用原生配置。' }, file, native, read(value) {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw new Error(`${label}需在 ${min}–${max} 之间`)
    return value
  } }
}

function when(setting: Setting, visibleWhen: FieldCondition): Setting {
  return { ...setting, field: { ...setting.field, visibleWhen } }
}

const daily = 'DailyTask.json'
const echo = 'FarmEchoTask.json'
const combat = 'AutoCombatTask.json'
const nightmare = 'NightmareNestTask.json'
const character = 'Character Config.json'
const monthly = 'Monthly Card Config.json'
const followUp = 'Additional Tasks to Run After Daily Task'
const additionalTasks = [
  { value: 'Check Weekly Garden', label: '每周花园' },
  { value: 'Auto Farm all Nightmare Nest', label: '刷取梦魇巢穴' },
  { value: 'Merge Echo If discarded > 1000', label: '弃置声骸超过 1000 时合并' },
  { value: 'Teleport and Farm 4C Echo', label: '传送并刷取 4C 声骸' },
]

const dailySettings: Setting[] = [
  select(daily, 'Which to Farm', 'farmTarget', '日常体力用途', [['Tacet Suppression', '无音区'], ['Forgery Challenge', '凝素领域'], ['Simulation Challenge', '模拟领域']]),
  when(number(daily, 'Which Tacet Suppression to Farm', 'tacetDomain', '无音区序号', 1, 99), { key: 'farmTarget', equals: 'Tacet Suppression' }),
  when(number(daily, 'Which Forgery Challenge to Farm', 'forgeryDomain', '凝素领域序号', 1, 99), { key: 'farmTarget', equals: 'Forgery Challenge' }),
  when(select(daily, 'Material Selection', 'material', '模拟领域材料', [['Resonator EXP', '共鸣者经验'], ['Weapon EXP', '武器经验'], ['Shell Credit', '贝币']]), { key: 'farmTarget', equals: 'Simulation Challenge' }),
  toggle(daily, 'Farm Nightmare Nest for Daily Echo', 'farmNightmare', '在梦魇巢穴完成日常声骸'),
]

const advanced: Setting[] = [
  select(echo, 'Teleport to Boss', 'echoBossTarget', '4C 声骸传送目标', [['No', '不传送'], ['Weekly Challenge', '周常挑战'], ['Boss Challenge', '首领挑战'], ['Special Nightmare', '特殊梦魇']]),
  // The level only matters when OK-WW teleports to a boss; a blank target inherits the native one, which may teleport.
  when(select(echo, 'Boss Level', 'echoBossLevel', '4C 声骸首领等级', ['50', '60', '70', '80', '90'].map(value => [value, value])),
    { not: { key: 'echoBossTarget', equals: 'No' } }),
  select(echo, 'Echo Pickup Method', 'echoPickup', '声骸拾取方式', [['Yolo', '快速尝试'], ['Run in Circle', '绕圈搜索'], ['Walk', '走过去']]),
  when(number(echo, 'Which Weekly Boss to Teleport', 'weeklyBoss', '周常首领序号', 1, 99), { key: 'echoBossTarget', equals: 'Weekly Challenge' }),
  when(number(echo, 'Which Boss Challenge to Teleport', 'challengeBoss', '首领挑战序号', 1, 99), { key: 'echoBossTarget', equals: 'Boss Challenge' }),
  when(number(echo, 'Which Special Nightmare to Teleport', 'specialNightmare', '特殊梦魇序号', 1, 99), { key: 'echoBossTarget', equals: 'Special Nightmare' }),
  select(echo, 'Boss', 'echoBoss', '指定首领', [
    ['Other', '其他'], ['Hyvatia', '海维夏'], ['Fallacy of No Return', '无归的谬误'],
    ['Sentry Construct', '异构武装'], ['Lorelei', '罗蕾莱'], ['Lioness of Glory', '荣耀狮像'],
    ['Nightmare: Hecate', '梦魇：赫卡忒'], ['Fenrico', '芬莱克'], ['Nameless Explorer', '无名探索者'],
  ]),
  number(echo, 'Repeat Farm Count', 'echoRepeat', '4C 声骸刷取次数', 1, 10000),
  number(echo, 'Combat Wait Time', 'echoWait', '声骸战斗等待时间', 0, 3600),
  toggle(echo, 'Use Liberation', 'echoLiberation', '刷声骸时使用共鸣解放'),
  toggle(echo, 'Switch to Healer before and after Combat', 'echoHealer', '刷声骸前后切换治疗角色'),
  toggle(echo, 'Exit After Task', 'echoExit', '刷声骸任务结束后退出'),
  toggle(combat, 'Auto Target', 'combatAutoTarget', '战斗自动锁定'),
  toggle(combat, 'Use Liberation', 'combatLiberation', '自动释放共鸣解放'),
  toggle(combat, 'Check Levitator', 'combatLevitator', '检查控物设置'),
  toggle(combat, 'Switch to Healer before and after Combat', 'combatHealer', '战斗前后切换治疗角色'),
  toggle(character, 'Iuno C6', 'iunoC6', '尤诺六链'),
  toggle(character, 'Roccia C6', 'rocciaC6', '洛可可六链'),
  toggle(character, 'Chisa DPS', 'chisaDps', '千咲担任主输出'),
  toggle(character, 'Suoming DPS', 'suomingDps', '索命担任主输出'),
  toggle(monthly, 'Check Monthly Card', 'checkMonthlyCard', '检查月卡'),
  number(monthly, 'Monthly Card Time', 'monthlyCardTime', '月卡检查时间（小时）', 0, 23),
]

const nightmareTargets = [
  { value: 'Nightmare Purification', label: '梦魇净化' }, { value: 'Tacet Discord Nest', label: '梦魇巢穴' },
]

const dailySection = '日常任务'
const sectionByFile: Record<string, string> = {
  [daily]: dailySection, [echo]: '刷取声骸', [combat]: '战斗与角色', [character]: '战斗与角色', [monthly]: '月卡',
}

const taskFields: Field[] = ([
  ...dailySettings.map(setting => setting.field),
  { key: 'additionalTasksMode', label: '日常后的附加任务', kind: 'select', options: [
    { value: 'inherit', label: '沿用原生配置' }, { value: 'none', label: '不执行' }, { value: 'choose', label: '选择附加任务' },
  ] },
  { key: 'additionalTasks', label: '附加任务', kind: 'multiselect', ordered: false, options: additionalTasks, visibleWhen: { key: 'additionalTasksMode', equals: 'choose' } },
  { key: 'nightmareTargets', label: '梦魇巢穴刷取目标', kind: 'multiselect', options: nightmareTargets, hint: '留空沿用原生配置。' },
] satisfies Field[]).map((field): Field => ({ ...field, section: dailySection })).concat(advanced.map(setting => ({ ...setting.field, section: sectionByFile[setting.file] })))

export const okwwAccountSections: FormSection[] = [
  { title: '专项配置', description: '启动参数和计划表。下列分组留空时沿用 OK-WW 原生配置。' },
  { title: dailySection, description: '日常体力用途和日常后的附加任务。' },
  { title: '刷取声骸', description: '4C 声骸的传送目标、刷取次数和战斗选项。', collapsed: true },
  { title: '战斗与角色', description: '自动战斗和角色专属设置。', collapsed: true },
  { title: '月卡', description: '月卡弹窗检查。', collapsed: true },
]

export const okwwPlanField: Field = { key: 'okwwPlan', label: 'OK-WW 计划表', kind: 'select',
  options: [{ value: '', label: '不绑定（使用账号设置）' }], source: 'okww.plans',
  hint: '留空使用本账号的下列设置。绑定后按北京时间 04:00 换日取当天设置，计划里填写的项目优先。' }

export const okwwAccountFields: Field[] = [
  { key: 'ifCustomArguments', label: '自定义 OK-WW 启动参数', kind: 'boolean', default: false },
  { key: 'customArguments', label: 'OK-WW 启动参数', kind: 'textarea', maxLength: 8192,
    visibleWhen: { key: 'ifCustomArguments', equals: true },
    hint: '例如 -t DailyTask -e。调度依赖任务完成后退出，请带上 -e（--exit）。含空格的参数用引号包住。' },
  okwwPlanField,
  ...taskFields,
]

// A plan day carries the same native overrides as an account. Launch arguments, the plan link and the
// per-task "exit after task" switch stay with the account, as the original keeps them out of plans.
const planExcluded = new Set(['echoExit'])
export const okwwPlanDayFields: Field[] = taskFields.filter(field => !planExcluded.has(field.key))
const planDayKeys = new Set(okwwPlanDayFields.map(field => field.key))

const blank = (value: unknown) => value === undefined || value === null || value === '' || (Array.isArray(value) && !value.length)

/** Keeps only the plan-day fields that carry a value. Blank means "inherit". */
export function cleanPlanDay(input: Input): Input {
  const result: Input = {}
  for (const [key, value] of Object.entries(input)) {
    if (!planDayKeys.has(key)) continue
    if (key === 'additionalTasksMode' ? value === 'inherit' || blank(value) : blank(value)) continue
    result[key] = value
  }
  if (result.additionalTasksMode !== 'choose') delete result.additionalTasks
  return result
}

/** Plan values win over the account for every field the plan sets. */
export function applyPlanDay(account: Input, day: Input): Input {
  const plan = cleanPlanDay(day)
  const merged: Input = { ...account, ...plan }
  if (plan.additionalTasksMode === undefined) return merged
  if (plan.additionalTasksMode !== 'choose') delete merged.additionalTasks
  return merged
}

const planTargets = [
  { root: 'farmTarget', label: '日常刷取目标', required: [] as string[],
    modes: { 'Tacet Suppression': 'tacetDomain', 'Forgery Challenge': 'forgeryDomain', 'Simulation Challenge': 'material' } as Record<string, string> },
  { root: 'echoBossTarget', label: '4C 首领目标', required: ['echoBoss'],
    modes: { No: '', 'Weekly Challenge': 'weeklyBoss', 'Boss Challenge': 'challengeBoss', 'Special Nightmare': 'specialNightmare' } as Record<string, string> },
]

/** Rejects a day that sets only part of a target, so it never mixes with the account's own target. */
export function validatePlanDay(input: Input) {
  const day = cleanPlanDay(input)
  okwwOverrides(day)
  for (const { root, label, required, modes } of planTargets) {
    const related = [root, ...required, ...Object.values(modes).filter(Boolean)]
    if (root === 'echoBossTarget') related.push('echoBossLevel')
    if (!related.some(key => day[key] !== undefined)) continue
    const mode = day[root]
    const active = typeof mode === 'string' && Object.hasOwn(modes, mode)
      ? [...required, ...(modes[mode] ? [modes[mode]] : []), ...(root === 'echoBossTarget' && mode !== 'No' ? ['echoBossLevel'] : [])] : undefined
    if (!active || active.some(key => day[key] === undefined)) throw new Error(`计划表的${label}配置不完整，请一起设置或全部留空以继承账号`)
  }
  return day
}

export function okwwRunArguments(account: Input, dailyTask = 'DailyTask'): string[] {
  if (account.ifCustomArguments !== true) return ['-t', dailyTask, '-e']
  const raw = account.customArguments ?? ''
  if (typeof raw !== 'string' || raw.length > 8192 || raw.includes('\0')) throw new Error('OK-WW 启动参数格式无效')
  const args: string[] = []
  let current: string | undefined
  for (const [, double, single, plain, whitespace, unclosed] of raw.matchAll(/"([^"]*)"|'([^']*)'|([^\s"']+)|(\s+)|(["'])/gu)) {
    if (unclosed) throw new Error('OK-WW 启动参数中的引号未闭合')
    if (whitespace) {
      if (current !== undefined) args.push(current)
      current = undefined
    } else current = (current ?? '') + (double ?? single ?? plain)
  }
  if (current !== undefined) args.push(current)
  return args
}

const longOptions = { task: 't', exit: 'e', headless: 'h', help: 'help', resize: 'r' } as const

export function okwwScheduledTask(args: readonly string[]): { name: string; exits: boolean } | undefined {
  let name = ''
  let exits = false
  // Read the options from ok-script's argparse entry point. Leave unfamiliar
  // options to the installed version and never rewrite the submitted argv.
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    if (arg === '--') break
    if (!arg.startsWith('-') || arg === '-' || /^-\d+(?:\.\d+)?$/u.test(arg)) continue
    const separator = arg.indexOf('=')
    const option = separator < 0 ? arg : arg.slice(0, separator)
    const attached = separator < 0 ? undefined : arg.slice(separator + 1)
    let flags = option.slice(1)
    if (option.startsWith('--')) {
      const matches = Object.entries(longOptions).filter(([key]) => key.startsWith(option.slice(2)))
      if (matches.length !== 1) return
      const [, short] = matches[0]
      if (short === 'help') {
        if (attached !== undefined) return
        throw new Error('OK-WW 调度参数不能仅显示帮助，请指定要运行的任务')
      }
      flags = short
    }
    for (let offset = 0; offset < flags.length; offset++) {
      const flag = flags[offset]
      if (flag === 'e' || flag === 'h') {
        if (attached !== undefined && offset === flags.length - 1) return
        exits ||= flag === 'e'
        continue
      }
      if (flag !== 't' && flag !== 'r') return
      const rest = flags.slice(offset + 1)
      let value = rest ? rest + (attached === undefined ? '' : '=' + attached) : attached
      if (value === undefined) {
        value = args[++index]
        if (value === undefined || (value.startsWith('-') && value !== '-' && !/^-\d+(?:\.\d+)?$/u.test(value))) return
      }
      if (flag === 't') name = value.trim()
      break
    }
  }
  if (!name || /^0+$/u.test(name)) throw new Error('请使用 -t（--task）指定 OK-WW 调度任务')
  return { name, exits }
}

export function okwwOverrides(account: Input) {
  const files = new Map<string, Record<string, OptionValue>>()
  function add(file: string, native: string, value: OptionValue) {
    files.set(file, { ...files.get(file), [native]: value })
  }
  for (const { field, file, native, read } of [...dailySettings, ...advanced]) {
    const value = account[field.key]
    if (value !== undefined && value !== '') add(file, native, read(value))
  }
  const mode = account.additionalTasksMode
  if (mode === 'none') add(daily, followUp, [])
  else if (mode === 'choose') {
    const selected = account.additionalTasks
    if (!Array.isArray(selected) || !selected.length || new Set(selected).size !== selected.length ||
      selected.some(value => !additionalTasks.some(option => option.value === value))) throw new Error('请选择有效且不重复的附加任务')
    if (selected.includes('Teleport and Farm 4C Echo') && account.echoBossTarget === 'No') {
      throw new Error('附加任务「传送并刷取 4C 声骸」需要启用 4C 声骸传送')
    }
    add(daily, followUp, selected)
  } else if (mode !== undefined && mode !== '' && mode !== 'inherit') throw new Error('日常后的附加任务模式无效')
  const targets = account.nightmareTargets
  if (targets !== undefined) {
    if (!Array.isArray(targets) || new Set(targets).size !== targets.length ||
      targets.some(value => !nightmareTargets.some(option => option.value === value))) throw new Error('梦魇巢穴刷取目标无效')
    if (targets.length) add(nightmare, 'Which to Farm', targets)
  }
  return files
}

export function validateOkwwAdditionalTasks(dailyConfig: Input, echoConfig: Input, nightmareConfig: Input) {
  const selected = dailyConfig[followUp]
  if (!Array.isArray(selected)) return
  if (selected.includes('Teleport and Farm 4C Echo') && (!echoConfig['Teleport to Boss'] || echoConfig['Teleport to Boss'] === 'No')) {
    throw new Error('附加任务「传送并刷取 4C 声骸」需要启用 4C 声骸传送')
  }
  const targets = nightmareConfig['Which to Farm']
  if (selected.includes('Auto Farm all Nightmare Nest') && targets !== undefined && (!Array.isArray(targets) || !targets.length)) {
    throw new Error('附加任务「刷取梦魇巢穴」至少需要一个刷取目标')
  }
}

const legacyDailyNames: Record<string, string> = {
  farmTarget: 'WhichToFarm',
  tacetDomain: 'WhichTacetSuppressionToFarm',
  forgeryDomain: 'WhichForgeryChallengeToFarm',
  material: 'MaterialSelection',
  farmNightmare: 'FarmNightmareNestForDailyEcho',
}

function record(value: unknown): Input {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Input : {}
}

export function migrateOkwwOptions(data: Input): Input {
  if (record(data.Info).IfQuickConfig === false) return {}
  const task = record(data.Task)
  const panels: Record<string, unknown> = { ...record(task.NativeConfigs), [daily]: task.DailyConfig, [echo]: task.FarmEchoConfig }
  const result: Input = {}
  for (const { field, file, native, read } of [...dailySettings, ...advanced]) {
    const legacyName = legacyDailyNames[field.key]
    const source = (legacyName ? task[legacyName] : undefined) ?? record(panels[file])[native]
    const value = typeof source === 'boolean' ? (source ? 'yes' : 'no') : source
    if (value === undefined) continue
    try {
      read(value)
      result[field.key] = value
    } catch { /* Unknown values remain in the legacy installation. */ }
  }
  const extra = task.AdditionalTasks ?? record(panels[daily])[followUp]
  if (Array.isArray(extra) && new Set(extra).size === extra.length && extra.every(value => additionalTasks.some(option => option.value === value))) {
    result.additionalTasksMode = extra.length ? 'choose' : 'none'
    if (extra.length) result.additionalTasks = extra
  }
  const targets = record(panels[nightmare])['Which to Farm']
  if (Array.isArray(targets) && targets.length && new Set(targets).size === targets.length &&
    targets.every(value => nightmareTargets.some(option => option.value === value))) result.nightmareTargets = targets
  return result
}
