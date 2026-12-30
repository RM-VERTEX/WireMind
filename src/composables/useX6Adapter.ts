/**
 * ============================================================
 * useX6Adapter — RMTopo <-> X6 Graph 两层转换（视图层）
 * ============================================================
 * @AI-CONTRACT 约束：
 * - X6 只是视图：syncGraph 以 RMTopo 为准做「调和式」同步（节点/边/端口/可见性）
 * - 焊接点（solder）在视图上渲染为节点底部动态端口：portKey = SOLDER_KEY_PREFIX + label
 * - 端口配色按信号类型；in/out 端口带小箭头标识
 * - 走线：90° 正交 + A* 避障（障碍 = 全部器件与标注，含起止器件自身，
 *   导线不会绕到组件背面 / 本体上穿过）；同一对端点的多根导线做扇出偏移
 * - 选中导线：不画大矩形选择框，直接在导线本体加光晕高亮（wrap 路径）
 * - Bundle 合并视图：内部导线淡化为细引线，主干粗线标注束名与线号
 */
import { Graph, type Cell, type Edge, type Node } from '@antv/x6'
import {
  SIGNAL_COLORS,
  SOLDER_KEY_PREFIX,
  solderPortKey,
  type ComponentDef,
  type ImageRegion,
  type PortSide,
  type RMTopo,
  type Bundle,
  type ModuleInstance,
  type Note,
  type PortDef,
  type SignalType,
  type TopoFrame,
  type Wire,
  type WireEndpoint,
} from '../types/rmtopo'
import { resolveWireSignal, instancePortDef } from './useRmtopo'

/** 网格 / 吸附基准（px） */
export const GRID_SIZE = 10

export interface TopoViewOptions {
  showWireNo: boolean
  showFlowArrows: boolean
  /** 全局 bundle 合并视图开关 */
  bundleView: boolean
  /** 'all' | 'power' | SignalType */
  signalFilter: string
  /** 隐藏的分组标签集合（'' 表示未分组） */
  hiddenGroups: string[]
  searchTerm: string
  /** 有软校验警告的导线 id */
  warnWireIds: string[]
  /** 当前选中的导线 / 束主干（用于高亮线身） */
  selectedWireIds: string[]
  selectedBundleIds: string[]
}

/**
 * 确定性正交布线（A* 避障，替代早期「通道候选」方案）：
 * - 端口沿法线引出（含图片区域端口穿出主体的引脚段）→ 扇出偏移 → A* 网格搜索
 * - 障碍 = 全部器件 / 标注包围盒（外扩避让），包含起止器件自身 ——
 *   导线不再从组件「背面 / 本体」上穿过
 * - 转角代价让路径尽量走直线，失败自动降级为经典 L / Z 形走线
 * - 起止点在端口轴线上构造，与端口圆点精确对齐；连接器仍用 rounded 圆角
 */
const WIRE_ROUTER = { name: 'normal' } as const
const CONNECTOR = { name: 'rounded', args: { radius: 6 } } as const
/** 端口法线引出长度与同对器件多线扇出间距 */
const LEAD = 20
const FAN_GAP = 10

/** A* 搜索网格步长（与吸附网格一致，保证走线落在格点上） */
const A_STAR_STEP = GRID_SIZE
/** 障碍外扩（器件描边 + 视觉间隙） */
const OBSTACLE_INFLATE = 7
/** 转角代价（越大越倾向直线） */
const TURN_COST = 14
/** 搜索窗口 = 起止点包围盒向四周外扩 */
const WINDOW_MARGIN = 150
const WINDOW_MARGIN_WIDE = 340
const MAX_POPS = 24000

interface Pt {
  x: number
  y: number
}

/** 各边端口的方向小箭头（in = 指向器件内部；out = 指向外部） */
const ARROW_D: Record<PortSide, { in: string; out: string }> = {
  left: { in: 'M -13 -4 L -6 0 L -13 4 Z', out: 'M -13 -4 L -20 0 L -13 4 Z' },
  right: { in: 'M 13 -4 L 6 0 L 13 4 Z', out: 'M 6 -4 L 13 0 L 6 4 Z' },
  top: { in: 'M -4 -13 L 0 -6 L 4 -13 Z', out: 'M -4 13 L 0 6 L 4 13 Z' },
  bottom: { in: 'M -4 13 L 0 6 L 4 13 Z', out: 'M -4 -13 L 0 -6 L 4 -13 Z' },
}

let registered = false

/** 注册自定义节点 shape（只执行一次） */
export function registerRmShapes(): void {
  if (registered) return
  registered = true

  // 器件实例节点：主体 + 图片（图片组件）+ 名称 + 组件名；端口由实例创建时动态配置
  Graph.registerNode(
    'rm-module',
    {
      inherit: 'rect',
      markup: [
        { tagName: 'rect', selector: 'body' },
        { tagName: 'image', selector: 'img' },
        { tagName: 'text', selector: 'name' },
        { tagName: 'text', selector: 'sub' },
      ],
      attrs: {
        body: { fill: '#e5e7eb', stroke: '#111827', strokeWidth: 1.5, rx: 10, ry: 10 },
        img: { display: 'none' },
        name: {
          refX: '50%',
          refY: '42%',
          textAnchor: 'middle',
          fill: '#111827',
          fontSize: 15,
          fontWeight: 800,
        },
        sub: {
          refX: '50%',
          refY: '58%',
          textAnchor: 'middle',
          fill: '#6b7280',
          fontSize: 11,
        },
      },
    },
    true,
  )

  // 自由文本标注节点
  Graph.registerNode(
    'rm-note',
    {
      inherit: 'rect',
      attrs: {
        body: { fill: '#ffffff', stroke: '#fa8c16', strokeWidth: 1.5, rx: 6, ry: 6 },
        label: {
          refX: 10,
          refY: 8,
          fill: '#fa8c16',
          fontSize: 12,
          textAnchor: 'start',
          textWrap: { width: 168, height: 56, ellipsis: true },
        },
      },
    },
    true,
  )

  // 组框（v1.2.0）：虚线容器，成员实例随框移动
  Graph.registerNode(
    'rm-frame',
    {
      inherit: 'rect',
      markup: [
        { tagName: 'rect', selector: 'body' },
        { tagName: 'text', selector: 'frameTitle' },
      ],
      attrs: {
        body: {
          fill: 'rgba(36, 86, 230, 0.045)',
          stroke: '#93b4fd',
          strokeWidth: 1.5,
          strokeDasharray: '7 5',
          rx: 10,
          ry: 10,
        },
        frameTitle: {
          refX: 12,
          refY: 10,
          textAnchor: 'start',
          fill: '#5b7cd9',
          fontSize: 11,
          fontWeight: 700,
        },
      },
    },
    true,
  )

  // 电气节点（v1.2.0）：多根导线汇接在同一连接点时的实心节点圆点
  // （绘制在端口之上，用信号色填充 + 深色描边，读作「节点」标记）
  Graph.registerNode(
    'rm-junction',
    {
      inherit: 'rect',
      markup: [{ tagName: 'circle', selector: 'body' }],
      attrs: {
        body: {
          cx: 5,
          cy: 5,
          r: 4.5,
          fill: '#1e293b',
          stroke: '#1e293b',
          strokeWidth: 1.5,
        },
      },
    },
    true,
  )
}

/**
 * 端口所在边的解析：显式 side 优先，否则按 direction 推断（in→左，其余→右）。
 * 图片组件的区域端口不落在边上（走 region 分支）。
 */
function resolvePortSide(p: PortDef): PortSide {
  return p.side ?? ((p.direction ?? 'bidirectional') === 'in' ? 'left' : 'right')
}

/** 端口在某条边上的分布位置（相对节点左上角，吸附到网格）—— 渲染与布线共用 */
function portPositionOnSide(
  side: PortSide,
  index: number,
  count: number,
  w: number,
  h: number,
): { x: number; y: number } {
  const snap = (v: number): number => Math.round(v / GRID_SIZE) * GRID_SIZE
  if (side === 'left' || side === 'right') {
    const y = snap((h * (index + 1)) / (count + 1))
    return { x: side === 'left' ? 0 : w, y }
  }
  const x = snap((w * (index + 1)) / (count + 1))
  return { x, y: side === 'top' ? 0 : h }
}

/** 图片区域端口位置（像素，相对节点左上角）与向外法线（最近边） */
function regionPortPos(
  region: ImageRegion,
  w: number,
  h: number,
): { x: number; y: number; nx: number; ny: number } {
  const cx = (region.rx + region.rw / 2) * w
  const cy = (region.ry + region.rh / 2) * h
  const dl = cx
  const dr = w - cx
  const dt = cy
  const db = h - cy
  const m = Math.min(dl, dr, dt, db)
  if (m === dl) return { x: cx, y: cy, nx: -1, ny: 0 }
  if (m === dr) return { x: cx, y: cy, nx: 1, ny: 0 }
  if (m === dt) return { x: cx, y: cy, nx: 0, ny: -1 }
  return { x: cx, y: cy, nx: 0, ny: 1 }
}

/** 端口组定义：上下左右四边 + 焊接点（底部）+ 图片区域端口。
 * 位置布局统一走 absolute（每端口项自带 args.x/y，由 portPositionOnSide/region 计算，
 * 保证 X6 渲染位置与 portPoint 布线坐标严格一致）。 */
export function makePortGroups(): Record<string, unknown> {
  const portMarkup = [
    { tagName: 'path', selector: 'portArrow' },
    { tagName: 'circle', selector: 'portBody' },
    { tagName: 'text', selector: 'portText' },
  ]
  const dotAttrs = {
    magnet: true,
    r: 6,
    fill: '#8c8c8c',
    stroke: '#ffffff',
    strokeWidth: 1.5,
    cursor: 'crosshair',
  }
  // 端口文字放在组件内部：左→圆点右侧、右→圆点左侧、上→圆点下方、下→圆点上方
  const sideText: Record<PortSide, Record<string, unknown>> = {
    left: { fill: '#475569', fontSize: 9, textAnchor: 'start', x: 11, y: 3 },
    right: { fill: '#475569', fontSize: 9, textAnchor: 'end', x: -11, y: 3 },
    top: { fill: '#475569', fontSize: 9, textAnchor: 'middle', y: 14 },
    bottom: { fill: '#475569', fontSize: 9, textAnchor: 'middle', y: -5 },
  }
  const groups: Record<string, unknown> = {}
  for (const side of ['left', 'right', 'top', 'bottom'] as PortSide[]) {
    groups[side] = {
      position: { name: 'absolute' },
      markup: portMarkup,
      attrs: {
        portBody: { ...dotAttrs },
        portArrow: { fill: '#8c8c8c', stroke: 'none' },
        portText: sideText[side],
      },
    }
  }
  groups.pad = {
    position: { name: 'absolute' },
    markup: [
      { tagName: 'circle', selector: 'padBody' },
      { tagName: 'text', selector: 'padText' },
    ],
    attrs: {
      padBody: { magnet: true, r: 4.5, fill: '#0f172a', stroke: '#ffffff', strokeWidth: 1.2, cursor: 'crosshair' },
      padText: { fill: '#64748b', fontSize: 9, textAnchor: 'middle', y: -9 },
    },
  }
  groups.region = {
    position: { name: 'absolute' },
    markup: [
      { tagName: 'rect', selector: 'regionRect' },
      { tagName: 'circle', selector: 'portBody' },
      { tagName: 'text', selector: 'portText' },
    ],
    attrs: {
      // 区域框（虚线）：尺寸由端口项按归一化坐标 × 节点尺寸算出
      regionRect: {
        fill: 'rgba(22, 119, 255, 0.06)',
        stroke: '#1677ff',
        strokeWidth: 1,
        strokeDasharray: '3 2',
        rx: 2,
      },
      portBody: { ...dotAttrs },
      portText: { fill: '#475569', fontSize: 9, textAnchor: 'middle', y: 14 },
    },
  }
  return groups
}

interface PortItem {
  id: string
  group: string
  attrs: Record<string, Record<string, unknown>>
  /** absolute 布局坐标（相对节点左上角） */
  args: { x: number; y: number }
}

/**
 * 组件定义 → 端口项（不含焊接点）。
 * 组件编辑器（所见即所得预览）与画布渲染共用同一渲染路径；
 * selectedPortId 用于编辑器里「点选端口」高亮。
 * 端口位置：四边分布（吸附网格）或图片区域中心，与 portPoint 严格同源。
 */
export function buildDefPortItems(def: ComponentDef, selectedPortId?: string | null): PortItem[] {
  const items: PortItem[] = []
  const w = def.view.width
  const h = def.view.height
  // 各边端口序号（用于均匀分布）
  const sideSeq = new Map<PortSide, number>()
  for (const p of def.ports) {
    if (p.region) continue
    const side = resolvePortSide(p)
    sideSeq.set(side, (sideSeq.get(side) ?? 0) + 1)
  }
  const sideCount = new Map<PortSide, number>()
  for (const side of sideSeq.keys()) {
    sideCount.set(side, def.ports.filter((p) => !p.region && resolvePortSide(p) === side).length)
  }
  const sideCursor = new Map<PortSide, number>()
  for (const p of def.ports) {
    const color = SIGNAL_COLORS[p.signalType] ?? SIGNAL_COLORS.OTHER
    const dir = p.direction ?? 'bidirectional'
    const selected = selectedPortId === p.portId
    if (p.region) {
      // 图片区域端口：区域框 + 中心圆点
      const rp = regionPortPos(p.region, w, h)
      const rw = p.region.rw * w
      const rh = p.region.rh * h
      items.push({
        id: p.portId,
        group: 'region',
        args: { x: rp.x, y: rp.y },
        attrs: {
          regionRect: {
            x: -rw / 2,
            y: -rh / 2,
            width: rw,
            height: rh,
            stroke: selected ? '#fa8c16' : '#1677ff',
            fill: selected ? 'rgba(250, 140, 22, 0.10)' : 'rgba(22, 119, 255, 0.06)',
          },
          portBody: {
            fill: color,
            'data-port-id': p.portId,
            stroke: selected ? '#1677ff' : '#ffffff',
            strokeWidth: selected ? 2.5 : 1.5,
          },
          portText: {
            text: p.label,
            fill: selected ? '#1677ff' : '#475569',
            fontWeight: selected ? 700 : 400,
          },
        },
      })
      continue
    }
    const side = resolvePortSide(p)
    const idx = sideCursor.get(side) ?? 0
    sideCursor.set(side, idx + 1)
    const pos = portPositionOnSide(side, idx, sideCount.get(side) ?? 1, w, h)
    items.push({
      id: p.portId,
      group: side,
      args: pos,
      attrs: {
        portBody: {
          fill: color,
          'data-port-id': p.portId,
          stroke: selected ? '#1677ff' : '#ffffff',
          strokeWidth: selected ? 2.5 : 1.5,
        },
        portArrow: {
          display: dir === 'bidirectional' ? 'none' : 'block',
          fill: color,
          d: dir === 'in' ? ARROW_D[side].in : ARROW_D[side].out,
        },
        portText: {
          text: p.label,
          fill: selected ? '#1677ff' : '#475569',
          fontWeight: selected ? 700 : 400,
        },
      },
    })
  }
  return items
}

/** 实例端口项：组件端口 + 从导线端点推导出的焊接点（同名焊盘合并） */
export function buildPortItems(doc: RMTopo, inst: ModuleInstance): PortItem[] {
  const def = doc.components[inst.compId]
  const items: PortItem[] = def ? buildDefPortItems(def) : []
  const pads = collectSolderLabels(doc, inst.id)
  const w = def?.view.width ?? 150
  const h = def?.view.height ?? 100
  const snap = (v: number): number => Math.round(v / GRID_SIZE) * GRID_SIZE
  pads.forEach((label, i) => {
    items.push({
      id: solderPortKey(label),
      group: 'pad',
      args: { x: snap((w * (i + 1)) / (pads.length + 1)), y: h },
      attrs: {
        padBody: { 'data-port-id': solderPortKey(label) },
        padText: { text: label },
      },
    })
  })
  return items
}

/** 收集实例上被导线端点引用的焊接点名称（排序去重） */
function collectSolderLabels(doc: RMTopo, instanceId: string): string[] {
  const pads = new Set<string>()
  for (const w of Object.values(doc.wires)) {
    for (const ep of [w.from, w.to]) {
      if (ep.mode === 'solder' && ep.instanceId === instanceId) pads.add(ep.label)
    }
  }
  return [...pads].sort()
}

/** 节点主体属性（组件编辑器预览与画布共用）；图片组件以图片为主体渲染 */
export function moduleNodeAttrsFor(
  def: ComponentDef | undefined,
  label: string,
  highlighted: boolean,
): Record<string, unknown> {
  const image = def?.image
  if (image) {
    const w = def?.view.width ?? 200
    const h = def?.view.height ?? 150
    return {
      body: {
        fill: 'rgba(255, 255, 255, 0.92)',
        stroke: highlighted ? '#fa8c16' : '#111827',
        strokeWidth: highlighted ? 3 : 1.5,
        rx: 10,
        ry: 10,
      },
      img: {
        display: 'block',
        href: image.dataUrl,
        'xlink:href': image.dataUrl,
        x: 3,
        y: 3,
        width: Math.max(0, w - 6),
        height: Math.max(0, h - 6),
        preserveAspectRatio: 'none',
      },
      // 名称压在图片底部，白描边保证可读
      name: {
        text: label || def?.name || '未命名',
        fill: '#f8fafc',
        stroke: '#0f172a',
        strokeWidth: 3,
        paintOrder: 'stroke',
        fontSize: 12,
        fontWeight: 800,
        refY: '94%',
      },
      sub: { display: 'none', text: def?.name ?? '' },
    }
  }
  // 注意：setAttrs 是深合并，字段必须全量复位，避免图片态残留
  return {
    body: {
      fill: def?.view.fill ?? '#e5e7eb',
      stroke: highlighted ? '#fa8c16' : '#111827',
      strokeWidth: highlighted ? 3 : 1.5,
      rx: 10,
      ry: 10,
    },
    img: { display: 'none', href: '', 'xlink:href': '' },
    name: {
      text: label || def?.name || '未命名',
      fill: '#111827',
      stroke: 'none',
      strokeWidth: 0,
      paintOrder: 'normal',
      fontSize: 15,
      fontWeight: 800,
      refY: '42%',
    },
    sub: { display: 'block', text: def?.name ?? '' },
  }
}

function moduleNodeAttrs(doc: RMTopo, inst: ModuleInstance, highlighted: boolean): Record<string, unknown> {
  return moduleNodeAttrsFor(doc.components[inst.compId], inst.label, highlighted)
}

function noteNodeAttrs(note: Note, highlighted: boolean): Record<string, unknown> {
  return {
    body: { stroke: note.color, strokeWidth: highlighted ? 3 : 1.5 },
    label: { text: note.text, fill: note.color },
  }
}

/** WireEndpoint → X6 端点；引用缺失返回 null（导入校验应已拦截） */
function endpointToX6(doc: RMTopo, ep: WireEndpoint): { cell: string; port: string } | null {
  if (!doc.instances[ep.instanceId]) return null
  if (ep.mode === 'port') {
    const def = doc.components[doc.instances[ep.instanceId].compId]
    if (def && !def.ports.some((p) => p.portId === ep.portId)) return null
    return { cell: ep.instanceId, port: ep.portId }
  }
  return { cell: ep.instanceId, port: solderPortKey(ep.label) }
}

function nodeData(cell: Cell): Record<string, unknown> {
  return ((cell.getData?.() ?? {}) as Record<string, unknown>) || {}
}

// ---------------------------------------------------------------- 导线视图

interface WireEdgeState {
  faded: boolean
  highlighted: boolean
  warned: boolean
  selected: boolean
}

function wireEdgeAttrs(wire: Wire, st: WireEdgeState, showFlow: boolean): Record<string, unknown> {
  const stroke = wire.color || '#8c8c8c'
  const flow = showFlow ? (wire.flowDirection ?? 'none') : 'none'
  return {
    line: {
      connection: true,
      stroke,
      strokeWidth: st.faded ? 1 : st.highlighted || st.selected ? 3 : 2,
      opacity: st.faded ? 0.16 : 1,
      targetMarker: flow === 'forward' ? { name: 'classic', size: 9 } : null,
      sourceMarker: flow === 'reverse' ? { name: 'classic', size: 9 } : null,
      cursor: 'pointer',
    },
    // wrap 是 X6 边自带的加宽命中层；选中时借它画「光晕」高亮线身（不遮挡端口）
    wrap: {
      connection: true,
      stroke,
      strokeWidth: 11,
      opacity: st.selected && !st.faded ? 0.3 : 0,
      cursor: 'pointer',
    },
  }
}

function wireEdgeLabels(wire: Wire, st: WireEdgeState, showWireNo: boolean): unknown[] {
  const labels: unknown[] = []
  if (showWireNo && wire.wireNo && !st.faded) {
    labels.push({
      markup: [{ tagName: 'text', selector: 'label' }],
      attrs: {
        label: {
          text: wire.wireNo,
          // data-role 供「拖动改走向 / 双击改线号」识别位号元素
          'data-role': 'wireno',
          fill: st.highlighted || st.selected ? '#b45309' : '#334155',
          fontSize: 10,
          fontWeight: 700,
          stroke: '#ffffff',
          strokeWidth: 3,
          paintOrder: 'stroke',
        },
      },
      position: { distance: 0.42 },
    })
  }
  if (st.warned) {
    labels.push({
      markup: [{ tagName: 'text', selector: 'label' }],
      attrs: {
        label: { text: '⚠', fill: '#fa8c16', fontSize: 14, stroke: '#ffffff', strokeWidth: 3, paintOrder: 'stroke' },
      },
      position: { distance: 0.86 },
    })
  }
  return labels
}

// ---------------------------------------------------------------- 扇出（多线分流）

/**
 * 计算端口在画布上的实际坐标、向外法线与引出长度（lead = 穿出主体距离 + LEAD）。
 * 与 buildDefPortItems 的 absolute 端口布局严格同源（同分布函数 / 同网格吸附）。
 */
function portPoint(
  doc: RMTopo,
  ep: WireEndpoint,
): { x: number; y: number; nx: number; ny: number; lead: number } | null {
  const inst = doc.instances[ep.instanceId]
  if (!inst) return null
  const def = doc.components[inst.compId]
  if (!def) return null
  const w = def.view.width
  const h = def.view.height
  if (ep.mode === 'solder') {
    const pads = collectSolderLabels(doc, ep.instanceId)
    const idx = pads.indexOf(ep.label)
    if (idx < 0) return null
    const snap = (v: number): number => Math.round(v / GRID_SIZE) * GRID_SIZE
    return {
      x: inst.x + snap((w * (idx + 1)) / (pads.length + 1)),
      y: inst.y + h,
      nx: 0,
      ny: 1,
      lead: LEAD,
    }
  }
  const port = def.ports.find((p) => p.portId === ep.portId)
  if (!port) return null
  if (port.region) {
    // 图片区域端口：圆点在区域中心，引出段穿出图片主体再外伸 LEAD
    const rp = regionPortPos(port.region, w, h)
    const abs = { x: inst.x + rp.x, y: inst.y + rp.y }
    // 沿法线到主体边界的距离
    const exit =
      rp.nx !== 0
        ? rp.nx < 0
          ? abs.x - inst.x
          : inst.x + w - abs.x
        : rp.ny < 0
          ? abs.y - inst.y
          : inst.y + h - abs.y
    return { ...abs, nx: rp.nx, ny: rp.ny, lead: Math.max(exit, 0) + LEAD }
  }
  const side = resolvePortSide(port)
  const same = def.ports.filter((p) => !p.region && resolvePortSide(p) === side)
  const idx = same.findIndex((p) => p.portId === ep.portId)
  if (idx < 0) return null
  const pos = portPositionOnSide(side, idx, same.length, w, h)
  const normals: Record<PortSide, { nx: number; ny: number }> = {
    left: { nx: -1, ny: 0 },
    right: { nx: 1, ny: 0 },
    top: { nx: 0, ny: -1 },
    bottom: { nx: 0, ny: 1 },
  }
  const n = normals[side]
  return { x: inst.x + pos.x, y: inst.y + pos.y, nx: n.nx, ny: n.ny, lead: LEAD }
}

/**
 * 同一对「器件」（无向，不限端口）挂多根导线时，组内按起点端口位置排序，
 * 每根线获得扇出偏移，走线互相平行不重合。
 */
function buildFanIndex(doc: RMTopo): Map<string, { index: number; total: number }> {
  const groups = new Map<string, Wire[]>()
  for (const w of Object.values(doc.wires)) {
    const key = [w.from.instanceId, w.to.instanceId].sort().join('#')
    const arr = groups.get(key) ?? []
    arr.push(w)
    groups.set(key, arr)
  }
  const map = new Map<string, { index: number; total: number }>()
  for (const arr of groups.values()) {
    if (arr.length <= 1) continue
    const sorted = [...arr].sort((a, b) => {
      const ya = portPoint(doc, a.from)?.y ?? 0
      const yb = portPoint(doc, b.from)?.y ?? 0
      return ya - yb
    })
    sorted.forEach((w, i) => map.set(w.id, { index: i, total: sorted.length }))
  }
  return map
}

// ---------------------------------------------------------------- 确定性正交布线（A* 避障）

/** 端点引出信息：port=端口点；p1=沿法线引出点；p1b=垂直扇出偏移后；axis/sign 描述法线 */
interface LeadInfo {
  port: Pt
  p1: Pt
  p1b: Pt
  axis: 'h' | 'v'
  sign: number
}

function leadInfo(doc: RMTopo, ep: WireEndpoint, off: number): LeadInfo | null {
  const pp = portPoint(doc, ep)
  if (!pp) return null
  if (pp.nx !== 0) {
    const p1 = { x: pp.x + pp.nx * pp.lead, y: pp.y }
    return { port: { x: pp.x, y: pp.y }, p1, p1b: { x: p1.x, y: p1.y + off }, axis: 'h', sign: pp.nx }
  }
  const p1 = { x: pp.x, y: pp.y + pp.ny * pp.lead }
  return { port: { x: pp.x, y: pp.y }, p1, p1b: { x: p1.x + off, y: p1.y }, axis: 'v', sign: pp.ny }
}

/** 去除相邻重复点与共线中间点 */
function tidyPoints(pts: Pt[]): Pt[] {
  const out: Pt[] = []
  for (const p of pts) {
    const last = out[out.length - 1]
    if (!last || last.x !== p.x || last.y !== p.y) out.push(p)
  }
  for (let i = out.length - 2; i >= 1; i--) {
    const a = out[i - 1]
    const m = out[i]
    const b = out[i + 1]
    if ((a.x === m.x && m.x === b.x) || (a.y === m.y && m.y === b.y)) out.splice(i, 1)
  }
  return out
}

function segHitsRect(p: Pt, q: Pt, r: { x: number; y: number; w: number; h: number }): boolean {
  const minX = Math.min(p.x, q.x)
  const maxX = Math.max(p.x, q.x)
  const minY = Math.min(p.y, q.y)
  const maxY = Math.max(p.y, q.y)
  return minX <= r.x + r.w && maxX >= r.x && minY <= r.y + r.h && maxY >= r.y
}

/** 走线是否穿过第三方器件（不含两端自身器件；外扩 3px）—— 仅降级走线使用 */
function routeHitsNodes(
  doc: RMTopo,
  wire: Wire,
  route: Pt[],
  boxes: Map<string, { x: number; y: number; w: number; h: number }>,
): boolean {
  const full = [leadInfo(doc, wire.from, 0)?.port, ...route, leadInfo(doc, wire.to, 0)?.port].filter(
    (p): p is Pt => !!p,
  )
  const skip = new Set([wire.from.instanceId, wire.to.instanceId])
  for (const [iid, box] of boxes) {
    if (skip.has(iid)) continue
    const inflated = { x: box.x - 3, y: box.y - 3, w: box.w + 6, h: box.h + 6 }
    for (let i = 0; i < full.length - 1; i++) {
      if (segHitsRect(full[i], full[i + 1], inflated)) return true
    }
  }
  return false
}

// —— A* 网格搜索（障碍 = 全部器件 / 标注包围盒，含起止器件自身）——

interface ObstacleBox {
  x: number
  y: number
  w: number
  h: number
}

/** 走线缓存：同一几何布局不重复搜索（选择高亮等重渲染零成本） */
const routeCache = new Map<string, Pt[] | null>()

function boxesFingerprint(boxes: Map<string, ObstacleBox>): string {
  const parts: string[] = []
  for (const [id, b] of boxes) {
    parts.push(`${id}:${Math.round(b.x)},${Math.round(b.y)},${Math.round(b.w)},${Math.round(b.h)}`)
  }
  return parts.sort().join('|')
}

/** 二叉最小堆（f 相同按入队序号，保证确定性） */
interface HeapItem {
  f: number
  g: number
  cx: number
  cy: number
  dir: number
  seq: number
}

function heapPush(h: HeapItem[], it: HeapItem): void {
  h.push(it)
  let i = h.length - 1
  while (i > 0) {
    const p = (i - 1) >> 1
    if (h[p].f <= h[i].f) break
    ;[h[p], h[i]] = [h[i], h[p]]
    i = p
  }
}

function heapPop(h: HeapItem[]): HeapItem | undefined {
  if (!h.length) return undefined
  const top = h[0]
  const last = h.pop()!
  if (h.length) {
    h[0] = last
    let i = 0
    for (;;) {
      const l = i * 2 + 1
      const r = l + 1
      let m = i
      if (l < h.length && (h[l].f < h[m].f || (h[l].f === h[m].f && h[l].seq < h[m].seq))) m = l
      if (r < h.length && (h[r].f < h[m].f || (h[r].f === h[m].f && h[r].seq < h[m].seq))) m = r
      if (m === i) break
      ;[h[m], h[i]] = [h[i], h[m]]
      i = m
    }
  }
  return top
}

interface AStarGrid {
  minX: number
  minY: number
  cols: number
  rows: number
  blocked: Uint8Array
}

/** 构建搜索网格：起止点包围盒外扩 margin；障碍外扩 OBSTACLE_INFLATE 后标记格点 */
function buildAStarGrid(
  start: Pt,
  end: Pt,
  boxes: Map<string, ObstacleBox>,
  margin: number,
): AStarGrid {
  const minX = Math.floor((Math.min(start.x, end.x) - margin) / A_STAR_STEP) * A_STAR_STEP
  const minY = Math.floor((Math.min(start.y, end.y) - margin) / A_STAR_STEP) * A_STAR_STEP
  const maxX = Math.ceil((Math.max(start.x, end.x) + margin) / A_STAR_STEP) * A_STAR_STEP
  const maxY = Math.ceil((Math.max(start.y, end.y) + margin) / A_STAR_STEP) * A_STAR_STEP
  const cols = Math.max(1, Math.round((maxX - minX) / A_STAR_STEP) + 1)
  const rows = Math.max(1, Math.round((maxY - minY) / A_STAR_STEP) + 1)
  const blocked = new Uint8Array(cols * rows)
  for (const b of boxes.values()) {
    const fx = b.x - OBSTACLE_INFLATE
    const fy = b.y - OBSTACLE_INFLATE
    const fx2 = b.x + b.w + OBSTACLE_INFLATE
    const fy2 = b.y + b.h + OBSTACLE_INFLATE
    const cxLo = Math.max(0, Math.floor((fx - minX) / A_STAR_STEP) + 1)
    const cxHi = Math.min(cols - 1, Math.ceil((fx2 - minX) / A_STAR_STEP) - 1)
    const cyLo = Math.max(0, Math.floor((fy - minY) / A_STAR_STEP) + 1)
    const cyHi = Math.min(rows - 1, Math.ceil((fy2 - minY) / A_STAR_STEP) - 1)
    for (let cy = cyLo; cy <= cyHi; cy++) {
      for (let cx = cxLo; cx <= cxHi; cx++) blocked[cy * cols + cx] = 1
    }
  }
  return { minX, minY, cols, rows, blocked }
}

const ASTAR_DIRS: Array<{ dx: number; dy: number }> = [
  { dx: 1, dy: 0 },
  { dx: -1, dy: 0 },
  { dx: 0, dy: 1 },
  { dx: 0, dy: -1 },
]

/** A* 搜索（状态 = 格点 × 进入方向；转角加代价） */
function astarSearch(grid: AStarGrid, start: Pt, end: Pt): Pt[] | null {
  const { minX, minY, cols, rows, blocked } = grid
  const snapPt = (p: Pt): { cx: number; cy: number } => ({
    cx: Math.max(0, Math.min(cols - 1, Math.round((Math.round(p.x / A_STAR_STEP) * A_STAR_STEP - minX) / A_STAR_STEP))),
    cy: Math.max(0, Math.min(rows - 1, Math.round((Math.round(p.y / A_STAR_STEP) * A_STAR_STEP - minY) / A_STAR_STEP))),
  })
  const s = snapPt(start)
  const e = snapPt(end)
  const N = cols * rows
  const g = new Float64Array(N * 5).fill(Infinity)
  const parent = new Int32Array(N * 5).fill(-1)
  // 起止格点允许（引出点可贴近自身器件）
  blocked[s.cy * cols + s.cx] = 0
  blocked[e.cy * cols + e.cx] = 0
  const heur = (cx: number, cy: number): number =>
    (Math.abs(cx - e.cx) + Math.abs(cy - e.cy)) * A_STAR_STEP
  const heap: HeapItem[] = []
  let seq = 0
  const startState = (s.cy * cols + s.cx) * 5
  g[startState] = 0
  heapPush(heap, { f: heur(s.cx, s.cy), g: 0, cx: s.cx, cy: s.cy, dir: 0, seq: seq++ })
  let pops = 0
  while (heap.length) {
    const it = heapPop(heap)!
    const state = (it.cy * cols + it.cx) * 5 + it.dir
    if (it.g > g[state]) continue // 过期堆项
    if (it.cx === e.cx && it.cy === e.cy) {
      // 回溯路径（state = (cy*cols + cx)*5 + dir → 格点序列）
      const cells: Array<{ cx: number; cy: number }> = []
      let cur = state
      while (cur >= 0) {
        const cellIdx = Math.floor(cur / 5)
        cells.push({ cx: cellIdx % cols, cy: Math.floor(cellIdx / cols) })
        cur = parent[cur]
      }
      cells.reverse()
      const pts = cells.map((c) => ({ x: minX + c.cx * A_STAR_STEP, y: minY + c.cy * A_STAR_STEP }))
      // 端点用精确坐标（吸附关闭时 p1b 可能偏离格点 ≤5px）
      if (pts.length >= 2) {
        pts[0] = { x: start.x, y: start.y }
        pts[pts.length - 1] = { x: end.x, y: end.y }
        return pts
      }
      // 起止落在同一格点：直接两点连线（<10px，圆角连接器下不可见差异）
      return [{ x: start.x, y: start.y }, { x: end.x, y: end.y }]
    }
    if (++pops > MAX_POPS) return null
    for (let d = 1; d <= 4; d++) {
      const { dx, dy } = ASTAR_DIRS[d - 1]
      const nx = it.cx + dx
      const ny = it.cy + dy
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue
      if (blocked[ny * cols + nx]) continue
      const turn = it.dir !== 0 && it.dir !== d ? TURN_COST : 0
      const ng = it.g + A_STAR_STEP + turn
      const nstate = (ny * cols + nx) * 5 + d
      if (ng < g[nstate]) {
        g[nstate] = ng
        parent[nstate] = state
        heapPush(heap, { f: ng + heur(nx, ny), g: ng, cx: nx, cy: ny, dir: d, seq: seq++ })
      }
    }
  }
  return null
}

/** A* 主入口：先常规窗口，失败放宽窗口重试 */
function aStarRoute(start: Pt, end: Pt, boxes: Map<string, ObstacleBox>): Pt[] | null {
  for (const margin of [WINDOW_MARGIN, WINDOW_MARGIN_WIDE]) {
    const grid = buildAStarGrid(start, end, boxes, margin)
    const path = astarSearch(grid, start, end)
    if (path && path.length >= 2) return path
  }
  return null
}

/** 降级走线：A* 失败（罕见）时的经典 Z / L 形（通道约束在器件引出侧之间） */
function fallbackRoute(
  doc: RMTopo,
  wire: Wire,
  A: LeadInfo,
  B: LeadInfo,
  off: number,
  boxes: Map<string, ObstacleBox>,
): Pt[] {
  const tryCandidates = (cands: number[], build: (c: number) => Pt[]): Pt[] => {
    let first: Pt[] | null = null
    for (const c of cands) {
      const route = build(c)
      if (!first) first = route
      if (!routeHitsNodes(doc, wire, route, boxes)) return route
    }
    return first ?? []
  }
  if (A.axis === 'h' && B.axis === 'h') {
    const lo = Math.max(A.sign === 1 ? A.p1.x : -Infinity, B.sign === 1 ? B.p1.x : -Infinity)
    const hi = Math.min(A.sign === -1 ? A.p1.x : Infinity, B.sign === -1 ? B.p1.x : Infinity)
    let base: number
    if (lo <= hi) base = Math.round(Math.min(Math.max((A.p1.x + B.p1.x) / 2, lo), hi))
    else if (A.sign === 1 && B.sign === 1) base = Math.round(Math.max(A.p1.x, B.p1.x) + LEAD + Math.abs(off))
    else base = Math.round(Math.min(A.p1.x, B.p1.x) - LEAD - Math.abs(off))
    return tryCandidates(
      [base, base - 22, base + 22, base - 44, base + 44, base - 66, base + 66],
      (c) => tidyPoints([A.p1, A.p1b, { x: c, y: A.p1b.y }, { x: c, y: B.p1b.y }, B.p1b, B.p1]),
    )
  }
  if (A.axis === 'v' && B.axis === 'v') {
    const lo = Math.max(A.sign === 1 ? A.p1.y : -Infinity, B.sign === 1 ? B.p1.y : -Infinity)
    const hi = Math.min(A.sign === -1 ? A.p1.y : Infinity, B.sign === -1 ? B.p1.y : Infinity)
    let base: number
    if (lo <= hi) base = Math.round(Math.min(Math.max((A.p1.y + B.p1.y) / 2, lo), hi))
    else if (A.sign === 1 && B.sign === 1) base = Math.round(Math.max(A.p1.y, B.p1.y) + LEAD + Math.abs(off))
    else base = Math.round(Math.min(A.p1.y, B.p1.y) - LEAD - Math.abs(off))
    return tryCandidates(
      [base, base - 22, base + 22, base - 44, base + 44, base - 66, base + 66],
      (c) => tidyPoints([A.p1, A.p1b, { x: A.p1b.x, y: c }, { x: B.p1b.x, y: c }, B.p1b, B.p1]),
    )
  }
  if (A.axis === 'h' && B.axis === 'v') {
    return tidyPoints([A.p1, A.p1b, { x: B.p1b.x, y: A.p1b.y }, B.p1b, B.p1])
  }
  return tidyPoints([A.p1, A.p1b, { x: A.p1b.x, y: B.p1b.y }, B.p1b, B.p1])
}

/**
 * 计算一根导线的正交走线拐点（视图层；手动拐点 wire.view.vertices 优先）。
 * 形态：端口法线引出（含区域端口穿出图片的引脚段）→ 扇出偏移 → A* 避障 → 对端引入。
 */
function computeWireRoute(
  doc: RMTopo,
  wire: Wire,
  fan: { index: number; total: number } | null,
  boxes: Map<string, ObstacleBox>,
  boxesFp: string,
): Pt[] | null {
  const off = fan && fan.total > 1 ? (fan.index - (fan.total - 1) / 2) * FAN_GAP : 0
  const A = leadInfo(doc, wire.from, off)
  const B = leadInfo(doc, wire.to, off)
  if (!A || !B) return null
  const key = `${wire.id}|${Math.round(A.p1b.x)},${Math.round(A.p1b.y)}|${Math.round(B.p1b.x)},${Math.round(B.p1b.y)}|${boxesFp}`
  if (routeCache.has(key)) return routeCache.get(key) ?? null
  let pts: Pt[] | null
  const path = aStarRoute(A.p1b, B.p1b, boxes)
  if (path) {
    pts = tidyPoints([A.p1, A.p1b, ...path, B.p1b, B.p1])
  } else {
    pts = fallbackRoute(doc, wire, A, B, off, boxes)
  }
  if (routeCache.size > 600) routeCache.clear()
  routeCache.set(key, pts)
  return pts
}

// ---------------------------------------------------------------- Bundle 主干

export interface TrunkEndpoints {
  source: { cell: string; port: string }
  target: { cell: string; port: string }
  sourceInstance: string
  targetInstance: string
}

/** 计算束主干端点：取出现最多的 from / to（instance+port） */
export function computeBundleTrunkEndpoints(doc: RMTopo, bundle: Bundle): TrunkEndpoints | null {
  const wires = bundle.wireIds.map((id) => doc.wires[id]).filter((w): w is Wire => !!w)
  if (wires.length < 2) return null

  const dominant = (side: 'from' | 'to') => {
    const counts = new Map<string, { n: number; ep: WireEndpoint }>()
    for (const w of wires) {
      const ep = w[side]
      const key = `${ep.instanceId}|${ep.mode === 'port' ? ep.portId : ep.label}`
      const cur = counts.get(key) ?? { n: 0, ep }
      cur.n++
      counts.set(key, cur)
    }
    let best: { n: number; ep: WireEndpoint } | null = null
    for (const v of counts.values()) if (!best || v.n > best.n) best = v
    return best
  }
  const from = dominant('from')
  const to = dominant('to')
  if (!from || !to) return null
  return {
    source: { cell: from.ep.instanceId, port: from.ep.mode === 'port' ? from.ep.portId : solderPortKey(from.ep.label) },
    target: { cell: to.ep.instanceId, port: to.ep.mode === 'port' ? to.ep.portId : solderPortKey(to.ep.label) },
    sourceInstance: from.ep.instanceId,
    targetInstance: to.ep.instanceId,
  }
}

function trunkId(bundleId: string): string {
  return `bundle__${bundleId}`
}

// ---------------------------------------------------------------- 搜索匹配

export interface SearchMatches {
  instanceIds: Set<string>
  wireIds: Set<string>
  noteIds: Set<string>
}

/** 搜索：模块别名 / 组件名 / 料号 / 备注 / 分组；导线线号 / 端子 / 备注；标注文本 */
export function computeSearchMatches(doc: RMTopo, term: string): SearchMatches {
  const t = term.trim().toLowerCase()
  const res: SearchMatches = { instanceIds: new Set(), wireIds: new Set(), noteIds: new Set() }
  if (!t) return res
  for (const inst of Object.values(doc.instances)) {
    const def = doc.components[inst.compId]
    const hay = [inst.label, inst.note, inst.groupTag, def?.name, def?.partNo]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
    if (hay.includes(t)) res.instanceIds.add(inst.id)
  }
  for (const w of Object.values(doc.wires)) {
    const hay = [w.wireNo, w.remark, w.terminal, w.awg, w.color].filter(Boolean).join(' ').toLowerCase()
    if (hay.includes(t)) res.wireIds.add(w.id)
  }
  for (const n of Object.values(doc.notes)) {
    if (n.text.toLowerCase().includes(t)) res.noteIds.add(n.id)
  }
  return res
}

function buildBundleIndex(doc: RMTopo): Map<string, Bundle> {
  const map = new Map<string, Bundle>()
  for (const b of Object.values(doc.bundles)) {
    for (const wid of b.wireIds) map.set(wid, b)
  }
  return map
}

function matchFilter(signal: SignalType, filter: string): boolean {
  if (filter === 'all') return true
  if (filter === 'power') return signal === 'POWER' || signal === 'GND'
  return signal === filter
}

// ---------------------------------------------------------------- 节点 / 边调和

function ensureModuleNode(graph: Graph, doc: RMTopo, inst: ModuleInstance, highlighted: boolean): void {
  const def = doc.components[inst.compId]
  const items = buildPortItems(doc, inst)
  let node = graph.getCellById(inst.id) as Node | null
  if (node && node.shape !== 'rm-module') {
    graph.removeCell(node)
    node = null
  }
  const attrs = moduleNodeAttrs(doc, inst, highlighted)
  const width = def?.view.width ?? 150
  const height = def?.view.height ?? 100
  if (!node) {
    graph.addNode({
      shape: 'rm-module',
      id: inst.id,
      x: inst.x,
      y: inst.y,
      width,
      height,
      attrs,
      ports: { groups: makePortGroups(), items },
      data: { instanceId: inst.id, compId: inst.compId },
      zIndex: 10,
    } as never)
  } else {
    const pos = node.getPosition()
    if (Math.round(pos.x) !== Math.round(inst.x) || Math.round(pos.y) !== Math.round(inst.y)) {
      node.setPosition(inst.x, inst.y)
    }
    const size = node.getSize()
    if (size.width !== width || size.height !== height) node.setSize({ width, height })
    node.setAttrs(attrs as never)
    // 端口整体替换条件：id 或渲染参数（位置随尺寸 / 颜色 / 选中态）任一变化。
    // 用序列化签名比较；整体替换（而非 ports/items 局部路径），
    // 否则被删除的焊接点端口元素不会从 DOM 卸载。
    const itemsSig = JSON.stringify(items)
    const data = (node.getData() ?? {}) as Record<string, unknown>
    if (data.portsSig !== itemsSig) {
      node.prop('ports', { groups: makePortGroups(), items } as never)
      node.setData({ ...data, portsSig: itemsSig })
    }
  }
}

function ensureNoteNode(graph: Graph, note: Note, highlighted: boolean): void {
  let node = graph.getCellById(note.id) as Node | null
  if (node && node.shape !== 'rm-note') {
    graph.removeCell(node)
    node = null
  }
  const attrs = noteNodeAttrs(note, highlighted)
  if (!node) {
    graph.addNode({
      shape: 'rm-note',
      id: note.id,
      x: note.x,
      y: note.y,
      width: 190,
      height: 72,
      attrs,
      data: { noteId: note.id },
      zIndex: 20,
    } as never)
  } else {
    const pos = node.getPosition()
    if (Math.round(pos.x) !== Math.round(note.x) || Math.round(pos.y) !== Math.round(note.y)) {
      node.setPosition(note.x, note.y)
    }
    node.setAttrs(attrs as never)
  }
}

function ensureFrameNode(graph: Graph, frame: TopoFrame): void {
  let node = graph.getCellById(frame.id) as Node | null
  if (node && node.shape !== 'rm-frame') {
    graph.removeCell(node)
    node = null
  }
  const attrs = {
    frameTitle: { text: frame.title },
  }
  if (!node) {
    graph.addNode({
      shape: 'rm-frame',
      id: frame.id,
      x: frame.x,
      y: frame.y,
      width: frame.width,
      height: frame.height,
      attrs,
      data: { frameId: frame.id },
      zIndex: 1,
    } as never)
  } else {
    const pos = node.getPosition()
    if (Math.round(pos.x) !== Math.round(frame.x) || Math.round(pos.y) !== Math.round(frame.y)) {
      node.setPosition(frame.x, frame.y)
    }
    const size = node.getSize()
    if (size.width !== frame.width || size.height !== frame.height) {
      node.setSize({ width: frame.width, height: frame.height })
    }
    node.setAttrs(attrs as never)
  }
}

interface EnsureWireOptions {
  faded: boolean
  highlighted: boolean
  warned: boolean
  selected: boolean
  showWireNo: boolean
  showFlowArrows: boolean
  fan: { index: number; total: number } | null
  /** 全部实例包围盒（走线避障用） */
  boxes: Map<string, ObstacleBox>
  /** 包围盒指纹（走线缓存键） */
  boxesFp: string
}

function samePoints(a: Array<{ x: number; y: number }>, b: Array<{ x: number; y: number }>): boolean {
  return a.length === b.length && a.every((p, i) => p.x === b[i].x && p.y === b[i].y)
}

function ensureWireEdge(
  graph: Graph,
  doc: RMTopo,
  wire: Wire,
  source: { cell: string; port: string },
  target: { cell: string; port: string },
  opt: EnsureWireOptions,
): void {
  let edge = graph.getCellById(wire.id) as Edge | null
  if (edge && (edge.getData() ?? {}).wireId !== wire.id) {
    graph.removeCell(edge)
    edge = null
  }
  const attrs = wireEdgeAttrs(wire, opt, opt.showFlowArrows)
  const labels = wireEdgeLabels(wire, opt, opt.showWireNo)
  // 走线：手动（拖线号标签写入 view.vertices）优先，否则 A* 避障布线
  const manual = wire.view?.vertices?.length ? wire.view.vertices : null
  const vertices = manual ?? computeWireRoute(doc, wire, opt.fan, opt.boxes, opt.boxesFp)
  if (!edge) {
    edge = graph.addEdge({
      shape: 'edge',
      id: wire.id,
      source,
      target,
      attrs,
      labels,
      vertices: vertices ?? undefined,
      router: WIRE_ROUTER,
      connector: CONNECTOR,
      data: { wireId: wire.id },
      zIndex: 3,
    } as never)
  } else {
    const src = edge.getSource() as { cell?: string; port?: string }
    const tgt = edge.getTarget() as { cell?: string; port?: string }
    if (String(src.cell) !== source.cell || src.port !== source.port) edge.setSource(source as never)
    if (String(tgt.cell) !== target.cell || tgt.port !== target.port) edge.setTarget(target as never)
    edge.setAttrs(attrs as never)
    edge.setLabels(labels as never)
    const cur = edge.getVertices()
    const want = vertices ?? []
    if (!samePoints(cur, want)) edge.setVertices(want as never)
  }
}

function ensureTrunkEdge(
  graph: Graph,
  doc: RMTopo,
  bundle: Bundle,
  ends: TrunkEndpoints,
  selected: boolean,
  boxes: Map<string, ObstacleBox>,
  boxesFp: string,
): void {
  const id = trunkId(bundle.id)
  const wires = bundle.wireIds.map((wid) => doc.wires[wid]).filter((w): w is Wire => !!w)
  let edge = graph.getCellById(id) as Edge | null
  const attrs = {
    line: {
      connection: true,
      stroke: bundle.view.color,
      strokeWidth: selected ? bundle.view.strokeWidth + 1.5 : bundle.view.strokeWidth,
      opacity: 0.88,
      targetMarker: null,
      sourceMarker: null,
      cursor: 'pointer',
    },
    wrap: {
      connection: true,
      stroke: bundle.view.color,
      strokeWidth: bundle.view.strokeWidth + 6,
      opacity: selected ? 0.3 : 0,
      cursor: 'pointer',
    },
  }
  const labels = [
    {
      markup: [{ tagName: 'text', selector: 'label' }],
      attrs: {
        label: {
          text: `${bundle.name} ×${wires.length}`,
          fill: bundle.view.color,
          fontSize: 11,
          fontWeight: 700,
          stroke: '#ffffff',
          strokeWidth: 3,
          paintOrder: 'stroke',
        },
      },
      position: { distance: 0.5, offset: -12 },
    },
    {
      markup: [{ tagName: 'text', selector: 'label' }],
      attrs: {
        label: {
          text: wires.map((w) => w.wireNo).filter(Boolean).join(' / '),
          fill: '#64748b',
          fontSize: 9,
          stroke: '#ffffff',
          strokeWidth: 3,
          paintOrder: 'stroke',
        },
      },
      position: { distance: 0.5, offset: 14 },
    },
  ]
  if (edge && (edge.getData() ?? {}).bundleId !== bundle.id) {
    graph.removeCell(edge)
    edge = null
  }
  // 主干走线：与导线同一套确定性正交布线（无扇出偏移）
  const trunkWire: Wire = {
    id,
    from: ends.source.port.startsWith(SOLDER_KEY_PREFIX)
      ? { mode: 'solder', instanceId: ends.sourceInstance, label: ends.source.port.slice(SOLDER_KEY_PREFIX.length), signalType: 'OTHER' }
      : { mode: 'port', instanceId: ends.sourceInstance, portId: ends.source.port },
    to: ends.target.port.startsWith(SOLDER_KEY_PREFIX)
      ? { mode: 'solder', instanceId: ends.targetInstance, label: ends.target.port.slice(SOLDER_KEY_PREFIX.length), signalType: 'OTHER' }
      : { mode: 'port', instanceId: ends.targetInstance, portId: ends.target.port },
    wireNo: '',
    color: bundle.view.color,
    awg: '',
    terminal: '',
    twisted: false,
    shielded: false,
    remark: '',
  }
  const trunkVertices = computeWireRoute(doc, trunkWire, null, boxes, boxesFp)
  if (!edge) {
    graph.addEdge({
      shape: 'edge',
      id,
      source: ends.source,
      target: ends.target,
      attrs,
      labels,
      vertices: trunkVertices ?? undefined,
      router: WIRE_ROUTER,
      connector: CONNECTOR,
      data: { bundleId: bundle.id, sourceInstance: ends.sourceInstance, targetInstance: ends.targetInstance },
      zIndex: 2,
    } as never)
  } else {
    const src = edge.getSource() as { cell?: string; port?: string }
    const tgt = edge.getTarget() as { cell?: string; port?: string }
    if (String(src.cell) !== ends.source.cell || src.port !== ends.source.port) edge.setSource(ends.source as never)
    if (String(tgt.cell) !== ends.target.cell || tgt.port !== ends.target.port) edge.setTarget(ends.target as never)
    edge.setAttrs(attrs as never)
    edge.setLabels(labels as never)
    const cur = edge.getVertices()
    const want = trunkVertices ?? []
    if (!samePoints(cur, want)) edge.setVertices(want as never)
  }
}

// ---------------------------------------------------------------- 可见性

function applyVisibility(graph: Graph, doc: RMTopo, ui: TopoViewOptions): void {
  const hidden = new Set(ui.hiddenGroups)
  const instVisible = (instanceId: string): boolean => {
    const tag = doc.instances[instanceId]?.groupTag ?? ''
    return !hidden.has(tag)
  }
  const bundleIndex = buildBundleIndex(doc)

  for (const node of graph.getNodes()) {
    const data = nodeData(node)
    if (typeof data.instanceId === 'string') node.setVisible(instVisible(data.instanceId))
    else if (typeof data.noteId === 'string') node.setVisible(true)
  }
  for (const edge of graph.getEdges()) {
    const data = nodeData(edge)
    if (typeof data.wireId === 'string') {
      const w = doc.wires[data.wireId]
      if (!w) continue
      const faded = ui.bundleView && bundleIndex.get(w.id)?.view.showAsBundle === true
      const visible =
        instVisible(w.from.instanceId) &&
        instVisible(w.to.instanceId) &&
        matchFilter(resolveWireSignal(doc, w), ui.signalFilter)
      edge.setVisible(visible)
      edge.attr('line/opacity', visible && faded ? 0.16 : 1)
      edge.attr('line/strokeWidth', visible && faded ? 1 : 2)
    } else if (typeof data.bundleId === 'string') {
      const b = doc.bundles[data.bundleId]
      const visible =
        !!b &&
        b.view.showAsBundle &&
        ui.bundleView &&
        instVisible(String(data.sourceInstance ?? '')) &&
        instVisible(String(data.targetInstance ?? ''))
      edge.setVisible(visible)
    }
  }
}

// ---------------------------------------------------------------- 主同步入口

/**
 * 以 RMTopo 为准调和 X6 画布：节点、端口、导线、Bundle 主干、可见性、高亮。
 * @param opts.fit 同步后是否自适应居中（导入 / 撤销重置后使用）
 */
export function syncGraph(graph: Graph, doc: RMTopo, ui: TopoViewOptions, opts?: { fit?: boolean }): void {
  const warnIds = new Set(ui.warnWireIds)
  const selectedWires = new Set(ui.selectedWireIds)
  const selectedBundles = new Set(ui.selectedBundleIds)
  const search = ui.searchTerm.trim() ? computeSearchMatches(doc, ui.searchTerm) : null
  const fanIndex = buildFanIndex(doc)

  // 实例 + 标注包围盒（A* 避障障碍物；标注也不允许被走线穿过）
  const boxes = new Map<string, ObstacleBox>()
  for (const inst of Object.values(doc.instances)) {
    const def = doc.components[inst.compId]
    boxes.set(inst.id, {
      x: inst.x,
      y: inst.y,
      w: def?.view.width ?? 150,
      h: def?.view.height ?? 100,
    })
  }
  for (const note of Object.values(doc.notes)) {
    boxes.set(note.id, { x: note.x, y: note.y, w: 190, h: 72 })
  }
  const boxesFp = boxesFingerprint(boxes)

  // 1. 组框（最底层）+ 节点（实例 + 标注）
  const seen = new Set<string>()
  for (const frame of Object.values(doc.frames)) {
    seen.add(frame.id)
    ensureFrameNode(graph, frame)
  }
  for (const inst of Object.values(doc.instances)) {
    seen.add(inst.id)
    ensureModuleNode(graph, doc, inst, search?.instanceIds.has(inst.id) ?? false)
  }
  for (const note of Object.values(doc.notes)) {
    seen.add(note.id)
    ensureNoteNode(graph, note, search?.noteIds.has(note.id) ?? false)
  }
  for (const node of [...graph.getNodes()]) {
    if (node.shape === 'rm-junction') continue // 电气节点在步骤 4 单独调和
    const data = nodeData(node)
    const id =
      typeof data.instanceId === 'string'
        ? data.instanceId
        : typeof data.noteId === 'string'
          ? data.noteId
          : typeof data.frameId === 'string'
            ? data.frameId
            : null
    if (!id || !seen.has(id)) graph.removeCell(node)
  }

  // 2. 导线
  const bundleIndex = buildBundleIndex(doc)
  const seenWires = new Set<string>()
  for (const wire of Object.values(doc.wires)) {
    seenWires.add(wire.id)
    const source = endpointToX6(doc, wire.from)
    const target = endpointToX6(doc, wire.to)
    if (!source || !target) continue
    ensureWireEdge(graph, doc, wire, source, target, {
      faded: ui.bundleView && bundleIndex.get(wire.id)?.view.showAsBundle === true,
      highlighted: search?.wireIds.has(wire.id) ?? false,
      warned: warnIds.has(wire.id),
      selected: selectedWires.has(wire.id),
      showWireNo: ui.showWireNo,
      showFlowArrows: ui.showFlowArrows,
      fan: fanIndex.get(wire.id) ?? null,
      boxes,
      boxesFp,
    })
  }
  for (const edge of [...graph.getEdges()]) {
    const data = nodeData(edge)
    if (typeof data.wireId === 'string' && !seenWires.has(data.wireId)) graph.removeCell(edge)
  }

  // 3. Bundle 主干（合并视图开启且 showAsBundle 且 ≥2 根线）
  const seenTrunks = new Set<string>()
  if (ui.bundleView) {
    for (const bundle of Object.values(doc.bundles)) {
      if (!bundle.view.showAsBundle) continue
      const ends = computeBundleTrunkEndpoints(doc, bundle)
      if (!ends) continue
      seenTrunks.add(bundle.id)
      ensureTrunkEdge(graph, doc, bundle, ends, selectedBundles.has(bundle.id), boxes, boxesFp)
    }
  }
  for (const edge of [...graph.getEdges()]) {
    const data = nodeData(edge)
    if (typeof data.bundleId === 'string' && !seenTrunks.has(data.bundleId)) graph.removeCell(edge)
  }

  // 4. 电气节点：同一连接点（端口 / 焊盘）挂 ≥2 根导线时显示节点圆点
  const junctionEp = new Map<string, WireEndpoint>()
  const junctionCount = new Map<string, number>()
  for (const w of Object.values(doc.wires)) {
    for (const ep of [w.from, w.to]) {
      const key = `${ep.instanceId}|${ep.mode === 'port' ? `p:${ep.portId}` : `s:${ep.label}`}`
      junctionCount.set(key, (junctionCount.get(key) ?? 0) + 1)
      if (!junctionEp.has(key)) junctionEp.set(key, ep)
    }
  }
  const seenJunctions = new Set<string>()
  for (const [key, n] of junctionCount) {
    if (n < 2) continue
    const ep = junctionEp.get(key)!
    const pp = portPoint(doc, ep)
    if (!pp) continue
    const jid = `junction__${key.replace(/[^a-zA-Z0-9_-]/g, '_')}`
    seenJunctions.add(jid)
    const sig =
      ep.mode === 'solder'
        ? ep.signalType
        : instancePortDef(doc, ep.instanceId, ep.portId)?.signalType ?? 'OTHER'
    ensureJunctionNode(graph, jid, pp, SIGNAL_COLORS[sig] ?? SIGNAL_COLORS.OTHER)
  }
  for (const node of [...graph.getNodes()]) {
    if (node.shape === 'rm-junction' && !seenJunctions.has(node.id)) graph.removeCell(node)
  }

  // 5. 可见性 / 过滤
  applyVisibility(graph, doc, ui)

  if (opts?.fit) fitGraph(graph)
}

/** 电气节点：多根导线汇接在同一连接点时的实心节点圆点（信号色，绘制在端口之上） */
function ensureJunctionNode(graph: Graph, id: string, pp: { x: number; y: number }, color: string): void {
  let node = graph.getCellById(id) as Node | null
  if (node && node.shape !== 'rm-junction') {
    graph.removeCell(node)
    node = null
  }
  if (!node) {
    graph.addNode({
      shape: 'rm-junction',
      id,
      x: pp.x - 5,
      y: pp.y - 5,
      width: 10,
      height: 10,
      attrs: { body: { fill: color } },
      data: { junction: true },
      zIndex: 12,
    } as never)
  } else {
    const pos = node.getPosition()
    if (Math.round(pos.x) !== Math.round(pp.x - 5) || Math.round(pos.y) !== Math.round(pp.y - 5)) {
      node.setPosition(pp.x - 5, pp.y - 5)
    }
    node.setAttrs({ body: { fill: color } } as never)
  }
}

/** hover 束主干时高亮全部内部导线 */
export function highlightBundleWires(graph: Graph, doc: RMTopo, bundleId: string, on: boolean, ui: TopoViewOptions): void {
  const bundle = doc.bundles[bundleId]
  if (!bundle) return
  const faded = ui.bundleView && bundle.view.showAsBundle
  for (const wid of bundle.wireIds) {
    const edge = graph.getCellById(wid) as Edge | null
    if (!edge) continue
    if (on) {
      edge.attr('line/opacity', 1)
      edge.attr('line/strokeWidth', 2.5)
    } else {
      edge.attr('line/opacity', faded ? 0.16 : 1)
      edge.attr('line/strokeWidth', faded ? 1 : 2)
    }
  }
}

export function fitGraph(graph: Graph): void {
  try {
    if (graph.getCells().length > 0) {
      graph.zoomToFit({ padding: 48, maxScale: 1.2 })
    } else {
      graph.zoomTo(1)
      graph.centerContent()
    }
  } catch {
    /* ignore */
  }
}

/** X6 导出 API 兼容封装（Promise 风格，兼容回调风格） */
function callGraphExport(method: 'toSVG' | 'toPNG', graph: Graph, options: Record<string, unknown>): Promise<string> {
  return new Promise((resolve, reject) => {
    let done = false
    const finish = (data: string) => {
      if (!done) {
        done = true
        resolve(data)
      }
    }
    try {
      const fn = (graph as unknown as Record<string, ((...args: unknown[]) => unknown) | undefined>)[method]
      if (typeof fn !== 'function') {
        reject(new Error(`当前 X6 版本不支持 ${method} 导出`))
        return
      }
      const ret = fn.call(graph, options, (data: unknown) => finish(String(data))) as unknown
      if (ret && typeof (ret as Promise<string>).then === 'function') {
        ;(ret as Promise<string>).then((d) => finish(String(d))).catch((e) => {
          if (!done) {
            done = true
            reject(e)
          }
        })
      }
      setTimeout(() => {
        if (!done) {
          done = true
          reject(new Error(`${method} 未返回数据`))
        }
      }, 15000)
    } catch (err) {
      if (!done) {
        done = true
        reject(err as Error)
      }
    }
  })
}

export async function graphToSvgText(graph: Graph): Promise<string> {
  return callGraphExport('toSVG', graph, { backgroundColor: '#ffffff', padding: 32 })
}

export async function graphToPngDataUrl(graph: Graph): Promise<string> {
  return callGraphExport('toPNG', graph, { backgroundColor: '#ffffff', padding: 32, scale: 2 })
}
