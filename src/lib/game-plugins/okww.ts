import type { PluginFiles } from '@auto-mas/plugin-sdk/server/files'
import { cp, lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AdapterSpec } from '@auto-mas/plugin-sdk/server/adapters'
import type { Input } from '@auto-mas/plugin-sdk/server/ui'
import { directoryField, executableField, existingPath, nativeAdapter, prepareExecutable, requiredText, windowsOnly } from '../../shared/game-plugins/native.ts'
import { nativeConfigurationComponents, type NativeConfigurationSource } from '../../shared/game-plugins/native-config.ts'
import { okwwAccountFields, okwwOverrides, okwwRunArguments, okwwScheduledTask, validateOkwwAdditionalTasks } from './okww-settings.ts'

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

async function okwwLaunch(config: Input, account: Input = {}, runtime?: { work: string; screenshots: string; configs?: string }) {
  const cwd = requiredText(config, 'installRoot', 'OK-WW 源码目录')
  const command = requiredText(config, 'command', 'OK-WW 环境的 Python 可执行文件')
  const main = await existingPath(join(cwd, 'main.py'), 'OK-WW 的 main.py')
  const taskArguments = okwwRunArguments(account)
  if (account.ifCustomArguments === true) await validateScheduledTask(runtime?.configs ?? join(cwd, 'configs'), taskArguments)
  const args = [...(runtime ? ['-c', privateConfig, runtime.configs ?? '', runtime.screenshots, main] : [main]), ...taskArguments]
  return { command, cwd, args, env: runtime && { TMPDIR: runtime.work, TMP: runtime.work, TEMP: runtime.work, PYTHONDONTWRITEBYTECODE: '1' }, logs: {
    directory: join(cwd, 'logs'), filenames: /^ok-script\.log$/u,
    success: account.ifCustomArguments === true ? /Successfully Executed Task, Exiting Game and App!/u
      : /Successfully Executed Task, Exiting Game and App!|Daily Task Completed/u,
    failure: /Start task failed:|(?:\b\w+:)?info_set 错误(?=\s|$)/u,
  } }
}

export async function okwwNativeConfiguration(input: Input): Promise<NativeConfigurationSource> {
  const { command } = await prepareExecutable(input, 'OK-WW 虚拟环境的 python.exe', ['python.exe'])
  const root = await existingPath(requiredText(input, 'installRoot', 'OK-WW 源码目录'), 'OK-WW 源码目录', true)
  const launch = await okwwLaunch({ command, installRoot: root })
  return { root, directory: join(root, 'configs'), command, args: [launch.args[0]] }
}

async function copyConfig(original: string, scratch: string) {
  const info = await lstat(original).catch(error => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
  if (!info) return
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('OK-WW 配置目录必须是普通目录')
  await cp(original, scratch, { recursive: true, filter: async entry => {
    const info = await lstat(entry)
    if (info.isSymbolicLink() || (!info.isFile() && !info.isDirectory())) throw new Error('OK-WW 配置目录含链接或特殊文件')
    return true
  } })
}

async function readConfig(directory: string, filename: string): Promise<Input> {
  const contents = await readFile(join(directory, filename), 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '{}'
    throw error
  })
  const config: unknown = JSON.parse(contents.replace(/^\uFEFF/u, ''))
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('OK-WW 配置格式无效：' + filename)
  return config as Input
}

async function validateScheduledTask(directory: string, args: string[]) {
  const task = okwwScheduledTask(args)
  if (!task || task.exits || task.name !== 'DailyTask') return
  const config = await readConfig(directory, 'DailyTask.json')
  if (config['Exit After Task'] === false) throw new Error('OK-WW 日常关闭了完成后退出。请在启动参数中填写 -e（--exit），或在原生任务设置中启用完成后退出')
}

export function createOkww(files: PluginFiles): AdapterSpec {
  return {
    id: 'okww', title: '鸣潮 · OK-WW 源码日常 CLI', group: '游戏专项', supports: windowsOnly,
    description: '用源码版和已安装依赖的 Python 运行 OK-WW。账号可指定启动任务并覆盖日常与战斗选项。',
    scriptFields: [directoryField('installRoot', 'OK-WW 源码目录'), executableField('OK-WW 虚拟环境的 python.exe')],
    accountFields: okwwAccountFields,
    async validateAccount(script, account) {
      okwwOverrides(account)
      const args = okwwRunArguments(account)
      if (account.ifCustomArguments === true) {
        const root = requiredText(script.adapterConfig as Input ?? {}, 'installRoot', 'OK-WW 源码目录')
        await validateScheduledTask(join(root, 'configs'), args)
      }
    },
    detailComponents: script => nativeConfigurationComponents('okww', script),
    prepare: async input => {
      const { command } = await prepareExecutable(input, 'OK-WW 虚拟环境的 python.exe', ['python.exe'])
      const installRoot = await existingPath(requiredText(input, 'installRoot', 'OK-WW 源码目录'), 'OK-WW 源码目录', true)
      const config = { command, installRoot }
      await okwwLaunch(config)
      return config
    },
    async run(script, options) {
      const overrides = okwwOverrides(script.accountConfig as Input ?? {})
      const cwd = requiredText(script.adapterConfig as Input ?? {}, 'installRoot', 'OK-WW 源码目录')
      const screenshots = await files.data('screenshots')
      const work = await files.work()
      const scratch = join(work, 'configs')
      try {
        if (overrides.size) {
          await mkdir(scratch)
          await copyConfig(join(cwd, 'configs'), scratch)
        }
        for (const [filename, patch] of overrides) {
          options.signal.throwIfAborted()
          const config = await readConfig(scratch, filename)
          await writeFile(join(scratch, filename), JSON.stringify({ ...config, ...patch }))
        }
        const taskFiles = ['DailyTask.json', 'FarmEchoTask.json', 'NightmareNestTask.json'] as const
        if (taskFiles.some(file => overrides.has(file))) {
          const [daily, echo, nightmare] = await Promise.all(taskFiles.map(file => readConfig(scratch, file)))
          validateOkwwAdditionalTasks(daily, echo, nightmare)
        }
        await nativeAdapter((config, account) => okwwLaunch(config, account, { work, screenshots, configs: overrides.size ? scratch : undefined }))(script, options)
      } finally {
        await rm(work, { recursive: true, force: true })
      }
    },
  }
}
