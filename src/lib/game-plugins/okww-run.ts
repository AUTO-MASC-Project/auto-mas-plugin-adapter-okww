import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { Adapter, Script } from '@auto-mas/plugin-sdk/server/execution'
import type { PluginFiles } from '@auto-mas/plugin-sdk/server/files'
import type { Input } from '@auto-mas/plugin-sdk/server/ui'
import { existingPath, requiredText, runObservedProcess } from '../../shared/game-plugins/native.ts'
import { applyPatches, copyConfig, PackagedConfigs, readConfig, type Patches } from './okww-config.ts'
import { packaged, packagedArguments, configureLauncher, programRunning, startGame, stopProgram, waitProgramExit, type GameControl } from './okww-game.ts'
import { RunVerdict } from './okww-log.ts'
import { planDayFor } from './okww-plans.ts'
import { slotLabel } from './okww-plans.ts'
import { applyPlanDay, okwwOverrides, okwwRunArguments, okwwScheduledTask, validateOkwwAdditionalTasks } from './okww-settings.ts'

export type Edition = 'source' | 'packaged'
export const editionOf = (config: Input): Edition => config.edition === 'packaged' ? 'packaged' : 'source'

// Resource paths in OK-WW are relative to its source directory.
const privateConfig = [
  'import runpy, sys',
  'from config import config',
  'folder = sys.argv.pop(1)',
  'if folder: config["config_folder"] = folder',
  'screenshots = sys.argv.pop(1)',
  'for key in ("screenshots_folder", "click_screenshots_folder"):',
  '    if config.get(key): config[key] = screenshots',
  'config["disable_file_log"] = True',
  'entry = sys.argv.pop(1)',
  'sys.argv[0] = entry',
  'runpy.run_path(entry, run_name="__main__")',
].join('\n')

export type Launch = {
  edition: Edition
  command: string
  cwd: string
  args: string[]
  env?: Record<string, string>
  logDirectory: string
  /** The folder OK-WW reads its JSON configuration from when it is not redirected. */
  configs: string
}

export async function packagedRoot(config: Input) {
  const root = await existingPath(requiredText(config, 'installRoot', 'OK-WW 目录'), 'OK-WW 目录', true)
  await existingPath(join(root, packaged.exe), 'OK-WW 启动器 ok-ww.exe')
  await existingPath(join(root, packaged.appJson), 'OK-WW 启动器配置 app.json')
  return root
}

/** Builds the process to start. `runtime` redirects configuration and screenshots of the source edition. */
export async function okwwLaunch(config: Input, account: Input = {}, runtime?: { work: string; screenshots: string; configs?: string }): Promise<Launch> {
  if (editionOf(config) === 'packaged') {
    const cwd = await packagedRoot(config)
    const args = await packagedArguments(cwd, account)
    return { edition: 'packaged', command: join(cwd, packaged.exe), cwd, args, logDirectory: join(cwd, packaged.logs), configs: join(cwd, packaged.configs) }
  }
  const cwd = requiredText(config, 'installRoot', 'OK-WW 源码目录')
  const command = requiredText(config, 'command', 'OK-WW 环境的 Python 可执行文件')
  const main = await existingPath(join(cwd, 'main.py'), 'OK-WW 的 main.py')
  const taskArguments = okwwRunArguments(account)
  const configs = runtime?.configs ?? join(cwd, 'configs')
  if (account.ifCustomArguments === true) await validateScheduledTask(configs, taskArguments)
  const args = [...(runtime ? ['-c', privateConfig, runtime.configs ?? '', runtime.screenshots, main] : [main]), ...taskArguments]
  return { edition: 'source', command, cwd, args, logDirectory: join(cwd, 'logs'), configs,
    env: runtime && { TMPDIR: runtime.work, TMP: runtime.work, TEMP: runtime.work, PYTHONDONTWRITEBYTECODE: '1' } }
}

export async function validateScheduledTask(directory: string, args: string[]) {
  const task = okwwScheduledTask(args)
  if (!task || task.exits || task.name !== 'DailyTask') return
  const config = await readConfig(directory, 'DailyTask.json')
  if (config['Exit After Task'] === false) throw new Error('OK-WW 日常关闭了完成后退出。请在启动参数中填写 -e（--exit），或在原生任务设置中启用完成后退出')
}

async function checkAdditionalTasks(directory: string) {
  const [daily, echo, nightmare] = await Promise.all(['DailyTask.json', 'FarmEchoTask.json', 'NightmareNestTask.json'].map(file => readConfig(directory, file)))
  validateOkwwAdditionalTasks(daily, echo, nightmare)
}

const stamp = (error: unknown) => error instanceof Error ? error.message : String(error)

/** Account settings of the day: the bound plan wins over the account where it sets a value. */
export function effectiveAccount(account: Input, now = new Date()) {
  const planned = planDayFor(account, now)
  return { account: planned ? applyPlanDay(account, planned.day) : account, planned }
}

function workerLinger(root: string) {
  const started = Date.now()
  let seen = false
  const worker = join(root, packaged.worker)
  const launcher = join(root, packaged.exe)
  // The launcher hands over to a worker and may exit before the worker shows up (self update).
  return async (signal: AbortSignal) => {
    if (await programRunning(worker, signal).catch(() => false)) { seen = true; return true }
    if (await programRunning(launcher, signal).catch(() => false)) return true
    return !seen && Date.now() - started < 180_000
  }
}

export function okwwRun(files: PluginFiles): Adapter {
  return async (script: Script, options) => {
    options.signal.throwIfAborted()
    const config = script.adapterConfig as Input ?? {}
    const { account, planned } = effectiveAccount(script.accountConfig as Input ?? {})
    if (planned) options.log(`使用计划表「${planned.plan.name}」${slotLabel(planned.slot)}的任务设置`)
    const overrides: Patches = okwwOverrides(account)
    const work = await files.work()
    let restore: (() => Promise<void>) | undefined
    let game: GameControl | undefined
    let root: string | undefined
    let ok = false
    try {
      let launch: Launch
      if (editionOf(config) === 'packaged') {
        root = await packagedRoot(config)
        for (const program of [packaged.worker, packaged.exe]) {
          if (await programRunning(join(root, program), options.signal)) throw new Error('检测到 OK-WW 已在运行，请先关闭后再试')
        }
        await configureLauncher(root)
        const configs = await PackagedConfigs.open(files, root)
        launch = await okwwLaunch(config, account)
        restore = await configs.begin(overrides, options.signal)
        if (overrides.size) await checkAdditionalTasks(configs.live)
        if (account.ifCustomArguments === true) await validateScheduledTask(configs.live, launch.args)
      } else {
        const cwd = requiredText(config, 'installRoot', 'OK-WW 源码目录')
        const screenshots = await files.data('screenshots')
        const scratch = join(work, 'configs')
        if (overrides.size) {
          await mkdir(scratch)
          await copyConfig(join(cwd, 'configs'), scratch)
          await applyPatches(scratch, overrides, options.signal, false)
          await checkAdditionalTasks(scratch)
        }
        launch = await okwwLaunch(config, account, { work, screenshots, configs: overrides.size ? scratch : undefined })
      }

      if (process.platform === 'win32') game = await startGame(config, options.log, options.signal)

      const verdict = new RunVerdict(account.ifCustomArguments === true)
      const observation = {
        consume(line: string) { verdict.line(line) },
        get complete() { return verdict.verdict?.kind === 'success' },
        get failed() { return verdict.verdict?.kind === 'failure' },
        finish(processError?: unknown) {
          const result = verdict.verdict
          if (result?.kind === 'failure') throw new Error(result.message)
          if (result?.kind === 'success') return
          if (processError) throw processError
          throw new Error('OK-WW 在完成任务前退出，上游日志未报告完成，请查看本次运行日志')
        },
      }
      await runObservedProcess({ ...script, command: launch.command, args: launch.args, cwd: launch.cwd, env: { ...script.env, ...launch.env } }, options,
        { directory: launch.logDirectory, filenames: /^ok-script\.log$/u }, observation,
        { closeOnCompletion: 30_000, linger: root ? workerLinger(root) : undefined })
      ok = true
    } finally {
      try {
        if (root) {
          if (!ok || options.signal.aborted) await stopWorkers(root)
          else if (!await waitProgramExit(join(root, packaged.worker), 30)) await stopWorkers(root)
        }
        if (game && process.platform === 'win32') {
          // The next account must not reuse a window that is still closing.
          if (ok && !options.signal.aborted) {
            if (!await waitProgramExit(game.path, 90)) await stopProgram(game.path)
          } else if (game.started) await stopProgram(game.path)
        }
      } catch (error) {
        options.log(`清理 OK-WW 进程失败：${stamp(error)}`)
      }
      if (restore) await restore().catch(error => options.log(`还原 OK-WW 配置失败：${stamp(error)}`))
      await rm(work, { recursive: true, force: true })
    }
  }
}

async function stopWorkers(root: string) {
  await stopProgram(join(root, packaged.worker))
  await stopProgram(join(root, packaged.exe))
}
