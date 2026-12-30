<script setup lang="ts">
/**
 * WarningPanel — 软校验警告列表（不阻断操作，可定位画布元素）
 */
import { computed } from 'vue'
import { getDoc } from '../composables/useRmtopo'
import { editorApi, useEditorUi } from '../composables/useEditorUi'

const ui = useEditorUi()

const warnings = computed(() => {
  // ui.warnings 由 X6Editor 在每次同步时刷新
  return ui.warnings
})

function locate(key: string): void {
  const w = warnings.value.find((x) => x.key === key)
  if (!w) return
  const ids = [...w.wireIds, ...w.instanceIds]
  if (ids.length) editorApi.value?.locate(ids)
}

function wireNoOf(wireId: string): string {
  return getDoc().wires[wireId]?.wireNo ?? wireId
}
</script>

<template>
  <div class="warn-panel">
    <div class="warn-head">
      <span class="warn-title">软校验警告（{{ warnings.length }}）— 不阻断操作</span>
      <button class="btn btn-mini" @click="ui.warningsOpen = false">收起</button>
    </div>
    <div v-if="!warnings.length" class="warn-empty">✓ 当前无警告</div>
    <div v-else class="warn-list">
      <div v-for="w in warnings" :key="w.key" class="warn-row" :class="w.level">
        <span class="warn-icon">{{ w.level === 'warning' ? '⚠' : 'ℹ' }}</span>
        <span class="warn-msg">
          {{ w.message }}
          <span v-if="w.wireIds.length" class="warn-wires">（{{ w.wireIds.map(wireNoOf).join('、') }}）</span>
        </span>
        <button class="btn btn-mini" @click="locate(w.key)">定位</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.warn-panel {
  position: absolute;
  left: 12px;
  right: 12px;
  bottom: 30px;
  max-height: 220px;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: 10px;
  box-shadow: var(--shadow-panel);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  z-index: 30;
}
.warn-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border-soft);
}
.warn-title {
  font-size: 12px;
  font-weight: 700;
  color: var(--text-1);
}
.warn-empty {
  padding: 14px;
  font-size: 12px;
  color: #16a34a;
}
.warn-list {
  overflow-y: auto;
  padding: 4px 0;
}
.warn-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 12px;
  font-size: 12px;
}
.warn-row.warning .warn-icon,
.warn-row.warning .warn-msg {
  color: #d97706;
}
.warn-row.info .warn-icon,
.warn-row.info .warn-msg {
  color: #2563eb;
}
.warn-msg {
  flex: 1;
}
.warn-wires {
  color: #94a3b8;
  font-size: 11px;
}
</style>
