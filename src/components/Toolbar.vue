<script setup lang="ts">
/**
 * Toolbar — 顶栏（嘉立创 EDA 专业版风格）
 * 浅色专业工具条：工程名 + 菜单栏（文件/编辑/查看/帮助）+ 图标工具组 + 过滤/搜索 + 视图控制。
 * 所有图标为内联 SVG（stroke 风格），无第三方图标依赖。
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import {
  applyLibraryToDoc,
  canRedo,
  canUndo,
  createFile,
  createSampleDoc,
  docTick,
  dirty,
  exportRmtopoCsv,
  exportRmtopoText,
  getDoc,
  importRmtopoText,
  isDirty,
  loadDoc,
  markSaved,
  newDoc,
  redo,
  undo,
} from '../composables/useRmtopo'
import { beforeLoadHook, beforeSaveHook, pushTopo } from '../adapter/team-system'
import { confirmDialog, editorApi, toast, useEditorUi, useTheme } from '../composables/useEditorUi'
import { downloadText } from '../utils/download'
import ModernSelect from './ModernSelect.vue'

const ui = useEditorUi()
const { theme, isDark, setTheme } = useTheme()
const openMenu = ref<string | null>(null)
const settingsOpen = ref(false)
const fileInput = ref<HTMLInputElement | null>(null)
/** 二级菜单用 fixed 定位（工具栏 overflow 裁剪会让 absolute 下拉不可见） */
const menuPos = reactive({ x: 0, y: 0 })

const THEME_OPTIONS: Array<{ value: 'light' | 'dark' | 'system'; label: string }> = [
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
  { value: 'system', label: '跟随系统' },
]

function toggleSettings(e?: MouseEvent): void {
  if (settingsOpen.value) {
    settingsOpen.value = false
    return
  }
  if (e?.currentTarget instanceof HTMLElement) {
    const r = e.currentTarget.getBoundingClientRect()
    menuPos.x = r.right - 190
    menuPos.y = r.bottom + 3
  }
  settingsOpen.value = true
  openMenu.value = null
}

function toggleMenu(key: string, e?: MouseEvent): void {
  if (openMenu.value === key) {
    openMenu.value = null
    return
  }
  if (e?.currentTarget instanceof HTMLElement) {
    const r = e.currentTarget.getBoundingClientRect()
    menuPos.x = r.left
    menuPos.y = r.bottom + 3
  }
  openMenu.value = key
}

/** 菜单栏行为：任一菜单已展开时，悬浮到其他菜单直接切换（无需再点击） */
function hoverMenu(key: string, e?: MouseEvent): void {
  if ((!openMenu.value && !settingsOpen.value) || openMenu.value === key) return
  if (e?.currentTarget instanceof HTMLElement) {
    const r = e.currentTarget.getBoundingClientRect()
    menuPos.x = r.left
    menuPos.y = r.bottom + 3
  }
  openMenu.value = key
  settingsOpen.value = false
}

/** 菜单展开时悬浮到设置齿轮 → 直接切换到设置下拉 */
function hoverSettings(e?: MouseEvent): void {
  if (!openMenu.value || settingsOpen.value) return
  if (e?.currentTarget instanceof HTMLElement) {
    const r = e.currentTarget.getBoundingClientRect()
    menuPos.x = r.right - 190
    menuPos.y = r.bottom + 3
  }
  openMenu.value = null
  settingsOpen.value = true
}

// ---------------------------------------------------------------- SVG 图标（stroke 风格，24 viewBox）
const ICONS: Record<string, string> = {
  new: 'M14 3h-7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5z M14 3v5h5 M12 12v6 M9 15h6',
  sample: 'M21 8l-9-5-9 5v8l9 5 9-5V8z M3 8l9 5 9-5 M12 13v8',
  import: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z M12 11v5 M9.5 13.5 12 16l2.5-2.5',
  save: 'M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z M17 21v-8H7v8 M7 3v5h8',
  csv: 'M3 5h18v14H3z M3 10h18 M9 10v9',
  image: 'M3 5h18v14H3z M3 15l5-5 4 4 3-3 6 6',
  sync: 'M21 12a9 9 0 1 1-2.64-6.36 M21 3v6h-6',
  undo: 'M9 14 4 9l5-5 M4 9h10a6 6 0 0 1 6 6v5',
  redo: 'M15 14l5-5-5-5 M20 9H10a6 6 0 0 0-6 6v5',
  copy: 'M8 8h12v12H8z M16 8V4H4v12h4',
  paste: 'M8 4H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-2 M9 2h6v4H9z M9 12h6 M9 16h6',
  trash: 'M3 6h18 M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2 M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6 M10 11v6 M14 11v6',
  fit: 'M4 9V5a1 1 0 0 1 1-1h4 M15 4h4a1 1 0 0 1 1 1v4 M20 15v4a1 1 0 0 1-1 1h-4 M9 20H5a1 1 0 0 1-1-1v-4',
  hash: 'M4 9h16 M4 15h16 M10 3 8 21 M16 3l-2 18',
  flow: 'M4 12h15 M13 6l6 6-6 6',
  merge: 'M6 3v9a4 4 0 0 0 4 4h10 M16 13l4 3-4 3',
  grid: 'M4 4h16v16H4z M4 9.33h16 M4 14.66h16 M9.33 4v16 M14.66 4v16',
  warn: 'M12 3 2.5 20h19L12 3z M12 10v4 M12 16.8v.4',
  kbd: 'M3 6h18v12H3z M7 10h.01 M11 10h.01 M15 10h.01 M7 14h10',
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M12 11v5 M12 8v.4',
  zoomin: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M21 21l-4.35-4.35 M8 11h6 M11 8v6',
  zoomout: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M21 21l-4.35-4.35 M8 11h6',
  plus: 'M12 5v14 M5 12h14',
  minus: 'M5 12h14',
  layers: 'M12 3 2 8l10 5 10-5-10-5z M2 16l10 5 10-5',
  frame: 'M4 8V5a1 1 0 0 1 1-1h3 M16 4h3a1 1 0 0 1 1 1v3 M20 16v3a1 1 0 0 1-1 1h-3 M8 20H5a1 1 0 0 1-1-1v-3 M8 8h8v8H8z',
  gear: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z M12 2v3 M12 19v3 M2 12h3 M19 12h3 M4.9 4.9l2.1 2.1 M17 17l2.1 2.1 M19.1 4.9 17 7 M7 17l-2.1 2.1',
}

// ---------------------------------------------------------------- 菜单定义

interface MenuItem {
  sep?: boolean
  label?: string
  icon?: string
  shortcut?: string
  danger?: boolean
  checked?: () => boolean
  disabled?: () => boolean
  run?: () => void
}

const FILTER_OPTIONS = [
  { value: 'all', label: '全部' },
  { value: 'power', label: '电源线' },
  { value: 'CAN', label: 'CAN' },
  { value: 'I2C', label: 'I2C' },
  { value: 'PWM', label: 'PWM' },
  { value: 'UART', label: 'UART' },
  { value: 'OTHER', label: '其他' },
]

const menus: Array<{ key: string; label: string; items: MenuItem[] }> = [
  {
    key: 'file',
    label: '文件',
    items: [
      { label: '新建文件', icon: 'new', run: () => void onNew() },
      { label: '载入示例工程', icon: 'sample', run: () => void onSample() },
      { label: '导入 .rmtopo…', icon: 'import', run: onImportClick },
      { sep: true },
      { label: '导出 .rmtopo（保存）', icon: 'save', run: () => void onExportTopo() },
      { label: '导出线束清单 CSV', icon: 'csv', run: onExportCsv },
      { label: '导出 SVG 图纸', icon: 'image', run: () => void onExportSvg() },
      { label: '导出 PNG 图纸', icon: 'image', run: () => void onExportPng() },
      { sep: true },
      { label: '同步到战队管理系统…', icon: 'sync', run: () => void onSyncSystem() },
    ],
  },
  {
    key: 'edit',
    label: '编辑',
    items: [
      { label: '撤销', icon: 'undo', shortcut: 'Ctrl+Z', disabled: () => !canUndo.value, run: () => undo() },
      { label: '重做', icon: 'redo', shortcut: 'Ctrl+Shift+Z', disabled: () => !canRedo.value, run: () => redo() },
      { sep: true },
      { label: '复制实例（连带导线）', icon: 'copy', shortcut: 'Ctrl+C', run: () => editorApi.value?.copySelection() },
      { label: '粘贴实例', icon: 'paste', shortcut: 'Ctrl+V', run: () => editorApi.value?.pasteClipboard() },
      { label: '绘制组框（空白处拖拽矩形）', icon: 'frame', run: () => editorApi.value?.startFrameDraw() },
      { sep: true },
      { label: '将组件库更改应用到文档', icon: 'merge', run: () => void onApplyLibrary() },
      { sep: true },
      { label: '删除选中', icon: 'trash', shortcut: 'Delete', danger: true, run: () => editorApi.value?.deleteSelection() },
    ],
  },
  {
    key: 'view',
    label: '查看',
    items: [
      { label: '适配画布', icon: 'fit', run: () => editorApi.value?.fitView() },
      { label: '100% 缩放', run: () => editorApi.value?.zoomReset() },
      { label: '放大', run: () => editorApi.value?.zoomIn() },
      { label: '缩小', run: () => editorApi.value?.zoomOut() },
      { sep: true },
      { label: '线号标签', checked: () => ui.showWireNo, run: () => (ui.showWireNo = !ui.showWireNo) },
      { label: '流向箭头', checked: () => ui.showFlowArrows, run: () => (ui.showFlowArrows = !ui.showFlowArrows) },
      { label: '束合并视图', checked: () => ui.bundleView, run: () => (ui.bundleView = !ui.bundleView) },
      { label: '网格吸附', checked: () => ui.snapToGrid, run: () => (ui.snapToGrid = !ui.snapToGrid) },
      { sep: true },
      { label: '全部分组显示', icon: 'layers', run: () => (ui.hiddenGroups = []) },
    ],
  },
  {
    key: 'help',
    label: '帮助',
    items: [
      { label: '快捷键说明', icon: 'kbd', run: () => void onShortcuts() },
      { label: '关于本编辑器', icon: 'info', run: () => void onAbout() },
    ],
  },
]

async function runItem(item: MenuItem): Promise<void> {
  if (item.disabled?.()) return
  openMenu.value = null
  item.run?.()
}

function onDocMouseDown(e: MouseEvent): void {
  const el = e.target as Element | null
  if (!el?.closest('.menu-wrap')) openMenu.value = null
}

onMounted(() => document.addEventListener('mousedown', onDocMouseDown))
onBeforeUnmount(() => document.removeEventListener('mousedown', onDocMouseDown))

// ---------------------------------------------------------------- 文件操作

async function guardDirty(action: () => void): Promise<void> {
  if (isDirty()) {
    const ok = await confirmDialog({
      title: '未保存的变更',
      content: '当前工程存在未保存的变更，继续操作将覆盖（本地草稿仍保留最后一次自动保存）。是否继续？',
      danger: true,
      okText: '继续',
    })
    if (!ok) return
  }
  await beforeLoadHook()
  action()
}

async function onNew(): Promise<void> {
  await guardDirty(() => {
    newDoc()
    toast.success('已新建空白工程')
  })
}

async function onSample(): Promise<void> {
  await guardDirty(() => {
    loadDoc(createSampleDoc())
    toast.success('已载入内置示例工程')
  })
}

function onImportClick(): void {
  openMenu.value = null
  fileInput.value?.click()
}

async function onImportFile(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  if (isDirty()) {
    const ok = await confirmDialog({
      title: '未保存的变更',
      content: `导入「${file.name}」将覆盖当前未保存内容，是否继续？`,
      danger: true,
      okText: '继续导入',
    })
    if (!ok) return
  }
  try {
    const text = await file.text()
    const res = importRmtopoText(text)
    if (!res.ok) {
      await confirmDialog({
        title: '导入失败：文件校验未通过',
        content: res.errors.join('\n'),
        okText: '知道了',
        hideCancel: true,
        danger: true,
      })
      return
    }
    await beforeLoadHook()
    loadDoc(res.value!)
    toast.success(
      `导入成功：${res.value!.meta.name}（${Object.keys(res.value!.instances).length} 模块 / ${Object.keys(res.value!.wires).length} 导线）`,
    )
    for (const w of res.warnings) toast.warning(`导入警告：${w}`)
  } catch (err) {
    toast.error(`读取文件失败：${(err as Error).message}`)
  }
}

async function onExportTopo(): Promise<void> {
  openMenu.value = null
  const hook = await beforeSaveHook(getDoc())
  if (!hook.ok) {
    toast.error(`保存前校验未通过：${hook.message ?? ''}`)
    return
  }
  // @AI-CONTRACT 导出即 RMTopo 的格式化 JSON（禁止压缩成一行），方便 git diff
  downloadText(`${getDoc().meta.name || 'rmtopo'}.rmtopo`, exportRmtopoText(), 'application/json')
  markSaved()
  toast.success('已导出 .rmtopo（格式化 JSON）')
}

function onExportCsv(): void {
  openMenu.value = null
  downloadText(`${getDoc().meta.name || 'rmtopo'}-线束清单.csv`, exportRmtopoCsv(), 'text/csv')
  toast.success('线束清单 CSV 导出成功（固定字段，供后端解析）')
}

async function onExportSvg(): Promise<void> {
  openMenu.value = null
  await editorApi.value?.exportSvg()
}

async function onExportPng(): Promise<void> {
  openMenu.value = null
  await editorApi.value?.exportPng()
}

async function onSyncSystem(): Promise<void> {
  openMenu.value = null
  const res = await pushTopo(getDoc())
  if (res.ok) toast.success(res.message)
  else toast.warning(res.message)
}

/** 将组件库更改应用到当前文档（改库不影响文档，需手动应用） */
async function onApplyLibrary(): Promise<void> {
  openMenu.value = null
  const n = applyLibraryToDoc()
  if (n === 0) {
    toast.info('文档与组件库一致，无需应用')
    return
  }
  toast.success(`已把 ${n} 个组件的组件库定义应用到当前文档`)
}

async function onShortcuts(): Promise<void> {
  openMenu.value = null
  await confirmDialog({
    title: '快捷键说明',
    content:
      'Delete / Backspace：删除选中元素\n' +
      'Ctrl+Z：撤销\nCtrl+Shift+Z / Ctrl+Y：重做\n' +
      'Ctrl+C / Ctrl+V：复制 / 粘贴实例（连带导线）\n' +
      '鼠标：滚轮缩放 · 右键/中键拖拽平移 · 左键框选 · Ctrl+点击多选\n' +
      '工具栏「组框」：点击后在空白处拖拽绘制；框内组件随框移动，拖入新组件自动扩框\n' +
      '拖动线号标签可改走线；双击线号可改线号\n' +
      '右键器件：编辑组件 / 复制 / 删除',
    okText: '知道了',
    hideCancel: true,
  })
}

async function onAbout(): Promise<void> {
  openMenu.value = null
  await confirmDialog({
    title: '关于',
    content:
      'RM 线束拓扑编辑器 v1（RoboMaster 电控接线拓扑工具）\n' +
      '技术栈：Vue3 + Vite + TypeScript + AntV X6\n' +
      '数据契约：RMTopo 1.3.0（.rmtopo 格式化 JSON）\n' +
      '离线优先，战队管理系统对接入口：src/adapter/team-system.ts',
    okText: '知道了',
    hideCancel: true,
  })
}

// ---------------------------------------------------------------- 顶栏显示

const docName = computed(() => {
  docTick.value
  return getDoc().meta.name || '未命名工程'
})

const zoomPct = computed(() => Math.round(ui.zoom * 100))
</script>

<template>
  <header class="jlc-toolbar">
    <div class="jtb-left">
      <div class="logo">RM</div>
      <div class="proj" :title="docName">
        <span class="proj-name">{{ docName }}</span>
        <span v-if="dirty" class="dirty-dot" title="有未保存变更"></span>
      </div>

      <nav class="menus">
        <div v-for="m in menus" :key="m.key" class="menu-wrap">
          <button
            class="menu-btn"
            :class="{ open: openMenu === m.key }"
            @click.stop="toggleMenu(m.key, $event)"
            @mouseenter="hoverMenu(m.key, $event)"
          >
            {{ m.label }}
          </button>
          <div v-if="openMenu === m.key" class="dropdown" :style="{ left: menuPos.x + 'px', top: menuPos.y + 'px' }" @click.stop>
            <template v-for="(item, i) in m.items" :key="i">
              <div v-if="item.sep" class="dd-sep"></div>
              <button
                v-else
                class="dd-item"
                :class="{ danger: item.danger, disabled: item.disabled?.() }"
                :disabled="item.disabled?.()"
                @click="runItem(item)"
              >
                <svg v-if="item.icon" class="dd-icon" viewBox="0 0 24 24"><path :d="ICONS[item.icon]" /></svg>
                <span v-else class="dd-icon-space"></span>
                <span class="dd-label">
                  <span v-if="item.checked?.()" class="dd-check">✓</span>
                  {{ item.label }}
                </span>
                <span v-if="item.shortcut" class="dd-kbd">{{ item.shortcut }}</span>
              </button>
            </template>
          </div>
        </div>
      </nav>
    </div>

    <div class="jtb-tools">
      <div class="tool-group">
        <button class="tbtn" title="新建空白工程" @click="onNew">
          <svg viewBox="0 0 24 24"><path :d="ICONS.new" /></svg>
        </button>
        <button class="tbtn" title="导入 .rmtopo" @click="onImportClick">
          <svg viewBox="0 0 24 24"><path :d="ICONS.import" /></svg>
        </button>
        <button class="tbtn" title="导出 .rmtopo（保存）" @click="onExportTopo">
          <svg viewBox="0 0 24 24"><path :d="ICONS.save" /></svg>
        </button>
      </div>

      <div class="vsep"></div>

      <div class="tool-group">
        <button class="tbtn" :disabled="!canUndo" title="撤销 Ctrl+Z" @click="undo()">
          <svg viewBox="0 0 24 24"><path :d="ICONS.undo" /></svg>
        </button>
        <button class="tbtn" :disabled="!canRedo" title="重做 Ctrl+Shift+Z" @click="redo()">
          <svg viewBox="0 0 24 24"><path :d="ICONS.redo" /></svg>
        </button>
        <button class="tbtn danger" title="删除选中 Delete" @click="editorApi?.deleteSelection()">
          <svg viewBox="0 0 24 24"><path :d="ICONS.trash" /></svg>
        </button>
        <button
          class="tbtn toggle"
          :class="{ on: ui.drawFrameMode }"
          title="绘制组框（点击后在画布空白处拖拽矩形；框内组件成为成员，随框移动）"
          @click="ui.drawFrameMode = true"
        >
          <svg viewBox="0 0 24 24"><path :d="ICONS.frame" /></svg>
        </button>
      </div>

      <div class="vsep"></div>

      <div class="tool-group">
        <button class="tbtn toggle" :class="{ on: ui.showWireNo }" title="线号标签" @click="ui.showWireNo = !ui.showWireNo">
          <svg viewBox="0 0 24 24"><path :d="ICONS.hash" /></svg>
        </button>
        <button class="tbtn toggle" :class="{ on: ui.showFlowArrows }" title="流向箭头" @click="ui.showFlowArrows = !ui.showFlowArrows">
          <svg viewBox="0 0 24 24"><path :d="ICONS.flow" /></svg>
        </button>
        <button class="tbtn toggle" :class="{ on: ui.bundleView }" title="束合并视图" @click="ui.bundleView = !ui.bundleView">
          <svg viewBox="0 0 24 24"><path :d="ICONS.merge" /></svg>
        </button>
        <button class="tbtn toggle" :class="{ on: ui.snapToGrid }" title="网格吸附" @click="ui.snapToGrid = !ui.snapToGrid">
          <svg viewBox="0 0 24 24"><path :d="ICONS.grid" /></svg>
        </button>
      </div>

      <div class="vsep"></div>

      <ModernSelect
        v-model="ui.signalFilter"
        :options="FILTER_OPTIONS"
        size="small"
        width="92px"
        title="线束过滤"
        class="filter-select"
      />
      <input v-model="ui.searchTerm" class="search-input" placeholder="搜索线号 / 模块名 / 料号…" title="匹配元素将高亮" />
    </div>

    <div class="jtb-right">
      <button class="tbtn warn" :class="{ has: ui.warnings.length }" title="软校验警告列表" @click="ui.warningsOpen = !ui.warningsOpen">
        <svg viewBox="0 0 24 24"><path :d="ICONS.warn" /></svg>
        <span v-if="ui.warnings.length" class="warn-badge">{{ ui.warnings.length }}</span>
      </button>
      <button class="tbtn" title="同步到战队管理系统" @click="onSyncSystem">
        <svg viewBox="0 0 24 24"><path :d="ICONS.sync" /></svg>
      </button>

      <div class="vsep"></div>

      <button class="tbtn" title="适配画布" @click="editorApi?.fitView()">
        <svg viewBox="0 0 24 24"><path :d="ICONS.fit" /></svg>
      </button>
      <div class="zoom-group">
        <button class="tbtn" title="缩小" @click="editorApi?.zoomOut()">
          <svg viewBox="0 0 24 24"><path :d="ICONS.zoomout" /></svg>
        </button>
        <span class="zoom-val" title="点击恢复 100%" @click="editorApi?.zoomReset()">{{ zoomPct }}%</span>
        <button class="tbtn" title="放大" @click="editorApi?.zoomIn()">
          <svg viewBox="0 0 24 24"><path :d="ICONS.zoomin" /></svg>
        </button>
      </div>

      <div class="vsep"></div>

      <!-- 设置（右上角）：主题切换等 -->
      <div class="menu-wrap">
        <button class="tbtn" title="设置" :class="{ on: settingsOpen }" @click.stop="toggleSettings($event)" @mouseenter="hoverSettings($event)">
          <svg viewBox="0 0 24 24"><path :d="ICONS.gear" /></svg>
        </button>
        <div v-if="settingsOpen" class="dropdown" :style="{ left: menuPos.x + 'px', top: menuPos.y + 'px' }" @click.stop>
          <div class="dd-head">设置</div>
          <div class="dd-group-label">主题</div>
          <button
            v-for="t in THEME_OPTIONS"
            :key="t.value"
            class="dd-item"
            @click="
              setTheme(t.value);
              settingsOpen = false
            "
          >
            <span class="dd-icon-space"></span>
            <span class="dd-label">
              <span v-if="theme === t.value" class="dd-check">✓</span>
              {{ t.label }}
            </span>
            <span v-if="t.value === 'dark' && isDark" class="dd-kbd">生效中</span>
          </button>
        </div>
      </div>
    </div>

    <input ref="fileInput" type="file" accept=".rmtopo,.json" hidden @change="onImportFile" />
  </header>
</template>

<style scoped>
.jlc-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 42px;
  padding: 0 10px;
  background: var(--bg-panel);
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
  overflow-x: auto;
  user-select: none;
}

/* 左：logo + 工程名 + 菜单 */
.jtb-left {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
}
.logo {
  width: 26px;
  height: 26px;
  border-radius: 6px;
  background: linear-gradient(135deg, #2456e6, #1a3fb8);
  color: #ffffff;
  font-size: 11px;
  font-weight: 800;
  display: flex;
  align-items: center;
  justify-content: center;
  letter-spacing: 0.5px;
}
.proj {
  display: flex;
  align-items: center;
  gap: 5px;
  max-width: 180px;
}
.proj-name {
  font-size: 12px;
  font-weight: 700;
  color: var(--text-1);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dirty-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #f59e0b;
  flex-shrink: 0;
}

.menus {
  display: flex;
  align-items: center;
}
.menu-wrap {
  position: relative;
}
.menu-btn {
  border: none;
  background: none;
  font-size: 12px;
  color: var(--text-2);
  padding: 5px 9px;
  border-radius: 5px;
  cursor: pointer;
}
.menu-btn:hover,
.menu-btn.open {
  background: var(--bg-hover);
  color: var(--text-1);
}
.dropdown {
  position: fixed;
  min-width: 210px;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: 8px;
  box-shadow: var(--shadow-panel);
  padding: 5px;
  z-index: 90;
}
.dd-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  text-align: left;
  border: none;
  background: none;
  padding: 7px 8px;
  font-size: 12px;
  border-radius: 6px;
  cursor: pointer;
  color: var(--text-1);
}
.dd-item:hover:not(:disabled) {
  background: var(--bg-hover);
}
.dd-item.danger {
  color: #dc2626;
}
.dd-item.disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.dd-icon {
  width: 15px;
  height: 15px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
  flex-shrink: 0;
}
.dd-icon-space {
  width: 15px;
  flex-shrink: 0;
}
.dd-label {
  flex: 1;
  white-space: nowrap;
}
.dd-check {
  color: var(--accent);
  margin-right: 3px;
}
.dd-kbd {
  font-size: 10px;
  color: var(--text-3);
  background: var(--bg-hover);
  border-radius: 4px;
  padding: 1px 5px;
  white-space: nowrap;
}
.dd-head {
  padding: 6px 10px;
  font-size: 12px;
  font-weight: 800;
  color: var(--text-1);
  border-bottom: 1px solid var(--border-soft);
  margin-bottom: 4px;
}
.dd-group-label {
  font-size: 10px;
  color: var(--text-3);
  padding: 4px 10px 0;
}
.dd-sep {
  height: 1px;
  background: var(--border-soft);
  margin: 4px 6px;
}

/* 中：工具组 */
.jtb-tools {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 0;
}
.tool-group {
  display: flex;
  align-items: center;
  gap: 2px;
}
.vsep {
  width: 1px;
  height: 18px;
  background: var(--border);
  margin: 0 3px;
  flex-shrink: 0;
}
.tbtn {
  position: relative;
  width: 28px;
  height: 28px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
  border-radius: 6px;
  background: none;
  color: var(--text-2);
  cursor: pointer;
  flex-shrink: 0;
}
.tbtn svg {
  width: 16px;
  height: 16px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.tbtn:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--text-1);
}
.tbtn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}
.tbtn.toggle.on {
  background: var(--accent-soft);
  color: var(--accent);
}
.tbtn.danger:hover {
  background: #fef2f2;
  color: #dc2626;
}
.tbtn.warn.has {
  color: #d97706;
}
.warn-badge {
  position: absolute;
  top: -3px;
  right: -3px;
  min-width: 14px;
  height: 14px;
  border-radius: 7px;
  background: #ef4444;
  color: #ffffff;
  font-size: 9px;
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0 3px;
}
.filter-select {
  flex-shrink: 0;
}
.search-input {
  padding: 4px 8px;
  font-size: 12px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: var(--bg-subtle);
  color: var(--text-1);
  width: 170px;
  outline: none;
  flex-shrink: 0;
}
.search-input:focus {
  border-color: var(--accent);
  background: var(--input-bg);
}

/* 右：视图控制 */
.jtb-right {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.zoom-group {
  display: flex;
  align-items: center;
  gap: 1px;
}
.zoom-val {
  font-size: 11px;
  color: var(--text-2);
  min-width: 38px;
  text-align: center;
  cursor: pointer;
}
</style>
