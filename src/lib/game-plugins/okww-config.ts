import { createHash } from 'node:crypto'
import { cp, lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PluginFiles } from '@auto-mas/plugin-sdk/server/files'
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

/** Shallow-merges every patch into the JSON files of a directory. The packaged edition always enforces exiting with the game, as the original does. */
export async function applyPatches(directory: string, patches: Patches, signal?: AbortSignal, enforceExit = true) {
  await mkdir(directory, { recursive: true })
  const all: Patches = new Map(patches)
  if (enforceExit) all.set('Basic Options.json', { ...all.get('Basic Options.json'), 'Exit App when Game Exits': true })
  for (const [filename, patch] of all) {
    signal?.throwIfAborted()
    const config = await readConfig(directory, filename)
    await writeFile(join(directory, filename), JSON.stringify({ ...config, ...patch }, null, 2))
  }
}

/**
 * The packaged OK-WW reads its configs from a fixed folder, so the run patches that folder and puts the original back
 * afterwards (NativeSnapshot in installation.py). A snapshot left by a crash is restored before anything else.
 */
export class PackagedConfigs {
  private readonly root: string
  private readonly folder: string

  private constructor(root: string, folder: string) {
    this.root = root
    this.folder = folder
  }

  static async open(files: PluginFiles, root: string) {
    const key = createHash('sha256').update(root.toLowerCase()).digest('hex').slice(0, 16)
    return new PackagedConfigs(root, await files.data('packaged', key))
  }

  get live() { return join(this.root, packaged.configs) }
  private get snapshot() { return join(this.folder, 'configs') }
  private get marker() { return join(this.folder, 'snapshot.json') }

  /** Puts back a configuration left over from an interrupted run. */
  async recover() {
    const raw = await readFile(this.marker, 'utf8').catch(error => {
      if (error.code === 'ENOENT') return undefined
      throw error
    })
    if (raw === undefined) {
      // The copy is committed by the marker. Without it the live folder was never touched.
      await rm(this.snapshot, { recursive: true, force: true })
      return false
    }
    if (await programRunning(join(this.root, packaged.worker)) || await programRunning(join(this.root, packaged.exe))) {
      throw new Error('上次运行的 OK-WW 配置尚未还原，请先关闭 OK-WW 再重试')
    }
    const saved = JSON.parse(raw) as { exists?: boolean }
    await this.putBack(saved.exists !== false)
    return true
  }

  private async putBack(exists: boolean) {
    await rm(this.live, { recursive: true, force: true })
    if (exists) await copyConfig(this.snapshot, this.live)
    await rm(this.marker, { force: true })
    await rm(this.snapshot, { recursive: true, force: true })
  }

  async begin(patches: Patches, signal?: AbortSignal) {
    await this.recover()
    await rm(this.snapshot, { recursive: true, force: true })
    const exists = await copyConfig(this.live, this.snapshot)
    await writeFile(this.marker, JSON.stringify({ exists, at: new Date().toISOString() }))
    try {
      await applyPatches(this.live, patches, signal)
    } catch (error) {
      await this.putBack(exists)
      throw error
    }
    return async () => this.putBack(exists)
  }
}
