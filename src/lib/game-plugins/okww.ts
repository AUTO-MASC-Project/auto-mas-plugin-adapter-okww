import { cp, lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AdapterSpec } from '@auto-mas/plugin-sdk/server/adapters'
import type { Input } from '@auto-mas/plugin-sdk/server/ui'
import { directoryField, executableField, existingPath, nativeAdapter, prepareExecutable, requiredText, windowsOnly } from '../../shared/game-plugins/native.ts'
import { nativeConfigurationComponents, type NativeConfigurationSource } from '../../shared/game-plugins/native-config.ts'
import { okwwAccountFields, okwwOverrides, validateOkwwAdditionalTasks } from './okww-settings.ts'

// Load the normal source entry with the same cwd and task arguments, substituting only its config folder.
const privateConfig = [
  'import runpy, sys',
  'from config import config',
  'config["config_folder"] = sys.argv.pop(1)',
  'entry = sys.argv.pop(1)',
  'sys.argv[0] = entry',
  'runpy.run_path(entry, run_name="__main__")',
].join('\n')

async function okwwLaunch(config: Input, scratch?: string) {
  const cwd = requiredText(config, 'installRoot', 'OK-WW 源码目录')
  const command = requiredText(config, 'command', 'OK-WW 环境的 Python 可执行文件')
  const main = await existingPath(join(cwd, 'main.py'), 'OK-WW 的 main.py')
  const args = [...(scratch ? ['-c', privateConfig, scratch, main] : [main]), '-t', 'DailyTask', '-e']
  return { command, cwd, args, logs: {
    directory: join(cwd, 'logs'), filenames: /^ok-script\.log$/u,
    success: /Successfully Executed Task, Exiting Game and App!|Daily Task Completed/u,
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

const runUnmodified = nativeAdapter(config => okwwLaunch(config))

export const okww: AdapterSpec = {
  id: 'okww', title: '鸣潮 · OK-WW 源码日常 CLI', group: '游戏专项', supports: windowsOnly,
  description: '用源码版和已安装依赖的 Python 运行 DailyTask。账号可覆盖日常与战斗选项。',
  scriptFields: [directoryField('installRoot', 'OK-WW 源码目录'), executableField('OK-WW 虚拟环境的 python.exe')],
  accountFields: okwwAccountFields,
  validateAccount(_script, account) { okwwOverrides(account) },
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
    if (!overrides.size) return runUnmodified(script, options)
    const cwd = requiredText(script.adapterConfig as Input ?? {}, 'installRoot', 'OK-WW 源码目录')
    const scratch = await mkdtemp(join(tmpdir(), 'masc-okww-config-'))
    try {
      await copyConfig(join(cwd, 'configs'), scratch)
      for (const [filename, patch] of overrides) {
        options.signal.throwIfAborted()
        const config = await readConfig(scratch, filename)
        await writeFile(join(scratch, filename), JSON.stringify({ ...config, ...patch }))
      }
      const files = ['DailyTask.json', 'FarmEchoTask.json', 'NightmareNestTask.json'] as const
      if (files.some(file => overrides.has(file))) {
        const [daily, echo, nightmare] = await Promise.all(files.map(file => readConfig(scratch, file)))
        validateOkwwAdditionalTasks(daily, echo, nightmare)
      }
      await nativeAdapter(config => okwwLaunch(config, scratch))(script, options)
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  },
}
