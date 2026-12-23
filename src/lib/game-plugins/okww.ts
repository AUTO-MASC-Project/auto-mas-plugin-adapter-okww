import { basename, join } from 'node:path'
import type { PluginFiles } from '@auto-mas/plugin-sdk/server/files'
import type { AdapterSpec } from '@auto-mas/plugin-sdk/server/adapters'
import { gameDay, serverClock, type GameClock } from '@auto-mas/plugin-sdk/server/game-clock'
import { anchorFromOrdinal, type PlanBody, type PlanSlot } from '@auto-mas/plugin-sdk/server/plans'
import type { Input } from '@auto-mas/plugin-sdk/server/ui'
import { directoryField, existingPath, prepareExecutable, requiredText, windowsOnly } from '../../shared/game-plugins/native.ts'
import { nativeConfigurationComponents, type NativeConfigurationSource } from '@auto-mas/plugin-sdk/server/native-config'
import { packagedIdle } from './okww-config.ts'
import { clientName, launcherException, packaged } from './okww-game.ts'
import { observeLog, parseTaskLog } from './okww-log.ts'
import { editionOf, okwwLaunch, okwwRun, packagedRoot, validateScheduledTask } from './okww-run.ts'
import { echoBossException, migrateOkwwOptions, okwwAccountFields, okwwAccountSections, okwwOverrides, okwwPlannableKeys, okwwRunArguments } from './okww-settings.ts'

export async function okwwNativeConfiguration(input: Input): Promise<NativeConfigurationSource> {
  if (editionOf(input) === 'packaged') {
    const root = await packagedRoot(input)
    return { root, directory: join(root, packaged.configs), command: join(root, packaged.exe), additionalPrograms: [join(root, packaged.worker)] }
  }
  const { command } = await prepareExecutable(input, 'OK-WW 虚拟环境的 python.exe', ['python.exe'])
  const root = await existingPath(requiredText(input, 'installRoot', 'OK-WW 源码目录'), 'OK-WW 源码目录', true)
  const launch = await okwwLaunch({ command, installRoot: root })
  return { root, directory: join(root, 'configs'), command, args: [launch.args[0]] }
}

const record = (value: unknown): Input => value && typeof value === 'object' && !Array.isArray(value) ? value as Input : {}
const text = (value: unknown) => typeof value === 'string' && value.trim() && !value.includes('[redacted]') ? value.trim() : undefined
const absolute = (value: string | undefined) => value && /^(?:[a-z]:[\\/]|\\\\|\/)/iu.test(value) ? value : undefined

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

/** Converts an original OkwwPlanConfig (ALL / Weekly / Rotate) into a MASC plan; rotation keeps today's day number. */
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

function scriptFromLegacy(data: Input): Input {
  const result: Input = { edition: 'packaged' }
  const root = absolute(text(record(data.Info).RootPath))
  if (root) result.installRoot = root
  return result
}

/** The client needs a quality level; `-krqlv=hd` is added unless the profile sets one. */
function clientArguments(args: string[]) {
  return args.some(arg => arg.toLowerCase().startsWith('-krqlv=')) ? args : [...args, '-krqlv=hd']
}

export function createOkww(files: PluginFiles): AdapterSpec {
  return {
    id: 'okww', title: '鸣潮 · OK-WW 日常 CLI', group: '游戏专项', supports: windowsOnly,
    // The source edition reads a copied configuration from MASC's work folder; only the packaged edition writes its own folder.
    isolation: { mode: 'managed', idle: packagedIdle },
    exceptions: [launcherException, echoBossException],
    targets: {
      supports: [{ kind: 'pc' }, { kind: 'other', note: '由 OK-WW 自行启动游戏' }],
      desktopSession: true,
      // OK-WW looks for the client window as soon as it starts; the original waited for the client before starting it.
      window: () => true,
      // OK-WW exits the game itself after its daily run; the next account must not reuse a window that is still closing.
      exitGraceSeconds: 90,
      beforeLaunch: async plan => ({ args: clientArguments(plan.game?.args ?? []) }),
    },
    description: '运行 OK-WW 源码版（Python 环境）或打包版（ok-ww.exe）。账号可指定启动任务并覆盖日常与战斗选项，这些选项可在 MASC 计划表中按天覆盖（北京时间 04:00 换日）；可由 MAS 按游戏配置启动鸣潮客户端，游戏配置的「就绪后等待」建议设为 60 秒。',
    scriptFields: [
      { key: 'edition', label: 'OK-WW 安装形态', kind: 'select', default: 'source', options: [
        { value: 'source', label: '源码版（main.py + 虚拟环境 python.exe）' }, { value: 'packaged', label: '打包版（目录内含 ok-ww.exe）' },
      ], hint: '源码版还需选择 python.exe；打包版只需选择含 ok-ww.exe 的目录，账号覆写运行后会还原。' },
      directoryField('installRoot', 'OK-WW 目录（源码目录，或含 ok-ww.exe 的目录）'),
      { key: 'command', label: 'OK-WW 虚拟环境的 python.exe（仅源码版）', kind: 'hostpath' },
    ],
    scriptSections: [{ title: '专项配置', description: 'OK-WW 的安装形态和路径。' }],
    accountFields: okwwAccountFields,
    accountSections: okwwAccountSections,
    runDefaults: { attempts: 3, idleMinutes: 60 },
    parseTaskLog,
    observeLog: () => observeLog(),
    fromLegacy: (legacy, scope) => scope === 'account' ? accountFromLegacy(record(legacy.config)) : scriptFromLegacy(record(legacy.config)),
    gameClock: clock,
    plans: {
      fromLegacy: (legacy, scope) => scope === 'plan' && legacy.type === 'OkwwPlanConfig' ? planFromLegacy(record(legacy.config)) : undefined,
    },
    async validateAccount(script, account) {
      okwwOverrides(account)
      const args = okwwRunArguments(account)
      if (account.ifCustomArguments === true) {
        const config = script.adapterConfig as Input ?? {}
        const root = requiredText(config, 'installRoot', 'OK-WW 目录')
        await validateScheduledTask(editionOf(config) === 'packaged' ? join(root, packaged.configs) : join(root, 'configs'), args)
      }
    },
    validateRun(script) {
      if (script.target?.kind === 'pc' && basename(script.target.game?.command ?? '').toLowerCase() !== clientName.toLowerCase()) {
        throw new Error(`鸣潮游戏配置须直接启动 ${clientName}`)
      }
    },
    detailComponents: script => nativeConfigurationComponents('okww', script),
    prepare: async input => {
      if (editionOf(input) === 'packaged') {
        const installRoot = await packagedRoot(input)
        return { edition: 'packaged', installRoot }
      }
      const { command } = await prepareExecutable(input, 'OK-WW 虚拟环境的 python.exe', ['python.exe'])
      const installRoot = await existingPath(requiredText(input, 'installRoot', 'OK-WW 源码目录'), 'OK-WW 源码目录', true)
      await okwwLaunch({ command, installRoot })
      return { edition: 'source', command, installRoot }
    },
    run: okwwRun(files),
  }
}
