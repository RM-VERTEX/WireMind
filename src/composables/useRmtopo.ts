/**
 * ============================================================
 * useRmtopo — RMTopo 业务状态中枢（权威数据源）
 * ============================================================
 * @AI-CONTRACT 约束：
 * - 业务真值只存在 RMTopo 对象里；X6 Graph 仅视图
 * - 所有修改走本文件暴露的 action（内部统一 tx：历史快照 → 变更 → 通知）
 * - 撤销 / 重做基于 RMTopo 深拷贝快照栈
 * - 导入导出、schema 校验、软校验全部在这里
 */
import { ref, shallowRef } from 'vue'
import {
  CATEGORIES,
  FLOW_DIRECTIONS,
  FORMAT_VERSION,
  SOLDER_KEY_PREFIX,
  SIGNAL_COLORS,
  SIGNAL_TYPES,
  WIRE_NO_RE,
  type Bundle,
  type ComponentCategory,
  type ComponentDef,
  type FlowDirection,
  type ImageRegion,
  type ModuleInstance,
  type Note,
  type PortDef,
  type PortDirection,
  type PortSide,
  type RMTopo,
  type SignalType,
  type TopoFrame,
  type Wire,
  type WireEndpoint,
  type WireView,
} from '../types/rmtopo'
import { BUILTIN_COMPONENTS } from '../adapter/builtin-components'
import { getBuiltinComponent } from '../adapter/team-system'
import { getLibraryComponent } from '../adapter/component-library'

// ---------------------------------------------------------------- 通用工具

function clone<T>(v: T): T {
  return typeof structuredClone === 'function' ? structuredClone(v) : (JSON.parse(JSON.stringify(v)) as T)
}

function nowIso(): string {
  return new Date().toISOString()
}

let idSeq = 0
export function genId(prefix: string): string {
  idSeq += 1
  return `${prefix}_${Date.now().toString(36)}${idSeq.toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

export function createEmptyDoc(name = '未命名文件'): RMTopo {
  const now = nowIso()
  return {
    meta: {
      name,
      formatVersion: FORMAT_VERSION,
      created: now,
      updated: now,
      author: '',
      remark: '',
      systemRef: undefined,
    },
    components: {},
    instances: {},
    wires: {},
    bundles: {},
    notes: {},
    frames: {},
  }
}

// ---------------------------------------------------------------- 单例状态

const docRef = shallowRef<RMTopo>(createEmptyDoc())
/** UI 侧响应式计数器：面板 computed 依赖它，在 commit / load 后刷新 */
const docTick = ref(0)
let savedJson = JSON.stringify(docRef.value)
const dirty = ref(false)
const canUndo = ref(false)
const canRedo = ref(false)
const lastSavedAt = ref<string | null>(null)
/** 启动时是否从本地恢复过未保存内容 */
export const draftRestored = ref(false)

// ------------------------------------------------------------- 多文件（无边记式）

const FILES_KEY = 'rm-topo-files-v1'
const CURRENT_KEY = 'rm-topo-current-v1'

/** 当前文件 id */
export const currentFileId = ref('')
/** 文件列表（id + 名称，随保存刷新） */
export const fileList = ref<Array<{ id: string; name: string }>>([])

function readFileStore(): Record<string, RMTopo> {
  try {
    const raw = localStorage.getItem(FILES_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, RMTopo>) : {}
  } catch {
    return {}
  }
}

function writeFileStore(store: Record<string, RMTopo>): void {
  try {
    localStorage.setItem(FILES_KEY, JSON.stringify(store))
  } catch {
    /* 忽略配额错误 */
  }
}

function refreshFileList(): void {
  const store = readFileStore()
  fileList.value = Object.entries(store).map(([id, d]) => ({ id, name: d.meta?.name || '未命名文件' }))
}

/** 把当前文档写入文件存储 */
function persistCurrent(): void {
  if (!currentFileId.value) return
  const store = readFileStore()
  store[currentFileId.value] = docRef.value
  writeFileStore(store)
  refreshFileList()
}

/** 立即落盘（切换文件前调用，避免防抖丢失） */
export function flushAutosave(): void {
  if (autosaveTimer) clearTimeout(autosaveTimer)
  autosaveTimer = undefined
  persistCurrent()
}

/** 启动时恢复上次打开的文件；返回是否恢复成功 */
function restoreFromStore(): boolean {
  try {
    const store = readFileStore()
    const cur = localStorage.getItem(CURRENT_KEY)
    if (cur && store[cur]) {
      const v = validateRmtopo(store[cur])
      if (v.ok && v.value) {
        docRef.value = v.value
        currentFileId.value = cur
        savedJson = JSON.stringify(v.value)
        dirty.value = true
        draftRestored.value = true
        refreshFileList()
        return true
      }
    }
    refreshFileList()
    return false
  } catch {
    return false
  }
}
restoreFromStore()

/** 新建文件并切换（fileId 由本函数生成） */
export function createFile(name = '未命名文件', doc?: RMTopo): string {
  const id = genId('file')
  const next = doc ?? createEmptyDoc(name)
  if (doc && name) next.meta.name = name
  currentFileId.value = id
  docRef.value = next
  undoStack.length = 0
  redoStack.length = 0
  canUndo.value = false
  canRedo.value = false
  savedJson = JSON.stringify(next)
  dirty.value = false
  lastSavedAt.value = nowIso()
  persistCurrent()
  try {
    localStorage.setItem(CURRENT_KEY, id)
  } catch {
    /* ignore */
  }
  docTick.value++
  notify('load')
  return id
}

/** 切换文件（自动落盘当前文档） */
export function switchFile(id: string): boolean {
  if (id === currentFileId.value) return true
  const store = readFileStore()
  const target = store[id]
  if (!target) return false
  flushAutosave()
  currentFileId.value = id
  try {
    localStorage.setItem(CURRENT_KEY, id)
  } catch {
    /* ignore */
  }
  docRef.value = target
  undoStack.length = 0
  redoStack.length = 0
  canUndo.value = false
  canRedo.value = false
  savedJson = JSON.stringify(target)
  dirty.value = false
  lastSavedAt.value = nowIso()
  docTick.value++
  notify('load')
  return true
}

/** 关闭文件（文件从存储移除；若关闭的是当前文件则自动切换/新建） */
export function closeFile(id: string): boolean {
  const store = readFileStore()
  if (!(id in store)) return false
  delete store[id]
  writeFileStore(store)
  refreshFileList()
  if (id === currentFileId.value) {
    const first = Object.keys(store)[0]
    if (first) switchFile(first)
    else createFile('未命名文件')
  }
  return true
}

/** UI 响应式状态：面板 computed 依赖 docTick，按钮依赖 canUndo/canRedo */
export { docTick, dirty, canUndo, canRedo, lastSavedAt }

export function isDirty(): boolean {
  return dirty.value
}

const undoStack: RMTopo[] = []
const redoStack: RMTopo[] = []

type DocReason = 'commit' | 'reset' | 'load'
const commitListeners = new Set<(reason: DocReason) => void>()
let autosaveTimer: ReturnType<typeof setTimeout> | undefined

export function getDoc(): RMTopo {
  return docRef.value
}

export function onDocChange(fn: (reason: DocReason) => void): () => void {
  commitListeners.add(fn)
  return () => commitListeners.delete(fn)
}

// ---------------------------------------------------------------- 提交 / 历史

function pushHistory(): void {
  undoStack.push(clone(docRef.value))
  if (undoStack.length > 100) undoStack.shift()
  redoStack.length = 0
  canUndo.value = true
  canRedo.value = false
}

function touchMeta(): void {
  docRef.value.meta.updated = nowIso()
}

function recomputeDirty(): void {
  dirty.value = JSON.stringify(docRef.value) !== savedJson
}

function autosave(): void {
  if (autosaveTimer) clearTimeout(autosaveTimer)
  autosaveTimer = setTimeout(() => {
    persistCurrent()
  }, 800)
}

function notify(reason: DocReason): void {
  for (const fn of commitListeners) fn(reason)
}

/** 事务：历史快照（变更前）→ 变更 → 元信息/脏标记 → 通知视图同步 */
function tx(mutate: () => void): void {
  pushHistory()
  mutate()
  touchMeta()
  recomputeDirty()
  docTick.value++
  autosave()
  notify('commit')
}

function afterHistoryJump(): void {
  touchMeta()
  recomputeDirty()
  canUndo.value = undoStack.length > 0
  canRedo.value = redoStack.length > 0
  docTick.value++
  autosave()
  notify('reset')
}

export function undo(): void {
  const snap = undoStack.pop()
  if (!snap) return
  redoStack.push(clone(docRef.value))
  docRef.value = snap
  afterHistoryJump()
}

export function redo(): void {
  const snap = redoStack.pop()
  if (!snap) return
  undoStack.push(clone(docRef.value))
  docRef.value = snap
  afterHistoryJump()
}

// ---------------------------------------------------------------- 实例

export interface AddInstanceOptions {
  label?: string
  groupTag?: string
}

export function addInstance(compId: string, x: number, y: number, opts?: AddInstanceOptions): string | null {
  const doc = getDoc()
  const def = doc.components[compId] ?? getBuiltinComponent(compId)
  if (!def) return null
  let newId = ''
  tx(() => {
    // 内联复制组件定义，保证 .rmtopo 文件自包含
    if (!doc.components[compId]) doc.components[compId] = clone(def)
    const seq = Object.values(doc.instances).filter((i) => i.compId === compId).length + 1
    newId = genId('inst')
    doc.instances[newId] = {
      id: newId,
      compId,
      x: Math.round(x),
      y: Math.round(y),
      label: opts?.label ?? `${def.name}-${seq}`,
      note: '',
      groupTag: opts?.groupTag ?? '',
    }
  })
  return newId
}

export function updateInstance(
  id: string,
  patch: Partial<Pick<ModuleInstance, 'label' | 'note' | 'groupTag' | 'x' | 'y' | 'compId'>>,
): void {
  tx(() => {
    const inst = getDoc().instances[id]
    if (!inst) return
    Object.assign(inst, patch)
  })
}

/** 批量移动（一次拖拽 / 一次撤销单元） */
export interface MoveItem {
  kind: 'instance' | 'note'
  id: string
  x: number
  y: number
}

export function batchMove(items: MoveItem[]): void {
  if (!items.length) return
  tx(() => {
    const doc = getDoc()
    for (const m of items) {
      if (m.kind === 'instance') {
        const inst = doc.instances[m.id]
        if (inst) {
          inst.x = Math.round(m.x)
          inst.y = Math.round(m.y)
        }
      } else {
        const note = doc.notes[m.id]
        if (note) {
          note.x = Math.round(m.x)
          note.y = Math.round(m.y)
        }
      }
    }
  })
}

export function removeInstances(ids: string[]): void {
  const doc = getDoc()
  const set = new Set(ids)
  const deadWires = Object.values(doc.wires)
    .filter((w) => set.has(w.from.instanceId) || set.has(w.to.instanceId))
    .map((w) => w.id)
  tx(() => {
    for (const id of ids) delete doc.instances[id]
    removeWireRecords(deadWires)
    // 同步清理组框成员
    for (const f of Object.values(doc.frames)) {
      f.instanceIds = f.instanceIds.filter((iid) => !set.has(iid))
    }
  })
}

export function duplicateInstances(ids: string[], dx = 28, dy = 28): string[] {
  const doc = getDoc()
  const created: string[] = []
  tx(() => {
    const map = new Map<string, string>()
    for (const id of ids) {
      const src = doc.instances[id]
      if (!src) continue
      const nid = genId('inst')
      map.set(id, nid)
      doc.instances[nid] = { ...clone(src), id: nid, x: src.x + dx, y: src.y + dy }
      created.push(nid)
    }
    // 连带复制已接好的导线（端点映射到新实例）
    for (const w of Object.values(doc.wires)) {
      const mapFrom = map.get(w.from.instanceId)
      const mapTo = map.get(w.to.instanceId)
      if (!mapFrom && !mapTo) continue
      const nid = genId('w')
      doc.wires[nid] = {
        ...clone(w),
        id: nid,
        wireNo: nextWireNo(doc),
        from: remapEndpoint(w.from, map),
        to: remapEndpoint(w.to, map),
      }
    }
  })
  return created
}

function remapEndpoint(ep: WireEndpoint, map: Map<string, string>): WireEndpoint {
  const nid = map.get(ep.instanceId)
  if (!nid) return clone(ep)
  return ep.mode === 'port'
    ? { mode: 'port', instanceId: nid, portId: ep.portId }
    : { mode: 'solder', instanceId: nid, label: ep.label, signalType: ep.signalType }
}

// ---------------------------------------------------------------- 导线

export function nextWireNo(doc: RMTopo = getDoc()): string {
  let max = 0
  for (const w of Object.values(doc.wires)) {
    const m = WIRE_NO_RE.exec(w.wireNo)
    if (m) max = Math.max(max, parseInt(m[1], 10))
  }
  return `W${String(max + 1).padStart(3, '0')}`
}

export function addWire(from: WireEndpoint, to: WireEndpoint, opts?: Partial<Wire>): string {
  const doc = getDoc()
  const sig = resolveEndpointSignal(doc, from) ?? resolveEndpointSignal(doc, to) ?? 'OTHER'
  let newId = ''
  tx(() => {
    newId = genId('w')
    doc.wires[newId] = {
      id: newId,
      from: clone(from),
      to: clone(to),
      wireNo: nextWireNo(doc),
      color: opts?.color ?? SIGNAL_COLORS[sig] ?? '#8c8c8c',
      awg: opts?.awg ?? '20AWG',
      terminal: opts?.terminal ?? '',
      twisted: opts?.twisted ?? false,
      shielded: opts?.shielded ?? false,
      flowDirection: opts?.flowDirection ?? 'none',
      remark: opts?.remark ?? '',
      view: opts?.view,
    }
  })
  return newId
}

export function updateWire(id: string, patch: Partial<Wire>): void {
  tx(() => {
    const w = getDoc().wires[id]
    if (!w) return
    Object.assign(w, patch)
  })
}

/** 批量编辑（仅应用传入的非 undefined 字段） */
export function updateWiresBatch(ids: string[], patch: Partial<Wire>): void {
  const entries = Object.entries(patch).filter(([, v]) => v !== undefined)
  if (!entries.length || !ids.length) return
  tx(() => {
    const doc = getDoc()
    for (const id of ids) {
      const w = doc.wires[id]
      if (!w) continue
      for (const [k, v] of entries) (w as unknown as Record<string, unknown>)[k] = v
    }
  })
}

export function removeWires(ids: string[]): void {
  tx(() => removeWireRecords(ids))
}

/** 内部：删除导线并同步清理 bundle 引用 */
function removeWireRecords(wireIds: string[]): void {
  const doc = getDoc()
  const set = new Set(wireIds)
  for (const id of wireIds) delete doc.wires[id]
  for (const b of Object.values(doc.bundles)) {
    b.wireIds = b.wireIds.filter((wid) => !set.has(wid))
  }
}

/** 批量重排线号：按现有线号数字升序重新编为 W001.. */
export function renumberWires(ids: string[]): void {
  const doc = getDoc()
  const list = ids
    .map((id) => doc.wires[id])
    .filter((w): w is Wire => !!w)
    .sort((a, b) => (parseInt(WIRE_NO_RE.exec(a.wireNo)?.[1] ?? '0', 10)) - (parseInt(WIRE_NO_RE.exec(b.wireNo)?.[1] ?? '0', 10)))
  if (!list.length) return
  tx(() => {
    list.forEach((w, i) => {
      w.wireNo = `W${String(i + 1).padStart(3, '0')}`
    })
  })
}

/**
 * 手动走线（v1.2.0 / 契约字段 Wire.view.vertices）：
 * 拖动线号标签调整走向时写入中段必经点，端点保持锚定；可撤销。
 */
export function setWireRoute(wireId: string, vertices: Array<{ x: number; y: number }>): void {
  tx(() => {
    const w = getDoc().wires[wireId]
    if (!w) return
    w.view = { ...(w.view ?? {}), vertices }
  })
}

/** 恢复自动走线（清空手动拐点） */
export function clearWireRoute(wireId: string): void {
  tx(() => {
    const w = getDoc().wires[wireId]
    if (!w || !w.view) return
    const view: WireView = { ...w.view }
    delete view.vertices
    w.view = Object.keys(view).length ? view : undefined
  })
}

// ---------------------------------------------------------------- 线束 Bundle

export function createBundle(name: string, wireIds: string[] = []): string {
  const doc = getDoc()
  let newId = ''
  tx(() => {
    newId = genId('b')
    const seq = Object.keys(doc.bundles).length + 1
    // 一根导线只属于一个束：先从其他束移除
    const set = new Set(wireIds)
    for (const b of Object.values(doc.bundles)) {
      b.wireIds = b.wireIds.filter((wid) => !set.has(wid))
    }
    doc.bundles[newId] = {
      id: newId,
      name: name || `线束${seq}`,
      wireIds: [...wireIds],
      remark: '',
      view: { showAsBundle: true, strokeWidth: 7, color: '#d46b08' },
    }
  })
  return newId
}

export function updateBundle(id: string, patch: Partial<Pick<Bundle, 'name' | 'remark'>> & Partial<Bundle['view']>): void {
  tx(() => {
    const b = getDoc().bundles[id]
    if (!b) return
    const { name, remark, showAsBundle, strokeWidth, color } = patch
    if (name !== undefined) b.name = name
    if (remark !== undefined) b.remark = remark
    if (showAsBundle !== undefined) b.view.showAsBundle = showAsBundle
    if (strokeWidth !== undefined) b.view.strokeWidth = strokeWidth
    if (color !== undefined) b.view.color = color
  })
}

export function removeBundles(ids: string[]): void {
  tx(() => {
    for (const id of ids) delete getDoc().bundles[id]
  })
}

export function addWiresToBundle(bundleId: string, wireIds: string[]): void {
  if (!wireIds.length) return
  tx(() => {
    const doc = getDoc()
    const b = doc.bundles[bundleId]
    if (!b) return
    const set = new Set(wireIds)
    for (const other of Object.values(doc.bundles)) {
      other.wireIds = other.wireIds.filter((wid) => !set.has(wid))
    }
    for (const wid of wireIds) {
      if (!b.wireIds.includes(wid)) b.wireIds.push(wid)
    }
  })
}

export function removeWireFromBundle(bundleId: string, wireId: string): void {
  tx(() => {
    const b = getDoc().bundles[bundleId]
    if (!b) return
    b.wireIds = b.wireIds.filter((wid) => wid !== wireId)
  })
}

// ---------------------------------------------------------------- 自由备注

export function addNote(x: number, y: number, text = '备注：', color = '#fa8c16'): string {
  let newId = ''
  tx(() => {
    newId = genId('note')
    getDoc().notes[newId] = { id: newId, x: Math.round(x), y: Math.round(y), text, color }
  })
  return newId
}

export function updateNote(id: string, patch: Partial<Pick<Note, 'text' | 'color' | 'x' | 'y'>>): void {
  tx(() => {
    const n = getDoc().notes[id]
    if (!n) return
    Object.assign(n, patch)
  })
}

export function removeNotes(ids: string[]): void {
  tx(() => {
    for (const id of ids) delete getDoc().notes[id]
  })
}

// ---------------------------------------------------------------- 组框（v1.2.0）

/** 框选实例创建组框（bbox 为所选实例包围盒） */
export function createFrame(
  title: string,
  instanceIds: string[],
  bbox: { x: number; y: number; width: number; height: number },
): string {
  let newId = ''
  tx(() => {
    newId = genId('frame')
    getDoc().frames[newId] = {
      id: newId,
      x: Math.round(bbox.x),
      y: Math.round(bbox.y),
      width: Math.round(bbox.width),
      height: Math.round(bbox.height),
      title: title || '组框',
      instanceIds: [...instanceIds],
    }
  })
  return newId
}

export function updateFrame(
  id: string,
  patch: Partial<Pick<TopoFrame, 'title' | 'x' | 'y' | 'width' | 'height' | 'instanceIds'>>,
): void {
  tx(() => {
    const f = getDoc().frames[id]
    if (!f) return
    Object.assign(f, patch)
  })
}

export function removeFrames(ids: string[]): void {
  tx(() => {
    for (const id of ids) delete getDoc().frames[id]
  })
}

/**
 * 组框自适应（v1.3.0 行为增强）：
 * - 拖进组框区域的新实例（中心点入框）→ 吸收为成员；
 * - 成员实例超出框体 → 框体向外扩展容纳（仅扩展被突破的边）；
 * - 成员被完全拖离框体 → 解除成员关系（框体保持不变）。
 * 无变化时不产生撤销记录。返回被修改的组框数量。
 */
export function settleInstanceInFrames(instanceId: string): number {
  const patches: Array<{ id: string; patch: Partial<Pick<TopoFrame, 'x' | 'y' | 'width' | 'height' | 'instanceIds'>> }> = []
  const doc = getDoc()
  const inst = doc.instances[instanceId]
  if (inst) {
    const def = doc.components[inst.compId]
    const bw = def?.view.width ?? 150
    const bh = def?.view.height ?? 100
    const B = { x: inst.x, y: inst.y, x2: inst.x + bw, y2: inst.y + bh }
    const cx = (B.x + B.x2) / 2
    const cy = (B.y + B.y2) / 2
    for (const f of Object.values(doc.frames)) {
      const F = { x: f.x, y: f.y, x2: f.x + f.width, y2: f.y + f.height }
      const isMember = f.instanceIds.includes(instanceId)
      const centerIn = cx > F.x && cx < F.x2 && cy > F.y && cy < F.y2
      const overlap = B.x < F.x2 && B.x2 > F.x && B.y < F.y2 && B.y2 > F.y
      if (!isMember) {
        if (!centerIn) continue
        patches.push({ id: f.id, patch: { instanceIds: [...f.instanceIds, instanceId] } })
        continue
      }
      if (!overlap) {
        // 完全拖离 → 解除成员关系
        patches.push({ id: f.id, patch: { instanceIds: f.instanceIds.filter((id) => id !== instanceId) } })
        continue
      }
      // 扩展被突破的边（padding 12）
      const pad = 12
      let nx = f.x
      let ny = f.y
      let nx2 = F.x2
      let ny2 = F.y2
      if (B.x - pad < f.x) nx = Math.round(B.x - pad)
      if (B.y - pad < f.y) ny = Math.round(B.y - pad)
      if (B.x2 + pad > F.x2) nx2 = Math.round(B.x2 + pad)
      if (B.y2 + pad > F.y2) ny2 = Math.round(B.y2 + pad)
      if (nx !== f.x || ny !== f.y || nx2 !== F.x2 || ny2 !== F.y2) {
        patches.push({ id: f.id, patch: { x: nx, y: ny, width: nx2 - nx, height: ny2 - ny } })
      }
    }
  }
  if (!patches.length) return 0
  tx(() => {
    for (const p of patches) {
      const f = getDoc().frames[p.id]
      if (f) Object.assign(f, p.patch)
    }
  })
  return patches.length
}

/** 移动组框：组框与全部成员实例同步位移 */
export function moveFrame(id: string, x: number, y: number): void {
  tx(() => {
    const doc = getDoc()
    const f = doc.frames[id]
    if (!f) return
    const dx = Math.round(x) - f.x
    const dy = Math.round(y) - f.y
    f.x = Math.round(x)
    f.y = Math.round(y)
    for (const iid of f.instanceIds) {
      const inst = doc.instances[iid]
      if (inst) {
        inst.x += dx
        inst.y += dy
      }
    }
  })
}

// ---------------------------------------------------------------- 组件定义 / 元信息

export function addCustomComponent(def: ComponentDef): void {
  tx(() => {
    getDoc().components[def.compId] = clone(def)
  })
}

/**
 * 更新组件定义（自定义组件原地更新；内置组件以同 compId 覆盖保存，
 * 已放置的实例将在下一次同步时应用新外观）。
 */
export function updateComponentDef(def: ComponentDef): void {
  tx(() => {
    getDoc().components[def.compId] = clone(def)
  })
}

/** 键序无关 JSON 序列化（校验归一化会重排字段顺序，直接比较会误判差异） */
export function stableStringify(v: unknown): string {
  return JSON.stringify(v, (_k, val: unknown) => {
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      const obj = val as Record<string, unknown>
      return Object.keys(obj)
        .sort()
        .reduce<Record<string, unknown>>((acc, key) => {
          acc[key] = obj[key]
          return acc
        }, {})
    }
    return val
  })
}

/**
 * 将组件库更改应用到当前文档：
 * 逐个对比 文档内定义 vs 组件库定义（键序无关），有差异的以库定义覆盖。
 * 返回更新的数量（0 表示文档与库一致）。
 */
export function applyLibraryToDoc(): number {
  const doc = getDoc()
  const updates: Array<{ compId: string; def: ComponentDef }> = []
  for (const [compId, docDef] of Object.entries(doc.components)) {
    const libDef = getLibraryComponent(compId)
    if (!libDef) continue
    if (stableStringify(docDef) !== stableStringify(libDef)) {
      updates.push({ compId, def: clone(libDef) })
    }
  }
  if (!updates.length) return 0
  tx(() => {
    for (const u of updates) doc.components[u.compId] = u.def
  })
  return updates.length
}

export function updateMeta(
  patch: Partial<Pick<ReturnType<typeof getMeta>, 'name' | 'author' | 'remark' | 'systemRef'>>,
): void {
  tx(() => {
    Object.assign(getDoc().meta, patch)
  })
}

function getMeta() {
  return getDoc().meta
}

// ---------------------------------------------------------------- 端点 / 信号工具

export function instancePortDef(doc: RMTopo, instanceId: string, portId: string): PortDef | null {
  const inst = doc.instances[instanceId]
  if (!inst) return null
  const def = doc.components[inst.compId]
  return def?.ports.find((p) => p.portId === portId) ?? null
}

/** 解析端点信号类型：port → 组件端口定义；solder → 端点自带 */
export function resolveEndpointSignal(doc: RMTopo, ep: WireEndpoint): SignalType | null {
  if (ep.mode === 'solder') return ep.signalType
  return instancePortDef(doc, ep.instanceId, ep.portId)?.signalType ?? null
}

/** 导线等效信号（过滤用）：优先起点类型 */
export function resolveWireSignal(doc: RMTopo, w: Wire): SignalType {
  return resolveEndpointSignal(doc, w.from) ?? resolveEndpointSignal(doc, w.to) ?? 'OTHER'
}

/** 端点描述（属性面板 / CSV） */
export function describeEndpointParts(
  doc: RMTopo,
  ep: WireEndpoint,
): { module: string; point: string; mode: string; signal: SignalType | null } {
  const inst = doc.instances[ep.instanceId]
  const module = inst?.label ?? '未知模块'
  if (ep.mode === 'port') {
    const p = instancePortDef(doc, ep.instanceId, ep.portId)
    return { module, point: p?.label ?? ep.portId, mode: '端口', signal: p?.signalType ?? null }
  }
  return { module, point: ep.label, mode: '焊接', signal: ep.signalType }
}

export function describeEndpoint(doc: RMTopo, ep: WireEndpoint): string {
  const parts = describeEndpointParts(doc, ep)
  return `${parts.module} · ${parts.point}（${parts.mode}）`
}

/** X6 端口 key → WireEndpoint（视图层接线用） */
export function endpointFromX6Port(
  instanceId: string,
  portKey: string,
  fallbackSignal: SignalType,
): WireEndpoint {
  if (portKey.startsWith(SOLDER_KEY_PREFIX)) {
    return { mode: 'solder', instanceId, label: portKey.slice(SOLDER_KEY_PREFIX.length), signalType: fallbackSignal }
  }
  return { mode: 'port', instanceId, portId: portKey }
}

/** 该实例下一个可用焊盘名 S1、S2… */
export function nextSolderLabel(doc: RMTopo, instanceId: string): string {
  let max = 0
  for (const w of Object.values(doc.wires)) {
    for (const ep of [w.from, w.to]) {
      if (ep.mode === 'solder' && ep.instanceId === instanceId) {
        const m = /^S(\d+)$/.exec(ep.label)
        if (m) max = Math.max(max, parseInt(m[1], 10))
      }
    }
  }
  return `S${max + 1}`
}

export function collectGroupTags(doc: RMTopo): string[] {
  const set = new Set<string>()
  for (const inst of Object.values(doc.instances)) {
    if (inst.groupTag) set.add(inst.groupTag)
  }
  return [...set].sort()
}

// ---------------------------------------------------------------- 导入 / 导出 / 校验

export interface ValidationResult {
  ok: boolean
  errors: string[]
  warnings: string[]
  value?: RMTopo
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function asString(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback
}

function asNumber(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}

/**
 * @AI-CONTRACT schema 校验：
 * 版本不兼容、引用不存在的实例 / 端口 / 导线、字段非法时给出明确报错；
 * 次版本高于当前时给出「忽略新增字段」警告。
 */
export function validateRmtopo(data: unknown): ValidationResult {
  const errors: string[] = []
  const warnings: string[] = []

  if (!isRecord(data)) return { ok: false, errors: ['根节点必须是 JSON 对象'], warnings }
  if (!isRecord(data.meta)) return { ok: false, errors: ['缺少 meta 元信息'], warnings }

  // 版本检查
  const fv = asString(data.meta.formatVersion)
  if (!/^\d+\.\d+\.\d+$/.test(fv)) {
    errors.push(`meta.formatVersion 非法：${JSON.stringify(fv)}（期望 x.y.z）`)
  } else {
    const [maj, min] = fv.split('.').map(Number)
    const [curMaj, curMin] = FORMAT_VERSION.split('.').map(Number)
    if (maj !== curMaj) {
      errors.push(`主版本不兼容：文件 ${fv}，编辑器 ${FORMAT_VERSION}。请升级编辑器或转换文件`)
    } else if (min > curMin) {
      warnings.push(`文件次版本（${fv}）高于编辑器（${FORMAT_VERSION}）：新增字段将被忽略`)
    }
  }

  const meta = {
    name: asString(data.meta.name, '未命名工程'),
    formatVersion: FORMAT_VERSION,
    created: asString(data.meta.created, nowIso()),
    updated: asString(data.meta.updated, nowIso()),
    author: asString(data.meta.author),
    remark: asString(data.meta.remark),
    systemRef: typeof data.meta.systemRef === 'string' && data.meta.systemRef ? data.meta.systemRef : undefined,
  }

  // components
  const components: Record<string, ComponentDef> = {}
  if (data.components !== undefined && !isRecord(data.components)) errors.push('components 必须是对象')
  const compRaw = isRecord(data.components) ? data.components : {}
  for (const [key, raw] of Object.entries(compRaw)) {
    const tag = `组件 ${key}`
    if (!isRecord(raw)) {
      errors.push(`${tag}：必须是对象`)
      continue
    }
    const category = asString(raw.category) as ComponentCategory
    if (!CATEGORIES.includes(category)) {
      errors.push(`${tag}：非法 category ${asString(raw.category)}`)
      continue
    }
    const view = isRecord(raw.view) ? raw.view : {}
    const width = asNumber(view.width)
    const height = asNumber(view.height)
    if (width === undefined || height === undefined) {
      errors.push(`${tag}：view.width / view.height 非法`)
      continue
    }
    if (!Array.isArray(raw.ports)) {
      errors.push(`${tag}：ports 必须是数组`)
      continue
    }
    const ports: PortDef[] = []
    const seenPort = new Set<string>()
    let portOk = true
    for (const [i, rp] of raw.ports.entries()) {
      if (!isRecord(rp)) {
        errors.push(`${tag} 端口#${i}：非法`)
        portOk = false
        continue
      }
      const portId = asString(rp.portId)
      const signalType = asString(rp.signalType) as SignalType
      if (!portId) {
        errors.push(`${tag} 端口#${i}：缺少 portId`)
        portOk = false
        continue
      }
      if (seenPort.has(portId)) {
        errors.push(`${tag}：端口 portId 重复 ${portId}`)
        portOk = false
        continue
      }
      if (!SIGNAL_TYPES.includes(signalType)) {
        errors.push(`${tag} 端口 ${portId}：非法 signalType ${asString(rp.signalType)}`)
        portOk = false
        continue
      }
      const dir = rp.direction === undefined ? undefined : asString(rp.direction)
      if (dir !== undefined && !['in', 'out', 'bidirectional'].includes(dir)) {
        errors.push(`${tag} 端口 ${portId}：非法 direction ${dir}`)
        portOk = false
        continue
      }
      seenPort.add(portId)
      // v1.3.0：side（端口所在边）与 region（图片区域端口）
      const side = rp.side === undefined ? undefined : asString(rp.side)
      if (side !== undefined && !['top', 'bottom', 'left', 'right'].includes(side)) {
        errors.push(`${tag} 端口 ${portId}：非法 side ${side}`)
        portOk = false
        continue
      }
      let region: ImageRegion | undefined
      if (rp.region !== undefined) {
        const rr = isRecord(rp.region) ? rp.region : null
        const rx = rr ? asNumber(rr.rx) : undefined
        const ry = rr ? asNumber(rr.ry) : undefined
        const rw = rr ? asNumber(rr.rw) : undefined
        const rh = rr ? asNumber(rr.rh) : undefined
        if (rx === undefined || ry === undefined || rw === undefined || rh === undefined) {
          errors.push(`${tag} 端口 ${portId}：region 需要 rx/ry/rw/rh 数字（归一化 0~1）`)
          portOk = false
          continue
        }
        if ([rx, ry, rw, rh].some((v) => v < 0 || v > 1)) {
          errors.push(`${tag} 端口 ${portId}：region 坐标超出 0~1`)
          portOk = false
          continue
        }
        region = { rx, ry, rw, rh }
      }
      ports.push({
        portId,
        label: asString(rp.label, portId),
        remark: typeof rp.remark === 'string' ? rp.remark : undefined,
        signalType,
        direction: dir as PortDirection | undefined,
        voltage: asNumber(rp.voltage),
        side: side as PortSide | undefined,
        region,
      })
    }
    if (!portOk) continue
    // v1.3.0：图片组件（dataUrl）
    let image: { dataUrl: string } | undefined
    if (raw.image !== undefined) {
      const ir = isRecord(raw.image) ? raw.image : null
      const dataUrl = ir ? asString(ir.dataUrl) : ''
      if (!dataUrl.startsWith('data:image/')) {
        errors.push(`${tag}：image.dataUrl 必须是 data:image/* 前缀字符串`)
        continue
      }
      image = { dataUrl }
    }
    components[key] = {
      compId: key,
      name: asString(raw.name, key),
      category,
      ports,
      view: { width, height, fill: asString(view.fill, '#e5e7eb') },
      partNo: typeof raw.partNo === 'string' && raw.partNo ? raw.partNo : undefined,
      image,
    }
  }

  // instances
  const instances: Record<string, ModuleInstance> = {}
  if (data.instances === undefined) warnings.push('缺少 instances，按空处理')
  const instRaw = isRecord(data.instances) ? data.instances : {}
  for (const [key, raw] of Object.entries(instRaw)) {
    if (!isRecord(raw)) {
      errors.push(`实例 ${key}：必须是对象`)
      continue
    }
    const compId = asString(raw.compId)
    if (!components[compId]) {
      errors.push(`实例 ${key}：引用了不存在的组件定义 compId=${compId}`)
      continue
    }
    const x = asNumber(raw.x)
    const y = asNumber(raw.y)
    if (x === undefined || y === undefined) {
      errors.push(`实例 ${key}：坐标 x/y 非法`)
      continue
    }
    instances[key] = {
      id: key,
      compId,
      x,
      y,
      label: asString(raw.label, compId),
      note: asString(raw.note),
      groupTag: typeof raw.groupTag === 'string' ? raw.groupTag : undefined,
    }
  }

  // wires
  const wires: Record<string, Wire> = {}
  if (data.wires === undefined) warnings.push('缺少 wires，按空处理')
  const wireRaw = isRecord(data.wires) ? data.wires : {}
  const validEndpoint = (epRaw: unknown, tag: string): WireEndpoint | null => {
    if (!isRecord(epRaw)) {
      errors.push(`${tag}：端点必须是对象`)
      return null
    }
    const instanceId = asString(epRaw.instanceId)
    if (!instances[instanceId]) {
      errors.push(`${tag}：引用了不存在的实例 ${instanceId}`)
      return null
    }
    const mode = asString(epRaw.mode)
    if (mode === 'port') {
      const portId = asString(epRaw.portId)
      const def = components[instances[instanceId].compId]
      if (!def?.ports.some((p) => p.portId === portId)) {
        errors.push(`${tag}：引用了不存在的端口 ${instanceId}.${portId}`)
        return null
      }
      return { mode: 'port', instanceId, portId }
    }
    if (mode === 'solder') {
      const label = asString(epRaw.label)
      const signalType = asString(epRaw.signalType) as SignalType
      if (!label) {
        errors.push(`${tag}：焊接点缺少 label`)
        return null
      }
      if (!SIGNAL_TYPES.includes(signalType)) {
        errors.push(`${tag}：焊接点非法 signalType ${asString(epRaw.signalType)}`)
        return null
      }
      return { mode: 'solder', instanceId, label, signalType }
    }
    errors.push(`${tag}：非法 mode ${mode}`)
    return null
  }
  for (const [key, raw] of Object.entries(wireRaw)) {
    if (!isRecord(raw)) {
      errors.push(`导线 ${key}：必须是对象`)
      continue
    }
    const from = validEndpoint(raw.from, `导线 ${key} 起点`)
    const to = validEndpoint(raw.to, `导线 ${key} 终点`)
    if (!from || !to) continue
    const flow = raw.flowDirection === undefined ? undefined : asString(raw.flowDirection)
    if (flow !== undefined && !FLOW_DIRECTIONS.includes(flow as FlowDirection)) {
      errors.push(`导线 ${key}：非法 flowDirection ${flow}`)
      continue
    }
    let view: WireView | undefined
    if (isRecord(raw.view) && Array.isArray(raw.view.vertices)) {
      view = {
        vertices: raw.view.vertices
          .filter(isRecord)
          .map((v) => ({ x: asNumber(v.x) ?? 0, y: asNumber(v.y) ?? 0 })),
      }
    }
    wires[key] = {
      id: key,
      from,
      to,
      wireNo: asString(raw.wireNo),
      color: asString(raw.color, '#8c8c8c'),
      awg: asString(raw.awg),
      terminal: asString(raw.terminal),
      twisted: raw.twisted === true,
      shielded: raw.shielded === true,
      flowDirection: flow as FlowDirection | undefined,
      remark: asString(raw.remark),
      view,
    }
  }

  // bundles
  const bundles: Record<string, Bundle> = {}
  const bundleRaw = isRecord(data.bundles) ? data.bundles : {}
  for (const [key, raw] of Object.entries(bundleRaw)) {
    if (!isRecord(raw)) {
      errors.push(`线束 ${key}：必须是对象`)
      continue
    }
    const wireIds = Array.isArray(raw.wireIds)
      ? raw.wireIds.filter((x): x is string => typeof x === 'string')
      : []
    for (const wid of wireIds) {
      if (!wires[wid]) errors.push(`线束 ${key}：引用了不存在的导线 ${wid}`)
    }
    const v = isRecord(raw.view) ? raw.view : {}
    bundles[key] = {
      id: key,
      name: asString(raw.name, key),
      wireIds,
      remark: asString(raw.remark),
      view: {
        showAsBundle: v.showAsBundle !== false,
        strokeWidth: asNumber(v.strokeWidth) ?? 6,
        color: asString(v.color, '#d46b08'),
      },
    }
  }

  // notes
  const notes: Record<string, Note> = {}
  const noteRaw = isRecord(data.notes) ? data.notes : {}
  for (const [key, raw] of Object.entries(noteRaw)) {
    if (!isRecord(raw)) {
      errors.push(`标注 ${key}：必须是对象`)
      continue
    }
    const x = asNumber(raw.x)
    const y = asNumber(raw.y)
    if (x === undefined || y === undefined) {
      errors.push(`标注 ${key}：坐标非法`)
      continue
    }
    notes[key] = { id: key, x, y, text: asString(raw.text), color: asString(raw.color, '#fa8c16') }
  }

  // 重复线号 → 软警告
  const byNo = new Map<string, number>()
  for (const w of Object.values(wires)) {
    if (!w.wireNo) continue
    byNo.set(w.wireNo, (byNo.get(w.wireNo) ?? 0) + 1)
  }
  for (const [no, n] of byNo) {
    if (n > 1) warnings.push(`线号 ${no} 重复 ${n} 次`)
  }

  // frames（v1.2.0 组框；旧文件缺省按空处理）
  const frames: Record<string, TopoFrame> = {}
  const frameRaw = isRecord(data.frames) ? data.frames : {}
  for (const [key, raw] of Object.entries(frameRaw)) {
    if (!isRecord(raw)) {
      errors.push(`组框 ${key}：必须是对象`)
      continue
    }
    const fx = asNumber(raw.x)
    const fy = asNumber(raw.y)
    const fw = asNumber(raw.width)
    const fh = asNumber(raw.height)
    if (fx === undefined || fy === undefined || fw === undefined || fh === undefined) {
      errors.push(`组框 ${key}：坐标 / 尺寸非法`)
      continue
    }
    const fInstanceIds = Array.isArray(raw.instanceIds)
      ? raw.instanceIds.filter((s): s is string => typeof s === 'string')
      : []
    for (const iid of fInstanceIds) {
      if (!instances[iid]) errors.push(`组框 ${key}：引用了不存在的实例 ${iid}`)
    }
    frames[key] = { id: key, x: fx, y: fy, width: fw, height: fh, title: asString(raw.title, key), instanceIds: fInstanceIds }
  }

  const ok = errors.length === 0
  return { ok, errors, warnings, value: ok ? { meta, components, instances, wires, bundles, notes, frames } : undefined }
}

/** 解析 .rmtopo 文本 → 校验结果（JSON 语法错误也会归入 errors） */
export function importRmtopoText(text: string): ValidationResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (e) {
    return { ok: false, errors: [`JSON 解析失败：${(e as Error).message}`], warnings: [] }
  }
  return validateRmtopo(parsed)
}

/** 应用校验通过的文档（导入 / 载入示例） */
export function loadDoc(next: RMTopo): void {
  docRef.value = next
  undoStack.length = 0
  redoStack.length = 0
  canUndo.value = false
  canRedo.value = false
  savedJson = JSON.stringify(next)
  dirty.value = false
  lastSavedAt.value = nowIso()
  docTick.value++
  persistCurrent()
  notify('load')
}

/** 新建空白文档（= 新建文件） */
export function newDoc(name = '未命名文件'): void {
  createFile(name)
}

/**
 * 导出 .rmtopo 文本：格式化、带换行的 JSON（禁止压缩成一行），方便 git diff。
 */
export function exportRmtopoText(): string {
  return JSON.stringify(docRef.value, null, 2)
}

/** 导出后调用：刷新保存快照 */
export function markSaved(): void {
  savedJson = JSON.stringify(docRef.value)
  dirty.value = false
  lastSavedAt.value = nowIso()
}

// ---------------------------------------------------------------- 线束清单 CSV

const CSV_HEADER = [
  '线号',
  '信号类型',
  '颜色',
  '线径AWG',
  '端子',
  '双绞',
  '屏蔽',
  '流向',
  '起点模块',
  '起点连接点',
  '起点方式',
  '终点模块',
  '终点连接点',
  '终点方式',
  '所属线束',
  '备注',
]

function csvCell(v: unknown): string {
  const s = String(v ?? '')
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

function flowText(f: FlowDirection | undefined): string {
  if (f === 'forward') return '正向'
  if (f === 'reverse') return '反向'
  return '双向'
}

/** 线束清单 CSV（固定字段，供后端解析入库 / 生成 BOM），UTF-8 BOM 兼容 Excel */
export function exportRmtopoCsv(doc: RMTopo = getDoc()): string {
  const lines: string[] = [CSV_HEADER.join(',')]
  for (const w of Object.values(doc.wires)) {
    const f = describeEndpointParts(doc, w.from)
    const t = describeEndpointParts(doc, w.to)
    const bundles = Object.values(doc.bundles)
      .filter((b) => b.wireIds.includes(w.id))
      .map((b) => b.name)
      .join(' | ')
    lines.push(
      [
        w.wireNo,
        resolveWireSignal(doc, w),
        w.color,
        w.awg,
        w.terminal,
        w.twisted ? '是' : '否',
        w.shielded ? '是' : '否',
        flowText(w.flowDirection),
        f.module,
        f.point,
        f.mode,
        t.module,
        t.point,
        t.mode,
        bundles,
        w.remark,
      ]
        .map(csvCell)
        .join(','),
    )
  }
  return '\ufeff' + lines.join('\r\n')
}

// ---------------------------------------------------------------- 软校验（不阻断）

export interface SoftWarning {
  key: string
  level: 'warning' | 'info'
  message: string
  wireIds: string[]
  instanceIds: string[]
}

/** 简易软校验：重复线号 / 电源直连 GND / 信号线接电源端口 */
export function computeSoftWarnings(doc: RMTopo): SoftWarning[] {
  const out: SoftWarning[] = []

  // 1. 重复线号
  const byNo = new Map<string, string[]>()
  for (const w of Object.values(doc.wires)) {
    if (!w.wireNo) continue
    const arr = byNo.get(w.wireNo) ?? []
    arr.push(w.id)
    byNo.set(w.wireNo, arr)
  }
  for (const [no, ids] of byNo) {
    if (ids.length > 1) {
      out.push({ key: `dup:${no}`, level: 'warning', message: `线号重复：${no}（${ids.length} 根导线共用）`, wireIds: ids, instanceIds: [] })
    }
  }

  // 2. 端点类型组合检查
  for (const w of Object.values(doc.wires)) {
    const a = resolveEndpointSignal(doc, w.from)
    const b = resolveEndpointSignal(doc, w.to)
    if (!a || !b || a === b) continue
    const pair = new Set([a, b])
    if (pair.has('POWER') && pair.has('GND')) {
      out.push({
        key: `pg:${w.id}`,
        level: 'warning',
        message: `${w.wireNo || '(无线号)'}：电源直连 GND 端口，请确认是否为供电回路`,
        wireIds: [w.id],
        instanceIds: [w.from.instanceId, w.to.instanceId],
      })
    } else if (pair.has('POWER')) {
      const other = a === 'POWER' ? b : a
      if (['CAN', 'I2C', 'PWM', 'UART'].includes(other)) {
        out.push({
          key: `ps:${w.id}`,
          level: 'warning',
          message: `${w.wireNo || '(无线号)'}：信号线接入电源端口（POWER ↔ ${other}）`,
          wireIds: [w.id],
          instanceIds: [w.from.instanceId, w.to.instanceId],
        })
      } else {
        out.push({
          key: `mix:${w.id}`,
          level: 'info',
          message: `${w.wireNo || '(无线号)'}：两端信号类型不一致（${a} ↔ ${b}）`,
          wireIds: [w.id],
          instanceIds: [],
        })
      }
    } else {
      out.push({
        key: `mix:${w.id}`,
        level: 'info',
        message: `${w.wireNo || '(无线号)'}：两端信号类型不一致（${a} ↔ ${b}）`,
        wireIds: [w.id],
        instanceIds: [],
      })
    }
  }
  return out
}

// ---------------------------------------------------------------- 内置示例工程

/** 内置示例：电源 → 分电 → C板 / 电机 / 滑环 / 云台，带分组、bundle、备注 */
export function createSampleDoc(): RMTopo {
  const doc = createEmptyDoc('示例：云台底盘电源拓扑')
  doc.meta.author = 'RM 电控组'
  doc.meta.remark = '内置示例工程，可另存为 .rmtopo 后修改'

  const useComp = (compId: string) => {
    const def = BUILTIN_COMPONENTS[compId]
    if (def) doc.components[compId] = clone(def)
  }
  for (const compId of Object.keys(BUILTIN_COMPONENTS)) useComp(compId)

  const inst = (id: string, compId: string, label: string, x: number, y: number, groupTag: string) => {
    doc.instances[id] = { id, compId, x, y, label, note: '', groupTag }
  }
  inst('inst_pwr', 'comp.powerboard', '主电源板', 60, 40, '电源')
  inst('inst_dist', 'comp.powerdist', '分电板', 60, 260, '电源')
  inst('inst_cboard', 'comp.cboard', 'C板-底盘主控', 60, 500, '底盘')
  inst('inst_sc', 'comp.supercap', '超级电容', 340, 40, '电源')
  inst('inst_m1', 'comp.m3508', '底盘电机 FL', 430, 300, '底盘')
  inst('inst_m2', 'comp.m3508', '底盘电机 FR', 430, 440, '底盘')
  inst('inst_slip', 'comp.slipring', '云台滑环', 640, 40, '云台')
  inst('inst_gm', 'comp.gm6020', '云台 YAW 电机', 940, 80, '云台')
  inst('inst_recv', 'comp.receiver', '接收机', 940, 300, '云台')

  const wire = (
    id: string,
    from: WireEndpoint,
    to: WireEndpoint,
    wireNo: string,
    extra?: Partial<Wire>,
  ) => {
    doc.wires[id] = {
      id,
      from,
      to,
      wireNo,
      color: extra?.color ?? '#8c8c8c',
      awg: extra?.awg ?? '20AWG',
      terminal: extra?.terminal ?? '',
      twisted: extra?.twisted ?? false,
      shielded: extra?.shielded ?? false,
      flowDirection: extra?.flowDirection ?? 'none',
      remark: extra?.remark ?? '',
      view: extra?.view,
    }
  }
  const p = (instanceId: string, portId: string): WireEndpoint => ({ mode: 'port', instanceId, portId })

  wire('w1', p('inst_pwr', 'out1'), p('inst_dist', 'power_in'), 'W001', { color: '#e02020', flowDirection: 'forward', awg: '12AWG', terminal: 'XT60' })
  wire('w2', p('inst_pwr', 'out2'), p('inst_sc', 'power_in'), 'W002', { color: '#e02020', flowDirection: 'forward', awg: '12AWG', terminal: 'XT60' })
  wire('w3', p('inst_dist', 'out_1'), p('inst_cboard', 'power_in'), 'W003', { color: '#e02020', flowDirection: 'forward', awg: '14AWG', terminal: 'XT30' })
  wire('w4', p('inst_dist', 'out_2'), p('inst_m1', 'power'), 'W004', { color: '#e02020', flowDirection: 'forward', awg: '16AWG', terminal: 'XT30' })
  wire('w5', p('inst_dist', 'out_3'), p('inst_m2', 'power'), 'W005', { color: '#e02020', flowDirection: 'forward', awg: '16AWG', terminal: 'XT30' })
  wire('w6', p('inst_cboard', 'can1'), p('inst_m1', 'can'), 'W006', { color: '#f7b500', twisted: true, awg: '24AWG', terminal: 'XH2.54' })
  wire('w7', p('inst_cboard', 'can1'), p('inst_m2', 'can'), 'W007', { color: '#f7b500', twisted: true, awg: '24AWG', terminal: 'XH2.54' })
  wire('w8', p('inst_sc', 'power_out'), p('inst_slip', 's_power'), 'W008', { color: '#e02020', flowDirection: 'forward', awg: '14AWG', terminal: 'XT30' })
  wire('w9', p('inst_slip', 'r_power'), p('inst_gm', 'power'), 'W009', { color: '#e02020', flowDirection: 'forward', awg: '14AWG' })
  wire('w10', p('inst_cboard', 'can2'), p('inst_slip', 's_can1'), 'W010', { color: '#f7b500', twisted: true, shielded: true, awg: '24AWG' })
  wire('w11', p('inst_slip', 'r_can1'), p('inst_gm', 'can'), 'W011', { color: '#f7b500', twisted: true, shielded: true, awg: '24AWG' })
  wire('w12', p('inst_recv', 'dbus'), p('inst_cboard', 'uart1'), 'W012', { color: '#722ed1', awg: '26AWG', remark: 'DBUS 遥控信号' })

  doc.bundles['b1'] = {
    id: 'b1',
    name: '滑环 CAN 束',
    wireIds: ['w10', 'w11'],
    remark: '过滑环的 CAN 双绞屏蔽线',
    view: { showAsBundle: true, strokeWidth: 7, color: '#d46b08' },
  }

  doc.notes['n1'] = {
    id: 'n1',
    x: 700,
    y: 330,
    text: '滑环处 CAN 双绞并屏蔽，弯曲半径 ≥ 50mm',
    color: '#fa8c16',
  }

  return doc
}
