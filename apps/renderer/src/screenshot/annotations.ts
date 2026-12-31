export type AnnotationTool = 'rect' | 'ellipse' | 'arrow' | 'pen' | 'mosaic' | 'text'

export type StrokeSizeKey = 'thin' | 'medium' | 'thick'

export interface Point {
  x: number
  y: number
}

export interface SelectionRect {
  x: number
  y: number
  width: number
  height: number
}

export interface BaseAnnotation {
  id: string
  tool: AnnotationTool
  color: string
  sizeKey: StrokeSizeKey
}

export interface ShapeAnnotation extends BaseAnnotation {
  tool: 'rect' | 'ellipse' | 'arrow'
  start: Point
  end: Point
}

export interface PathAnnotation extends BaseAnnotation {
  tool: 'pen' | 'mosaic'
  points: Point[]
}

export interface TextAnnotation extends BaseAnnotation {
  tool: 'text'
  x: number
  y: number
  text: string
}

export type AnnotationItem = ShapeAnnotation | PathAnnotation | TextAnnotation

export const WECHAT_COLORS = [
  { id: 'red', label: '红色', value: '#FA5151' },
  { id: 'yellow', label: '黄色', value: '#FFC300' },
  { id: 'green', label: '绿色', value: '#07C160' },
  { id: 'blue', label: '蓝色', value: '#10AEFF' },
  { id: 'white', label: '白色', value: '#FFFFFF' },
  { id: 'black', label: '黑色', value: '#1E1E1E' }
] as const

export const STROKE_SIZE_CONFIG: Record<
  StrokeSizeKey,
  { strokeWidth: number; fontSize: number; mosaicBlock: number; mosaicRadius: number; dotSize: number; label: string }
> = {
  thin: { strokeWidth: 2, fontSize: 16, mosaicBlock: 8, mosaicRadius: 10, dotSize: 6, label: '细' },
  medium: { strokeWidth: 4, fontSize: 22, mosaicBlock: 13, mosaicRadius: 16, dotSize: 10, label: '中' },
  thick: { strokeWidth: 7, fontSize: 30, mosaicBlock: 19, mosaicRadius: 24, dotSize: 14, label: '粗' }
}

export interface DrawAnnotationContext {
  offsetX: number
  offsetY: number
  scaleX: number
  scaleY: number
  sourceImageData?: ImageData | null
}

function drawWeChatArrow(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  strokeWidth: number,
  color: string
): void {
  const dx = x2 - x1
  const dy = y2 - y1
  const length = Math.hypot(dx, dy)
  if (length < 2) return

  const angle = Math.atan2(dy, dx)
  const headLength = Math.min(length * 0.55, Math.max(12, strokeWidth * 4.2))
  const headHalfWidth = headLength * 0.48
  const neckHalfWidth = Math.max(1.5, strokeWidth * 0.65)
  const tailHalfWidth = Math.max(0.8, strokeWidth * 0.28)
  const neckLength = Math.max(0, length - headLength * 0.78)

  ctx.save()
  ctx.translate(x1, y1)
  ctx.rotate(angle)
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.moveTo(0, -tailHalfWidth)
  ctx.lineTo(neckLength, -neckHalfWidth)
  ctx.lineTo(length - headLength, -headHalfWidth)
  ctx.lineTo(length, 0)
  ctx.lineTo(length - headLength, headHalfWidth)
  ctx.lineTo(neckLength, neckHalfWidth)
  ctx.lineTo(0, tailHalfWidth)
  ctx.closePath()
  ctx.fill()
  ctx.restore()
}

function drawMosaicPath(
  ctx: CanvasRenderingContext2D,
  item: PathAnnotation,
  drawCtx: DrawAnnotationContext
): void {
  const source = drawCtx.sourceImageData
  if (!source || !item.points.length) return

  const cfg = STROKE_SIZE_CONFIG[item.sizeKey]
  const scaleAvg = (drawCtx.scaleX + drawCtx.scaleY) / 2
  const blockSize = Math.max(4, Math.round(cfg.mosaicBlock * scaleAvg))
  const radius = Math.max(blockSize, cfg.mosaicRadius * scaleAvg)
  const painted = new Set<string>()

  const paintCell = (srcPxX: number, srcPxY: number): void => {
    const col = Math.floor(srcPxX / blockSize)
    const row = Math.floor(srcPxY / blockSize)
    const key = `${col},${row}`
    if (painted.has(key)) return
    painted.add(key)

    const cellLeft = col * blockSize
    const cellTop = row * blockSize
    const sampleX = Math.min(source.width - 1, Math.max(0, Math.floor(cellLeft + blockSize / 2)))
    const sampleY = Math.min(source.height - 1, Math.max(0, Math.floor(cellTop + blockSize / 2)))
    const idx = (sampleY * source.width + sampleX) * 4
    const r = source.data[idx]
    const g = source.data[idx + 1]
    const b = source.data[idx + 2]

    ctx.fillStyle = `rgb(${r}, ${g}, ${b})`
    ctx.fillRect(
      cellLeft - drawCtx.offsetX * drawCtx.scaleX,
      cellTop - drawCtx.offsetY * drawCtx.scaleY,
      blockSize + 0.5,
      blockSize + 0.5
    )
  }

  const paintAroundPoint = (logicalPoint: Point): void => {
    const cx = logicalPoint.x * drawCtx.scaleX
    const cy = logicalPoint.y * drawCtx.scaleY
    const startCol = Math.floor((cx - radius) / blockSize)
    const endCol = Math.floor((cx + radius) / blockSize)
    const startRow = Math.floor((cy - radius) / blockSize)
    const endRow = Math.floor((cy + radius) / blockSize)
    for (let row = startRow; row <= endRow; row += 1) {
      for (let col = startCol; col <= endCol; col += 1) {
        const centerX = (col + 0.5) * blockSize
        const centerY = (row + 0.5) * blockSize
        if (Math.hypot(centerX - cx, centerY - cy) <= radius) {
          paintCell(centerX, centerY)
        }
      }
    }
  }

  for (let i = 0; i < item.points.length; i += 1) {
    const current = item.points[i]
    paintAroundPoint(current)
    if (i > 0) {
      const prev = item.points[i - 1]
      const dist = Math.hypot(current.x - prev.x, current.y - prev.y)
      const step = Math.max(3, cfg.mosaicBlock * 0.5)
      if (dist > step) {
        const steps = Math.ceil(dist / step)
        for (let s = 1; s < steps; s += 1) {
          const t = s / steps
          paintAroundPoint({
            x: prev.x + (current.x - prev.x) * t,
            y: prev.y + (current.y - prev.y) * t
          })
        }
      }
    }
  }
}

export function drawAnnotation(
  ctx: CanvasRenderingContext2D,
  item: AnnotationItem,
  drawCtx: DrawAnnotationContext
): void {
  const { offsetX, offsetY, scaleX, scaleY } = drawCtx
  const scaleAvg = (scaleX + scaleY) / 2
  const cfg = STROKE_SIZE_CONFIG[item.sizeKey]
  const tx = (x: number): number => (x - offsetX) * scaleX
  const ty = (y: number): number => (y - offsetY) * scaleY

  ctx.save()

  if (item.tool === 'mosaic') {
    drawMosaicPath(ctx, item, drawCtx)
    ctx.restore()
    return
  }

  if (item.tool === 'rect') {
    const x = tx(Math.min(item.start.x, item.end.x))
    const y = ty(Math.min(item.start.y, item.end.y))
    const w = Math.abs(item.end.x - item.start.x) * scaleX
    const h = Math.abs(item.end.y - item.start.y) * scaleY
    ctx.strokeStyle = item.color
    ctx.lineWidth = cfg.strokeWidth * scaleAvg
    ctx.lineJoin = 'round'
    ctx.strokeRect(x, y, w, h)
    ctx.restore()
    return
  }

  if (item.tool === 'ellipse') {
    const cx = tx((item.start.x + item.end.x) / 2)
    const cy = ty((item.start.y + item.end.y) / 2)
    const rx = (Math.abs(item.end.x - item.start.x) * scaleX) / 2
    const ry = (Math.abs(item.end.y - item.start.y) * scaleY) / 2
    if (rx > 0.5 && ry > 0.5) {
      ctx.strokeStyle = item.color
      ctx.lineWidth = cfg.strokeWidth * scaleAvg
      ctx.beginPath()
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2)
      ctx.stroke()
    }
    ctx.restore()
    return
  }

  if (item.tool === 'arrow') {
    drawWeChatArrow(
      ctx,
      tx(item.start.x),
      ty(item.start.y),
      tx(item.end.x),
      ty(item.end.y),
      cfg.strokeWidth * scaleAvg,
      item.color
    )
    ctx.restore()
    return
  }

  if (item.tool === 'pen') {
    if (item.points.length < 2) {
      if (item.points.length === 1) {
        ctx.fillStyle = item.color
        ctx.beginPath()
        ctx.arc(tx(item.points[0].x), ty(item.points[0].y), (cfg.strokeWidth * scaleAvg) / 2, 0, Math.PI * 2)
        ctx.fill()
      }
      ctx.restore()
      return
    }
    ctx.strokeStyle = item.color
    ctx.lineWidth = cfg.strokeWidth * scaleAvg
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.beginPath()
    ctx.moveTo(tx(item.points[0].x), ty(item.points[0].y))
    for (let i = 1; i < item.points.length - 1; i += 1) {
      const midX = (tx(item.points[i].x) + tx(item.points[i + 1].x)) / 2
      const midY = (ty(item.points[i].y) + ty(item.points[i + 1].y)) / 2
      ctx.quadraticCurveTo(tx(item.points[i].x), ty(item.points[i].y), midX, midY)
    }
    const last = item.points[item.points.length - 1]
    ctx.lineTo(tx(last.x), ty(last.y))
    ctx.stroke()
    ctx.restore()
    return
  }

  if (item.tool === 'text') {
    const fontSize = Math.round(cfg.fontSize * scaleAvg)
    const lineHeight = Math.round(fontSize * 1.32)
    ctx.font = `600 ${fontSize}px "Microsoft YaHei", "PingFang SC", system-ui, sans-serif`
    ctx.textBaseline = 'top'
    ctx.fillStyle = item.color
    const lines = item.text.split(/\r?\n/)
    const baseX = tx(item.x)
    const baseY = ty(item.y)
    lines.forEach((line, index) => {
      ctx.fillText(line, baseX, baseY + index * lineHeight)
    })
    ctx.restore()
  }
}

export function exportAnnotatedSelection(params: {
  sourceImage: HTMLImageElement
  sourceImageData: ImageData | null
  viewportWidth: number
  viewportHeight: number
  selection: SelectionRect
  annotations: AnnotationItem[]
}): string {
  const { sourceImage, sourceImageData, viewportWidth, viewportHeight, selection, annotations } = params
  const scaleX = sourceImage.naturalWidth / Math.max(1, viewportWidth)
  const scaleY = sourceImage.naturalHeight / Math.max(1, viewportHeight)

  const sx = Math.max(0, Math.round(selection.x * scaleX))
  const sy = Math.max(0, Math.round(selection.y * scaleY))
  const sw = Math.max(1, Math.min(sourceImage.naturalWidth - sx, Math.round(selection.width * scaleX)))
  const sh = Math.max(1, Math.min(sourceImage.naturalHeight - sy, Math.round(selection.height * scaleY)))

  const canvas = document.createElement('canvas')
  canvas.width = sw
  canvas.height = sh
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('无法初始化导出画布')

  ctx.drawImage(sourceImage, sx, sy, sw, sh, 0, 0, sw, sh)

  const drawCtx: DrawAnnotationContext = {
    offsetX: selection.x,
    offsetY: selection.y,
    scaleX,
    scaleY,
    sourceImageData
  }
  for (const annotation of annotations) {
    drawAnnotation(ctx, annotation, drawCtx)
  }

  return canvas.toDataURL('image/png')
}
