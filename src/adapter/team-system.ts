/**
 * ============================================================
 * @AI-ADAPTER 战队管理系统适配层 —— 所有外部对接的唯一入口
 * ============================================================
 * - 本版为占位实现，离线优先：编辑器不依赖后端即可完整工作
 * - 后续接入战队管理系统时，只在此文件实现 @AI-API 函数，业务代码零改动
 * - 在线开关：TEAM_SYSTEM_CONFIG.enabled
 *   - false：离线模式（本版默认），使用本地内置组件库
 *   - true：在线模式，优先拉取后端物料、同步拓扑
 */

import type { ComponentDef, RMTopo } from '../types/rmtopo'
import { BUILTIN_COMPONENTS } from './builtin-components'
import { getFullLibrary } from './component-library'

export interface TeamSystemConfig {
  /** 在线开关：false 离线模式（本版默认） */
  enabled: boolean
  /** 管理系统 API 根地址，例如 https://manager.example.com */
  baseUrl: string
  /** 请求超时（毫秒） */
  requestTimeoutMs: number
  /** 鉴权 Token 获取函数（占位） */
  getToken?: () => string | null
}

export const TEAM_SYSTEM_CONFIG: TeamSystemConfig = {
  enabled: false,
  baseUrl: '',
  requestTimeoutMs: 8000,
}

/** 组件库（离线：内置预制 + 用户自建组件库；在线：TODO 与远程物料库合并） */
export async function getComponentLibrary(): Promise<ComponentDef[]> {
  const local = getFullLibrary()
  if (!TEAM_SYSTEM_CONFIG.enabled) return local
  // TODO(@AI-API): 拉取远程组件库并与本地合并（去重 compId，远程优先）
  return local
}

export function getBuiltinComponent(compId: string): ComponentDef | undefined {
  return BUILTIN_COMPONENTS[compId]
}

export function isBuiltinComponent(compId: string): boolean {
  return compId in BUILTIN_COMPONENTS
}

/**
 * @AI-HOOK 保存前钩子（导出 .rmtopo / 同步前调用）
 * 离线模式直接放行；在线模式可用于向管理系统做校验 / 锁定。
 */
export async function beforeSaveHook(doc: RMTopo): Promise<{ ok: boolean; message?: string }> {
  if (!TEAM_SYSTEM_CONFIG.enabled) return { ok: true }
  // TODO(@AI-HOOK): 保存前向管理系统校验 systemRef、检查项目锁定状态
  void doc
  return { ok: true }
}

/** @AI-HOOK 加载前钩子（新建 / 导入前调用） */
export async function beforeLoadHook(): Promise<void> {
  if (!TEAM_SYSTEM_CONFIG.enabled) return
  // TODO(@AI-HOOK): 加载前拉取项目列表、检查未同步变更
}

/**
 * @AI-API 按料号获取组件定义
 * 预留接口：GET /api/material/component?partNo=xxx
 * 占位实现：离线模式返回 null。
 */
export async function fetchComponentByPartNo(partNo: string): Promise<ComponentDef | null> {
  if (!TEAM_SYSTEM_CONFIG.enabled) return null
  // TODO(@AI-API): 实现 GET {baseUrl}/api/material/component?partNo=xxx
  void partNo
  return null
}

/**
 * @AI-API 上传完整拓扑并绑定管理系统项目
 * 预留接口：POST /api/topo
 * 占位实现：离线模式提示未绑定。
 */
export async function pushTopo(doc: RMTopo): Promise<{ ok: boolean; message: string }> {
  if (!TEAM_SYSTEM_CONFIG.enabled) {
    return {
      ok: false,
      message: doc.meta.systemRef
        ? '离线模式：已记录 systemRef，但未连接战队管理系统（占位实现）'
        : '离线模式：尚未绑定战队管理系统项目（meta.systemRef 为空）',
    }
  }
  // TODO(@AI-API): 实现 POST {baseUrl}/api/topo，body 为完整 RMTopo JSON
  return { ok: false, message: '适配层占位：在线同步尚未实现' }
}

/**
 * @AI-API 批量推送线束清单入库
 * 预留接口：POST /api/harness/batch
 * 占位实现。
 */
export async function pushHarnessBatch(rows: string[][]): Promise<{ ok: boolean; message: string }> {
  if (!TEAM_SYSTEM_CONFIG.enabled) {
    return { ok: false, message: `离线模式：线束清单 ${rows.length} 条未推送到管理系统（占位实现）` }
  }
  // TODO(@AI-API): 实现 POST {baseUrl}/api/harness/batch
  return { ok: false, message: '适配层占位：在线同步尚未实现' }
}
