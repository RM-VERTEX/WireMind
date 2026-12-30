<script setup lang="ts">
/**
 * ComponentEditor — 所见即所得组件编辑器（v3 交互版）
 * - 左：大预览（标准组件 = X6 画布同渲染路径；图片组件 = 图片 + 区域选区编辑）
 * - 右：Tab 面板（属性 / 端口 / JSON）
 * - 图片组件导入流程：上传 → 专业去背景（边界泛洪 + 容差 + 羽化，实时预览）
 *   → 在图片上拖拽框选「引线区域」，区域中心即端口接线点
 * - 端口可选所在边（上 / 下 / 左 / 右）；图片组件端口走区域
 * - 三种保存模式：library（组件库）/ doc（本文档）/ instance（仅此实例）
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { Graph, type Node } from '@antv/x6'
import {
  CATEGORIES,
  CATEGORY_LABELS,
  PORT_SIDES,
  PORT_SIDE_LABELS,
  SIGNAL_COLORS,
  type ComponentCategory,
  type ComponentDef,
  type ImageRegion,
  type PortDirection,
  type PortSide,
  type SignalType,
} from '../types/rmtopo'
import {
  addCustomComponent,
  genId,
  getDoc,
  updateComponentDef,
  updateInstance,
} from '../composables/useRmtopo'
import { buildDefPortItems, makePortGroups, moduleNodeAttrsFor, registerRmShapes } from '../composables/useX6Adapter'
import {
  closeComponentEditor,
  confirmDialog,
  toast,
  useComponentEditorState,
} from '../composables/useEditorUi'
import { getLibraryComponent, saveUserComponent } from '../adapter/component-library'
import { downscaleImage, estimateBackgroundRatio, loadImage, removeBackground, type ProcessedImage } from '../utils/image-bg'
import ModernSelect from './ModernSelect.vue'

const state = useComponentEditorState()
const previewEl = ref<HTMLElement | null>(null)
const imgStageEl = ref<HTMLElement | null>(null)
const activeTab = ref<'props' | 'ports' | 'json'>('props')
const selectedPortId = ref<string | null>(null)
const jsonText = ref('')
const jsonError = ref('')
const jsonFocused = ref(false)

interface PortDraft {
  portId: string
  label: string
  signalType: SignalType
  /** 契约兼容字段（不再提供 UI 编辑，保留旧数据） */
  direction: PortDirection
  side: PortSide
  remark: string
  /** 图片组件：区域端口（归一化） */
  region?: ImageRegion
}

const draft = reactive({
  name: '',
  category: 'Other' as ComponentCategory,
  partNo: '',
  fill: '#f5f5f5',
  width: 180,
  height: 130,
  /** 图片组件 dataUrl（null = 标准组件） */
  image: null as string | null,
  ports: [] as PortDraft[],
})

const SIGNAL_OPTS: SignalType[] = ['POWER', 'GND', 'CAN', 'I2C', 'PWM', 'UART', 'OTHER']
const SIGNAL_SELECT_OPTS = SIGNAL_OPTS.map((s) => ({ value: s, label: s, color: SIGNAL_COLORS[s] }))
const SIDE_SELECT_OPTS = PORT_SIDES.map((s) => ({ value: s, label: PORT_SIDE_LABELS[s] }))
const CATEGORY_SELECT_OPTS = CATEGORIES.map((c) => ({ value: c, label: CATEGORY_LABELS[c] }))
const FILL_PRESETS = ['#e8f1ff', '#fff1f0', '#fffbe6', '#f6ffed', '#f9f0ff', '#e6fffb', '#f5f5f5', '#fff4e6']

const MODE_INFO = computed(() => {
  if (state.isNew) return { title: '新建组件', chip: '组件库', desc: '保存后进入组件库，可跨文档复用；当前文档不受影响', btn: '保存到组件库' }
  if (state.mode === 'library')
    return { title: '编辑组件（组件库）', chip: '组件库', desc: '修改保存到组件库；当前文档不受影响，可在 编辑 → 将组件库更改应用到文档 同步', btn: '保存到组件库' }
  if (state.mode === 'instance')
    return { title: '编辑组件（仅此实例）', chip: '仅此实例', desc: '保存为新的组件变体，只重绑当前选中的实例', btn: '应用到此处实例' }
  return { title: '编辑组件（本文档）', chip: '本文档', desc: '修改文档内定义，本文档全部同型组件立即生效；组件库不受影响', btn: '应用到文档' }
})

let preview: Graph | null = null
let previewNode: Node | null = null

function newPort(): PortDraft {
  return { portId: '', label: '', signalType: 'OTHER', direction: 'bidirectional', side: 'right', remark: '' }
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min
  return Math.min(max, Math.max(min, Math.round(v)))
}

function initDraft(): void {
  let def: ComponentDef | null = null
  if (!state.isNew && state.compId) {
    def =
      state.mode === 'library'
        ? getLibraryComponent(state.compId) ?? null
        : getDoc().components[state.compId] ?? getLibraryComponent(state.compId) ?? null
  }
  if (def) {
    draft.name = def.name
    draft.category = def.category
    draft.partNo = def.partNo ?? ''
    draft.fill = def.view.fill
    draft.width = def.view.width
    draft.height = def.view.height
    draft.image = def.image?.dataUrl ?? null
    draft.ports = def.ports.map((p) => ({
      portId: p.portId,
      label: p.label,
      signalType: p.signalType,
      direction: p.direction ?? 'bidirectional',
      side: p.side ?? ((p.direction ?? 'bidirectional') === 'in' ? 'left' : 'right'),
      remark: p.remark ?? '',
      region: p.region ? { ...p.region } : undefined,
    }))
  } else {
    draft.name = '新组件'
    draft.category = 'Other'
    draft.partNo = ''
    draft.fill = '#f5f5f5'
    draft.width = 180
    draft.height = 130
    draft.image = null
    draft.ports = [{ ...newPort(), label: '端口1' }]
  }
  selectedPortId.value = null
  jsonError.value = ''
  refreshJson()
}

/** 草稿 → 组件定义（为空 portId 的行兜底分配 port_N） */
function buildDef(): ComponentDef {
  const used = new Set(draft.ports.map((p) => p.portId).filter(Boolean))
  for (const p of draft.ports) {
    if (!p.portId) {
      let n = 1
      while (used.has(`port_${n}`)) n++
      p.portId = `port_${n}`
      used.add(p.portId)
    }
  }
  return {
    compId: state.compId ?? '',
    name: draft.name.trim() || '未命名组件',
    category: draft.category,
    partNo: draft.partNo.trim() || undefined,
    view: { width: clamp(draft.width, 80, 420), height: clamp(draft.height, 60, 320), fill: draft.fill },
    image: draft.image ? { dataUrl: draft.image } : undefined,
    ports: draft.ports
      .filter((p) => p.label.trim())
      .map((p) => ({
        portId: p.portId,
        label: p.label.trim(),
        remark: p.remark.trim() || undefined,
        signalType: p.signalType,
        direction: p.direction,
        side: p.region ? undefined : p.side,
        region: p.region,
      })),
  }
}

// ---------------------------------------------------------------- 图片导入流程（上传 → 去背景）

const imageFlow = reactive({
  /** none = 关闭；bgremove = 去背景步骤 */
  stage: 'none' as 'none' | 'bgremove',
  src: null as ProcessedImage | null,
  result: null as ProcessedImage | null,
  tolerance: 32,
  feather: true,
  processing: false,
  ratio: 0,
})

const imageInput = ref<HTMLInputElement | null>(null)

function onPickImage(): void {
  imageInput.value?.click()
}

async function onImageFile(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  if (!file.type.startsWith('image/')) {
    toast.warning('请选择图片文件')
    return
  }
  try {
    const url = await new Promise<string>((resolve, reject) => {
      const fr = new FileReader()
      fr.onload = () => resolve(String(fr.result))
      fr.onerror = () => reject(new Error('读取文件失败'))
      fr.readAsDataURL(file)
    })
    const img = await loadImage(url)
    imageFlow.src = await downscaleImage(img, 720)
    imageFlow.result = null
    imageFlow.stage = 'bgremove'
    void reprocessBg()
  } catch (err) {
    toast.error(`图片导入失败：${(err as Error).message}`)
  }
}

async function reprocessBg(): Promise<void> {
  if (!imageFlow.src) return
  imageFlow.processing = true
  try {
    const [result, ratio] = await Promise.all([
      removeBackground(imageFlow.src, { tolerance: imageFlow.tolerance, feather: imageFlow.feather }),
      estimateBackgroundRatio(imageFlow.src, imageFlow.tolerance),
    ])
    imageFlow.result = result
    imageFlow.ratio = ratio
  } catch {
    imageFlow.result = imageFlow.src
  } finally {
    imageFlow.processing = false
  }
}

let bgDebounce: ReturnType<typeof setTimeout> | undefined
watch(
  () => [imageFlow.tolerance, imageFlow.feather],
  () => {
    if (imageFlow.stage !== 'bgremove') return
    if (bgDebounce) clearTimeout(bgDebounce)
    bgDebounce = setTimeout(() => void reprocessBg(), 220)
  },
)

/** 应用去背景结果（或跳过去背景）→ 设为组件图片 */
function applyImage(useProcessed: boolean): void {
  const src = useProcessed ? (imageFlow.result ?? imageFlow.src) : imageFlow.src
  if (!src) return
  draft.image = src.dataUrl
  // 节点尺寸按图片宽高比适配（上限 320×260）
  const s = Math.min(320 / src.width, 260 / src.height, 1)
  draft.width = Math.max(80, Math.round(src.width * s))
  draft.height = Math.max(60, Math.round(src.height * s))
  imageFlow.stage = 'none'
  imageFlow.src = null
  imageFlow.result = null
  activeTab.value = 'ports'
  toast.success('图片已设为组件主体，可在左侧图片上拖拽框选引线区域')
}

function cancelImage(): void {
  imageFlow.stage = 'none'
  imageFlow.src = null
  imageFlow.result = null
}

function removeImage(): void {
  draft.image = null
  // 区域端口失效 → 清理
  draft.ports = draft.ports.filter((p) => !p.region)
}

// ---------------------------------------------------------------- 区域端口（图片上拖拽框选）

const regionDraft = reactive({ active: false, x: 0, y: 0, w: 0, h: 0 })

const regionPorts = computed(() => draft.ports.filter((p) => p.region))

function pctFromEvent(e: MouseEvent): { x: number; y: number } | null {
  const el = imgStageEl.value
  if (!el) return null
  const r = el.getBoundingClientRect()
  return {
    x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
    y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)),
  }
}

function onRegionMouseDown(e: MouseEvent): void {
  if (!draft.image) return
  const p = pctFromEvent(e)
  if (!p) return
  regionDraft.active = true
  regionDraft.x = p.x
  regionDraft.y = p.y
  regionDraft.w = 0
  regionDraft.h = 0
}

function onRegionMouseMove(e: MouseEvent): void {
  if (!regionDraft.active) return
  const p = pctFromEvent(e)
  if (!p) return
  regionDraft.w = p.x - regionDraft.x
  regionDraft.h = p.y - regionDraft.y
}

function onRegionMouseUp(): void {
  if (!regionDraft.active) return
  regionDraft.active = false
  const rx = Math.min(regionDraft.x, regionDraft.x + regionDraft.w)
  const ry = Math.min(regionDraft.y, regionDraft.y + regionDraft.h)
  const rw = Math.abs(regionDraft.w)
  const rh = Math.abs(regionDraft.h)
  if (rw < 0.03 || rh < 0.03) return // 过小的框忽略
  const n = draft.ports.length + 1
  draft.ports.push({
    ...newPort(),
    label: `端口${n}`,
    region: { rx, ry, rw, rh },
  })
  activeTab.value = 'ports'
}

function removeRegionPort(i: number): void {
  const p = draft.ports[i]
  if (!p?.region) return
  draft.ports.splice(i, 1)
  selectedPortId.value = null
}

// ---------------------------------------------------------------- 预览渲染（标准组件走 X6）

/** 所见即所得：预览与画布使用同一渲染路径 */
function renderPreview(): void {
  if (!preview || draft.image) return
  const def = buildDef()
  const items = buildDefPortItems(def, selectedPortId.value)
  const attrs = moduleNodeAttrsFor(def, def.name, false)
  if (!previewNode) {
    previewNode = preview.addNode({
      shape: 'rm-module',
      id: 'preview-node',
      x: 60,
      y: 50,
      width: def.view.width,
      height: def.view.height,
      attrs,
      ports: { groups: makePortGroups(), items },
    } as never)
  } else {
    previewNode.setSize({ width: def.view.width, height: def.view.height })
    previewNode.setAttrs(attrs as never)
    previewNode.prop('ports', { groups: makePortGroups(), items } as never)
  }
  preview.centerContent()
}

function refreshJson(): void {
  const def = buildDef()
  // JSON 视图省略超长 dataUrl（通过上传入口管理图片）
  const view = { ...def, image: def.image ? { dataUrl: '(dataUrl 省略，通过「上传图片」管理)' } : undefined }
  jsonText.value = JSON.stringify({ ...view, compId: state.compId ?? '(保存时自动生成)' }, null, 2)
}

/** JSON 直接编辑 → 应用到预览（结构校验失败给出明确报错） */
function applyJson(): void {
  let parsed: unknown
  try {
    parsed = JSON.parse(jsonText.value)
  } catch (e) {
    jsonError.value = `JSON 语法错误：${(e as Error).message}`
    return
  }
  const d = parsed as Record<string, unknown>
  if (typeof d !== 'object' || d === null) {
    jsonError.value = '根节点必须是 JSON 对象'
    return
  }
  const name = typeof d.name === 'string' ? d.name : ''
  const category = typeof d.category === 'string' && CATEGORIES.includes(d.category as ComponentCategory) ? d.category : null
  const view = (d.view ?? {}) as Record<string, unknown>
  const width = typeof view.width === 'number' ? view.width : NaN
  const height = typeof view.height === 'number' ? view.height : NaN
  if (!name) {
    jsonError.value = '缺少 name 字段'
    return
  }
  if (!category) {
    jsonError.value = `非法 category（可选：${CATEGORIES.join(' / ')}）`
    return
  }
  if (!Number.isFinite(width) || !Number.isFinite(height)) {
    jsonError.value = 'view.width / view.height 必须是数字'
    return
  }
  if (!Array.isArray(d.ports)) {
    jsonError.value = 'ports 必须是数组'
    return
  }
  const ports: PortDraft[] = []
  for (const [i, rp] of (d.ports as Array<Record<string, unknown>>).entries()) {
    const label = typeof rp.label === 'string' ? rp.label : ''
    const signalType = typeof rp.signalType === 'string' && SIGNAL_OPTS.includes(rp.signalType as SignalType) ? rp.signalType : null
    if (!signalType) {
      jsonError.value = `端口#${i}：非法 signalType（${String(rp.signalType ?? '缺失')}）`
      return
    }
    const side = typeof rp.side === 'string' && PORT_SIDES.includes(rp.side as PortSide) ? (rp.side as PortSide) : 'right'
    let region: ImageRegion | undefined
    if (rp.region && typeof rp.region === 'object') {
      const rr = rp.region as Record<string, unknown>
      const rx = typeof rr.rx === 'number' ? rr.rx : NaN
      const ry = typeof rr.ry === 'number' ? rr.ry : NaN
      const rw = typeof rr.rw === 'number' ? rr.rw : NaN
      const rh = typeof rr.rh === 'number' ? rr.rh : NaN
      if ([rx, ry, rw, rh].every((v) => Number.isFinite(v) && v >= 0 && v <= 1)) {
        region = { rx, ry, rw, rh }
      }
    }
    ports.push({
      portId: typeof rp.portId === 'string' ? rp.portId : '',
      label,
      signalType: signalType as SignalType,
      direction: 'bidirectional',
      side,
      remark: typeof rp.remark === 'string' ? rp.remark : '',
      region,
    })
  }
  draft.name = name
  draft.category = category as ComponentCategory
  draft.partNo = typeof d.partNo === 'string' ? d.partNo : ''
  draft.fill = typeof view.fill === 'string' ? view.fill : '#f5f5f5'
  draft.width = width
  draft.height = height
  draft.ports = ports.length ? ports : [{ ...newPort(), label: '端口1' }]
  jsonError.value = ''
  activeTab.value = 'ports'
  toast.success('JSON 已应用到预览')
}

function addPort(): void {
  const p = newPort()
  draft.ports.push(p)
  activeTab.value = 'ports'
  // 新端口暂无 portId，选中以 label 行为键：延迟到 buildDef 分配后对齐
  selectedPortId.value = null
}

function removePort(i: number): void {
  if (draft.ports.length > 1) draft.ports.splice(i, 1)
  selectedPortId.value = null
}

function selectPortFromPreview(portId: string): void {
  selectedPortId.value = portId
  activeTab.value = 'ports'
}

/** 保存前：端口删除对已连导线影响的通用确认 */
async function confirmRemovedPorts(compId: string, oldPorts: PortDraft[], newDef: ComponentDef): Promise<boolean> {
  const oldIds = new Set(oldPorts.filter((p) => p.portId).map((p) => p.portId))
  const newIds = new Set(newDef.ports.map((p) => p.portId))
  const removed = [...oldIds].filter((id) => !newIds.has(id))
  if (!removed.length) return true
  const instIds = new Set(
    Object.values(getDoc().instances)
      .filter((i) => i.compId === compId)
      .map((i) => i.id),
  )
  const affected = Object.values(getDoc().wires).filter((w) =>
    [w.from, w.to].some((ep) => ep.mode === 'port' && instIds.has(ep.instanceId) && removed.includes(ep.portId)),
  )
  if (!affected.length) return true
  return confirmDialog({
    title: '端口变更会影响导线',
    content: `端口 ${removed.join('、')} 已被移除，仍有 ${affected.length} 根导线连接该端口。保存后这些导线将失效，是否继续？`,
    danger: true,
    okText: '继续保存',
  })
}

async function save(): Promise<void> {
  if (!draft.name.trim()) {
    toast.warning('请填写组件名称')
    return
  }
  const def = buildDef()
  if (!def.ports.length) {
    toast.warning('至少需要一个有效端口（label 非空）')
    return
  }
  if (state.isNew || !state.compId) {
    // 新建 → 组件库
    const defNew: ComponentDef = { ...def, compId: genId('comp') }
    saveUserComponent(defNew)
    toast.success(`组件「${defNew.name}」已存入组件库`)
    closeComponentEditor()
    return
  }
  const compId = state.compId
  if (state.mode === 'library') {
    await confirmRemovedPorts(compId, draft.ports, def)
    saveUserComponent({ ...def, compId })
    toast.success(`组件库「${def.name}」已更新（当前文档不受影响）`)
    closeComponentEditor()
    return
  }
  if (state.mode === 'instance') {
    // 仅此实例：新 compId 变体 + 重绑
    const instId = state.instanceId
    const inst = instId ? getDoc().instances[instId] : null
    if (!inst) {
      toast.error('找不到目标实例')
      return
    }
    const ok = await confirmRemovedPorts(inst.compId, draft.ports, def)
    if (!ok) return
    const newId = genId('comp')
    addCustomComponent({ ...def, compId: newId })
    updateInstance(instId!, { compId: newId })
    toast.success(`已生成变体「${def.name}」并仅应用到该实例`)
    closeComponentEditor()
    return
  }
  // doc 模式：本文档全部同型组件
  const ok = await confirmRemovedPorts(compId, draft.ports, def)
  if (!ok) return
  updateComponentDef({ ...def, compId })
  toast.success(`文档内「${def.name}」已更新，全部同型组件生效`)
  closeComponentEditor()
}

onMounted(() => {
  initDraft()
  registerRmShapes()
  const el = previewEl.value
  if (!el) return
  preview = new Graph({
    container: el,
    interacting: false,
    background: { color: '#ffffff' },
    grid: { visible: true, type: 'dot', size: 10, args: { color: '#dbe2ea', thickness: 1 } },
  })
  // 点击端口 → 选中该端口进行编辑
  preview.on('node:port:click', (args: { e: MouseEvent; node: Node }) => {
    const el2 = args.e.target as Element | null
    const withData = el2?.closest('[data-port-id]')
    const portId = withData?.getAttribute('data-port-id')
    if (portId) selectPortFromPreview(portId)
  })
  renderPreview()

  watch(
    draft,
    () => {
      renderPreview()
      if (!jsonFocused.value) refreshJson()
    },
    { deep: true },
  )
  watch(selectedPortId, () => renderPreview())
})

onBeforeUnmount(() => {
  preview?.dispose()
  preview = null
  previewNode = null
  if (bgDebounce) clearTimeout(bgDebounce)
})
</script>

<template>
  <div class="ce-mask" @click.self="closeComponentEditor()">
    <div class="ce-modal">
      <div class="ce-head">
        <span class="ce-title">{{ MODE_INFO.title }}</span>
        <span class="ce-chip">{{ MODE_INFO.chip }}</span>
        <code v-if="!state.isNew && state.compId" class="ce-id">{{ state.compId }}</code>
        <span class="ce-flex"></span>
        <button class="btn" @click="closeComponentEditor()">关闭</button>
      </div>
      <div class="ce-mode-tip">{{ MODE_INFO.desc }}</div>

      <!-- ============ 图片导入：专业去背景步骤 ============ -->
      <div v-if="imageFlow.stage === 'bgremove'" class="bg-dialog">
        <div class="bg-preview-col">
          <div class="ce-sub">背景去除预览 <span class="ce-hint">棋盘格 = 透明区域</span></div>
          <div class="bg-checker">
            <img :src="imageFlow.result?.dataUrl ?? imageFlow.src?.dataUrl" alt="预览" />
            <div v-if="imageFlow.processing" class="bg-loading">处理中…</div>
          </div>
        </div>
        <div class="bg-controls">
          <div class="bg-ctl">
            <div class="bg-ctl-head"><span>容差</span><code>{{ imageFlow.tolerance }}</code></div>
            <input v-model.number="imageFlow.tolerance" type="range" min="0" max="100" step="1" class="bg-range" />
            <div class="bg-ctl-tip">越大去除越多；0 = 仅完全相同的边界色</div>
          </div>
          <label class="bg-check">
            <input v-model="imageFlow.feather" type="checkbox" />
            边缘羽化（消白边）
          </label>
          <div class="bg-stat">预计去除背景：<b>{{ Math.round(imageFlow.ratio * 100) }}%</b></div>
          <div class="bg-actions">
            <button class="btn" @click="cancelImage()">取消</button>
            <button class="btn" @click="applyImage(false)">跳过（保留原背景）</button>
            <button class="btn btn-primary" @click="applyImage(true)">使用处理后图片</button>
          </div>
          <div class="ce-tip">算法：从图片边界取种子色泛洪，容差内连通像素置为透明 + 边缘半透明过渡，全程本地处理。</div>
        </div>
      </div>

      <!-- ============ 常规编辑 ============ -->
      <div v-else class="ce-body">
        <!-- 左：大预览 -->
        <div class="ce-preview-col">
          <div class="ce-sub">
            实时预览
            <span class="ce-hint">{{ draft.image ? '在图片上拖拽框选 → 创建引线区域' : '点击端口可选中编辑' }}</span>
          </div>
          <!-- 图片组件：图片 + 区域选区编辑（与画布渲染一致） -->
          <div v-if="draft.image" class="ce-preview img-preview">
            <div
              ref="imgStageEl"
              class="img-stage"
              @mousedown.prevent="onRegionMouseDown"
              @mousemove="onRegionMouseMove"
              @mouseup="onRegionMouseUp"
              @mouseleave="onRegionMouseUp"
            >
              <img :src="draft.image" alt="组件图片" draggable="false" />
              <div
                v-for="(p, i) in regionPorts"
                :key="p.portId || i"
                class="region-mark"
                :class="{ sel: selectedPortId === p.portId }"
                :style="{
                  left: p.region!.rx * 100 + '%',
                  top: p.region!.ry * 100 + '%',
                  width: p.region!.rw * 100 + '%',
                  height: p.region!.rh * 100 + '%',
                }"
                @mousedown.stop="selectedPortId = p.portId"
              >
                <span class="region-dot" :style="{ background: SIGNAL_COLORS[p.signalType] }"></span>
                <span class="region-label">{{ p.label }}</span>
                <button class="region-del" title="删除此区域端口" @mousedown.stop @click.stop="removeRegionPort(draft.ports.indexOf(p))">✕</button>
              </div>
              <div
                v-if="regionDraft.active"
                class="region-draft"
                :style="{
                  left: Math.min(regionDraft.x, regionDraft.x + regionDraft.w) * 100 + '%',
                  top: Math.min(regionDraft.y, regionDraft.y + regionDraft.h) * 100 + '%',
                  width: Math.abs(regionDraft.w) * 100 + '%',
                  height: Math.abs(regionDraft.h) * 100 + '%',
                }"
              ></div>
            </div>
          </div>
          <!-- 标准组件：X6 实时预览 -->
          <div v-show="!draft.image" ref="previewEl" class="ce-preview"></div>
        </div>

        <!-- 右：Tab 面板 -->
        <div class="ce-panel">
          <div class="ce-tabs">
            <button class="ce-tab" :class="{ on: activeTab === 'props' }" @click="activeTab = 'props'">属性</button>
            <button class="ce-tab" :class="{ on: activeTab === 'ports' }" @click="activeTab = 'ports'">
              端口（{{ draft.ports.length }}）
            </button>
            <button class="ce-tab" :class="{ on: activeTab === 'json' }" @click="activeTab = 'json'">JSON</button>
          </div>

          <!-- 属性 -->
          <div v-if="activeTab === 'props'" class="ce-pane">
            <label class="f-row">
              <span>名称</span>
              <input v-model="draft.name" class="input" placeholder="组件名称" />
            </label>
            <label class="f-row">
              <span>类别</span>
              <ModernSelect v-model="draft.category" :options="CATEGORY_SELECT_OPTS" />
            </label>
            <label class="f-row">
              <span>料号</span>
              <input v-model="draft.partNo" class="input" placeholder="物料库料号（可选）" />
            </label>

            <!-- 图片组件 -->
            <div class="f-row">
              <span>图片</span>
              <div class="img-ctl">
                <template v-if="draft.image">
                  <img class="img-thumb" :src="draft.image" alt="缩略图" />
                  <button class="btn btn-mini" @click="onPickImage">更换</button>
                  <button class="btn btn-mini btn-danger-ghost" @click="removeImage()">移除</button>
                </template>
                <button v-else class="btn btn-primary btn-mini" @click="onPickImage">＋ 上传图片（可去背景）</button>
              </div>
            </div>

            <template v-if="!draft.image">
              <div class="f-row">
                <span>尺寸</span>
                <input v-model.number="draft.width" class="input" type="number" min="80" max="420" />
                <i class="x">×</i>
                <input v-model.number="draft.height" class="input" type="number" min="60" max="320" />
              </div>
              <div class="f-row">
                <span>底色</span>
                <div class="fill-presets">
                  <button
                    v-for="c in FILL_PRESETS"
                    :key="c"
                    class="fill-dot"
                    :class="{ active: draft.fill === c }"
                    :style="{ background: c }"
                    @click="draft.fill = c"
                  ></button>
                  <input type="color" class="color-pick" v-model="draft.fill" />
                </div>
              </div>
              <div class="ce-tip">预览与画布使用同一渲染逻辑：改什么立即看到什么。</div>
            </template>
            <div v-else class="ce-tip">
              图片组件：端口 = 图片上的「引线区域」（在左侧预览图上拖拽框选）；导线可从区域中心引出。
            </div>
          </div>

          <!-- 端口 -->
          <div v-else-if="activeTab === 'ports'" class="ce-pane">
            <button v-if="!draft.image" class="btn btn-primary btn-block" @click="addPort">＋ 添加端口</button>
            <div class="port-list">
              <div
                v-for="(p, i) in draft.ports"
                :key="i"
                class="port-row-wrap"
                :class="{ selected: selectedPortId && p.portId === selectedPortId }"
                @click="selectedPortId = p.portId || null"
              >
                <div class="port-head">
                  <span class="port-dot" :style="{ background: SIGNAL_COLORS[p.signalType] }"></span>
                  <code class="port-id">{{ p.portId || '自动分配' }}</code>
                  <span v-if="p.region" class="port-badge">🖼 图片区域</span>
                  <span class="ce-flex"></span>
                  <button class="btn btn-mini btn-danger-ghost" @click.stop="removePort(i)">删</button>
                </div>
                <div class="port-grid">
                  <input v-model="p.label" class="input" placeholder="端口名" @click.stop />
                  <ModernSelect v-model="p.signalType" :options="SIGNAL_SELECT_OPTS" @click.stop />
                </div>
                <div class="port-grid">
                  <ModernSelect
                    v-if="!p.region"
                    v-model="p.side"
                    :options="SIDE_SELECT_OPTS"
                    title="端口所在器件边"
                    @click.stop
                  />
                  <div v-else class="port-region-pos" title="区域中心（相对图片）">
                    {{ Math.round((p.region.rx + p.region.rw / 2) * 100) }}% ,
                    {{ Math.round((p.region.ry + p.region.rh / 2) * 100) }}%
                  </div>
                </div>
                <input v-model="p.remark" class="input port-remark" placeholder="端口备注（可选，画布 hover 展示）" @click.stop />
              </div>
            </div>
          </div>

          <!-- JSON -->
          <div v-else class="ce-pane">
            <div class="ce-tip">组件定义以 JSON 描述；可直接编辑后点击下方按钮应用（带结构校验）。图片 dataUrl 不在此编辑。</div>
            <textarea
              v-model="jsonText"
              class="input ce-json"
              spellcheck="false"
              @focus="jsonFocused = true"
              @blur="jsonFocused = false"
            ></textarea>
            <div v-if="jsonError" class="ce-error">{{ jsonError }}</div>
            <button class="btn btn-primary btn-block" @click="applyJson">应用 JSON 到预览</button>
          </div>
        </div>
      </div>

      <div class="ce-foot">
        <span class="ce-foot-tip">{{ MODE_INFO.desc }}</span>
        <span class="ce-flex"></span>
        <button class="btn" @click="closeComponentEditor()">取消</button>
        <button class="btn btn-primary" @click="save">{{ MODE_INFO.btn }}</button>
      </div>

      <input ref="imageInput" type="file" accept="image/*" hidden @change="onImageFile" />
    </div>
  </div>
</template>

<style scoped>
.ce-mask {
  position: fixed;
  inset: 0;
  background: rgba(15, 23, 42, 0.45);
  z-index: 260;
  display: flex;
  align-items: center;
  justify-content: center;
}
.ce-modal {
  width: min(1080px, calc(100vw - 48px));
  height: min(700px, calc(100vh - 48px));
  background: var(--bg-panel);
  border-radius: 14px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-shadow: var(--shadow-modal);
}
.ce-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 16px 4px;
}
.ce-title {
  font-size: 15px;
  font-weight: 800;
  color: var(--text-1);
}
.ce-chip {
  font-size: 11px;
  font-weight: 700;
  color: var(--accent);
  background: var(--accent-soft);
  border-radius: 999px;
  padding: 2px 10px;
}
.ce-id {
  font-size: 11px;
  color: var(--text-3);
  background: var(--bg-hover);
  padding: 2px 6px;
  border-radius: 4px;
}
.ce-flex {
  flex: 1;
}
.ce-mode-tip {
  padding: 2px 16px 10px;
  font-size: 11px;
  color: var(--text-3);
  border-bottom: 1px solid var(--border-soft);
}
.ce-body {
  flex: 1;
  display: flex;
  min-height: 0;
}
.ce-preview-col {
  flex: 1;
  min-width: 0;
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ce-sub {
  font-size: 12px;
  font-weight: 700;
  color: var(--text-1);
}
.ce-hint {
  font-size: 11px;
  color: var(--text-3);
  font-weight: 400;
  margin-left: 8px;
}
.ce-preview {
  flex: 1;
  min-height: 300px;
  border: 1px solid var(--border);
  border-radius: 10px;
  overflow: hidden;
  background: var(--bg-panel);
}
.ce-panel {
  width: 380px;
  flex-shrink: 0;
  border-left: 1px solid var(--border-soft);
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.ce-tabs {
  display: flex;
  border-bottom: 1px solid var(--border-soft);
}
.ce-tab {
  flex: 1;
  border: none;
  background: none;
  padding: 10px 0;
  font-size: 12px;
  color: var(--text-3);
  cursor: pointer;
  border-bottom: 2px solid transparent;
}
.ce-tab.on {
  color: var(--accent);
  font-weight: 700;
  border-bottom-color: var(--accent);
}
.ce-pane {
  flex: 1;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.ce-tip {
  font-size: 11px;
  color: var(--text-3);
  background: var(--bg-subtle);
  border-radius: 6px;
  padding: 6px 8px;
  line-height: 1.6;
}
.f-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--text-2);
}
.f-row > span {
  width: 30px;
  flex-shrink: 0;
}
.f-row .input {
  flex: 1;
  min-width: 0;
}
.f-row .x {
  color: var(--text-3);
  font-style: normal;
}
.fill-presets {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
  flex: 1;
}
.fill-dot {
  width: 20px;
  height: 20px;
  border-radius: 5px;
  border: 1px solid var(--border-strong);
  cursor: pointer;
}
.fill-dot.active {
  outline: 2px solid #1677ff;
}
.color-pick {
  width: 22px;
  height: 22px;
  border: none;
  padding: 0;
  cursor: pointer;
  background: none;
}
.port-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.port-row-wrap {
  border: 1px solid var(--border-soft);
  border-radius: 8px;
  padding: 7px 8px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  background: var(--bg-subtle);
  cursor: pointer;
}
.port-row-wrap.selected {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.port-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.port-id {
  font-size: 10px;
  color: var(--text-3);
}
.port-badge {
  font-size: 10px;
  color: var(--accent);
  background: var(--accent-soft);
  border-radius: 4px;
  padding: 1px 5px;
  flex-shrink: 0;
}
.port-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  flex-shrink: 0;
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.12);
}
/* 端口两行两列（纵向堆叠，杜绝横向滚动「翻页」） */
.port-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 5px;
  min-width: 0;
}
.port-grid .input,
.port-grid .ms {
  min-width: 0;
}
.port-region-pos {
  font-size: 11px;
  color: var(--text-3);
  border: 1px dashed var(--border);
  border-radius: 6px;
  padding: 5px 8px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.port-remark {
  font-size: 11px;
}
.ce-json {
  flex: 1;
  min-height: 180px;
  font-family: 'SF Mono', Menlo, Consolas, monospace;
  font-size: 11px;
  line-height: 1.5;
  resize: none;
  white-space: pre;
}
.ce-error {
  font-size: 11px;
  color: #dc2626;
  background: rgba(220, 38, 38, 0.12);
  border-radius: 6px;
  padding: 6px 8px;
  word-break: break-all;
}
.ce-foot {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  border-top: 1px solid var(--border);
}
.ce-foot-tip {
  font-size: 11px;
  color: var(--text-3);
}

/* ---------------- 图片组件：预览 + 区域选区 ---------------- */
.img-preview {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 14px;
  background:
    linear-gradient(45deg, var(--bg-subtle) 25%, transparent 25%, transparent 75%, var(--bg-subtle) 75%),
    linear-gradient(45deg, var(--bg-subtle) 25%, transparent 25%, transparent 75%, var(--bg-subtle) 75%);
  background-size: 16px 16px;
  background-position: 0 0, 8px 8px;
}
.img-stage {
  position: relative;
  cursor: crosshair;
  user-select: none;
  max-width: 100%;
  max-height: 100%;
  line-height: 0;
}
.img-stage img {
  max-width: 100%;
  max-height: calc(700px - 220px);
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  background: var(--bg-panel);
  pointer-events: none;
}
.region-mark {
  position: absolute;
  border: 1.5px dashed #1677ff;
  background: rgba(22, 119, 255, 0.08);
  border-radius: 3px;
  cursor: pointer;
}
.region-mark.sel {
  border-color: #fa8c16;
  background: rgba(250, 140, 22, 0.12);
}
.region-dot {
  position: absolute;
  left: 50%;
  top: 50%;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  transform: translate(-50%, -50%);
  box-shadow: 0 0 0 1.5px #ffffff, 0 0 0 3px rgba(15, 23, 42, 0.25);
  pointer-events: none;
}
.region-label {
  position: absolute;
  left: 50%;
  top: 100%;
  transform: translate(-50%, 2px);
  font-size: 9px;
  color: #1677ff;
  background: rgba(255, 255, 255, 0.9);
  border-radius: 3px;
  padding: 0 3px;
  white-space: nowrap;
  pointer-events: none;
}
.region-del {
  position: absolute;
  right: -9px;
  top: -9px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  border: none;
  background: #dc2626;
  color: #ffffff;
  font-size: 10px;
  line-height: 18px;
  padding: 0;
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.12s;
}
.region-mark:hover .region-del {
  opacity: 1;
}
.region-draft {
  position: absolute;
  border: 1.5px dashed #fa8c16;
  background: rgba(250, 140, 22, 0.1);
  border-radius: 3px;
  pointer-events: none;
}
.img-ctl {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 0;
}
.img-thumb {
  width: 44px;
  height: 34px;
  object-fit: contain;
  border: 1px solid var(--border);
  border-radius: 5px;
  background: var(--bg-subtle);
}

/* ---------------- 去背景对话框 ---------------- */
.bg-dialog {
  flex: 1;
  display: flex;
  gap: 16px;
  min-height: 0;
  padding: 14px 16px;
}
.bg-preview-col {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.bg-checker {
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--border);
  border-radius: 10px;
  position: relative;
  background:
    linear-gradient(45deg, var(--bg-subtle) 25%, transparent 25%, transparent 75%, var(--bg-subtle) 75%),
    linear-gradient(45deg, var(--bg-subtle) 25%, transparent 25%, transparent 75%, var(--bg-subtle) 75%);
  background-size: 18px 18px;
  background-position: 0 0, 9px 9px;
  overflow: hidden;
}
.bg-checker img {
  max-width: 92%;
  max-height: 92%;
  object-fit: contain;
}
.bg-loading {
  position: absolute;
  top: 8px;
  right: 10px;
  font-size: 11px;
  color: var(--accent);
  background: var(--bg-panel);
  border-radius: 999px;
  padding: 2px 10px;
}
.bg-controls {
  width: 300px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
  border-left: 1px solid var(--border-soft);
  padding-left: 16px;
  overflow-y: auto;
}
.bg-ctl-head {
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  color: var(--text-2);
  font-weight: 700;
  margin-bottom: 4px;
}
.bg-ctl-head code {
  color: var(--accent);
}
.bg-range {
  width: 100%;
  accent-color: #1677ff;
  cursor: pointer;
}
.bg-ctl-tip {
  font-size: 11px;
  color: var(--text-3);
  margin-top: 4px;
}
.bg-check {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-2);
  cursor: pointer;
}
.bg-stat {
  font-size: 12px;
  color: var(--text-2);
  background: var(--bg-subtle);
  border-radius: 6px;
  padding: 6px 8px;
}
.bg-stat b {
  color: var(--accent);
}
.bg-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
</style>
