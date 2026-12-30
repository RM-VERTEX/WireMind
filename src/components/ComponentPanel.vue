<script setup lang="ts">
/**
 * ComponentPanel — 左侧组件库
 * - 拖拽到画布 / 点击添加实例；hover 出现「编辑 / 复制」按钮
 * - 组件以 ComponentDef JSON 描述；编辑器（所见即所得）见 ComponentEditor.vue
 * - 内置组件可被编辑：以同 compId 覆盖保存到当前工程（显示「已改」标记）
 * - 底部分组视图控制（按 groupTag 显示/隐藏器件与线束）
 */
import { computed, onMounted, ref } from 'vue'
import {
  CATEGORIES,
  CATEGORY_LABELS,
  SIGNAL_COLORS,
  type ComponentDef,
} from '../types/rmtopo'
import {
  addCustomComponent,
  collectGroupTags,
  docTick,
  getDoc,
  stableStringify,
} from '../composables/useRmtopo'
import { editorApi, openComponentEditor, toast, useEditorUi } from '../composables/useEditorUi'
import { getComponentLibrary } from '../adapter/team-system'
import { getLibraryComponent, saveUserComponent } from '../adapter/component-library'

const ui = useEditorUi()
const library = ref<ComponentDef[]>([])

onMounted(async () => {
  library.value = await getComponentLibrary()
})

const libraryIds = computed(() => new Set(library.value.map((c) => c.compId)))

/** 文档内组件（存在 RMTopo.components、但不在组件库中——常见于导入的外部文件） */
const docOnlyDefs = computed(() => {
  docTick.value
  const ids = libraryIds.value
  return Object.values(getDoc().components).filter((c) => !ids.has(c.compId))
})

/** 文档内定义与组件库定义是否有差异（提示「应用到文档」会覆盖） */
function docDiffers(compId: string): boolean {
  docTick.value
  const inDoc = getDoc().components[compId]
  const lib = getLibraryComponent(compId)
  if (!inDoc || !lib) return false
  return stableStringify(inDoc) !== stableStringify(lib)
}

const grouped = computed(() => {
  const groups: Array<{ category: string; label: string; items: ComponentDef[] }> = []
  for (const cat of CATEGORIES) {
    const items = library.value.filter((c) => c.category === cat)
    if (items.length) groups.push({ category: cat, label: CATEGORY_LABELS[cat], items })
  }
  return groups
})

function onDragStart(e: DragEvent, compId: string): void {
  e.dataTransfer?.setData('text/rm-comp', compId)
  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'copy'
}

function addCenter(compId: string): void {
  editorApi.value?.addAtCenter(compId)
}

function editDef(compId: string): void {
  // 组件库面板编辑 → 库定义（保存入库，不影响当前文档）
  openComponentEditor(compId, false, 'library')
}

/** 复制定义：以该组件为模板打开编辑器，保存时生成新组件 */
function copyDef(compId: string): void {
  openComponentEditor(compId, true, 'library')
}

/** 把文档内组件保存进组件库（跨文档复用） */
function saveDocDefToLibrary(compId: string): void {
  const def = getDoc().components[compId]
  if (!def) return
  saveUserComponent(JSON.parse(JSON.stringify(def)))
  toast.success(`已把「${def.name}」存入组件库`)
}

// ---------------------------------------------------------------- 分组显示控制

const groupTags = computed(() => {
  docTick.value
  const tags = collectGroupTags(getDoc())
  for (const t of ui.hiddenGroups) if (t && !tags.includes(t)) tags.push(t)
  return tags
})

function isHidden(tag: string): boolean {
  return ui.hiddenGroups.includes(tag)
}

function toggleGroup(tag: string): void {
  const list = [...ui.hiddenGroups]
  const i = list.indexOf(tag)
  if (i >= 0) list.splice(i, 1)
  else list.push(tag)
  ui.hiddenGroups = list
}

function showAllGroups(): void {
  ui.hiddenGroups = []
}
</script>

<template>
  <aside class="comp-panel">
    <div class="panel-head">
      <span class="panel-title">组件库</span>
      <button class="btn btn-primary btn-mini" @click="openComponentEditor(null, true)">＋ 新建组件</button>
    </div>

    <div class="lib-list">
      <div v-for="g in grouped" :key="g.category" class="lib-group">
        <div class="group-title">{{ g.label }}</div>
        <div
          v-for="c in g.items"
          :key="c.compId"
          class="lib-item"
          draggable="true"
          @dragstart="onDragStart($event, c.compId)"
          @click="addCenter(c.compId)"
          :title="`${c.name}（拖到画布或点击添加）`"
        >
          <div class="lib-item-top">
            <span class="lib-item-name">{{ c.name }}</span>
            <span v-if="docDiffers(c.compId)" class="modified-tag" title="文档内定义与组件库不一致；「编辑 → 应用组件库到文档」将以库定义覆盖">有差异</span>
          </div>
          <div class="lib-item-ports">
            <span
              v-for="p in c.ports.slice(0, 7)"
              :key="p.portId"
              class="port-dot"
              :style="{ background: SIGNAL_COLORS[p.signalType] }"
              :title="`${p.label}（${p.signalType}）`"
            ></span>
            <span v-if="c.ports.length > 7" class="more">+{{ c.ports.length - 7 }}</span>
            <span class="port-count">{{ c.ports.length }} 端口</span>
          </div>
          <div class="lib-item-actions" @click.stop>
            <button class="mini-btn" title="编辑组件库定义（不影响当前文档）" @click="editDef(c.compId)">编辑</button>
            <button class="mini-btn" title="以此为模板新建" @click="copyDef(c.compId)">复制</button>
          </div>
        </div>
      </div>

      <!-- 文档内组件（不在组件库中，常见于导入的外部文件） -->
      <div v-if="docOnlyDefs.length" class="lib-group">
        <div class="group-title">文档内组件（仅当前文档）</div>
        <div
          v-for="c in docOnlyDefs"
          :key="c.compId"
          class="lib-item"
          draggable="true"
          @dragstart="onDragStart($event, c.compId)"
          @click="addCenter(c.compId)"
        >
          <div class="lib-item-top">
            <span class="lib-item-name">{{ c.name }}</span>
          </div>
          <div class="lib-item-ports">
            <span
              v-for="p in c.ports.slice(0, 7)"
              :key="p.portId"
              class="port-dot"
              :style="{ background: SIGNAL_COLORS[p.signalType] }"
            ></span>
            <span v-if="c.ports.length > 7" class="more">+{{ c.ports.length - 7 }}</span>
            <span class="port-count">{{ c.ports.length }} 端口</span>
          </div>
          <div class="lib-item-actions" @click.stop>
            <button class="mini-btn" title="编辑文档内定义" @click="editDef(c.compId)">编辑</button>
            <button class="mini-btn" title="存入组件库（跨文档复用）" @click="saveDocDefToLibrary(c.compId)">入库</button>
          </div>
        </div>
      </div>
    </div>

    <!-- 分组视图控制 -->
    <div class="group-ctrl">
      <div class="group-title">分组显示（按 groupTag）</div>
      <label v-for="tag in groupTags" :key="tag" class="group-row">
        <input type="checkbox" :checked="!isHidden(tag)" @change="toggleGroup(tag)" />
        <span>{{ tag }}</span>
      </label>
      <label class="group-row">
        <input type="checkbox" :checked="!isHidden('')" @change="toggleGroup('')" />
        <span>（未分组）</span>
      </label>
      <button class="btn btn-mini" @click="showAllGroups">全部显示</button>
    </div>
  </aside>
</template>

<style scoped>
.comp-panel {
  width: 236px;
  flex-shrink: 0;
  border-right: 1px solid var(--border);
  background: var(--bg-panel);
  display: flex;
  flex-direction: column;
  overflow-y: auto;
}
.panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 12px 6px;
}
.panel-title {
  font-size: 13px;
  font-weight: 700;
  color: var(--text-1);
}
.lib-list {
  flex: 1;
}
.lib-group {
  padding: 6px 10px;
}
.group-title {
  font-size: 11px;
  color: var(--text-3);
  font-weight: 600;
  margin: 6px 2px;
}
.lib-item {
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 8px 10px 6px;
  margin-bottom: 6px;
  cursor: grab;
  background: var(--bg-panel);
  transition: border-color 0.15s, box-shadow 0.15s;
}
.lib-item:hover {
  border-color: #1677ff;
  box-shadow: 0 2px 8px rgba(22, 119, 255, 0.15);
}
.lib-item-top {
  display: flex;
  align-items: center;
  gap: 6px;
}
.lib-item-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-1);
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.modified-tag {
  font-size: 9px;
  color: #d97706;
  background: #fef3c7;
  border-radius: 4px;
  padding: 1px 5px;
  flex-shrink: 0;
}
.lib-item-ports {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
  margin-top: 5px;
}
.port-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  border: 1px solid rgba(255, 255, 255, 0.9);
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.12);
}
.more,
.port-count {
  font-size: 10px;
  color: #94a3b8;
}
.lib-item-actions {
  display: none;
  gap: 4px;
  margin-top: 6px;
}
.lib-item:hover .lib-item-actions {
  display: flex;
}
.mini-btn {
  flex: 1;
  font-size: 11px;
  padding: 2px 0;
  border: 1px solid var(--border);
  border-radius: 5px;
  background: var(--bg-subtle);
  color: var(--text-2);
  cursor: pointer;
}
.mini-btn:hover {
  background: var(--accent-soft);
  border-color: var(--accent);
  color: var(--accent);
}
.group-ctrl {
  border-top: 1px solid var(--border);
  padding: 8px 12px 12px;
  background: var(--bg-subtle);
}
.group-row {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-2);
  padding: 3px 0;
  cursor: pointer;
}
</style>
