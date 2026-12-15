import { cp, lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { IdleCheck, ManagedFiles } from '@auto-mas/plugin-sdk/server/adapters'
import type { Input } from '@auto-mas/plugin-sdk/server/ui'
import { packaged, programRunning } from './okww-game.ts'

export type Patches = Map<string, Record<string, unknown>>

async function info(path: string) {
  return lstat(path).catch(error => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
}

/** Copies a configuration directory, refusing links and special files. Missing sources are skipped. */
export async function copyConfig(original: string, target: string) {
  const found = await info(original)
  if (!found) return false
  if (!found.isDirectory() || found.isSymbolicLink()) throw new Error('OK-WW 配置目录必须是普通目录')
  await cp(original, target, { recursive: true, filter: async entry => {
    const item = await lstat(entry)
    if (item.isSymbolicLink() || (!item.isFile() && !item.isDirectory())) throw new Error('OK-WW 配置目录含链接或特殊文件')
    return true
  } })
  return true
}

export async function readConfig(directory: string, filename: string): Promise<Input> {
  const contents = await readFile(join(directory, filename), 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '{}'
    throw error
  })
  let config: unknown
  try { config = JSON.parse(contents.replace(/^﻿/u, '')) } catch { config = undefined }
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('OK-WW 配置格式无效：' + filename)
  return config as Input
}

/** Shallow-merges every patch into the JSON files of a copied configuration directory. */
export async function applyPatches(directory: string, patches: Patches, signal?: AbortSignal) {
  await mkdir(directory, { recursive: true })
  for (const [filename, patch] of patches) {
    signal?.throwIfAborted()
    const config = await readConfig(directory, filename)
    await writeFile(join(directory, filename), JSON.stringify({ ...config, ...patch }, null, 2))
  }
}

/**
 * The packaged OK-WW reads its configs from a fixed folder, so the run patches that folder through the host's managed
 * session, one leaf per merged top-level key; the host puts the original values back when the run ends.
 */
export async function patchPackagedConfigs(files: ManagedFiles, root: string, patches: Patches, signal?: AbortSignal) {
  const directory = join(root, packaged.configs)
  // The packaged edition always enforces exiting with the game, as the original does.
  const all: Patches = new Map(patches)
  all.set('Basic Options.json', { ...all.get('Basic Options.json'), 'Exit App when Game Exits': true })
  for (const [filename, patch] of all) {
    signal?.throwIfAborted()
    await readConfig(directory, filename) // rejects a file that is not a JSON object before it is touched
    await files.patch(join(directory, filename), Object.entries(patch).map(([key, value]) => [[key], value]), { create: true })
  }
  return directory
}

/** Whether nothing from the packaged OK-WW owning these configs runs, so their original values can be put back. */
export const packagedIdle: IdleCheck = async managed => {
  for (const root of new Set(managed.map(file => join(dirname(file), ...packaged.configs.split('/').map(() => '..'))))) {
    if (await programRunning(join(root, packaged.worker)) || await programRunning(join(root, packaged.exe))) return `OK-WW 正在运行（${root}），关闭后再还原配置`
  }
  return true
}
