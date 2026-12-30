<script setup lang="ts">
/**
 * PropertyPanel — 右侧属性面板
 * - 选中模块：别名、备注、分组标签、坐标、组件信息、端口列表
 * - 选中导线：两端端点信息（区分端口/焊接）、线号、颜色、AWG、端子、双绞、屏蔽、流向、备注、所属线束
 * - 多选导线：批量编辑 AWG / 颜色 / 端子 / 双绞 / 屏蔽 / 流向，批量重排线号、生成线束
 * - 选中标注：文字、颜色
 * - 选中线束（束主干）：名称、样式、成员导线管理
 * - 未选中：工程属性（meta.name / author / remark / systemRef）
 */
import { computed } from 'vue'
import {
  CATEGORY_LABELS,
  FLOW_DIRECTIONS,
  FLOW_LABELS,
  SIGNAL_COLORS,
  type Bundle,
  type ModuleInstance,
  type Note,
  type SignalType,
  type TopoFrame,
  type Wire,
} from '../types/rmtopo'
import ModernSelect from './ModernSelect.vue'
import {
  addWiresToBundle,
  clearWireRoute,
  createBundle,
  describeEndpointParts,
  docTick,
  getDoc,
  renumberWires,
  removeBundles,
  removeFrames,
  removeInstances,
  removeNotes,
  removeWireFromBundle,
  removeWires,
  duplicateInstances,
  resolveWireSignal,
  updateBundle,
  updateFrame,
  updateInstance,
  updateMeta,
  updateNote,
  updateWire,
  updateWiresBatch,
} from '../composables/useRmtopo'
import { toast, editorApi, useEditorUi } from '../composables/useEditorUi'

const ui = useEditorUi()

const COLOR_PRESETS = ['#e02020', '#fa541c', '#f7b500', '#52c41a', '#13c2c2', '#1677ff', '#722ed1', '#eb2f96', '#1a1a1a', '#8c8c8c', '#ffffff']
const AWG_OPTIONS = ['10AWG', '12AWG', '14AWG', '16AWG', '18AWG', '20AWG', '22AWG', '24AWG', '26AWG', '28AWG', '30AWG']
const TERMINAL_SUGGESTS = ['XT30', 'XT60', 'XT90', '香蕉头', 'PH2.0', 'XH2.54', '冷压端子', '焊接', 'NONE']

// ---------------------------------------------------------------- 选择分类

type PanelMode = 'none' | 'instance' | 'instances' | 'wire' | 'wires' | 'note' | 'bundle' | 'frame' | 'mixed'

const sel = computed(() => ui.selection)
const mode = computed<PanelMode>(() => {
  const s = sel.value
  const n = s.instances.length + s.wires.length + s.notes.length + s.bundles.length + s.frames.length
  if (n === 0) return 'none'
  const kinds = [s.instances.length > 0, s.wires.length > 0, s.notes.length > 0, s.bundles.length > 0, s.frames.length > 0].filter(Boolean).length
  if (kinds > 1) return 'mixed'
  if (s.instances.length === 1) return 'instance'
  if (s.instances.length > 1) return 'instances'
  if (s.wires.length === 1) return 'wire'
  if (s.wires.length > 1) return 'wires'
  if (s.notes.length === 1) return 'note'
  if (s.frames.length === 1) return 'frame'
  return 'bundle'
})

const firstInstance = computed<ModuleInstance | null>(() => {
  docTick.value
  return getDoc().instances[sel.value.instances[0]] ?? null
})
const instanceDef = computed(() => {
  const inst = firstInstance.value
  return inst ? getDoc().components[inst.compId] ?? null : null
})

const firstWire = computed<Wire | null>(() => {
  docTick.value
  return getDoc().wires[sel.value.wires[0]] ?? null
})

const firstNote = computed<Note | null>(() => {
  docTick.value
  return getDoc().notes[sel.value.notes[0]] ?? null
})

const firstBundle = computed<Bundle | null>(() => {
  docTick.value
  return getDoc().bundles[sel.value.bundles[0]] ?? null
})

const firstFrame = computed<TopoFrame | null>(() => {
  docTick.value
  return getDoc().frames[sel.value.frames[0]] ?? null
})

// ---------------------------------------------------------------- 工程属性（无选择）

const docMeta = computed(() => {
  docTick.value
  return getDoc().meta
})
const stats = computed(() => {
  docTick.value
  const doc = getDoc()
  return {
    instances: Object.keys(doc.instances).length,
    wires: Object.keys(doc.wires).length,
    bundles: Object.keys(doc.bundles).length,
    notes: Object.keys(doc.notes).length,
    components: Object.keys(doc.components).length,
  }
})

// ---------------------------------------------------------------- 导线端点展示

const wireEndpointCards = computed(() => {
  const w = firstWire.value
  if (!w) return []
  const doc = getDoc()
  return [
    { side: '起点', ep: w.from, ...describeEndpointParts(doc, w.from) },
    { side: '终点', ep: w.to, ...describeEndpointParts(doc, w.to) },
  ]
})

/** 该导线当前所属束 */
const wireBundleId = computed(() => {
  const w = firstWire.value
  docTick.value
  if (!w) return ''
  for (const b of Object.values(getDoc().bundles)) {
    if (b.wireIds.includes(w.id)) return b.id
  }
  return ''
})

const bundleOptions = computed(() => {
  docTick.value
  return Object.values(getDoc().bundles)
})

/** 线束下拉选项（ModernSelect） */
const bundleSelectOptions = computed(() => [
  { value: '', label: '（不属于任何线束）' },
  ...bundleOptions.value.map((b) => ({ value: b.id, label: b.name })),
])

/** 批量流向下拉选项 */
const batchFlowOptions = [
  { value: '', label: '（不修改）' },
  ...FLOW_DIRECTIONS.map((f) => ({ value: f, label: FLOW_LABELS[f] })),
]

function assignBundleById(bundleId: string): void {
  const w = firstWire.value
  if (!w) return
  if (bundleId) addWiresToBundle(bundleId, [w.id])
  else {
    const cur = wireBundleId.value
    if (cur) removeWireFromBundle(cur, w.id)
  }
}

function onBatchFlowSelect(v: string): void {
  updateWiresBatch(sel.value.wires, { flowDirection: (v || undefined) as Wire['flowDirection'] })
}

/** 多选导线时束成员统计 */
const selectedWiresBundles = computed(() => {
  docTick.value
  const doc = getDoc()
  const map = new Map<string, number>()
  for (const id of sel.value.wires) {
    for (const b of Object.values(doc.bundles)) {
      if (b.wireIds.includes(id)) map.set(b.id, (map.get(b.id) ?? 0) + 1)
    }
  }
  return [...map.entries()].map(([id, n]) => ({ bundle: doc.bundles[id], n })).filter((x) => x.bundle)
})

/** 线束成员行（避免模板里非空断言） */
const bundleMembers = computed(() => {
  docTick.value
  const b = firstBundle.value
  if (!b) return []
  const doc = getDoc()
  return b.wireIds
    .map((wid) => {
      const w = doc.wires[wid]
      if (!w) return null
      return {
        wireId: wid,
        wireNo: w.wireNo || '(无线号)',
        fromModule: describeEndpointParts(doc, w.from).module,
        toModule: describeEndpointParts(doc, w.to).module,
      }
    })
    .filter((x): x is { wireId: string; wireNo: string; fromModule: string; toModule: string } => x !== null)
})

// ---------------------------------------------------------------- 事件处理

function inputVal(e: Event): string {
  return (e.target as HTMLInputElement).value
}

function checkedVal(e: Event): boolean {
  return (e.target as HTMLInputElement).checked
}

function onMeta(key: 'name' | 'author' | 'remark' | 'systemRef', e: Event): void {
  updateMeta({ [key]: inputVal(e) })
}

function onInstanceField(key: 'label' | 'note' | 'groupTag', e: Event): void {
  const inst = firstInstance.value
  if (inst) updateInstance(inst.id, { [key]: inputVal(e) })
}

function onInstanceXY(key: 'x' | 'y', e: Event): void {
  const inst = firstInstance.value
  if (!inst) return
  const v = Number(inputVal(e))
  if (Number.isFinite(v)) updateInstance(inst.id, { [key]: Math.round(v) })
}

function duplicateCurrent(): void {
  if (sel.value.instances.length) {
    const created = duplicateInstances(sel.value.instances)
    toast.success(`已复制 ${created.length} 个实例（连带已接导线）`)
  }
}

function deleteSelection(): void {
  const s = sel.value
  if (s.instances.length) removeInstances(s.instances)
  if (s.wires.length) removeWires(s.wires)
  if (s.notes.length) removeNotes(s.notes)
  if (s.bundles.length) removeBundles(s.bundles)
  if (s.frames.length) removeFrames(s.frames)
}

function onWireField(key: 'wireNo' | 'color' | 'awg' | 'terminal' | 'remark', e: Event): void {
  const w = firstWire.value
  if (w) updateWire(w.id, { [key]: inputVal(e) })
}

function onWireBool(key: 'twisted' | 'shielded', e: Event): void {
  const w = firstWire.value
  if (w) updateWire(w.id, { [key]: checkedVal(e) })
}

function onWireFlow(e: Event): void {
  const w = firstWire.value
  if (w) updateWire(w.id, { flowDirection: inputVal(e) as Wire['flowDirection'] })
}

function onBatchField(key: 'color' | 'awg' | 'terminal', e: Event): void {
  updateWiresBatch(sel.value.wires, { [key]: inputVal(e) })
}

function onBatchBool(key: 'twisted' | 'shielded', e: Event): void {
  updateWiresBatch(sel.value.wires, { [key]: checkedVal(e) })
}

function renumberSelection(): void {
  if (sel.value.wires.length) {
    renumberWires(sel.value.wires)
    toast.success('已按当前顺序重排线号')
  }
}

function createBundleFromSelection(): void {
  const ids = sel.value.wires
  if (!ids.length) return
  const id = createBundle('', ids)
  toast.success(`已创建线束（包含 ${ids.length} 根导线）`)
  // 选中新建束的主干边（id = bundle__<bundleId>）
  editorApi.value?.locate([`bundle__${id}`])
}

function removeBundleMember(wireId: string): void {
  const b = firstBundle.value
  if (b) removeWireFromBundle(b.id, wireId)
}

function addSelectedToBundle(): void {
  const b = firstBundle.value
  if (b && sel.value.wires.length) {
    addWiresToBundle(b.id, sel.value.wires)
    toast.success(`已把 ${sel.value.wires.length} 根导线加入「${b.name}」`)
  }
}

function onBundleField(key: 'name' | 'remark', e: Event): void {
  const b = firstBundle.value
  if (b) updateBundle(b.id, { [key]: inputVal(e) })
}

function onBundleColor(e: Event): void {
  const b = firstBundle.value
  if (b) updateBundle(b.id, { color: inputVal(e) })
}

function onBundleWidth(e: Event): void {
  const b = firstBundle.value
  if (!b) return
  const v = Number(inputVal(e))
  if (Number.isFinite(v) && v >= 2 && v <= 20) updateBundle(b.id, { strokeWidth: v })
}

function onBundleShow(e: Event): void {
  const b = firstBundle.value
  if (b) updateBundle(b.id, { showAsBundle: checkedVal(e) })
}

function onNoteText(e: Event): void {
  const n = firstNote.value
  if (n) updateNote(n.id, { text: inputVal(e) })
}

function onNoteColor(color: string): void {
  const n = firstNote.value
  if (n) updateNote(n.id, { color })
}

function onFrameTitle(e: Event): void {
  const f = firstFrame.value
  if (f) updateFrame(f.id, { title: inputVal(e) })
}

function resetWireRoute(): void {
  const w = firstWire.value
  if (w) {
    clearWireRoute(w.id)
    toast.success('已恢复自动走线')
  }
}

function sigColor(sig: SignalType | null): string {
  return sig ? SIGNAL_COLORS[sig] : '#94a3b8'
}
</script>

<template>
  <aside class="prop-panel">
    <!-- ==================== 工程属性（无选择） ==================== -->
    <template v-if="mode === 'none'">
      <div class="panel-title">工程属性</div>
      <label class="f-row">
        <span>名称</span>
        <input class="input" :value="docMeta.name" @change="onMeta('name', $event)" />
      </label>
      <label class="f-row">
        <span>作者</span>
        <input class="input" :value="docMeta.author" @change="onMeta('author', $event)" placeholder="电控组 / 姓名" />
      </label>
      <label class="f-col">
        <span>工程备注</span>
        <textarea class="input" rows="2" :value="docMeta.remark" @change="onMeta('remark', $event)"></textarea>
      </label>
      <label class="f-row">
        <span>systemRef</span>
        <input class="input" :value="docMeta.systemRef ?? ''" @change="onMeta('systemRef', $event)" placeholder="战队管理系统项目 ID（可空）" />
      </label>
      <div class="meta-warn">systemRef 为空表示未绑定后端项目；导出 .rmtopo 时会随文件保存。</div>

      <div class="panel-title mt">统计</div>
      <div class="stat-grid">
        <div class="stat"><b>{{ stats.instances }}</b><span>模块</span></div>
        <div class="stat"><b>{{ stats.wires }}</b><span>导线</span></div>
        <div class="stat"><b>{{ stats.bundles }}</b><span>线束</span></div>
        <div class="stat"><b>{{ stats.notes }}</b><span>标注</span></div>
        <div class="stat"><b>{{ stats.components }}</b><span>组件定义</span></div>
      </div>

      <div class="panel-title mt">操作提示</div>
      <ul class="hints">
        <li>左侧组件库拖到画布放置实例</li>
        <li>从端口拖出连线，拖到器件本体创建焊接点</li>
        <li>Ctrl+C / Ctrl+V 复制实例（连带导线）</li>
        <li>选中导线后可拖拽折线拐点</li>
        <li>Delete 删除选中元素，Ctrl+Z 撤销</li>
      </ul>
    </template>

    <!-- ==================== 单个模块 ==================== -->
    <template v-else-if="mode === 'instance' && firstInstance">
      <div class="panel-title">模块实例</div>
      <label class="f-row">
        <span>别名</span>
        <input class="input" :value="firstInstance.label" @change="onInstanceField('label', $event)" />
      </label>
      <label class="f-col">
        <span>备注</span>
        <textarea class="input" rows="2" :value="firstInstance.note" @change="onInstanceField('note', $event)"></textarea>
      </label>
      <label class="f-row">
        <span>分组</span>
        <input class="input" :value="firstInstance.groupTag ?? ''" @change="onInstanceField('groupTag', $event)" placeholder="如：电源 / 云台 / 底盘" />
      </label>
      <div class="xy-row">
        <label class="f-row"><span>X</span><input class="input" type="number" :value="firstInstance.x" @change="onInstanceXY('x', $event)" /></label>
        <label class="f-row"><span>Y</span><input class="input" type="number" :value="firstInstance.y" @change="onInstanceXY('y', $event)" /></label>
      </div>

      <div class="panel-title mt">组件信息</div>
      <div class="info-box" v-if="instanceDef">
        <div class="info-line"><span class="k">组件</span>{{ instanceDef.name }}</div>
        <div class="info-line"><span class="k">类别</span>{{ CATEGORY_LABELS[instanceDef.category] }}</div>
        <div class="info-line"><span class="k">料号</span>{{ instanceDef.partNo ?? '（未填写，可对接物料库）' }}</div>
        <div class="info-line"><span class="k">compId</span><code>{{ instanceDef.compId }}</code></div>
      </div>
      <div v-if="instanceDef" class="ports-list">
        <div v-for="p in instanceDef.ports" :key="p.portId" class="port-line" :title="p.remark ?? ''">
          <span class="port-dot" :style="{ background: sigColor(p.signalType) }"></span>
          <span class="pl">{{ p.label }}</span>
          <span class="pd">{{ p.direction === 'in' ? '入' : p.direction === 'out' ? '出' : '双向' }}</span>
        </div>
      </div>

      <div class="actions">
        <button class="btn" @click="duplicateCurrent">复制实例</button>
        <button class="btn btn-danger" @click="deleteSelection">删除</button>
      </div>
    </template>

    <!-- ==================== 多选模块 ==================== -->
    <template v-else-if="mode === 'instances'">
      <div class="panel-title">多选模块（{{ sel.instances.length }} 个）</div>
      <label class="f-row">
        <span>分组</span>
        <input
          class="input"
          placeholder="统一设置 groupTag（输入后回车/失焦应用）"
          @change="(e: Event) => { const v = inputVal(e); sel.instances.forEach((id) => updateInstance(id, { groupTag: v })) }"
        />
      </label>
      <div class="actions">
        <button class="btn" @click="duplicateCurrent">批量复制</button>
        <button class="btn btn-danger" @click="deleteSelection">批量删除</button>
      </div>
    </template>

    <!-- ==================== 单根导线 ==================== -->
    <template v-else-if="mode === 'wire' && firstWire">
      <div class="panel-title">导线属性</div>
      <div class="endpoint-cards">
        <div v-for="c in wireEndpointCards" :key="c.side" class="endpoint-card">
          <div class="ep-head">
            <span class="ep-side">{{ c.side }}</span>
            <span class="ep-mode" :class="c.ep.mode">{{ c.ep.mode === 'port' ? '标准端口' : '焊接点' }}</span>
          </div>
          <div class="ep-module">{{ c.module }}</div>
          <div class="ep-point">
            {{ c.point }}
            <span v-if="c.signal" class="sig-chip" :style="{ background: sigColor(c.signal) }">{{ c.signal }}</span>
          </div>
        </div>
      </div>

      <label class="f-row">
        <span>线号</span>
        <input class="input" :value="firstWire.wireNo" @change="onWireField('wireNo', $event)" />
      </label>
      <div class="f-row">
        <span>颜色</span>
        <div class="color-strip">
          <button
            v-for="c in COLOR_PRESETS"
            :key="c"
            class="color-dot"
            :class="{ active: firstWire.color === c }"
            :style="{ background: c }"
            @click="updateWire(firstWire.id, { color: c })"
          ></button>
          <input type="color" class="color-pick" :value="firstWire.color" @change="onWireField('color', $event)" />
        </div>
      </div>
      <label class="f-row">
        <span>AWG</span>
        <input class="input" list="awg-list" :value="firstWire.awg" @change="onWireField('awg', $event)" />
        <datalist id="awg-list">
          <option v-for="a in AWG_OPTIONS" :key="a" :value="a"></option>
        </datalist>
      </label>
      <label class="f-row">
        <span>端子</span>
        <input class="input" list="terminal-list" :value="firstWire.terminal" @change="onWireField('terminal', $event)" />
        <datalist id="terminal-list">
          <option v-for="t in TERMINAL_SUGGESTS" :key="t" :value="t"></option>
        </datalist>
      </label>
      <div class="check-row">
        <label><input type="checkbox" :checked="firstWire.twisted" @change="onWireBool('twisted', $event)" /> 双绞</label>
        <label><input type="checkbox" :checked="firstWire.shielded" @change="onWireBool('shielded', $event)" /> 屏蔽</label>
      </div>
      <div class="f-row">
        <span>流向</span>
        <div class="flow-opts">
          <label v-for="f in FLOW_DIRECTIONS" :key="f" class="radio">
            <input type="radio" name="flow" :value="f" :checked="(firstWire.flowDirection ?? 'none') === f" @change="onWireFlow($event)" />
            {{ FLOW_LABELS[f] }}
          </label>
        </div>
      </div>
      <label class="f-row">
        <span>线束</span>
        <ModernSelect :model-value="wireBundleId" :options="bundleSelectOptions" @update:model-value="assignBundleById" />
      </label>
      <label class="f-col">
        <span>备注</span>
        <textarea class="input" rows="2" :value="firstWire.remark" @change="onWireField('remark', $event)"></textarea>
      </label>
      <div class="actions">
        <button class="btn" @click="renumberSelection">重排线号</button>
        <button v-if="firstWire?.view?.vertices?.length" class="btn" @click="resetWireRoute">恢复自动走线</button>
        <button class="btn btn-danger" @click="deleteSelection">删除</button>
      </div>
    </template>

    <!-- ==================== 多选导线（批量编辑） ==================== -->
    <template v-else-if="mode === 'wires'">
      <div class="panel-title">批量编辑导线（{{ sel.wires.length }} 根）</div>
      <div class="meta-warn">修改任意字段会立即应用到全部选中导线。</div>
      <div class="f-row">
        <span>颜色</span>
        <div class="color-strip">
          <button v-for="c in COLOR_PRESETS" :key="c" class="color-dot" :style="{ background: c }" @click="updateWiresBatch(sel.wires, { color: c })"></button>
          <input type="color" class="color-pick" value="#8c8c8c" @change="onBatchField('color', $event)" />
        </div>
      </div>
      <label class="f-row">
        <span>AWG</span>
        <input class="input" list="awg-list" placeholder="统一线径" @change="onBatchField('awg', $event)" />
      </label>
      <label class="f-row">
        <span>端子</span>
        <input class="input" list="terminal-list" placeholder="统一端子" @change="onBatchField('terminal', $event)" />
      </label>
      <div class="check-row">
        <label><input type="checkbox" @change="onBatchBool('twisted', $event)" /> 设为双绞</label>
        <label><input type="checkbox" @change="onBatchBool('shielded', $event)" /> 设为屏蔽</label>
      </div>
      <div class="f-row">
        <span>流向</span>
        <ModernSelect model-value="" :options="batchFlowOptions" @update:model-value="onBatchFlowSelect" />
      </div>
      <div v-if="selectedWiresBundles.length" class="meta-warn">
        当前选中导线分布在：
        <span v-for="x in selectedWiresBundles" :key="x.bundle.id">{{ x.bundle.name }}×{{ x.n }} </span>
      </div>
      <div class="actions">
        <button class="btn" @click="renumberSelection">批量重排线号</button>
        <button class="btn" @click="createBundleFromSelection">生成线束</button>
        <button class="btn btn-danger" @click="deleteSelection">批量删除</button>
      </div>
    </template>

    <!-- ==================== 自由标注 ==================== -->
    <template v-else-if="mode === 'note' && firstNote">
      <div class="panel-title">文本标注</div>
      <label class="f-col">
        <span>内容</span>
        <textarea class="input" rows="4" :value="firstNote.text" @change="onNoteText($event)"></textarea>
      </label>
      <div class="f-row">
        <span>颜色</span>
        <div class="color-strip">
          <button
            v-for="c in ['#fa8c16', '#e02020', '#52c41a', '#1677ff', '#722ed1', '#8c8c8c']"
            :key="c"
            class="color-dot"
            :class="{ active: firstNote.color === c }"
            :style="{ background: c }"
            @click="onNoteColor(c)"
          ></button>
          <input type="color" class="color-pick" :value="firstNote.color" @change="(e: Event) => onNoteColor(inputVal(e))" />
        </div>
      </div>
      <div class="actions">
        <button class="btn btn-danger" @click="deleteSelection">删除标注</button>
      </div>
    </template>

    <!-- ==================== 线束 Bundle ==================== -->
    <template v-else-if="mode === 'bundle' && firstBundle">
      <div class="panel-title">线束 Bundle</div>
      <label class="f-row">
        <span>名称</span>
        <input class="input" :value="firstBundle.name" @change="onBundleField('name', $event)" />
      </label>
      <label class="f-col">
        <span>备注</span>
        <textarea class="input" rows="2" :value="firstBundle.remark" @change="onBundleField('remark', $event)"></textarea>
      </label>
      <div class="f-row">
        <span>颜色</span>
        <div class="color-strip">
          <button
            v-for="c in ['#d46b08', '#722ed1', '#08979c', '#389e0d', '#c41d7f', '#1a1a1a']"
            :key="c"
            class="color-dot"
            :class="{ active: firstBundle.view.color === c }"
            :style="{ background: c }"
            @click="updateBundle(firstBundle.id, { color: c })"
          ></button>
          <input type="color" class="color-pick" :value="firstBundle.view.color" @change="onBundleColor($event)" />
        </div>
      </div>
      <label class="f-row">
        <span>主干宽</span>
        <input class="input" type="number" min="2" max="20" :value="firstBundle.view.strokeWidth" @change="onBundleWidth($event)" />
      </label>
      <label class="check-row single">
        <input type="checkbox" :checked="firstBundle.view.showAsBundle" @change="onBundleShow($event)" />
        <span>参与合并视图（细引线 + 粗主干）</span>
      </label>

      <div class="panel-title mt">成员导线（{{ bundleMembers.length }}）</div>
      <div class="member-list">
        <div v-for="m in bundleMembers" :key="m.wireId" class="member-row">
          <span class="member-no">{{ m.wireNo }}</span>
          <span class="member-desc">{{ m.fromModule }} → {{ m.toModule }}</span>
          <button class="btn btn-mini" @click="removeBundleMember(m.wireId)">移除</button>
        </div>
        <div v-if="!bundleMembers.length" class="meta-warn">束内没有导线。</div>
      </div>
      <div class="actions">
        <button class="btn" @click="addSelectedToBundle">添加选中导线</button>
        <button class="btn btn-danger" @click="deleteSelection">删除线束（不动导线）</button>
      </div>
    </template>

    <!-- ==================== 组框 ==================== -->
    <template v-else-if="mode === 'frame' && firstFrame">
      <div class="panel-title">组框</div>
      <label class="f-row">
        <span>名称</span>
        <input class="input" :value="firstFrame.title" @change="onFrameTitle($event)" />
      </label>
      <div class="xy-row">
        <label class="f-row"><span>X</span><input class="input" type="number" :value="firstFrame.x" @change="(e: Event) => { const v = Number(inputVal(e)); if (Number.isFinite(v)) updateFrame(firstFrame!.id, { x: Math.round(v) }) }" /></label>
        <label class="f-row"><span>Y</span><input class="input" type="number" :value="firstFrame.y" @change="(e: Event) => { const v = Number(inputVal(e)); if (Number.isFinite(v)) updateFrame(firstFrame!.id, { y: Math.round(v) }) }" /></label>
      </div>
      <div class="meta-warn">成员 {{ firstFrame.instanceIds.length }} 个组件；拖动框体时成员随之移动。删除组框不影响组件。</div>
      <div class="actions">
        <button class="btn btn-danger" @click="deleteSelection">删除组框（组件保留）</button>
      </div>
    </template>

    <!-- ==================== 混合选择 ==================== -->
    <template v-else>
      <div class="panel-title">混合选择</div>
      <div class="meta-warn">同时选中了不同类型的元素，仅支持统一删除。</div>
      <div class="actions">
        <button class="btn btn-danger" @click="deleteSelection">删除全部选中</button>
      </div>
    </template>
  </aside>
</template>

<style scoped>
.prop-panel {
  width: 300px;
  flex-shrink: 0;
  border-left: 1px solid var(--border);
  background: var(--bg-panel);
  overflow-y: auto;
  padding: 12px 14px 20px;
}
.panel-title {
  font-size: 13px;
  font-weight: 700;
  color: var(--text-1);
  margin-bottom: 10px;
}
.panel-title.mt {
  margin-top: 16px;
}
.f-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 9px;
  font-size: 12px;
  color: var(--text-2);
}
.f-row > span {
  width: 46px;
  flex-shrink: 0;
}
.f-row .input,
.f-col .input {
  flex: 1;
  min-width: 0;
}
.f-col {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 9px;
  font-size: 12px;
  color: #475569;
}
.xy-row {
  display: flex;
  gap: 8px;
}
.xy-row .f-row {
  flex: 1;
}
.meta-warn {
  font-size: 11px;
  color: var(--text-3);
  background: var(--bg-subtle);
  border-radius: 6px;
  padding: 6px 8px;
  margin-bottom: 9px;
  line-height: 1.5;
}
.info-box {
  background: var(--bg-subtle);
  border-radius: 8px;
  padding: 8px 10px;
  margin-bottom: 8px;
}
.info-line {
  font-size: 12px;
  color: var(--text-2);
  line-height: 1.8;
  display: flex;
  gap: 8px;
  align-items: baseline;
}
.info-line .k {
  color: var(--text-3);
  width: 42px;
  flex-shrink: 0;
}
.info-line code {
  font-size: 10px;
  color: #64748b;
  word-break: break-all;
}
.ports-list {
  border: 1px solid #f1f5f9;
  border-radius: 8px;
  padding: 4px 8px;
  margin-bottom: 10px;
}
.port-line {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: #334155;
  line-height: 1.9;
}
.port-line .pl {
  flex: 1;
}
.port-line .pd {
  font-size: 10px;
  color: #94a3b8;
}
.port-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  flex-shrink: 0;
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.12);
}
.endpoint-cards {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 10px;
}
.endpoint-card {
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 7px 9px;
  background: var(--bg-subtle);
}
.ep-head {
  display: flex;
  justify-content: space-between;
  margin-bottom: 3px;
}
.ep-side {
  font-size: 11px;
  color: #94a3b8;
  font-weight: 600;
}
.ep-mode {
  font-size: 10px;
  border-radius: 4px;
  padding: 1px 6px;
}
.ep-mode.port {
  background: #e0f2fe;
  color: #0369a1;
}
.ep-mode.solder {
  background: #fef3c7;
  color: #b45309;
}
.ep-module {
  font-size: 12px;
  font-weight: 700;
  color: var(--text-1);
}
.ep-point {
  font-size: 11px;
  color: #64748b;
  display: flex;
  align-items: center;
  gap: 6px;
}
.sig-chip {
  font-size: 9px;
  color: #ffffff;
  border-radius: 3px;
  padding: 1px 4px;
}
.color-strip {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
  flex: 1;
}
.color-dot {
  width: 18px;
  height: 18px;
  border-radius: 4px;
  border: 1px solid var(--border-strong);
  cursor: pointer;
}
.color-dot.active {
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
.check-row {
  display: flex;
  gap: 14px;
  font-size: 12px;
  color: #475569;
  margin-bottom: 9px;
}
.check-row.single {
  gap: 6px;
  align-items: center;
}
.check-row label {
  display: flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
}
.flow-opts {
  display: flex;
  flex-direction: column;
  gap: 3px;
  flex: 1;
}
.radio {
  display: flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
  font-size: 12px;
}
.actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 6px;
}
.stat-grid {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.stat {
  background: var(--bg-subtle);
  border-radius: 8px;
  padding: 6px 10px;
  text-align: center;
  min-width: 52px;
}
.stat b {
  display: block;
  font-size: 15px;
  color: var(--text-1);
}
.stat span {
  font-size: 10px;
  color: var(--text-3);
}
.hints {
  font-size: 11px;
  color: var(--text-3);
  padding-left: 16px;
  line-height: 1.8;
}
.member-list {
  border: 1px solid var(--border-soft);
  border-radius: 8px;
  padding: 4px 8px;
  margin-bottom: 8px;
}
.member-row {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  padding: 3px 0;
  color: var(--text-2);
}
.member-no {
  font-weight: 700;
  width: 42px;
  flex-shrink: 0;
}
.member-desc {
  flex: 1;
  font-size: 11px;
  color: #64748b;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
