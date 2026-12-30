# RMTopo 编辑器 — 战队管理系统对接文档
> 本文档为契约说明，给开发者、后续 AI 扩展使用。

## 项目概述
RM 线束拓扑编辑器，技术栈：Vue3 + Vite + TS + AntV X6。
文件格式：`.rmtopo`，格式化 JSON，作为权威业务数据源。
X6 Graph 仅为视图层，不保存业务真值。

## 数据契约入口
类型定义：`src/types/rmtopo.ts`，标记 `@AI-CONTRACT`。
所有字段变更、结构升级必须递增 `meta.formatVersion`，并且同步更新本文档。

### 核心标识字段
- `meta.systemRef`：字符串，绑定战队管理系统项目 ID；为空代表未绑定任何后端项目。
- `ComponentDef.partNo`：物料外键，对应管理系统物料库料号。
- `groupTag`：实例分组标签，仅用于视图过滤，业务侧可按需映射到功能模块（底盘 / 云台 / 电源等）。

## 组件定义规则
`ComponentDef` 描述器件模板：
- `ports`：标准插座端口，支持 `direction`（in / out / bidirectional）、`remark` 端口备注。
- 焊接点 `mode:solder` 不属于组件模板端口，是实例上临时端点，不写入 `ComponentDef`。
- 预制组件：CBoard、PowerBoard、Motor、SuperCap、Sensor、Receiver、SlipRing、PowerDistBoard、Other。

## 导线与线束规则
- `Wire`：单根导线，是 BOM、线束清单、校验的最小单元。
- `WireEndpoint` 二选一：`port`（标准端口） / `solder`（焊盘）。
- `Bundle`：线束分组，仅视图用途，用于滑环等多线合一展示；导出清单仍然保留全部独立 Wire。
- `flowDirection`：仅绘图标注流向，本版不做电气仿真计算。

## 适配层约定
对接入口：`src/adapter/team-system.ts`，标记 `@AI-ADAPTER`。
内置占位函数标记：
- `@AI-API`：后端接口调用函数
- `@AI-HOOK`：业务流程钩子（保存前、加载前等）

开关：`TEAM_SYSTEM_CONFIG.enabled`
- `false`：离线模式（本版默认），使用本地内置组件库。
- `true`：在线模式，优先拉取后端物料、同步拓扑。

预留接口清单（本版仅占位，后续实现）
1. `GET /api/material/component?partNo=xxx`：按料号获取 ComponentDef
2. `POST /api/topo`：上传完整 rmtopo 绑定项目
3. `POST /api/harness/batch`：批量推送线束清单入库

## 导出物说明
- `.rmtopo`：完整工程源文件，用于编辑器再次打开。
- CSV 线束清单：固定字段，供后端解析入库、生成 BOM。
- SVG / PNG：图纸交付，用于评审文档。

## 版本兼容策略
- 主版本变更：结构不兼容，需要提示用户转换。
- 次版本增量字段：旧编辑器可以正常打开，忽略新增字段。
- 任何结构改动，同步更新 `formatVersion` + 本文档。

## 架构约束（给 AI / 开发者）
1. 业务逻辑禁止直接读取 X6 node/edge attrs 作为真值。
2. 所有和后端通信收敛到 `team-system.ts`，业务代码不要分散写 fetch。
3. 离线模式优先，编辑器本身可以独立工作，不依赖后端。
4. 校验、流向、Bundle 全部是辅助视图，不能替代原理图、实物测试。

---

## 版本变更记录
- **v1.1.0（2026-12-14）**
  - `Wire` 新增可选字段 `view.vertices: Array<{ x: number; y: number }>`：持久化连线折线拐点（视图层「连线折线 + 拖拽拐点」功能的数据落地）。
  - 兼容性：次版本增量字段，旧编辑器忽略该字段可正常打开；导入校验对缺失/非法 `view` 做默认处理。
  - 其余结构与 v1.0.0 完全一致。
- **v1.2.0（2026-12-15，次版本增量字段）**
  - `RMTopo` 新增 `frames: Record<string, TopoFrame>`（组框）：框选实例创建的视觉容器，`{ id, x, y, width, height, title, instanceIds }`；移动组框时成员实例随之位移。旧文件缺省按空处理，可正常打开。
  - **组件库与文档解耦**：组件库 = 内置预制 + 用户自建（localStorage 持久化，可对内置组件做「用户改型」）；修改组件库不影响当前文档，需通过 编辑 → 将组件库更改应用到文档 手动同步；右键实例 → 编辑组件 → 仅用于此实例（生成 compId 变体重绑）/ 全部同型组件（改文档内定义）。
  - `Wire.view.vertices` 语义回归：拖动线号位号调整走向时写入中段必经点（端点保持锚定），支持持久化；属性面板可「恢复自动走线」。
  - 走线扇出增强：同一对**器件**（不限端口）的多根导线自动平行分流。
- **v1.1.1（2026-12-15，仅行为变更，无结构变化）**
  - 走线改为 90° 正交（manhattan 路由自动避障 + 圆角），同一对端点的多根导线在两端做扇出平行偏移。
  - 编辑器不再生成 / 使用 `Wire.view.vertices`；旧文件中的该字段仍被校验接受，加载时忽略（不影响 1:1 复原其余属性）。
  - `ComponentDef` 编辑：组件库与画布右键均可进入所见即所得编辑器；内置组件以同 `compId` 覆盖保存在 `RMTopo.components`（文件仍自包含）。
  - *（v1.2.0 发布后，上述 vertices 与组件覆盖行为以 v1.2.0 描述为准）*
