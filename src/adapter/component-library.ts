/**
 * ============================================================
 * @AI-ADAPTER 组件库层 —— 与文档解耦的「模板源」
 * ============================================================
 * 模型（经典 CAD 库/实例两层）：
 * - 组件库 = 内置预制组件 + 用户自建组件（localStorage 持久化，跨文档共享）
 * - 文档 = RMTopo.components 里自己的副本（文件自包含，实例只引用文档内定义）
 * - 修改组件库【不会】自动改动当前文档；需在 编辑 → 将组件库更改应用到文档 手动同步
 * - 从组件库放置实例时，把库定义复制进文档
 */

import type { ComponentDef } from '../types/rmtopo'
import { BUILTIN_COMPONENTS } from './builtin-components'

const USER_LIB_KEY = 'rm-topo-user-components-v1'

function readUserLib(): Record<string, ComponentDef> {
  try {
    const raw = localStorage.getItem(USER_LIB_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, ComponentDef>) : {}
  } catch {
    return {}
  }
}

function writeUserLib(lib: Record<string, ComponentDef>): void {
  try {
    localStorage.setItem(USER_LIB_KEY, JSON.stringify(lib))
  } catch {
    /* 忽略配额错误 */
  }
}

/** 用户自建组件（不含内置预制） */
export function getUserComponents(): ComponentDef[] {
  return Object.values(readUserLib())
}

/** 完整组件库：内置预制（可被用户改型覆盖）+ 用户自建 */
export function getFullLibrary(): ComponentDef[] {
  const user = readUserLib()
  const out = Object.values(BUILTIN_COMPONENTS).map((b) => user[b.compId] ?? b)
  for (const [id, d] of Object.entries(user)) {
    if (!(id in BUILTIN_COMPONENTS)) out.push(d)
  }
  return out
}

/** 按 compId 取库定义（用户改型优先于内置预制） */
export function getLibraryComponent(compId: string): ComponentDef | undefined {
  return readUserLib()[compId] ?? BUILTIN_COMPONENTS[compId]
}

/**
 * 保存 / 更新库定义。
 * 用户自建组件直接入库；内置预制组件允许「用户改型」——同 compId 覆盖保存在
 * 用户库中，库内生效、当前文档不受影响（需手动「应用到文档」）。
 */
export function saveUserComponent(def: ComponentDef): void {
  const lib = readUserLib()
  lib[def.compId] = def
  writeUserLib(lib)
}

/** 删除用户自建组件 */
export function deleteUserComponent(compId: string): void {
  const lib = readUserLib()
  delete lib[compId]
  writeUserLib(lib)
}

/** 库中是否存在该组件 */
export function isLibraryComponent(compId: string): boolean {
  return compId in BUILTIN_COMPONENTS || compId in readUserLib()
}
