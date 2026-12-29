import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { ContractException, KeyPath, ManagedFiles } from '@auto-mas/plugin-sdk/server/adapters'
import type { Input } from '@auto-mas/plugin-sdk/server/ui'
import { okwwRunArguments } from './okww-settings.ts'

// Packaged OK-WW layout (AutoProxy.py), relative to the folder that holds ok-ww.exe.
export const packaged = {
  exe: 'ok-ww.exe',
  appJson: 'data/apps/ok-ww/app.json',
  working: 'data/apps/ok-ww/working',
  configs: 'data/apps/ok-ww/working/configs',
  logs: 'data/apps/ok-ww/working/logs',
  worker: 'data/apps/ok-ww/python/pythonw.exe',
} as const

export const clientName = 'Client-Win64-Shipping.exe'

function windowsShell(script: string, env: Record<string, string>, signal?: AbortSignal) {
  return new Promise<string>((resolve, reject) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
    { env: { ...process.env, ...env }, windowsHide: true, signal, timeout: 15_000 }, (error, stdout) => error ? reject(error) : resolve(stdout)))
}

const matchProgram = [
  '$ErrorActionPreference = "Stop"',
  '$name = [System.IO.Path]::GetFileNameWithoutExtension($env:MAS_OKWW_PROGRAM)',
  '$found = Get-Process -Name $name -ErrorAction SilentlyContinue | Where-Object { !$_.Path -or $_.Path -eq $env:MAS_OKWW_PROGRAM }',
].join('\n')

/** Whether a program with this exact path runs. A process whose path is hidden from us counts as running. */
export async function programRunning(path: string, signal?: AbortSignal) {
  if (process.platform !== 'win32') return false
  const output = await windowsShell(`${matchProgram}\n$found | Select-Object -ExpandProperty Id`, { MAS_OKWW_PROGRAM: path }, signal)
  return Boolean(output.trim())
}

export async function stopProgram(path: string) {
  if (process.platform !== 'win32') return
  await windowsShell(`${matchProgram}\n$found | Where-Object { $_.Path } | Stop-Process -Force -ErrorAction SilentlyContinue`, { MAS_OKWW_PROGRAM: path }).catch(() => undefined)
}

/** Waits until the program exits. Returns false when it still runs after the timeout. */
export async function waitProgramExit(path: string, seconds: number, signal?: AbortSignal) {
  const deadline = Date.now() + seconds * 1000
  while (await programRunning(path, signal).catch(() => false)) {
    if (Date.now() >= deadline) return false
    await sleep(1000, undefined, { signal })
  }
  return true
}

// Version check for the daily task argument (tools/arguments.py): ok-script switched from "-t 1" to "-t DailyTask" in 3.6.7b2.

const pre: Record<string, number> = { a: 0, b: 1, rc: 2 }

function parseVersion(raw: unknown) {
  const match = typeof raw === 'string' ? /^v?(\d+(?:\.\d+)*)(?:[-_.]?(a|alpha|b|beta|c|rc|pre|preview)[-_.]?(\d*))?(?:[-_.]?post\d*)?(?:[-_.]?dev\d*)?$/iu.exec(raw.trim()) : null
  if (!match) return undefined
  const kind = match[2]?.toLowerCase()
  const phase = kind === undefined ? 3 : kind.startsWith('a') ? pre.a : kind.startsWith('b') ? pre.b : pre.rc
  return { release: match[1].split('.').map(Number), phase, serial: Number(match[3] || 0) }
}

function compareVersion(a: NonNullable<ReturnType<typeof parseVersion>>, b: NonNullable<ReturnType<typeof parseVersion>>) {
  for (let index = 0; index < Math.max(a.release.length, b.release.length); index++) {
    const diff = (a.release[index] ?? 0) - (b.release[index] ?? 0)
    if (diff) return diff
  }
  return a.phase - b.phase || a.serial - b.serial
}

async function readJson(path: string, label: string): Promise<Input> {
  const raw = await readFile(path, 'utf8').catch(error => {
    if (error.code === 'ENOENT') throw new Error(`未找到${label}，请先在 OK-WW 启动器中完成安装或更新`)
    throw error
  })
  let data: unknown
  try { data = JSON.parse(raw.replace(/^﻿/u, '')) } catch { data = undefined }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(`${label}格式错误，请先在 OK-WW 启动器中完成安装或更新`)
  return data as Input
}

export async function dailyTaskArgument(root: string) {
  const app = await readJson(join(root, packaged.appJson), 'OK-WW 启动器配置')
  const version = parseVersion(app.current_version)
  if (!version) throw new Error('无法识别 OK-WW 当前版本，请先在脚本启动器中完成安装或更新')
  return compareVersion(version, parseVersion('3.6.7b2')!) >= 0 ? 'DailyTask' : '1'
}

/**
 * The launcher only starts OK-WW without its window when auto start is on (_configure_okww_launcher). This stays after
 * the run and is declared as the `isolation.persistent` exception `launcherException`.
 */
export async function configureLauncher(files: ManagedFiles, root: string) {
  const path = join(root, packaged.appJson)
  const app = await readJson(path, 'OK-WW 启动器配置')
  const leaves: [KeyPath, unknown][] = []
  if (app.auto_start !== true) leaves.push([['auto_start'], true])
  if (!('update_method' in app)) leaves.push([['update_method'], 'AUTO_UPDATE'])
  if (leaves.length) await files.persist(path, leaves)
}

export const launcherException: ContractException = {
  kind: 'isolation.persistent',
  summary: '打包版运行时会把 OK-WW 启动器配置 app.json 的「自动启动」(auto_start) 设为开启，未设置更新方式 (update_method) 时设为自动更新；运行结束后保留，单独打开 OK-WW 启动器时也会自动启动。',
  reason: 'OK 框架的启动器只有在开启自动启动时才会不弹窗口直接拉起 OK-WW，MASuzuran 无法通过参数或临时配置实现无窗口启动。',
  scope: ['app.json#auto_start', 'app.json#update_method'],
}

export async function packagedArguments(root: string, account: Input) {
  return account.ifCustomArguments === true ? okwwRunArguments(account) : okwwRunArguments(account, await dailyTaskArgument(root))
}
