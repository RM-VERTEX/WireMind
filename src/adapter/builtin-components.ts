/**
 * 内置预制组件库（离线模式使用）。
 * @AI-ADAPTER 预制组件定义；在线模式下会由 team-system.ts 与远程物料库合并。
 * 注意：放置到画布时，用到的组件定义会被内联复制进 RMTopo.components（文件自包含）。
 */
import type { ComponentDef } from '../types/rmtopo'

export const BUILTIN_COMPONENTS: Record<string, ComponentDef> = {
  'comp.cboard': {
    compId: 'comp.cboard',
    name: '大疆 C 板',
    category: 'CBoard',
    view: { width: 200, height: 150, fill: '#e8f1ff' },
    ports: [
      { portId: 'power_in', label: '电源输入', signalType: 'POWER', direction: 'in', voltage: 24, remark: 'XT30PW 公头，24V 主电源输入' },
      { portId: 'gnd', label: 'GND', signalType: 'GND', direction: 'bidirectional', remark: '电源地' },
      { portId: 'can1', label: 'CAN1', signalType: 'CAN', direction: 'bidirectional', remark: '接电调 / 电机 CAN 总线' },
      { portId: 'can2', label: 'CAN2', signalType: 'CAN', direction: 'bidirectional' },
      { portId: 'uart1', label: 'UART1', signalType: 'UART', direction: 'bidirectional', remark: 'DBUS / 图传 / 裁判系统串口' },
      { portId: 'uart2', label: 'UART2', signalType: 'UART', direction: 'bidirectional' },
      { portId: 'pwm1', label: 'PWM1', signalType: 'PWM', direction: 'out', remark: 'PWM 输出（舵机 / LED 等）' },
      { portId: 'pwm2', label: 'PWM2', signalType: 'PWM', direction: 'out' },
    ],
  },
  'comp.powerboard': {
    compId: 'comp.powerboard',
    name: '电源板',
    category: 'PowerBoard',
    view: { width: 170, height: 130, fill: '#fff1f0' },
    ports: [
      { portId: 'power_in', label: '总电源输入', signalType: 'POWER', direction: 'in', voltage: 24, remark: '电池 XT90 / XT30 输入' },
      { portId: 'out1', label: '电源输出1', signalType: 'POWER', direction: 'out' },
      { portId: 'out2', label: '电源输出2', signalType: 'POWER', direction: 'out' },
      { portId: 'gnd', label: 'GND', signalType: 'GND', direction: 'bidirectional' },
    ],
  },
  'comp.powerdist': {
    compId: 'comp.powerdist',
    name: '分电板 PowerDistBoard',
    category: 'PowerDistBoard',
    view: { width: 180, height: 150, fill: '#fffbe6' },
    ports: [
      { portId: 'power_in', label: '电源输入', signalType: 'POWER', direction: 'in', voltage: 24, remark: '输入端口（区分输入 / 输出）' },
      { portId: 'out_1', label: '电源输出1', signalType: 'POWER', direction: 'out', remark: '输出端口，接电调 / 电机' },
      { portId: 'out_2', label: '电源输出2', signalType: 'POWER', direction: 'out' },
      { portId: 'out_3', label: '电源输出3', signalType: 'POWER', direction: 'out' },
      { portId: 'out_4', label: '电源输出4', signalType: 'POWER', direction: 'out' },
      { portId: 'gnd', label: 'GND', signalType: 'GND', direction: 'bidirectional' },
    ],
  },
  'comp.m3508': {
    compId: 'comp.m3508',
    name: 'M3508 电机',
    category: 'Motor',
    view: { width: 150, height: 100, fill: '#fff4e6' },
    ports: [
      { portId: 'power', label: '电源(经C620)', signalType: 'POWER', direction: 'in', voltage: 24, remark: '经 C620 电调供电' },
      { portId: 'can', label: 'CAN', signalType: 'CAN', direction: 'bidirectional', remark: 'C620 电调 CAN 反馈 / 控制' },
      { portId: 'gnd', label: 'GND', signalType: 'GND', direction: 'bidirectional' },
    ],
  },
  'comp.gm6020': {
    compId: 'comp.gm6020',
    name: 'GM6020 电机',
    category: 'Motor',
    view: { width: 150, height: 100, fill: '#fff7e6' },
    ports: [
      { portId: 'power', label: '电源输入', signalType: 'POWER', direction: 'in', voltage: 24 },
      { portId: 'can', label: 'CAN', signalType: 'CAN', direction: 'bidirectional', remark: 'GM6020 内置驱动，CAN 直连' },
      { portId: 'gnd', label: 'GND', signalType: 'GND', direction: 'bidirectional' },
    ],
  },
  'comp.supercap': {
    compId: 'comp.supercap',
    name: '超级电容模块',
    category: 'SuperCap',
    view: { width: 170, height: 130, fill: '#f3efff' },
    ports: [
      { portId: 'power_in', label: '电源输入', signalType: 'POWER', direction: 'in', voltage: 24 },
      { portId: 'power_out', label: '电源输出', signalType: 'POWER', direction: 'out', voltage: 24, remark: '缓冲输出，给底盘电调' },
      { portId: 'can', label: 'CAN', signalType: 'CAN', direction: 'bidirectional', remark: '超电配置 / 监控' },
      { portId: 'gnd', label: 'GND', signalType: 'GND', direction: 'bidirectional' },
    ],
  },
  'comp.imu': {
    compId: 'comp.imu',
    name: 'IMU 传感器',
    category: 'Sensor',
    view: { width: 150, height: 110, fill: '#f6ffed' },
    ports: [
      { portId: 'power', label: '电源', signalType: 'POWER', direction: 'in', voltage: 5 },
      { portId: 'uart', label: 'UART', signalType: 'UART', direction: 'bidirectional' },
      { portId: 'i2c', label: 'I2C', signalType: 'I2C', direction: 'bidirectional' },
      { portId: 'gnd', label: 'GND', signalType: 'GND', direction: 'bidirectional' },
    ],
  },
  'comp.receiver': {
    compId: 'comp.receiver',
    name: '接收机',
    category: 'Receiver',
    view: { width: 150, height: 100, fill: '#f9f0ff' },
    ports: [
      { portId: 'power', label: '电源', signalType: 'POWER', direction: 'in', voltage: 5 },
      { portId: 'gnd', label: 'GND', signalType: 'GND', direction: 'bidirectional' },
      { portId: 'dbus', label: 'DBUS 输出', signalType: 'UART', direction: 'out', remark: '遥控器 DBUS 信号输出' },
    ],
  },
  'comp.slipring': {
    compId: 'comp.slipring',
    name: '滑环 SlipRing',
    category: 'SlipRing',
    view: { width: 210, height: 160, fill: '#e6fffb' },
    ports: [
      { portId: 's_power', label: '定子-电源', signalType: 'POWER', direction: 'in', voltage: 24, remark: '定子侧（不旋转）' },
      { portId: 's_gnd', label: '定子-GND', signalType: 'GND', direction: 'bidirectional' },
      { portId: 's_can1', label: '定子-CAN1', signalType: 'CAN', direction: 'bidirectional' },
      { portId: 's_can2', label: '定子-CAN2', signalType: 'CAN', direction: 'bidirectional' },
      { portId: 'r_power', label: '转子-电源', signalType: 'POWER', direction: 'out', voltage: 24, remark: '转子侧（随云台旋转）' },
      { portId: 'r_gnd', label: '转子-GND', signalType: 'GND', direction: 'bidirectional' },
      { portId: 'r_can1', label: '转子-CAN1', signalType: 'CAN', direction: 'bidirectional' },
      { portId: 'r_can2', label: '转子-CAN2', signalType: 'CAN', direction: 'bidirectional' },
    ],
  },
  'comp.other': {
    compId: 'comp.other',
    name: '通用模块',
    category: 'Other',
    view: { width: 150, height: 100, fill: '#f5f5f5' },
    ports: [
      { portId: 'p1', label: '接口1', signalType: 'OTHER', direction: 'bidirectional' },
      { portId: 'p2', label: '接口2', signalType: 'OTHER', direction: 'bidirectional' },
      { portId: 'p3', label: '接口3', signalType: 'OTHER', direction: 'bidirectional' },
    ],
  },
}
