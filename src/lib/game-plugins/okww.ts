import { basename, join } from 'node:path'
import type { PluginFiles } from '@auto-mas/plugin-sdk/server/files'
import type { AdapterSpec } from '@auto-mas/plugin-sdk/server/adapters'
import { gameDay, serverClock, type GameClock } from '@auto-mas/plugin-sdk/server/game-clock'
import { anchorFromOrdinal, type PlanBody, type PlanSlot } from '@auto-mas/plugin-sdk/server/plans'
import type { InstallationSnapshot } from '@auto-mas/plugin-sdk/server/environment'
import type { Input } from '@auto-mas/plugin-sdk/server/ui'
import { windowsOnly } from '@auto-mas/plugin-sdk/server/native-program'
import { nativeConfigurationComponents, type NativeConfigurationSource } from '@auto-mas/plugin-sdk/server/native-config'
import { packagedIdle } from './okww-config.ts'
import { clientName, launcherException, packaged } from './okww-game.ts'
import { observeLog, parseTaskLog } from './okww-log.ts'
import { okwwFolder, okwwKind, okwwProgram } from './okww-program.ts'
import { okwwLaunch, okwwRun, validateScheduledTask } from './okww-run.ts'
import { echoBossException, migrateOkwwOptions, okwwAccountFields, okwwAccountSections, okwwOverrides, okwwPlannableKeys, okwwRunArguments } from './okww-settings.ts'

export async function okwwNativeConfiguration(config: Input, _input: Input, installation?: InstallationSnapshot): Promise<NativeConfigurationSource> {
  const program = await okwwProgram(config, installation)
  const root = program.installRoot
  if (program.edition === 'packaged') {
    return { root, directory: join(root, packaged.configs), command: join(root, packaged.exe), additionalPrograms: [join(root, packaged.worker)] }
  }
  const launch = await okwwLaunch(program)
  return { root, directory: join(root, 'configs'), command: launch.command, args: [launch.args[0]] }
}

const record = (value: unknown): Input => value && typeof value === 'object' && !Array.isArray(value) ? value as Input : {}
const text = (value: unknown) => typeof value === 'string' && value.trim() && !value.includes('[redacted]') ? value.trim() : undefined

function accountFromLegacy(data: Input): Input {
  const task = record(data.Task)
  const result = migrateOkwwOptions(data)
  if (task.IfCustomArguments === true) {
    const args = text(task.CustomArguments)
    if (args) { result.ifCustomArguments = true; result.customArguments = args }
  }
  return result
}

const clock: GameClock = serverClock('国服', 8, 4)

const legacyWeekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** One day of an OkwwPlanConfig as plan values. Values that no longer fit are dropped, so the day inherits them. */
function legacySlot(config: Input, name: string): PlanSlot | undefined {
  const key = record(record(config[name]).Key)
  const configs = record(key.Configs)
  const values = migrateOkwwOptions({ Task: { ...key, NativeConfigs: configs, DailyConfig: configs['DailyTask.json'], FarmEchoConfig: configs['FarmEchoTask.json'] } })
  const account: Input = Object.fromEntries(Object.entries(values).filter(([field]) => okwwPlannableKeys.has(field)))
  if (account.additionalTasksMode !== 'choose') delete account.additionalTasks
  return Object.keys(account).length ? { account } : undefined
}

/** Converts an original OkwwPlanConfig (ALL / Weekly / Rotate) into a MASuzuran plan; rotation keeps today's day number. */
function planFromLegacy(config: Input): PlanBody {
  const info = record(config.Info)
  const mode = (['ALL', 'Weekly', 'Rotate'] as const).find(value => value === info.Mode) ?? 'Weekly'
  const name = typeof info.Name === 'string' && info.Name.trim() ? info.Name.trim().slice(0, 60) : undefined
  const days: Record<string, PlanSlot> = {}
  const add = (key: string, slot: string) => {
    const values = legacySlot(config, slot)
    if (values) days[key] = values
  }
  const rotateDays = Number.isInteger(info.RotateDays) && (info.RotateDays as number) >= 1 && (info.RotateDays as number) <= 31 ? info.RotateDays as number : 7
  // A one-day rotation is the same every day.
  if (mode === 'ALL' || (mode === 'Rotate' && rotateDays === 1)) {
    return { name, cycle: { kind: 'fixed' }, base: legacySlot(config, mode === 'ALL' ? 'ALL' : 'Day1') ?? {}, days: {}, dates: {} }
  }
  if (mode === 'Weekly') {
    legacyWeekdays.forEach((slot, weekday) => add(String(weekday), slot))
    return { name, cycle: { kind: 'weekly' }, base: {}, days, dates: {} }
  }
  for (let index = 1; index <= rotateDays; index++) add(String(index), `Day${index}`)
  return { name, cycle: { kind: 'rotate', length: rotateDays, anchor: anchorFromOrdinal(rotateDays, gameDay(clock)) }, base: {}, days, dates: {} }
}

/** The client needs a quality level; `-krqlv=hd` is added unless the profile sets one. */
function clientArguments(args: string[]) {
  return args.some(arg => arg.toLowerCase().startsWith('-krqlv=')) ? args : [...args, '-krqlv=hd']
}

export function createOkww(files: PluginFiles): AdapterSpec {
  return {
    id: 'okww', title: '鸣潮 · OK-WW 日常 CLI', group: '游戏专项', supports: windowsOnly,
    // The source edition reads a copied configuration from MASuzuran's work folder; only the packaged edition writes its own folder.
    isolation: { mode: 'managed', idle: packagedIdle },
    exceptions: [launcherException, echoBossException],
    targets: {
      supports: [{ kind: 'pc' }, { kind: 'other', note: '由 OK-WW 自行启动游戏' }],
      games: ['wuthering-waves'],
      desktopSession: true,
      // OK-WW looks for the client window as soon as it starts; the original waited for the client before starting it.
      window: () => true,
      // OK-WW exits the game itself after its daily run; the next account must not reuse a window that is still closing.
      exitGraceSeconds: 90,
      beforeLaunch: async plan => ({ args: clientArguments(plan.game?.args ?? []) }),
    },
    installation: { kinds: [okwwKind], required: true },
    description: '运行 OK-WW 打包版（ok-ww.exe）或源码版（Python 环境），程序在「脚本程序」页登记。账号可指定启动任务并覆盖日常与战斗选项，这些选项可在 MASuzuran 计划表中按天覆盖（北京时间 04:00 换日）；可由 MASuzuran 按游戏配置启动鸣潮客户端，游戏配置的「就绪后等待」建议设为 60 秒。',
    scriptFields: [
      { key: 'python', label: '虚拟环境的 python.exe（仅源码版）', kind: 'hostpath', hint: '打包版留空。' },
    ],
    scriptSections: [{ title: '专项配置', description: '打包版没有需要填写的项目。' }],
    accountFields: okwwAccountFields,
    accountSections: okwwAccountSections,
    runDefaults: { attempts: 3, idleMinutes: 60 },
    parseTaskLog,
    observeLog: () => observeLog(),
    fromLegacy: (legacy, scope) => scope === 'account' ? accountFromLegacy(record(legacy.config)) : {},
    gameClock: clock,
    plans: {
      fromLegacy: (legacy, scope) => scope === 'plan' && legacy.type === 'OkwwPlanConfig' ? planFromLegacy(record(legacy.config)) : undefined,
    },
    async validateAccount(script, account) {
      okwwOverrides(account)
      const args = okwwRunArguments(account)
      if (account.ifCustomArguments === true) {
        const { edition, installRoot: root } = await okwwFolder(script.installation)
        await validateScheduledTask(edition === 'packaged' ? join(root, packaged.configs) : join(root, 'configs'), args)
      }
    },
    validateRun(script) {
      if (script.target?.kind === 'pc' && basename(script.target.game?.command ?? '').toLowerCase() !== clientName.toLowerCase()) {
        throw new Error(`鸣潮游戏配置须直接启动 ${clientName}`)
      }
    },
    detailComponents: script => nativeConfigurationComponents('okww', script),
    async prepare(input, _previous, context) {
      const { python } = await okwwProgram(input, context?.installation)
      return python ? { python } : {}
    },
    run: okwwRun(files),
  }
}
