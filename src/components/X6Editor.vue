<script setup lang="ts">
/**
 * X6Editor — X6 画布视图层
 * @AI-CONTRACT 约束：画布上的一切由 useX6Adapter.syncGraph 以 RMTopo 为准调和；
 * 用户操作通过 useRmtopo 的 action 写回 RMTopo，再由 commit 通知触发重渲染。
 * - 选中导线：无大矩形框，线身光晕高亮（selection:changed → resync）
 * - 右键器件：上下文菜单（编辑组件 / 复制实例 / 删除实例）
 * - 走线为 90° 正交，不再提供手动拐点
 */
import { onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { Graph, type Edge, type Node } from '@antv/x6'
import { Selection } from '@antv/x6-plugin-selection'
import { Keyboard } from '@antv/x6-plugin-keyboard'
import {
  GRID_SIZE,
  registerRmShapes,
  syncGraph,
  graphToPngDataUrl,
  graphToSvgText,
  highlightBundleWires,
  type TopoViewOptions,
} from '../composables/useX6Adapter'
import {
  addInstance,
  addWire,
  batchMove,
  computeSoftWarnings,
  createFrame,
  duplicateInstances,
  getDoc,
  instancePortDef,
  moveFrame,
  nextSolderLabel,
  onDocChange,
  redo,
  removeBundles,
  removeFrames,
  removeInstances,
  removeNotes,
  removeWires,
  setWireRoute,
  settleInstanceInFrames,
  undo,
  updateNote,
  updateWire,
  type MoveItem,
} from '../composables/useRmtopo'
import {
  editorApi,
  openComponentEditor,
  promptSolderPad,
  promptText,
  registerEditorApi,
  toast,
  unregisterEditorApi,
  useEditorUi,
  useTheme,
  type SelectionState,
} from '../composables/useEditorUi'
import { SOLDER_KEY_PREFIX, type SignalType, type WireEndpoint } from '../types/rmtopo'
import { downloadDataUrl, downloadText } from '../utils/download'

const ui = useEditorUi()
const { isDark } = useTheme()
const containerRef = ref<HTMLElement | null>(null)

let graph: Graph | null = null
let selection: Selection | null = null

const tip = reactive({ visible: false, x: 0, y: 0, title: '', lines: [] as string[] })

/** 右键上下文菜单（器件 / 标注 / 组框） */
const ctx = reactive({ open: false, x: 0, y: 0, instanceId: '', noteId: '', frameId: '' })
const ctxSub = ref(false)

function closeCtx(): void {
  ctx.open = false
}

/** 绘制组框（拖拽矩形）——渲染用 client 坐标 */
const frameDraft = reactive({ active: false, x: 0, y: 0, w: 0, h: 0 })
let drawStartLocal: { x: number; y: number } | null = null

/** 拖动线号标签 → 手动调整走向（端点锚定不动） */
let routeDrag: {
  edge: Edge
  wireId: string
  startX: number
  startY: number
  midX: number
  midY: number
} | null = null

function snapVal(v: number): number {
  return ui.snapToGrid ? Math.round(v / GRID_SIZE) * GRID_SIZE : Math.round(v)
}

/** 组装视图选项（每次同步前取最新 UI 状态） */
function viewOptions(): TopoViewOptions {
  const warns = computeSoftWarnings(getDoc())
  ui.warnings = warns
  return {
    showWireNo: ui.showWireNo,
    showFlowArrows: ui.showFlowArrows,
    bundleView: ui.bundleView,
    signalFilter: ui.signalFilter,
    hiddenGroups: [...ui.hiddenGroups],
    searchTerm: ui.searchTerm,
    warnWireIds: warns.flatMap((w) => w.wireIds),
    selectedWireIds: [...ui.selection.wires],
    selectedBundleIds: [...ui.selection.bundles],
  }
}

function resync(fit = false): void {
  if (!graph) return
  syncGraph(graph, getDoc(), viewOptions(), { fit })
  applySelectionVisuals()
}

/** 选中元素「悬浮」效果（无虚线框，容器加投影 class） */
function applySelectionVisuals(): void {
  if (!graph) return
  const sel = new Set([...ui.selection.instances, ...ui.selection.notes, ...ui.selection.frames])
  for (const node of graph.getNodes()) {
    const view = graph.findViewByCell(node)
    const el = (view as unknown as { container?: Element } | null)?.container
    if (!el) continue
    const data = (node.getData?.() ?? {}) as Record<string, unknown>
    const id =
      typeof data.instanceId === 'string'
        ? data.instanceId
        : typeof data.noteId === 'string'
          ? data.noteId
          : typeof data.frameId === 'string'
            ? data.frameId
            : null
    el.classList.toggle('rm-float', typeof id === 'string' && sel.has(id))
  }
}

// ---------------------------------------------------------------- 端口 hover tooltip

function hideTip(): void {
  tip.visible = false
}

function showTipAt(e: MouseEvent, title: string, lines: string[]): void {
  tip.visible = true
  tip.x = e.clientX + 14
  tip.y = e.clientY + 12
  tip.title = title
  tip.lines = lines
}

/** 从 DOM 元素反查端口 id（优先自绘 data 属性，其次 X6 port 属性） */
function portIdFromElement(el: EventTarget | null): string | null {
  if (!(el instanceof Element)) return null
  const withData = el.closest('[data-port-id]')
  if (withData) return withData.getAttribute('data-port-id')
  const portEl = el.closest('.x6-port')
  return portEl?.getAttribute('port') ?? portEl?.getAttribute('data-port') ?? null
}

// ---------------------------------------------------------------- 连线：写回 RMTopo

function guessSignalFromX6(end: { cell?: string | number; port?: string } | null): SignalType {
  if (!end || !end.cell || !end.port) return 'OTHER'
  const cellId = String(end.cell)
  if (end.port.startsWith(SOLDER_KEY_PREFIX)) {
    const label = end.port.slice(SOLDER_KEY_PREFIX.length)
    for (const w of Object.values(getDoc().wires)) {
      for (const ep of [w.from, w.to]) {
        if (ep.mode === 'solder' && ep.instanceId === cellId && ep.label === label) return ep.signalType
      }
    }
    return 'OTHER'
  }
  return instancePortDef(getDoc(), cellId, end.port)?.signalType ?? 'OTHER'
}

/** X6 端点 → WireEndpoint；拖到器件本体（无端口）时弹窗创建焊接点 */
async function buildWireEndpoint(
  end: { cell?: string | number; port?: string } | null,
  other: { cell?: string | number; port?: string } | null,
): Promise<WireEndpoint | null> {
  if (!end || !end.cell) return null
  const instanceId = String(end.cell)
  if (!getDoc().instances[instanceId]) return null
  if (end.port) {
    if (end.port.startsWith(SOLDER_KEY_PREFIX)) {
      const label = end.port.slice(SOLDER_KEY_PREFIX.length)
      // 已有焊接点：沿用该焊盘此前导线的信号类型，否则参考对端
      for (const w of Object.values(getDoc().wires)) {
        for (const ep of [w.from, w.to]) {
          if (ep.mode === 'solder' && ep.instanceId === instanceId && ep.label === label) {
            return { mode: 'solder', instanceId, label, signalType: ep.signalType }
          }
        }
      }
      return { mode: 'solder', instanceId, label, signalType: guessSignalFromX6(other) }
    }
    return { mode: 'port', instanceId, portId: end.port }
  }
  // 拖到器件本体 → 新建焊接点（P1 双模式端点），默认信号类型参考对端
  const doc = getDoc()
  const fallback = nextSolderLabel(doc, instanceId)
  const res = await promptSolderPad({ label: fallback, signalType: guessSignalFromX6(other) })
  if (!res) return null
  const label = res.label.trim() || fallback
  return { mode: 'solder', instanceId, label, signalType: res.signalType }
}

/** validateConnection 第一版只做提示不拦截：真正的规则提示在连接完成后 toast */
function checkConnectionRules(from: WireEndpoint, to: WireEndpoint): void {
  const doc = getDoc()
  const a = resolveEndpointSignalOf(from)
  const b = resolveEndpointSignalOf(to)
  if (!a || !b || a === b) return
  const pair = new Set([a, b])
  if (pair.has('POWER') && pair.has('GND')) {
    toast.warning(`电源直连 GND（POWER ↔ GND），请确认是否为供电回路`)
  } else if (pair.has('POWER')) {
    const other = a === 'POWER' ? b : a
    if (['CAN', 'I2C', 'PWM', 'UART'].includes(other)) {
      toast.warning(`信号线接入电源端口（POWER ↔ ${other}）`)
    } else {
      toast.info(`两端信号类型不一致：${a} ↔ ${b}`)
    }
  } else {
    toast.info(`两端信号类型不一致：${a} ↔ ${b}`)
  }
}

function resolveEndpointSignalOf(ep: WireEndpoint): SignalType | null {
  const doc = getDoc()
  if (ep.mode === 'solder') return ep.signalType
  return instancePortDef(doc, ep.instanceId, ep.portId)?.signalType ?? null
}

async function onEdgeConnected(args: { edge: Edge; isNew?: boolean }): Promise<void> {
  const edge = args.edge
  if (args.isNew === false) return
  const data = (edge.getData() ?? {}) as Record<string, unknown>
  if (!data.temp) return
  // 去重：同一手势的重复 mouseup 可能触发两次 edge:connected，
  // 在任何 await 之前同步打标，第二次进入直接返回
  if (data.handled) return
  edge.setData({ ...data, handled: true })
  const src = edge.getSource() as { cell?: string | number; port?: string }
  const tgt = edge.getTarget() as { cell?: string | number; port?: string }
  graph?.removeCell(edge)

  const from = await buildWireEndpoint(src, tgt)
  if (!from) return
  const to = await buildWireEndpoint(tgt, src)
  if (!to) return
  addWire(from, to)
  checkConnectionRules(from, to)
}

// ---------------------------------------------------------------- 删除 / 复制

function deleteCurrentSelection(): void {
  const s = ui.selection
  if (s.instances.length) removeInstances(s.instances)
  if (s.wires.length) removeWires(s.wires)
  if (s.notes.length) removeNotes(s.notes)
  if (s.bundles.length) removeBundles(s.bundles)
  if (s.frames.length) removeFrames(s.frames)
}

function copySelection(): void {
  ui.clipboard = [...ui.selection.instances]
  if (ui.clipboard.length) toast.info(`已复制 ${ui.clipboard.length} 个器件实例（Ctrl+V 粘贴，连带导线）`)
}

function pasteClipboard(): void {
  if (!ui.clipboard.length) return
  const created = duplicateInstances(ui.clipboard, 32, 32)
  if (created.length && graph && selection) {
    try {
      ;(selection as unknown as { select?: (cells: unknown[]) => void }).select?.(
        created.map((id) => graph!.getCellById(id)).filter(Boolean),
      )
    } catch {
      /* 选择失败不影响粘贴 */
    }
  }
}

// ---------------------------------------------------------------- 生命周期

onMounted(() => {
  try {
    mountEditor()
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('[X6Editor] 挂载失败：', err)
  }
})

function mountEditor(): void {
  registerRmShapes()
  const container = containerRef.value
  if (!container) return

  graph = new Graph({
    container,
    autoResize: true,
    background: { color: '#f8fafc' },
    grid: { visible: true, type: 'dot', size: GRID_SIZE, args: { color: '#cbd5e1', thickness: 1 } },
    panning: { enabled: true, eventTypes: ['rightMouseDown', 'middleMouseDown'] as never },
    mousewheel: {
      enabled: true,
      modifiers: [] as never,
      minScale: 0.2,
      maxScale: 3,
      factor: 1.1,
      zoomAt: 'pointer',
    } as never,
    connecting: {
      allowBlank: false,
      allowLoop: false,
      allowNode: true, // 允许拖到器件本体 → 创建「焊接点」连接
      allowPort: true,
      allowMulti: true, // 真实线束允许同端口多根线
      highlight: true,
      anchor: 'center',
      // 连接点精确落在端口圆心上（避免走线终点与端口错位）
      connectionPoint: 'anchor',
      // 第一版只提示不强制拦截（规则提示在 edge:connected 处理）
      validateConnection: () => true,
      createEdge: () =>
        graph!.createEdge({
          shape: 'edge',
          attrs: {
            line: { stroke: '#94a3b8', strokeWidth: 2, targetMarker: null, sourceMarker: null },
          },
          zIndex: 3,
          data: { temp: true },
        } as never),
    },
    highlighting: {
      portAvailable: { name: 'stroke', args: { attrs: { stroke: '#fa8c16', strokeWidth: 3 } } },
    } as never,
    // 电气节点是纯视觉元素：不可拖动
    interacting: ((view: { cell: { getData?: () => Record<string, unknown> } }) => ({
      nodeMovable: !((view.cell.getData?.() ?? {}) as Record<string, unknown>).junction,
    })) as never,
  })

  selection = new Selection({
    enabled: true,
    multiple: true,
    modifiers: ['ctrl', 'meta'] as never,
    rubberband: true,
    rubberNode: true,
    rubberEdge: true,
    // 选中不做大矩形框：器件以「悬浮」投影效果表达选中态（applySelectionVisuals），
    // 导线以线身光晕高亮（syncGraph 的 wrap 属性）
    showNodeSelectionBox: false,
    showEdgeSelectionBox: false,
  } as never)
  graph.use(selection)
  graph.use(new Keyboard({ global: true }))

  bindGraphEvents()
  bindGlobalKeys()

  // 主题联动：画布背景 + 网格颜色
  applyCanvasTheme()
  watch(isDark, () => applyCanvasTheme())

  // 拖拽放置（左侧组件库 → 画布）
  container.addEventListener('dragover', onDragOver)
  container.addEventListener('drop', onDrop)
  container.addEventListener('contextmenu', preventCtx)

  // 业务变更 → 重渲染
  onDocChangeUnsub = onDocChange((reason) => {
    if (reason === 'load' && selection) {
      try {
        ;(selection as unknown as { clean?: () => void }).clean?.()
      } catch {
        /* ignore */
      }
    }
    try {
      resync(reason === 'load')
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[X6Editor] 同步失败：', err)
    }
  })

  // 首次同步
  try {
    resync(true)
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('[X6Editor] 首次同步失败：', err)
  }

  registerEditorApi({
    fitView: () => {
      if (!graph) return
      try {
        graph.zoomToFit({ padding: 48, maxScale: 1.2 })
      } catch {
        /* ignore */
      }
      updateZoom()
    },
    zoomIn: () => {
      graph?.zoom(0.1)
      updateZoom()
    },
    zoomOut: () => {
      graph?.zoom(-0.1)
      updateZoom()
    },
    zoomReset: () => {
      graph?.zoomTo(1)
      graph?.centerContent()
      updateZoom()
    },
    locate: (ids: string[]) => locateCells(ids),
    addAtCenter: (compId: string) => addAtCenter(compId),
    exportSvg: () => exportSvgFile(),
    exportPng: () => exportPngFile(),
    clearSelection: () => {
      try {
        ;(selection as unknown as { clean?: () => void }).clean?.()
      } catch {
        /* ignore */
      }
    },
    copySelection,
    pasteClipboard,
    deleteSelection: deleteCurrentSelection,
    startFrameDraw,
  })
}

let onDocChangeUnsub: (() => void) | null = null

function updateZoom(): void {
  if (graph) ui.zoom = graph.zoom()
}

/** 画布主题：背景 + 网格颜色随暗黑模式切换 */
function applyCanvasTheme(): void {
  if (!graph) return
  try {
    graph.drawBackground({ color: isDark.value ? '#0b1220' : '#f8fafc' })
    ;(graph as unknown as { grid: { draw: (o: Record<string, unknown>) => void } }).grid.draw({
      visible: true,
      type: 'dot',
      size: GRID_SIZE,
      args: { color: isDark.value ? '#2b3a5c' : '#cbd5e1', thickness: 1 },
    })
  } catch {
    /* ignore */
  }
}

function preventCtx(e: Event): void {
  e.preventDefault()
}

function locateCells(ids: string[]): void {
  if (!graph) return
  for (const id of ids) {
    const cell = graph.getCellById(id)
    if (!cell) continue
    try {
      const g = graph as unknown as { centerCell?: (c: unknown) => void; centerContent: () => void }
      if (typeof g.centerCell === 'function') g.centerCell(cell)
      else g.centerContent()
    } catch {
      try {
        graph.centerContent()
      } catch {
        /* ignore */
      }
    }
    try {
      ;(selection as unknown as { select?: (cells: unknown[]) => void }).select?.([cell])
    } catch {
      /* ignore */
    }
    break
  }
}

function addAtCenter(compId: string): void {
  if (!graph) return
  const rect = containerRef.value?.getBoundingClientRect()
  if (!rect) return
  const p = graph.clientToLocal(rect.left + rect.width / 2, rect.top + rect.height / 2)
  const id = addInstance(compId, snapVal(p.x), snapVal(p.y))
  if (!id) toast.error(`组件定义不存在：${compId}`)
}

async function exportSvgFile(): Promise<void> {
  if (!graph) return
  try {
    const svg = await graphToSvgText(graph)
    downloadText(`${getDoc().meta.name || 'rmtopo'}.svg`, svg, 'image/svg+xml')
    toast.success('SVG 图纸导出成功')
  } catch (e) {
    toast.error(`SVG 导出失败：${(e as Error).message}`)
  }
}

async function exportPngFile(): Promise<void> {
  if (!graph) return
  try {
    const dataUrl = await graphToPngDataUrl(graph)
    downloadDataUrl(`${getDoc().meta.name || 'rmtopo'}.png`, dataUrl)
    toast.success('PNG 图纸导出成功')
  } catch (e) {
    toast.error(`PNG 导出失败：${(e as Error).message}`)
  }
}

// ---------------------------------------------------------------- 事件绑定

function bindGraphEvents(): void {
  const g = graph!

  // —— 选择写回 UI + 悬浮高亮（selection:changed 参数是 { added, removed, selected }）——
  g.on('selection:changed', ({ selected }: { selected: Node[] }) => {
    const s: SelectionState = { instances: [], wires: [], notes: [], bundles: [], frames: [] }
    for (const c of selected) {
      const data = (c.getData?.() ?? {}) as Record<string, unknown>
      if (typeof data.instanceId === 'string') s.instances.push(data.instanceId)
      else if (typeof data.noteId === 'string') s.notes.push(data.noteId)
      else if (typeof data.wireId === 'string') s.wires.push(data.wireId)
      else if (typeof data.bundleId === 'string') s.bundles.push(data.bundleId)
      else if (typeof data.frameId === 'string') s.frames.push(data.frameId)
    }
    ui.selection = s
    closeCtx()
    hideTip()
    // 重新同步以应用线身光晕等选中态
    resync()
  })

  // —— 拖拽移动写回 RMTopo（一次手势合并为一个撤销单元；组框随后自适应）——
  const pendingMoves: MoveItem[] = []
  const pendingSettles: string[] = []
  let moveTimer: ReturnType<typeof setTimeout> | undefined
  g.on('node:moved', ({ node }: { node: Node }) => {
    const data = (node.getData() ?? {}) as Record<string, unknown>
    const p = node.getPosition()
    const x = snapVal(p.x)
    const y = snapVal(p.y)
    node.setPosition(x, y)
    if (typeof data.instanceId === 'string') {
      pendingMoves.push({ kind: 'instance', id: data.instanceId, x, y })
      pendingSettles.push(data.instanceId)
    } else if (typeof data.noteId === 'string') {
      pendingMoves.push({ kind: 'note', id: data.noteId, x, y })
    } else if (typeof data.frameId === 'string') {
      // 组框：成员实例随框一起位移（单个撤销单元）
      moveFrame(data.frameId, x, y)
    }
    if (moveTimer) clearTimeout(moveTimer)
    moveTimer = setTimeout(() => {
      batchMove(pendingMoves.splice(0))
      // 组框自适应：吸收新拖入的组件 / 扩展框体 / 解除拖离成员
      for (const id of pendingSettles.splice(0)) settleInstanceInFrames(id)
    }, 30)
  })

  // —— 拖动线号标签调整走向（端点锚定不变）——
  g.on('edge:mousedown', ({ e, edge }: { e: MouseEvent; edge: Edge }) => {
    const t = e.target as Element | null
    if (!t || t.getAttribute('data-role') !== 'wireno') return
    const wireId = ((edge.getData() ?? {}) as Record<string, unknown>).wireId
    if (typeof wireId !== 'string') return
    const view = graph!.findViewByCell(edge) as unknown as
      | { getPointAtRatio?: (r: number) => { x: number; y: number } }
      | null
    const mid = view?.getPointAtRatio?.(0.5)
    routeDrag = {
      edge,
      wireId,
      startX: e.clientX,
      startY: e.clientY,
      midX: mid?.x ?? 0,
      midY: mid?.y ?? 0,
    }
  })

  // —— 双击线号位号 → 弹窗修改线号 ——
  g.on('edge:dblclick', async ({ e, edge }: { e: MouseEvent; edge: Edge }) => {
    const t = e.target as Element | null
    if (!t || t.getAttribute('data-role') !== 'wireno') return
    const wireId = ((edge.getData() ?? {}) as Record<string, unknown>).wireId
    if (typeof wireId !== 'string') return
    const wire = getDoc().wires[wireId]
    if (!wire) return
    const v = await promptText({ title: '修改线号', label: '线号', value: wire.wireNo })
    if (v === null) return
    updateWire(wireId, { wireNo: v.trim() })
  })

  // —— 连接完成 → RMTopo 新增导线 ——
  g.on('edge:connected', onEdgeConnected as never)

  // —— 束主干 hover：高亮内部导线；移出后整帧恢复（含选中态）——
  g.on('edge:mouseenter', ({ edge }: { edge: Edge }) => {
    const bId = ((edge.getData() ?? {}) as Record<string, unknown>).bundleId
    if (typeof bId === 'string') highlightBundleWires(g, getDoc(), bId, true, viewOptions())
  })
  g.on('edge:mouseleave', ({ edge }: { edge: Edge }) => {
    const bId = ((edge.getData() ?? {}) as Record<string, unknown>).bundleId
    if (typeof bId === 'string') resync()
  })

  // —— 右键上下文菜单（器件 → 编辑组件二级菜单；标注 / 组框 → 删除）——
  g.on('node:contextmenu', ({ e, node }: { e: MouseEvent; node: Node }) => {
    const data = (node.getData() ?? {}) as Record<string, unknown>
    if (
      typeof data.instanceId !== 'string' &&
      typeof data.noteId !== 'string' &&
      typeof data.frameId !== 'string'
    ) {
      return
    }
    ctx.open = true
    ctxSub.value = false
    ctx.x = e.clientX
    ctx.y = e.clientY
    ctx.instanceId = typeof data.instanceId === 'string' ? data.instanceId : ''
    ctx.noteId = typeof data.noteId === 'string' ? data.noteId : ''
    ctx.frameId = typeof data.frameId === 'string' ? data.frameId : ''
  })
  // —— 绘制组框：空白处按下开始，document 级 move/up 结束 ——
  g.on('blank:mousedown', ({ e, x, y }: { e: MouseEvent; x: number; y: number }) => {
    onBlankMouseDownForFrame(e, x, y)
  })
  document.addEventListener('mousemove', onFrameDrawMove)
  document.addEventListener('mouseup', onFrameDrawUp)

  g.on('blank:click', closeCtx)
  document.addEventListener('mousedown', onDocMouseDown)
  document.addEventListener('keydown', onDocKeyDownForCtx)
  document.addEventListener('mousemove', onRouteDragMove)
  document.addEventListener('mouseup', onRouteDragUp)
}

/** 拖动位号过程中实时改走线（仅视图层，松手写回 RMTopo） */
function onRouteDragMove(e: MouseEvent): void {
  if (!routeDrag || !graph) return
  const local = graph.clientToLocal(e.clientX, e.clientY)
  const startLocal = graph.clientToLocal(routeDrag.startX, routeDrag.startY)
  routeDrag.edge.setVertices([
    {
      x: Math.round(routeDrag.midX + (local.x - startLocal.x)),
      y: Math.round(routeDrag.midY + (local.y - startLocal.y)),
    },
  ] as never)
}

function onRouteDragUp(): void {
  if (!routeDrag) return
  const verts = routeDrag.edge
    .getVertices()
    .map((v) => ({ x: Math.round(v.x), y: Math.round(v.y) }))
  setWireRoute(routeDrag.wireId, verts)
  routeDrag = null
}

function onDocMouseDown(e: MouseEvent): void {
  if (!ctx.open) return
  // 菜单内部的 mousedown 不关闭，让 click 事件正常落到菜单项上
  const el = e.target as Element | null
  if (el?.closest('.ctx-menu')) return
  // 右键本身用于打开菜单，不关闭
  if (e.button !== 2) closeCtx()
}

function onDocKeyDownForCtx(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    if (drawStartLocal || ui.drawFrameMode) cancelFrameDraw()
    closeCtx()
  }
}

function ctxEditForInstance(): void {
  const inst = getDoc().instances[ctx.instanceId]
  if (!inst) return
  closeCtx()
  // 仅此实例：保存为新的 compId 变体并重绑该实例
  openComponentEditor(inst.compId, false, 'instance', ctx.instanceId)
}

function ctxEditForDoc(): void {
  const inst = getDoc().instances[ctx.instanceId]
  if (!inst) return
  closeCtx()
  // 全部同型组件（本文档）：编辑文档内定义
  openComponentEditor(inst.compId, false, 'doc')
}

function ctxDuplicate(): void {
  const id = ctx.instanceId
  if (!id) return
  closeCtx()
  const created = duplicateInstances([id])
  if (created.length) toast.success(`已复制实例（连带已接导线）`)
}

function ctxDelete(): void {
  closeCtx()
  if (ctx.instanceId) removeInstances([ctx.instanceId])
  else if (ctx.noteId) removeNotes([ctx.noteId])
  else if (ctx.frameId) removeFrames([ctx.frameId])
}

// ---------------------------------------------------------------- 组框：矩形绘制 + 自适应

/** 进入绘制模式（工具栏 / 菜单触发） */
function startFrameDraw(): void {
  ui.drawFrameMode = true
}

/** 绘制模式切换：光标 + 临时关闭框选橡皮筋（避免与绘制手势冲突） */
watch(
  () => ui.drawFrameMode,
  (on) => {
    const c = containerRef.value
    c?.classList.toggle('draw-frame', on)
    try {
      const s = selection as unknown as { enableRubberband?: () => void; disableRubberband?: () => void }
      if (on) s?.disableRubberband?.()
      else s?.enableRubberband?.()
    } catch {
      /* ignore */
    }
    if (!on) drawStartLocal = null
  },
)

/** 画布空白处按下 → 开始绘制组框矩形 */
function onBlankMouseDownForFrame(e: MouseEvent, x: number, y: number): void {
  if (!ui.drawFrameMode || !graph) return
  drawStartLocal = { x, y }
  frameDraft.active = true
  frameDraft.x = e.clientX
  frameDraft.y = e.clientY
  frameDraft.w = 0
  frameDraft.h = 0
  try {
    e.preventDefault()
  } catch {
    /* ignore */
  }
}

function onFrameDrawMove(e: MouseEvent): void {
  if (!drawStartLocal) return
  frameDraft.w = e.clientX - frameDraft.x
  frameDraft.h = e.clientY - frameDraft.y
}

function cancelFrameDraw(): void {
  drawStartLocal = null
  frameDraft.active = false
  ui.drawFrameMode = false
}

function onFrameDrawUp(e: MouseEvent): void {
  if (!drawStartLocal || !graph) return
  const start = drawStartLocal
  drawStartLocal = null
  frameDraft.active = false
  const endLocal = graph.clientToLocal(e.clientX, e.clientY)
  const x = Math.min(start.x, endLocal.x)
  const y = Math.min(start.y, endLocal.y)
  const w = Math.abs(endLocal.x - start.x)
  const h = Math.abs(endLocal.y - start.y)
  ui.drawFrameMode = false
  if (w < 30 || h < 30) return
  // 中心点落在绘制矩形内的实例 → 组框成员
  const doc = getDoc()
  const ids: string[] = []
  for (const inst of Object.values(doc.instances)) {
    const def = doc.components[inst.compId]
    const bw = def?.view.width ?? 150
    const bh = def?.view.height ?? 100
    const cx = inst.x + bw / 2
    const cy = inst.y + bh / 2
    if (cx > x && cx < x + w && cy > y && cy < y + h) ids.push(inst.id)
  }
  const n = Object.keys(doc.frames).length + 1
  createFrame(`组框 ${n}`, ids, { x: snapVal(x), y: snapVal(y), width: snapVal(w), height: snapVal(h) })
  toast.success(
    ids.length ? `已创建组框（含 ${ids.length} 个组件），拖动框体可整体移动` : '已创建空组框（拖组件进框会自动纳入并扩展框体）',
  )
}

function bindGlobalKeys(): void {
  const g = graph!
  const bind = (keys: string | string[], fn: () => void) => (g as unknown as { bindKey: (k: string | string[], f: () => void) => void }).bindKey(keys, fn)
  const typingInInput = (): boolean => {
    const el = document.activeElement
    const tag = el?.tagName?.toLowerCase()
    return tag === 'input' || tag === 'textarea' || tag === 'select' || (el as HTMLElement | null)?.isContentEditable === true
  }
  const guard = (fn: () => void) => () => {
    if (typingInInput()) return
    fn()
  }

  bind(['delete', 'backspace'], guard(deleteCurrentSelection))
  bind(['ctrl+z', 'meta+z'], guard(undo))
  bind(['ctrl+shift+z', 'meta+shift+z', 'ctrl+y'], guard(redo))
  bind(['ctrl+c', 'meta+c'], guard(copySelection))
  bind(['ctrl+v', 'meta+v'], guard(pasteClipboard))
}

// —— 组件库拖拽 ——
function onDragOver(e: DragEvent): void {
  e.preventDefault()
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
}

function onDrop(e: DragEvent): void {
  e.preventDefault()
  const compId = e.dataTransfer?.getData('text/rm-comp') || e.dataTransfer?.getData('text/plain')
  if (!compId || !graph) return
  const p = graph.clientToLocal(e.clientX, e.clientY)
  const id = addInstance(compId, snapVal(p.x), snapVal(p.y))
  if (!id) toast.error(`组件定义不存在：${compId}`)
  else settleInstanceInFrames(id) // 拖进组框 → 吸收为成员
}

// —— UI 开关变化 → 重渲染 ——
watch(
  () => [ui.showWireNo, ui.showFlowArrows, ui.bundleView, ui.signalFilter, ui.searchTerm, ui.hiddenGroups],
  () => resync(),
  { deep: true },
)

onBeforeUnmount(() => {
  onDocChangeUnsub?.()
  const container = containerRef.value
  if (container) {
    container.removeEventListener('dragover', onDragOver)
    container.removeEventListener('drop', onDrop)
    container.removeEventListener('contextmenu', preventCtx)
  }
  document.removeEventListener('mousedown', onDocMouseDown)
  document.removeEventListener('keydown', onDocKeyDownForCtx)
  document.removeEventListener('mousemove', onRouteDragMove)
  document.removeEventListener('mouseup', onRouteDragUp)
  document.removeEventListener('mousemove', onFrameDrawMove)
  document.removeEventListener('mouseup', onFrameDrawUp)
  unregisterEditorApi()
  graph?.dispose()
  graph = null
  selection = null
})
</script>

<template>
  <div class="x6-wrap">
    <div ref="containerRef" class="x6-container"></div>
    <div v-if="ui.drawFrameMode" class="draw-mode-badge">绘制组框：按住拖拽画出矩形（Esc 取消）</div>
    <div
      v-if="frameDraft.active"
      class="frame-draft"
      :style="{
        left: Math.min(frameDraft.x, frameDraft.x + frameDraft.w) + 'px',
        top: Math.min(frameDraft.y, frameDraft.y + frameDraft.h) + 'px',
        width: Math.abs(frameDraft.w) + 'px',
        height: Math.abs(frameDraft.h) + 'px',
      }"
    ></div>
    <div class="canvas-hint">
      滚轮缩放 · 右键拖拽平移 · 左键框选 · 从端口拖出连线（拖到器件本体可创建焊接点）· 点「组框」后在空白处拖拽绘制
    </div>
    <div v-if="tip.visible" class="port-tip" :style="{ left: tip.x + 'px', top: tip.y + 'px' }">
      <div class="tip-title">{{ tip.title }}</div>
      <div v-for="(l, i) in tip.lines" :key="i" class="tip-line">{{ l }}</div>
    </div>

    <!-- 右键上下文菜单 -->
    <div v-if="ctx.open" class="ctx-menu" :style="{ left: ctx.x + 'px', top: ctx.y + 'px' }">
      <template v-if="ctx.instanceId">
        <div class="ctx-item has-sub" @mouseenter="ctxSub = true" @mouseleave="ctxSub = false">
          ✎ 编辑组件
          <span class="sub-arrow">▸</span>
          <div v-if="ctxSub" class="ctx-sub">
            <button class="ctx-item" @click="ctxEditForInstance">仅用于此实例（生成变体）</button>
            <button class="ctx-item" @click="ctxEditForDoc">全部同型组件（本文档）</button>
          </div>
        </div>
        <button class="ctx-item" @click="ctxDuplicate">⧉ 复制实例（连带导线）</button>
        <div class="ctx-sep"></div>
        <button class="ctx-item danger" @click="ctxDelete">✕ 删除实例</button>
      </template>
      <template v-else-if="ctx.frameId">
        <button class="ctx-item danger" @click="ctxDelete">✕ 删除组框（组件保留）</button>
      </template>
      <template v-else-if="ctx.noteId">
        <button class="ctx-item danger" @click="ctxDelete">✕ 删除标注</button>
      </template>
    </div>
  </div>
</template>

<style scoped>
.x6-wrap {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
}
.x6-container {
  width: 100%;
  height: 100%;
}
/* 绘制组框模式 */
.x6-container.draw-frame {
  cursor: crosshair;
}
.draw-mode-badge {
  position: absolute;
  top: 10px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 30;
  font-size: 12px;
  color: var(--accent);
  background: color-mix(in srgb, var(--bg-panel) 88%, transparent);
  border: 1px solid var(--accent);
  border-radius: 999px;
  padding: 4px 14px;
  pointer-events: none;
}
.frame-draft {
  position: fixed;
  z-index: 29;
  border: 1.5px dashed var(--accent);
  background: color-mix(in srgb, var(--accent) 7%, transparent);
  border-radius: 10px;
  pointer-events: none;
}
.canvas-hint {
  position: absolute;
  left: 10px;
  bottom: 8px;
  font-size: 11px;
  color: var(--text-3);
  background: color-mix(in srgb, var(--bg-panel) 82%, transparent);
  padding: 3px 8px;
  border-radius: 6px;
  pointer-events: none;
}
.port-tip {
  position: fixed;
  z-index: 60;
  max-width: 260px;
  background: #0f172a;
  color: #f1f5f9;
  border-radius: 6px;
  padding: 7px 10px;
  font-size: 12px;
  pointer-events: none;
  box-shadow: 0 4px 14px rgba(15, 23, 42, 0.35);
}
.tip-title {
  font-weight: 700;
  margin-bottom: 3px;
}
.tip-line {
  color: #cbd5e1;
  line-height: 1.5;
}
.ctx-menu {
  position: fixed;
  z-index: 120;
  min-width: 190px;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: 8px;
  box-shadow: var(--shadow-panel);
  padding: 5px;
}
.ctx-item {
  display: block;
  width: 100%;
  text-align: left;
  border: none;
  background: none;
  padding: 7px 10px;
  font-size: 12px;
  border-radius: 6px;
  cursor: pointer;
  color: var(--text-1);
}
.ctx-item:hover {
  background: var(--bg-hover);
}
.ctx-item.primary {
  color: var(--accent);
  font-weight: 600;
}
.ctx-item.danger {
  color: #dc2626;
}
.ctx-item.has-sub {
  position: relative;
  color: var(--accent);
  font-weight: 600;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.sub-arrow {
  color: var(--text-3);
  font-size: 10px;
}
.ctx-sub {
  position: absolute;
  left: calc(100% + 2px);
  top: -6px;
  min-width: 190px;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: 8px;
  box-shadow: var(--shadow-panel);
  padding: 5px;
}
.ctx-sub .ctx-item {
  color: #1e293b;
  font-weight: 500;
  white-space: nowrap;
}
.ctx-sub .ctx-item:hover {
  background: #eff6ff;
  color: #1677ff;
}
.ctx-sep {
  height: 1px;
  background: var(--border-soft);
  margin: 4px 2px;
}
</style>
