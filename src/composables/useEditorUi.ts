/**
 * useEditorUi — 编辑器 UI 全局状态（工具栏开关、选择、警告、弹窗、Toast）
 * 单例 reactive；X6Editor 负责把选择 / 缩放等视图状态写回这里。
 */
import { computed, reactive, ref, shallowRef, watch } from 'vue'
import { SIGNAL_TYPES, type SignalType } from '../types/rmtopo'
import type { SoftWarning } from './useRmtopo'

export interface SelectionState {
  instances: string[]
  wires: string[]
  notes: string[]
  bundles: string[]
  frames: string[]
}

export interface ToastItem {
  id: number
  type: 'success' | 'error' | 'warning' | 'info'
  text: string
}

const ui = reactive({
  // 工具栏开关
  snapToGrid: true,
  showWireNo: true,
  showFlowArrows: true,
  bundleView: false,
  signalFilter: 'all',
  searchTerm: '',
  /** 绘制组框模式（工具栏/菜单触发，画布上拖拽绘制矩形框） */
  drawFrameMode: false,
  // 分组隐藏（'' 表示未分组）
  hiddenGroups: [] as string[],
  // 当前选择（由 X6Editor 写回）
  selection: { instances: [], wires: [], notes: [], bundles: [], frames: [] } as SelectionState,
  // 警告
  warnings: [] as SoftWarning[],
  warningsOpen: false,
  // 缩放
  zoom: 1,
  // 剪贴板（复制器件实例 id 列表）
  clipboard: [] as string[],
})

export function useEditorUi() {
  return ui
}

// ---------------------------------------------------------------- 主题（浅色 / 暗黑 / 跟随系统）

export type ThemeMode = 'light' | 'dark' | 'system'

const THEME_KEY = 'rm-topo-theme'
const theme = ref<ThemeMode>((localStorage.getItem(THEME_KEY) as ThemeMode) || 'system')
const systemDark = ref(window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false)

/** 当前是否为暗黑（计算值） */
const isDark = computed(() => (theme.value === 'system' ? systemDark.value : theme.value === 'dark'))

function applyTheme(): void {
  document.documentElement.classList.toggle('dark', isDark.value)
}

// 初始化应用 + 监听系统主题变化
applyTheme()
window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', (e) => {
  systemDark.value = e.matches
})
watch([theme, systemDark], applyTheme)

function setTheme(mode: ThemeMode): void {
  theme.value = mode
  try {
    localStorage.setItem(THEME_KEY, mode)
  } catch {
    /* ignore */
  }
}

export function useTheme() {
  return { theme, isDark, setTheme }
}

// ---------------------------------------------------------------- Toast

const toasts = ref<ToastItem[]>([])
let toastSeq = 0

export function pushToast(type: ToastItem['type'], text: string, duration = 3600): void {
  const id = ++toastSeq
  toasts.value.push({ id, type, text })
  setTimeout(() => {
    toasts.value = toasts.value.filter((t) => t.id !== id)
  }, duration)
}

export const toast = {
  success: (t: string) => pushToast('success', t),
  error: (t: string) => pushToast('error', t, 6000),
  warning: (t: string) => pushToast('warning', t, 5000),
  info: (t: string) => pushToast('info', t),
}

export function useToasts() {
  return toasts
}

// ---------------------------------------------------------------- 确认弹窗

export interface ConfirmOptions {
  title: string
  content: string
  okText?: string
  cancelText?: string
  danger?: boolean
  /** 只显示一个按钮（错误提示用） */
  hideCancel?: boolean
}

interface ConfirmState extends Required<Omit<ConfirmOptions, 'content'>> {
  content: string
  open: boolean
  resolve?: (v: boolean) => void
}

const confirmState = reactive<ConfirmState>({
  open: false,
  title: '',
  content: '',
  okText: '确定',
  cancelText: '取消',
  danger: false,
  hideCancel: false,
})

export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    confirmState.open = true
    confirmState.title = opts.title
    confirmState.content = opts.content
    confirmState.okText = opts.okText ?? '确定'
    confirmState.cancelText = opts.cancelText ?? '取消'
    confirmState.danger = opts.danger ?? false
    confirmState.hideCancel = opts.hideCancel ?? false
    confirmState.resolve = resolve
  })
}

export function resolveConfirm(v: boolean): void {
  confirmState.open = false
  confirmState.resolve?.(v)
  confirmState.resolve = undefined
}

export function useConfirmState() {
  return confirmState
}

// ---------------------------------------------------------------- 焊接点弹窗（连线拖到器件本体时）

export interface SolderPadResult {
  label: string
  signalType: SignalType
}

interface SolderPromptState {
  open: boolean
  label: string
  signalType: SignalType
  resolve?: (v: SolderPadResult | null) => void
}

const solderState = reactive<SolderPromptState>({ open: false, label: '', signalType: 'OTHER' })

export function promptSolderPad(defaults: { label: string; signalType: SignalType }): Promise<SolderPadResult | null> {
  return new Promise((resolve) => {
    solderState.open = true
    solderState.label = defaults.label
    solderState.signalType = defaults.signalType
    solderState.resolve = resolve
  })
}

export function resolveSolderPrompt(v: SolderPadResult | null): void {
  solderState.open = false
  solderState.resolve?.(v)
  solderState.resolve = undefined
}

export function useSolderState() {
  return solderState
}

// ---------------------------------------------------------------- 通用输入弹窗（如双击线号改名）

interface PromptTextState {
  open: boolean
  title: string
  label: string
  value: string
  resolve?: (v: string | null) => void
}

const promptState = reactive<PromptTextState>({ open: false, title: '', label: '', value: '' })

export function promptText(defaults: { title: string; label: string; value: string }): Promise<string | null> {
  return new Promise((resolve) => {
    promptState.open = true
    promptState.title = defaults.title
    promptState.label = defaults.label
    promptState.value = defaults.value
    promptState.resolve = resolve
  })
}

export function resolvePromptText(v: string | null): void {
  promptState.open = false
  promptState.resolve?.(v)
  promptState.resolve = undefined
}

export function usePromptTextState() {
  return promptState
}

export const SOLDER_SIGNAL_OPTIONS: SignalType[] = [...SIGNAL_TYPES]

// ---------------------------------------------------------------- 组件编辑器（所见即所得）

/**
 * mode:
 * - library：编辑组件库定义（保存入库，不影响当前文档）
 * - doc：编辑文档内定义（本文档全部同型组件生效）
 * - instance：仅此实例（保存为新的 compId 变体并重绑该实例）
 */
export type ComponentEditorMode = 'library' | 'doc' | 'instance'

export interface ComponentEditorState {
  open: boolean
  /** null 表示新建 */
  compId: string | null
  isNew: boolean
  mode: ComponentEditorMode
  /** mode=instance 时要重绑的实例 id */
  instanceId: string | null
}

const componentEditor = reactive<ComponentEditorState>({
  open: false,
  compId: null,
  isNew: false,
  mode: 'doc',
  instanceId: null,
})

export function openComponentEditor(
  compId: string | null,
  isNew = false,
  mode: ComponentEditorMode = isNew ? 'library' : 'doc',
  instanceId: string | null = null,
): void {
  componentEditor.open = true
  componentEditor.compId = compId
  componentEditor.isNew = isNew
  componentEditor.mode = isNew ? (mode === 'doc' ? 'library' : mode) : mode
  componentEditor.instanceId = instanceId
}

export function closeComponentEditor(): void {
  componentEditor.open = false
}

export function useComponentEditorState() {
  return componentEditor
}

// ---------------------------------------------------------------- 编辑器 API（由 X6Editor 注册）

export interface EditorApi {
  fitView(): void
  zoomIn(): void
  zoomOut(): void
  zoomReset(): void
  /** 定位并选中第一个存在的元素 */
  locate(ids: string[]): void
  /** 在视口中心添加组件实例 */
  addAtCenter(compId: string): void
  exportSvg(): Promise<void>
  exportPng(): Promise<void>
  clearSelection(): void
  copySelection(): void
  pasteClipboard(): void
  deleteSelection(): void
  /** 进入「绘制组框」模式：画布空白处拖拽绘制矩形框，框内组件自动成为成员 */
  startFrameDraw(): void
}

export const editorApi = shallowRef<EditorApi | null>(null)

export function registerEditorApi(api: EditorApi): void {
  editorApi.value = api
}

export function unregisterEditorApi(): void {
  editorApi.value = null
}
