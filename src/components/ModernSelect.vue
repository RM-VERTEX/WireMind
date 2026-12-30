<script setup lang="ts">
/**
 * ModernSelect — 自绘现代风格下拉选择（替换原生 <select>）
 * - 主题变量配色（浅色 / 暗黑自适应）
 * - Teleport 到 body + fixed 定位（不受父容器 overflow 裁剪）
 * - 键盘：↑/↓ 移动、Enter 选择、Esc 关闭；点击外部关闭
 * - options 可带色点（信号类型等待）
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'

export interface SelectOption {
  value: string
  label: string
  /** 可选：选项左侧的色点 */
  color?: string
}

const props = withDefaults(
  defineProps<{
    modelValue: string
    options: SelectOption[]
    placeholder?: string
    /** 触发按钮自定义宽度（默认撑满父容器） */
    width?: string
    title?: string
    /** 尺寸：normal 常规 / small 紧凑（工具栏内用） */
    size?: 'normal' | 'small'
  }>(),
  { placeholder: '请选择', width: undefined, title: undefined, size: 'normal' },
)

const emit = defineEmits<{ (e: 'update:modelValue', v: string): void }>()

const root = ref<HTMLElement | null>(null)
const open = ref(false)
const activeIndex = ref(0)
const popStyle = ref<{ left: string; top: string; minWidth: string }>({ left: '0px', top: '0px', minWidth: '0px' })

const current = computed(() => props.options.find((o) => o.value === props.modelValue))
const currentLabel = computed(() => current.value?.label ?? props.placeholder)

function placePopup(): void {
  const btn = root.value?.querySelector('.ms-btn') as HTMLElement | null
  if (!btn) return
  const r = btn.getBoundingClientRect()
  const popH = Math.min(props.options.length * 30 + 10, 260)
  const spaceBelow = window.innerHeight - r.bottom
  const top = spaceBelow < popH + 12 && r.top > popH + 12 ? r.top - popH - 6 : r.bottom + 5
  popStyle.value = {
    left: `${Math.max(6, Math.min(r.left, window.innerWidth - r.width - 6))}px`,
    top: `${Math.max(6, top)}px`,
    minWidth: `${Math.max(r.width, 120)}px`,
  }
}

async function toggle(): Promise<void> {
  if (open.value) {
    open.value = false
    return
  }
  activeIndex.value = Math.max(0, props.options.findIndex((o) => o.value === props.modelValue))
  open.value = true
  await nextTick()
  placePopup()
}

function pick(o: SelectOption): void {
  if (!o) return
  emit('update:modelValue', o.value)
  open.value = false
}

function onKeydown(e: KeyboardEvent): void {
  if (!open.value) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      void toggle()
    }
    return
  }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    const d = e.key === 'ArrowDown' ? 1 : -1
    activeIndex.value = (activeIndex.value + d + props.options.length) % props.options.length
    scrollToActive()
  } else if (e.key === 'Enter') {
    e.preventDefault()
    const o = props.options[activeIndex.value]
    if (o) pick(o)
  } else if (e.key === 'Escape') {
    e.stopPropagation()
    open.value = false
  }
}

let activeEl: Element | null = null
function scrollToActive(): void {
  activeEl?.scrollIntoView?.({ block: 'nearest' })
}

function onDocMouseDown(e: MouseEvent): void {
  if (!open.value) return
  const el = e.target as Element | null
  if (el?.closest('.ms-pop') || el?.closest(`#${rootId}`)) return
  open.value = false
}

const rootId = `ms-${Math.random().toString(36).slice(2, 9)}`

watch(open, (v) => {
  if (v) {
    document.addEventListener('mousedown', onDocMouseDown, true)
    window.addEventListener('resize', close)
    activeEl = null
  } else {
    document.removeEventListener('mousedown', onDocMouseDown, true)
    window.removeEventListener('resize', close)
  }
})

function close(): void {
  open.value = false
}

onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onDocMouseDown, true)
  window.removeEventListener('resize', close)
})

defineExpose({ close })
</script>

<template>
  <div :id="rootId" ref="root" class="ms" :class="{ small: size === 'small' }" :style="width ? { width } : undefined">
    <button
      type="button"
      class="ms-btn"
      :title="title"
      @click.stop="toggle"
      @keydown="onKeydown"
    >
      <span v-if="current?.color" class="ms-dot" :style="{ background: current.color }"></span>
      <span class="ms-text" :class="{ dim: !current }">{{ currentLabel }}</span>
      <svg class="ms-caret" viewBox="0 0 24 24" :class="{ open }">
        <path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </button>
    <Teleport to="body">
      <div v-if="open" class="ms-pop" :style="popStyle" @click.stop>
        <div
          v-for="(o, i) in options"
          :key="o.value"
          :ref="i === activeIndex ? (el) => (activeEl = el as Element) : undefined"
          class="ms-item"
          :class="{ sel: o.value === modelValue, active: i === activeIndex }"
          @mousemove="activeIndex = i"
          @click="pick(o)"
        >
          <span v-if="o.color" class="ms-dot" :style="{ background: o.color }"></span>
          <span class="ms-item-text">{{ o.label }}</span>
          <svg v-if="o.value === modelValue" class="ms-check" viewBox="0 0 24 24">
            <path d="M5 12l5 5L19 7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.ms {
  display: inline-flex;
  min-width: 0;
  flex: 1;
  position: relative;
}
.ms.small {
  flex: 0 0 auto;
}
.ms-btn {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-width: 0;
  padding: 4px 8px 4px 9px;
  font-size: 12px;
  font-family: inherit;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: var(--input-bg);
  color: var(--text-1);
  cursor: pointer;
  transition: border-color 0.12s, box-shadow 0.12s, background 0.12s;
  text-align: left;
}
.ms.small .ms-btn {
  padding: 3px 8px;
  background: var(--bg-panel);
}
.ms-btn:hover {
  border-color: var(--text-3);
}
.ms-btn:focus-visible,
.ms.open .ms-btn {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 22%, transparent);
  outline: none;
}
.ms-dot {
  width: 9px;
  height: 9px;
  border-radius: 3px;
  flex-shrink: 0;
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.15);
}
.ms-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ms-text.dim {
  color: var(--text-3);
}
.ms-caret {
  width: 13px;
  height: 13px;
  flex-shrink: 0;
  color: var(--text-3);
  transition: transform 0.15s;
}
.ms-caret.open {
  transform: rotate(180deg);
}
.ms-pop {
  position: fixed;
  z-index: 400;
  max-height: 260px;
  overflow-y: auto;
  padding: 4px;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: 8px;
  box-shadow: var(--shadow-panel);
  animation: ms-pop-in 0.12s ease-out;
}
@keyframes ms-pop-in {
  from {
    opacity: 0;
    transform: translateY(-4px) scale(0.98);
  }
  to {
    opacity: 1;
    transform: none;
  }
}
.ms-item {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 6px 8px;
  font-size: 12px;
  color: var(--text-2);
  border-radius: 6px;
  cursor: pointer;
}
.ms-item.active {
  background: var(--bg-hover);
  color: var(--text-1);
}
.ms-item.sel {
  color: var(--accent);
  font-weight: 600;
}
.ms-item-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ms-check {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  color: var(--accent);
}
</style>
