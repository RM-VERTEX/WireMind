/**
 * image-bg — 图片背景去除（纯前端，离线）
 * ============================================================
 * 用于「图片组件」导入流程：
 * 1. 从图片四周边界的像素取种子色（多为产品图的纯白 / 浅灰背景）；
 * 2. BFS 泛洪：与各自种子色距离 ≤ tolerance 的连通像素标记为背景
 *    （对种子色而非邻链比对，避免容差链式漂移侵蚀主体）；
 * 3. 边缘羽化：贴背景的前景像素按邻域背景占比做半透明过渡，消白边；
 * 4. 输出带 alpha 的 PNG dataUrl。
 */

export interface BgRemoveOptions {
  /** 颜色距离阈值（0~120，越大去除越多） */
  tolerance: number
  /** 边缘羽化（1px 半透明过渡） */
  feather: boolean
}

export interface ProcessedImage {
  dataUrl: string
  width: number
  height: number
}

/** 加载图片文件 / dataUrl，返回解码完成的 HTMLImageElement */
export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('图片解码失败'))
    img.src = src
  })
}

/** 限制最大边长并重新编码 PNG（保持 alpha，控制 .rmtopo 体积） */
export async function downscaleImage(img: HTMLImageElement, maxSide = 720): Promise<ProcessedImage> {
  const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight))
  const w = Math.max(1, Math.round(img.naturalWidth * scale))
  const h = Math.max(1, Math.round(img.naturalHeight * scale))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas 不可用')
  ctx.drawImage(img, 0, 0, w, h)
  return { dataUrl: canvas.toDataURL('image/png'), width: w, height: h }
}

interface Rgb {
  r: number
  g: number
  b: number
}

function px(data: Uint8ClampedArray, i: number): Rgb {
  return { r: data[i], g: data[i + 1], b: data[i + 2] }
}

function dist(a: Rgb, b: Rgb): number {
  // 加权欧氏距离（人眼对绿色更敏感）
  const dr = a.r - b.r
  const dg = a.g - b.g
  const db = a.b - b.b
  return Math.sqrt(2 * dr * dr + 4 * dg * dg + 3 * db * db)
}

/**
 * 去除背景：边界种子泛洪 + 容差 + 羽化。
 * @param src 已降采样的图片（dataUrl + 尺寸）
 */
export async function removeBackground(src: ProcessedImage, opts: BgRemoveOptions): Promise<ProcessedImage> {
  const img = await loadImage(src.dataUrl)
  const w = src.width
  const h = src.height
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) return src
  ctx.drawImage(img, 0, 0, w, h)
  const imageData = ctx.getImageData(0, 0, w, h)
  const data = imageData.data
  const tol = opts.tolerance

  // ---- 1. 边界种子（像素序号 + 种子色），入队 ----
  const bg = new Uint8Array(w * h)
  const queue: Array<[number, Rgb]> = []
  const pushBorder = (pi: number) => {
    if (bg[pi]) return
    bg[pi] = 1
    queue.push([pi, px(data, pi * 4)])
  }
  for (let x = 0; x < w; x++) {
    pushBorder(x)
    pushBorder((h - 1) * w + x)
  }
  for (let y = 0; y < h; y++) {
    pushBorder(y * w)
    pushBorder(y * w + w - 1)
  }

  // ---- 2. BFS：邻接像素与「种子色」距离 ≤ tol 才扩散 ----
  let head = 0
  while (head < queue.length) {
    const [pi, sc] = queue[head++]
    const x = pi % w
    const y = (pi / w) | 0
    const neighbors = [
      x > 0 ? pi - 1 : -1,
      x < w - 1 ? pi + 1 : -1,
      y > 0 ? pi - w : -1,
      y < h - 1 ? pi + w : -1,
    ]
    for (const n of neighbors) {
      if (n < 0 || bg[n]) continue
      if (dist(px(data, n * 4), sc) <= tol) {
        bg[n] = 1
        queue.push([n, sc])
      }
    }
  }

  // ---- 3. alpha 写回（+ 羽化）----
  if (opts.feather) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x
        if (bg[i]) {
          data[i * 4 + 3] = 0
          continue
        }
        // 前景像素：邻域背景占比 → 半透明过渡（仅 3×3 邻域，够用）
        let bgNeighbors = 0
        let total = 0
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx
            const ny = y + dy
            if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue
            total++
            if (bg[ny * w + nx]) bgNeighbors++
          }
        }
        if (bgNeighbors > 0) data[i * 4 + 3] = Math.round(255 * (1 - bgNeighbors / (total * 1.6)))
      }
    }
  } else {
    for (let i = 0; i < w * h; i++) if (bg[i]) data[i * 4 + 3] = 0
  }

  ctx.putImageData(imageData, 0, 0)
  return { dataUrl: canvas.toDataURL('image/png'), width: w, height: h }
}

/** 估算去除比例（预览统计用）：降采样网格上重复同一算法 */
export async function estimateBackgroundRatio(src: ProcessedImage, tolerance: number): Promise<number> {
  const img = await loadImage(src.dataUrl)
  const w = Math.min(96, src.width)
  const h = Math.min(96, src.height)
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) return 0
  ctx.drawImage(img, 0, 0, w, h)
  const data = ctx.getImageData(0, 0, w, h).data
  const bg = new Uint8Array(w * h)
  const q: Array<[number, Rgb]> = []
  const pushBorder = (pi: number) => {
    if (bg[pi]) return
    bg[pi] = 1
    q.push([pi, px(data, pi * 4)])
  }
  for (let x = 0; x < w; x++) {
    pushBorder(x)
    pushBorder((h - 1) * w + x)
  }
  for (let y = 0; y < h; y++) {
    pushBorder(y * w)
    pushBorder(y * w + w - 1)
  }
  let head = 0
  while (head < q.length) {
    const [pi, sc] = q[head++]
    const x = pi % w
    const y = (pi / w) | 0
    const nb = [x > 0 ? pi - 1 : -1, x < w - 1 ? pi + 1 : -1, y > 0 ? pi - w : -1, y < h - 1 ? pi + w : -1]
    for (const n of nb) {
      if (n < 0 || bg[n]) continue
      if (dist(px(data, n * 4), sc) <= tolerance) {
        bg[n] = 1
        q.push([n, sc])
      }
    }
  }
  let count = 0
  for (let i = 0; i < w * h; i++) if (bg[i]) count++
  return count / (w * h)
}
