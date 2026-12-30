<script setup lang="ts">
/**
 * FileTabs — 文件标签页（无边记式多文件）
 * 每个标签是一个独立文档（localStorage 各自持久化，随编辑自动保存）。
 */
import { fileList, closeFile, currentFileId, switchFile, flushAutosave, docTick } from '../composables/useRmtopo'
import { confirmDialog, toast } from '../composables/useEditorUi'

async function onSwitch(id: string): Promise<void> {
  if (id === currentFileId.value) return
  flushAutosave()
  switchFile(id)
}

async function onClose(id: string, name: string): Promise<void> {
  const ok = await confirmDialog({
    title: '关闭文件',
    content: `确定关闭「${name}」？该文件将从本地文件列表移除（建议先导出 .rmtopo 备份）。`,
    danger: true,
    okText: '关闭',
  })
  if (!ok) return
  closeFile(id)
  toast.success(`已关闭「${name}」`)
}

function tabName(id: string): string {
  void docTick.value
  return fileList.value.find((f) => f.id === id)?.name ?? '未命名'
}
</script>

<template>
  <div v-if="fileList.length > 0" class="file-tabs">
    <button
      v-for="f in fileList"
      :key="f.id"
      class="ftab"
      :class="{ on: f.id === currentFileId }"
      :title="tabName(f.id)"
      @click="onSwitch(f.id)"
    >
      <span class="ftab-name">{{ tabName(f.id) }}</span>
      <span class="ftab-close" title="关闭文件" @click.stop="onClose(f.id, tabName(f.id))">×</span>
    </button>
  </div>
</template>

<style scoped>
.file-tabs {
  display: flex;
  align-items: stretch;
  gap: 2px;
  background: var(--bg-tabs);
  border-bottom: 1px solid var(--border);
  padding: 0 8px;
  height: 30px;
  flex-shrink: 0;
  overflow-x: auto;
}
.ftab {
  display: flex;
  align-items: center;
  gap: 6px;
  border: none;
  background: none;
  padding: 0 10px;
  font-size: 12px;
  color: var(--text-3);
  cursor: pointer;
  max-width: 200px;
  border-bottom: 2px solid transparent;
}
.ftab:hover {
  background: var(--bg-hover);
}
.ftab.on {
  background: var(--bg-panel);
  color: var(--text-1);
  font-weight: 700;
  border-bottom-color: #2456e6;
}
.ftab-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ftab-close {
  width: 16px;
  height: 16px;
  border-radius: 4px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  color: #94a3b8;
}
.ftab-close:hover {
  background: var(--bg-hover);
  color: #dc2626;
}
</style>
