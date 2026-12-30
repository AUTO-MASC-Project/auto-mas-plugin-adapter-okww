import { readFile, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { releaseUpdater, type InstallationProvider, type InstallationSnapshot } from '@auto-mas/plugin-sdk/server/environment'
import type { Input } from '@auto-mas/plugin-sdk/server/ui'
import { existingPath, requiredText } from '@auto-mas/plugin-sdk/server/native-program'
import { packaged, programRunning } from './okww-game.ts'

/**
 * OK-WW 脚本程序类型。打包版（含 ok-ww.exe）从 Mirror酱或 GitHub 更新，源码版（含 main.py）由用户自己用 git 更新。
 */
export const okwwKind = 'okww'
const repository = 'ok-oldking/ok-wuthering-waves'
// Windows x64 对应图形安装器，国内版完整 ZIP 不带平台。
const mirrorResource = { rid: 'okww', platform: {} }
const asset = (region: 'China' | 'Global') => (name: string) => new RegExp(`^ok-ww-win32-${region}-full-v.+\\.zip$`, 'iu').test(name)

type Folder = Pick<InstallationSnapshot, 'path'>
export type Edition = 'source' | 'packaged'
/** The program a script runs: its folder, the edition found there and, for the source edition, the Python to use. */
export type OkwwProgram = { edition: Edition; installRoot: string; python?: string }

const isFile = (path: string) => stat(path).then(info => info.isFile(), () => false)

async function editionAt(root: string): Promise<Edition | undefined> {
  if (await isFile(join(root, packaged.exe)) && await isFile(join(root, packaged.appJson))) return 'packaged'
  if (await isFile(join(root, 'main.py'))) return 'source'
}

/** The selected script program, without the Python of the source edition. */
export async function okwwFolder(installation: Folder | undefined): Promise<OkwwProgram> {
  if (!installation?.path) throw new Error('请选择 OK-WW（在「脚本程序」页登记）')
  const installRoot = await existingPath(installation.path, 'OK-WW 目录', true)
  const edition = await editionAt(installRoot)
  if (!edition) throw new Error('OK-WW 目录中没有 ok-ww.exe 与启动器配置，也没有 main.py')
  return { edition, installRoot }
}

/** The selected script program, ready to start. */
export async function okwwProgram(config: Input, installation: Folder | undefined): Promise<OkwwProgram> {
  const program = await okwwFolder(installation)
  if (program.edition === 'packaged') return program
  const label = 'OK-WW 虚拟环境的 python.exe'
  const python = await existingPath(requiredText(config, 'python', label), label)
  if (basename(python).toLowerCase() !== 'python.exe') throw new Error('请选择 python.exe 文件')
  return { ...program, python }
}

async function launcherConfig(root: string): Promise<Input> {
  const value: unknown = await readFile(join(root, packaged.appJson), 'utf8').then(text => JSON.parse(text.replace(/^\uFEFF/u, '')), () => undefined)
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Input : {}
}

/** The launcher profile decides which build is installed: China or Global. The source edition has none. */
async function region(root: string) {
  if (await editionAt(root) !== 'packaged') return undefined
  return /global/iu.test(String((await launcherConfig(root)).current_profile ?? '')) ? 'Global' : 'China'
}

export const okwwProvider: InstallationProvider = {
  label: 'OK-WW', pathKind: 'directory', pathHint: '打包版选择含 ok-ww.exe 的目录，源码版选择含 main.py 的目录。',
  async inspect(path) {
    const edition = await editionAt(path)
    if (!edition) throw new Error('目录中没有 ok-ww.exe 与 data/apps/ok-ww/app.json，也没有 main.py')
    if (edition === 'source') {
      // Other Python projects have a main.py too.
      const source = await readFile(join(path, 'config.py'), 'utf8').catch(() => '')
      if (!/ok-ww|wuthering/iu.test(source)) throw new Error('目录中的 main.py 不是 OK-WW 的源码')
      return { name: 'OK-WW（源码版）' }
    }
    const version = (await launcherConfig(path)).current_version
    return { name: 'OK-WW', version: typeof version === 'string' && version.trim() ? version.trim() : undefined }
  },
  catalog: [
    { id: 'okww', label: 'OK-WW 国内版', description: '鸣潮自动化', mirrorchyan: mirrorResource, github: { repository, asset: asset('China') } },
    { id: 'okww-global', label: 'OK-WW 国际版', description: '鸣潮自动化，依赖从国外源下载', github: { repository, asset: asset('Global') } },
  ],
  updater: releaseUpdater({
    // Mirror酱 only carries the China build.
    mirrorchyan: async installation => await region(installation.path) === 'China' ? mirrorResource : undefined,
    async github(installation) {
      const found = await region(installation.path)
      return found && { repository, asset: asset(found) }
    },
    preserve: ['configs', 'logs', 'screenshots'].map(name => `${packaged.working}/${name}`),
    requires: [packaged.exe, packaged.appJson],
    async install(installation, artifact, context) {
      for (const program of [packaged.worker, packaged.exe]) {
        if (await programRunning(join(installation.path, program), context.signal)) throw new Error('请先关闭正在运行的 OK-WW')
      }
      await context.installArchive(artifact.file, artifact.type)
    },
  }),
}
