<script setup lang="ts">
/**
 * App — 布局：工具栏 / 左组件库 / 画布 / 右属性面板 / 状态栏 + 弹窗、Toast
 * 未保存变更：关闭/刷新页面时 beforeunload 拦截；本地草稿自动保存兜底。
 */
import { onMounted } from 'vue'
import Toolbar from './components/Toolbar.vue'
import FileTabs from './components/FileTabs.vue'
import ComponentPanel from './components/ComponentPanel.vue'
import ComponentEditor from './components/ComponentEditor.vue'
import PropertyPanel from './components/PropertyPanel.vue'
import WarningPanel from './components/WarningPanel.vue'
import X6Editor from './components/X6Editor.vue'
import {
  createSampleDoc,
  createFile,
  docTick,
  dirty,
  fileList,
  getDoc,
  lastSavedAt,
  draftRestored,
} from './composables/useRmtopo'
import {
  editorApi,
  resolveConfirm,
  resolvePromptText,
  resolveSolderPrompt,
  toast,
  useComponentEditorState,
  useConfirmState,
  useEditorUi,
  usePromptTextState,
  useSolderState,
  useToasts,
} from './composables/useEditorUi'
import { SIGNAL_COLORS, type SignalType } from './types/rmtopo'
import ModernSelect from './components/ModernSelect.vue'

const SIGNAL_SELECT_OPTS = (['POWER', 'GND', 'CAN', 'I2C', 'PWM', 'UART', 'OTHER'] as SignalType[]).map((s) => ({
  value: s,
  label: s,
  color: SIGNAL_COLORS[s],
}))

const ui = useEditorUi()
const confirm = useConfirmState()
const solder = useSolderState()
const prompt = usePromptTextState()
const componentEditor = useComponentEditorState()
const toasts = useToasts()

onMounted(() => {
  // 未保存变更 → 关闭 / 刷新页面时浏览器弹窗
  window.addEventListener('beforeunload', (e) => {
    if (dirty.value) {
      e.preventDefault()
      e.returnValue = ''
    }
  })
  if (draftRestored.value) {
    setTimeout(() => toast.info('已从本地恢复上次打开的文件'), 50)
  } else if (fileList.value.length === 0) {
    // 首次使用：创建示例文件
    createFile('示例：云台底盘电源拓扑', createSampleDoc())
    setTimeout(() => toast.info('已创建示例文件，可通过「文件 → 新建文件」新建'), 50)
  }
})

function saveTime(): string {
  if (!lastSavedAt.value) return '—'
  const d = new Date(lastSavedAt.value)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function counts(): string {
  docTick.value
  const doc = getDoc()
  return `模块 ${Object.keys(doc.instances).length} · 导线 ${Object.keys(doc.wires).length} · 线束 ${Object.keys(doc.bundles).length} · 标注 ${Object.keys(doc.notes).length}`
}

function solderConfirm(): void {
  resolveSolderPrompt({ label: solder.label.trim(), signalType: solder.signalType })
}
</script>

<template>
  <div class="app">
    <Toolbar />
    <FileTabs />

    <div class="main">
      <ComponentPanel />
      <section class="canvas-wrap">
        <X6Editor />
        <WarningPanel v-if="ui.warningsOpen" />
      </section>
      <PropertyPanel />
    </div>

    <footer class="statusbar">
      <span>{{ Math.round(ui.zoom * 100) }}%</span>
      <span class="sep">|</span>
      <span>{{ counts() }}</span>
      <span class="flex"></span>
      <span class="save" :class="{ dirty: dirty }">{{ dirty ? '● 未保存' : '✓ 已保存' }}</span>
      <span class="sep">|</span>
      <span>上次快照 {{ saveTime() }}</span>
    </footer>

    <!-- Toast -->
    <div class="toast-box">
      <div v-for="t in toasts" :key="t.id" class="toast" :class="t.type">{{ t.text }}</div>
    </div>

    <!-- 通用确认弹窗 -->
    <div v-if="confirm.open" class="modal-mask" @click.self="resolveConfirm(false)">
      <div class="modal">
        <h3 class="modal-title">{{ confirm.title }}</h3>
        <p class="modal-content">{{ confirm.content }}</p>
        <div class="modal-actions">
          <button v-if="!confirm.hideCancel" class="btn" @click="resolveConfirm(false)">{{ confirm.cancelText }}</button>
          <button class="btn" :class="confirm.danger ? 'btn-danger' : 'btn-primary'" @click="resolveConfirm(true)">
            {{ confirm.okText }}
          </button>
        </div>
      </div>
    </div>

    <!-- 焊接点创建弹窗（连线拖到器件本体时） -->
    <div v-if="solder.open" class="modal-mask" @click.self="resolveSolderPrompt(null)">
      <div class="modal">
        <h3 class="modal-title">创建焊接点</h3>
        <p class="modal-content">导线端点落在器件本体上，将创建自定义焊接端点（仅存在于导线端点中，不写入组件模板）。</p>
        <label class="f-row">
          <span>焊盘名</span>
          <input v-model="solder.label" class="input" placeholder="如 S1" @keyup.enter="solderConfirm" />
        </label>
        <label class="f-row">
          <span>信号类型</span>
          <ModernSelect v-model="solder.signalType" :options="SIGNAL_SELECT_OPTS" />
        </label>
        <div class="modal-actions">
          <button class="btn" @click="resolveSolderPrompt(null)">取消</button>
          <button class="btn btn-primary" @click="solderConfirm">创建</button>
        </div>
      </div>
    </div>

    <!-- 通用输入弹窗（双击线号改名等） -->
    <div v-if="prompt.open" class="modal-mask" @click.self="resolvePromptText(null)">
      <div class="modal">
        <h3 class="modal-title">{{ prompt.title }}</h3>
        <label class="f-row">
          <span>{{ prompt.label }}</span>
          <input
            v-model="prompt.value"
            class="input"
            autofocus
            @keyup.enter="resolvePromptText(prompt.value)"
          />
        </label>
        <div class="modal-actions">
          <button class="btn" @click="resolvePromptText(null)">取消</button>
          <button class="btn btn-primary" @click="resolvePromptText(prompt.value)">确定</button>
        </div>
      </div>
    </div>

    <!-- 所见即所得组件编辑器 -->
    <ComponentEditor v-if="componentEditor.open" />
  </div>
</template>

<style scoped>
.app {
  display: flex;
  flex-direction: column;
  height: 100vh;
  overflow: hidden;
}
.main {
  flex: 1;
  display: flex;
  min-height: 0;
}
.canvas-wrap {
  flex: 1;
  position: relative;
  min-width: 0;
}
.statusbar {
  height: 26px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 12px;
  font-size: 11px;
  color: var(--text-2);
  background: var(--bg-subtle);
  border-top: 1px solid var(--border);
  flex-shrink: 0;
}
.statusbar .sep {
  color: var(--border-strong);
}
.statusbar .flex {
  flex: 1;
}
.save.dirty {
  color: #d97706;
  font-weight: 700;
}
.toast-box {
  position: fixed;
  top: 54px;
  right: 16px;
  z-index: 200;
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-width: 360px;
}
.toast {
  padding: 9px 14px;
  border-radius: 8px;
  font-size: 12px;
  color: #ffffff;
  box-shadow: 0 6px 18px rgba(15, 23, 42, 0.25);
  animation: toast-in 0.18s ease-out;
}
.toast.success {
  background: #16a34a;
}
.toast.error {
  background: #dc2626;
}
.toast.warning {
  background: #d97706;
}
.toast.info {
  background: #2563eb;
}
@keyframes toast-in {
  from {
    opacity: 0;
    transform: translateY(-6px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}
.modal-mask {
  position: fixed;
  inset: 0;
  background: rgba(15, 23, 42, 0.45);
  z-index: 300;
  display: flex;
  align-items: center;
  justify-content: center;
}
.modal {
  width: 420px;
  max-width: calc(100vw - 40px);
  background: var(--bg-panel);
  border-radius: 12px;
  padding: 18px 20px;
  box-shadow: 0 20px 60px rgba(15, 23, 42, 0.35);
}
.modal-title {
  margin: 0 0 8px;
  font-size: 15px;
  color: var(--text-1);
}
.modal-content {
  margin: 0 0 14px;
  font-size: 12px;
  color: var(--text-2);
  line-height: 1.7;
  white-space: pre-wrap;
  word-break: break-all;
}
.modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
.f-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
  font-size: 12px;
  color: var(--text-2);
}
.f-row > span {
  width: 60px;
  flex-shrink: 0;
}
.f-row .input {
  flex: 1;
}
</style>
