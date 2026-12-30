/**
 * ============================================================
 * @AI-CONTRACT RMTopo 数据契约（唯一权威业务数据结构）
 * ============================================================
 * - `.rmtopo` 文件 = 本结构的 JSON 序列化（格式化、带缩进，方便 git diff）
 * - X6 Graph 只是视图层，严禁把 X6 node/edge attrs 当作业务真值
 * - 新增字段 / 修改数据结构：必须递增 `meta.formatVersion`，并同步更新
 *   docs/rmtopo-integration.md 的「版本变更记录」
 *
 * 版本记录：
 * - 1.0.0 初版契约
 * - 1.1.0 Wire 新增可选 `view.vertices`（连线折线拐点持久化），旧文件忽略该字段可正常打开
 * - 1.2.0 新增 `RMTopo.frames`（组框 TopoFrame）
 * - 1.3.0 PortDef 新增可选 `side`（端口所在边：上/下/左/右）与 `region`（图片组件
 *   上的引线区域，归一化 0~1 坐标）；ComponentDef 新增可选 `image`（图片主体渲染）。
 *   旧文件缺省按 side 推断（in→左，其余→右）打开。
 */

/** 当前契约版本 */
export const FORMAT_VERSION = '1.3.0'

export type SignalType = 'POWER' | 'GND' | 'CAN' | 'I2C' | 'PWM' | 'UART' | 'OTHER'
export type PortDirection = 'in' | 'out' | 'bidirectional'
export type FlowDirection = 'none' | 'forward' | 'reverse'
export type ComponentCategory =
  | 'CBoard'
  | 'PowerBoard'
  | 'Motor'
  | 'SuperCap'
  | 'Sensor'
  | 'Receiver'
  | 'SlipRing'
  | 'PowerDistBoard'
  | 'Other'

export const SIGNAL_TYPES: SignalType[] = ['POWER', 'GND', 'CAN', 'I2C', 'PWM', 'UART', 'OTHER']
export const CATEGORIES: ComponentCategory[] = [
  'CBoard',
  'PowerBoard',
  'PowerDistBoard',
  'Motor',
  'SuperCap',
  'Sensor',
  'Receiver',
  'SlipRing',
  'Other',
]
export const FLOW_DIRECTIONS: FlowDirection[] = ['none', 'forward', 'reverse']

/** 信号类型配色（P0 规范）：POWER 红 / GND 黑 / CAN 黄 / I2C 绿 / PWM 蓝 / OTHER 灰；UART 本版扩展为紫 */
export const SIGNAL_COLORS: Record<SignalType, string> = {
  POWER: '#e02020',
  GND: '#1a1a1a',
  CAN: '#f7b500',
  I2C: '#52c41a',
  PWM: '#1677ff',
  UART: '#722ed1',
  OTHER: '#8c8c8c',
}

export const CATEGORY_LABELS: Record<ComponentCategory, string> = {
  CBoard: '主控板',
  PowerBoard: '电源板',
  PowerDistBoard: '分电板',
  Motor: '电机',
  SuperCap: '超级电容',
  Sensor: '传感器',
  Receiver: '接收机',
  SlipRing: '滑环',
  Other: '其他',
}

export const FLOW_LABELS: Record<FlowDirection, string> = {
  none: '双向（无箭头）',
  forward: '正向 from → to',
  reverse: '反向 to → from',
}

/** 线号格式：W001、W002… */
export const WIRE_NO_RE = /^W(\d+)$/i

/**
 * 视图层约定：焊接点在 X6 节点上以「动态端口」渲染，
 * 端口 id = SOLDER_KEY_PREFIX + 焊盘名称；业务数据里焊接点仍按契约存于 WireEndpoint。
 */
export const SOLDER_KEY_PREFIX = 'solder::'
export function solderPortKey(label: string): string {
  return SOLDER_KEY_PREFIX + label
}

/** 端口所在器件边（v1.3.0）；缺省按 direction 推断（in→左，其余→右） */
export type PortSide = 'top' | 'bottom' | 'left' | 'right'
export const PORT_SIDES: PortSide[] = ['top', 'bottom', 'left', 'right']
export const PORT_SIDE_LABELS: Record<PortSide, string> = {
  top: '上边',
  bottom: '下边',
  left: '左边',
  right: '右边',
}

/**
 * 图片组件上的「引线区域」（v1.3.0）。
 * 坐标为相对图片的归一化值（0~1）；端口圆点渲染在区域中心，导线可从区域引出。
 */
export interface ImageRegion {
  rx: number
  ry: number
  rw: number
  rh: number
}

export interface PortDef {
  portId: string
  label: string
  remark?: string
  signalType: SignalType
  direction?: PortDirection
  voltage?: number
  /** v1.3.0：端口所在边；图片组件忽略（region 决定位置） */
  side?: PortSide
  /** v1.3.0：图片组件上的引线区域（归一化）；设置后端口画在区域中心 */
  region?: ImageRegion
}

export interface ComponentView {
  width: number
  height: number
  fill: string
}

export interface ComponentDef {
  compId: string
  name: string
  category: ComponentCategory
  ports: PortDef[]
  view: ComponentView
  /** 物料外键，对接管理系统物料库 */
  partNo?: string
  /**
   * v1.3.0：图片组件 — dataUrl（建议 PNG，可含透明背景）。
   * 设置后画布节点以图片为主体渲染，端口由各 PortDef.region 决定位置。
   */
  image?: { dataUrl: string }
}

export interface ModuleInstance {
  id: string
  compId: string
  x: number
  y: number
  label: string
  note: string
  /** 分组标签，仅用于视图过滤（电源 / 云台 / 底盘…），空串表示未分组 */
  groupTag?: string
}

/**
 * 导线端点，二选一：
 * - port：标准端口，引用 ComponentDef.ports 里的 portId
 * - solder：焊接点，实例上的自定义焊盘（不写入 ComponentDef）
 */
export type WireEndpoint =
  | { mode: 'port'; instanceId: string; portId: string }
  | { mode: 'solder'; instanceId: string; label: string; signalType: SignalType }

/** v1.1.0 新增：手动走线拐点（拖动线号标签调整走向时写入），旧文件忽略 */
export interface WireView {
  vertices?: Array<{ x: number; y: number }>
}

export interface Wire {
  id: string
  from: WireEndpoint
  to: WireEndpoint
  wireNo: string
  color: string
  awg: string
  terminal: string
  twisted: boolean
  shielded: boolean
  /** 流向：none 双向无箭头，forward from→to，reverse to→from（仅绘图标注） */
  flowDirection?: FlowDirection
  remark: string
  view?: WireView
}

/** 线束分组：仅视图用途（滑环等多线合一）；导出清单仍保留全部独立 Wire */
export interface Bundle {
  id: string
  name: string
  wireIds: string[]
  remark: string
  view: {
    showAsBundle: boolean
    strokeWidth: number
    color: string
  }
}

/** 自由文本标注（工程提醒：弯折限制、电流上限等） */
export interface Note {
  id: string
  x: number
  y: number
  text: string
  color: string
}

/**
 * v1.2.0 新增：组框（视觉容器）。
 * 框选若干实例创建；移动组框时成员实例随之移动。成员为创建时的显式列表。
 */
export interface TopoFrame {
  id: string
  x: number
  y: number
  width: number
  height: number
  title: string
  instanceIds: string[]
}

export interface RMTopoMeta {
  name: string
  formatVersion: string
  created: string
  updated: string
  author: string
  remark: string
  /** 预留：绑定战队管理系统项目 ID，为空表示未绑定 */
  systemRef?: string
}

/** @AI-CONTRACT 根结构：.rmtopo 文件即此对象的格式化 JSON */
export interface RMTopo {
  meta: RMTopoMeta
  components: Record<string, ComponentDef>
  instances: Record<string, ModuleInstance>
  wires: Record<string, Wire>
  bundles: Record<string, Bundle>
  notes: Record<string, Note>
  /** v1.2.0 新增：组框；旧文件缺省按空处理 */
  frames: Record<string, TopoFrame>
}
