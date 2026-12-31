<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import type { ScreenshotDisplayPayload } from '@localforge/shared/screenshot'
import {
  drawAnnotation,
  exportAnnotatedSelection,
  STROKE_SIZE_CONFIG,
  WECHAT_COLORS,
  type AnnotationItem,
  type AnnotationTool,
  type Point,
  type SelectionRect,
  type StrokeSizeKey
} from './screenshot/annotations'

type ResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'

interface ActiveTextEditor {
  x: number
  y: number
  text: string
  color: string
  sizeKey: StrokeSizeKey
}

const displayId = new URLSearchParams(location.search).get('displayId') ?? ''
const mainCanvasRef = ref<HTMLCanvasElement | null>(null)
const magnifierCanvasRef = ref<HTMLCanvasElement | null>(null)
const textInputRef = ref<HTMLTextAreaElement | null>(null)

const payload = ref<ScreenshotDisplayPayload | null>(null)
const imageReady = ref(false)
const viewportWidth = ref(window.innerWidth)
const viewportHeight = ref(window.innerHeight)

let sourceImage: HTMLImageElement | null = null
let sourceImageData: ImageData | null = null
let unsubscribeClearSelection: (() => void) | undefined

const selection = ref<SelectionRect | null>(null)
const isDraggingSelection = ref(false)
const cursorPos = ref<Point>({ x: -200, y: -200 })
const cursorColorHex = ref('#000000')
const cursorInside = ref(false)

const activeTool = ref<AnnotationTool | null>(null)
const activeColor = ref<string>(WECHAT_COLORS[0].value)
const activeSize = ref<StrokeSizeKey>('medium')
const annotations = ref<AnnotationItem[]>([])
const redoStack = ref<AnnotationItem[]>([])
const draftAnnotation = ref<AnnotationItem | null>(null)
const textEditor = ref<ActiveTextEditor | null>(null)

type DragMode =
  | { kind: 'create'; origin: Point }
  | { kind: 'move'; origin: Point; initial: SelectionRect }
  | { kind: 'resize'; handle: ResizeHandle; origin: Point; initial: SelectionRect }
  | { kind: 'annotate'; tool: Exclude<AnnotationTool, 'text'> }

let dragMode: DragMode | null = null
let isSubmitting = false

const RESIZE_HANDLES: ResizeHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']
const SIZE_KEYS: StrokeSizeKey[] = ['thin', 'medium', 'thick']

const hasSelection = computed(() => Boolean(selection.value && selection.value.width >= 2 && selection.value.height >= 2))

const showMagnifier = computed(() => {
  if (!imageReady.value || !cursorInside.value) return false
  if (textEditor.value) return false
  if (!hasSelection.value) return true
  return isDraggingSelection.value
})

const selectionPixelSize = computed(() => {
  if (!selection.value) return { width: 0, height: 0 }
  const scaleX = sourceImage ? sourceImage.naturalWidth / Math.max(1, viewportWidth.value) : 1
  const scaleY = sourceImage ? sourceImage.naturalHeight / Math.max(1, viewportHeight.value) : 1
  return {
    width: Math.max(1, Math.round(selection.value.width * scaleX)),
    height: Math.max(1, Math.round(selection.value.height * scaleY))
  }
})

const sizeBadgeStyle = computed(() => {
  if (!selection.value) return {}
  const top = selection.value.y >= 34 ? selection.value.y - 30 : selection.value.y + 8
  const left = Math.min(Math.max(8, selection.value.x), Math.max(8, viewportWidth.value - 130))
  return {
    left: `${left}px`,
    top: `${top}px`
  }
})

const TOOLBAR_ESTIMATED_WIDTH = 448
const TOOLBAR_HEIGHT = 42
const SUBBAR_HEIGHT = 40

const toolbarPlacement = computed(() => {
  if (!selection.value) return { left: 0, top: 0, subPosition: 'bottom' as 'top' | 'bottom' }
  const sel = selection.value
  const rightAlignedLeft = sel.x + sel.width - TOOLBAR_ESTIMATED_WIDTH
  const left = Math.min(Math.max(10, rightAlignedLeft), Math.max(10, viewportWidth.value - TOOLBAR_ESTIMATED_WIDTH - 10))

  const needExtra = activeTool.value ? SUBBAR_HEIGHT + 8 : 0
  const spaceBelow = viewportHeight.value - (sel.y + sel.height)
  const spaceAbove = sel.y

  if (spaceBelow >= TOOLBAR_HEIGHT + needExtra + 14) {
    return { left, top: sel.y + sel.height + 10, subPosition: 'bottom' as const }
  }
  if (spaceAbove >= TOOLBAR_HEIGHT + needExtra + 14) {
    return { left, top: sel.y - TOOLBAR_HEIGHT - 10, subPosition: 'top' as const }
  }
  const innerTop = Math.max(12, Math.min(viewportHeight.value - TOOLBAR_HEIGHT - 12, sel.y + sel.height - TOOLBAR_HEIGHT - 12))
  return {
    left,
    top: innerTop,
    subPosition: innerTop > SUBBAR_HEIGHT + 20 ? ('top' as const) : ('bottom' as const)
  }
})

const magnifierStyle = computed(() => {
  const width = 148
  const height = 166
  const offset = 18
  const left =
    cursorPos.value.x + offset + width > viewportWidth.value - 8
      ? Math.max(8, cursorPos.value.x - width - offset)
      : cursorPos.value.x + offset
  const top =
    cursorPos.value.y + offset + height > viewportHeight.value - 8
      ? Math.max(8, cursorPos.value.y - height - offset)
      : cursorPos.value.y + offset
  return {
    left: `${left}px`,
    top: `${top}px`
  }
})

const canvasCursor = computed(() => {
  if (!hasSelection.value) return 'crosshair'
  if (activeTool.value === 'text') return 'text'
  if (activeTool.value) return 'crosshair'
  return 'default'
})

const textEditorStyle = computed(() => {
  if (!textEditor.value) return {}
  const cfg = STROKE_SIZE_CONFIG[textEditor.value.sizeKey]
  const sel = selection.value
  const maxWidth = sel ? Math.max(120, sel.x + sel.width - textEditor.value.x - 6) : 320
  return {
    left: `${textEditor.value.x}px`,
    top: `${textEditor.value.y}px`,
    color: textEditor.value.color,
    fontSize: `${cfg.fontSize}px`,
    maxWidth: `${maxWidth}px`
  }
})

function clampPoint(point: Point): Point {
  return {
    x: Math.min(viewportWidth.value, Math.max(0, point.x)),
    y: Math.min(viewportHeight.value, Math.max(0, point.y))
  }
}

function clampToSelection(point: Point, sel: SelectionRect): Point {
  return {
    x: Math.min(sel.x + sel.width, Math.max(sel.x, point.x)),
    y: Math.min(sel.y + sel.height, Math.max(sel.y, point.y))
  }
}

function normalizeRect(a: Point, b: Point): SelectionRect {
  const x = Math.min(a.x, b.x)
  const y = Math.min(a.y, b.y)
  return {
    x,
    y,
    width: Math.abs(b.x - a.x),
    height: Math.abs(b.y - a.y)
  }
}

function isInsideSelection(point: Point, sel: SelectionRect): boolean {
  return point.x >= sel.x && point.x <= sel.x + sel.width && point.y >= sel.y && point.y <= sel.y + sel.height
}

function renderScene(): void {
  const canvas = mainCanvasRef.value
  if (!canvas || !sourceImage) return
  const dpr = window.devicePixelRatio || 1
  const w = viewportWidth.value
  const h = viewportHeight.value
  const targetW = Math.round(w * dpr)
  const targetH = Math.round(h * dpr)
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW
    canvas.height = targetH
  }

  const ctx = canvas.getContext('2d')
  if (!ctx) return

  ctx.save()
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, w, h)

  // 1. 全屏冻结底图
  ctx.drawImage(sourceImage, 0, 0, w, h)

  // 2. 全局暗色遮罩
  ctx.fillStyle = 'rgba(0, 0, 0, 0.42)'
  ctx.fillRect(0, 0, w, h)

  const sel = selection.value
  if (sel && sel.width >= 1 && sel.height >= 1) {
    const scaleX = sourceImage.naturalWidth / Math.max(1, w)
    const scaleY = sourceImage.naturalHeight / Math.max(1, h)

    // 3. 选区清晰裁剪画面 + 标注绘制
    ctx.save()
    ctx.beginPath()
    ctx.rect(sel.x, sel.y, sel.width, sel.height)
    ctx.clip()

    ctx.drawImage(
      sourceImage,
      sel.x * scaleX,
      sel.y * scaleY,
      sel.width * scaleX,
      sel.height * scaleY,
      sel.x,
      sel.y,
      sel.width,
      sel.height
    )

    const drawCtx = {
      offsetX: 0,
      offsetY: 0,
      scaleX: 1,
      scaleY: 1,
      sourceImageData
    }
    const items = draftAnnotation.value ? [...annotations.value, draftAnnotation.value] : annotations.value
    for (const item of items) {
      if (item.tool === 'mosaic') {
        // 马赛克基于底图物理像素采样，缩放回逻辑坐标绘制
        ctx.save()
        ctx.scale(1 / scaleX, 1 / scaleY)
        drawAnnotation(ctx, item, {
          offsetX: 0,
          offsetY: 0,
          scaleX,
          scaleY,
          sourceImageData
        })
        ctx.restore()
      } else {
        drawAnnotation(ctx, item, drawCtx)
      }
    }
    ctx.restore()

    // 4. 微信绿选区边框
    ctx.strokeStyle = '#07C160'
    ctx.lineWidth = 1.5
    ctx.strokeRect(sel.x + 0.5, sel.y + 0.5, Math.max(0, sel.width - 1), Math.max(0, sel.height - 1))
  }

  ctx.restore()
}

function updateMagnifier(point: Point): void {
  if (!sourceImage || !sourceImageData) return
  const scaleX = sourceImage.naturalWidth / Math.max(1, viewportWidth.value)
  const scaleY = sourceImage.naturalHeight / Math.max(1, viewportHeight.value)
  const px = Math.min(sourceImage.naturalWidth - 1, Math.max(0, Math.floor(point.x * scaleX)))
  const py = Math.min(sourceImage.naturalHeight - 1, Math.max(0, Math.floor(point.y * scaleY)))

  const idx = (py * sourceImageData.width + px) * 4
  const r = sourceImageData.data[idx] ?? 0
  const g = sourceImageData.data[idx + 1] ?? 0
  const b = sourceImageData.data[idx + 2] ?? 0
  cursorColorHex.value = `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase()}`

  const canvas = magnifierCanvasRef.value
  if (!canvas) return
  const ctx = canvas.getContext('2d')
  if (!ctx) return

  const grid = 15
  const half = Math.floor(grid / 2)
  const cellSize = canvas.width / grid
  ctx.imageSmoothingEnabled = false
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  ctx.fillStyle = '#111111'
  ctx.fillRect(0, 0, canvas.width, canvas.height)

  for (let dy = -half; dy <= half; dy += 1) {
    for (let dx = -half; dx <= half; dx += 1) {
      const sx = px + dx
      const sy = py + dy
      if (sx < 0 || sy < 0 || sx >= sourceImageData.width || sy >= sourceImageData.height) continue
      const pIdx = (sy * sourceImageData.width + sx) * 4
      ctx.fillStyle = `rgb(${sourceImageData.data[pIdx]}, ${sourceImageData.data[pIdx + 1]}, ${sourceImageData.data[pIdx + 2]})`
      ctx.fillRect((dx + half) * cellSize, (dy + half) * cellSize, Math.ceil(cellSize), Math.ceil(cellSize))
    }
  }

  // 中心绿色十字准星
  const center = half * cellSize
  ctx.strokeStyle = 'rgba(7, 193, 96, 0.88)'
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(0, center + cellSize / 2)
  ctx.lineTo(canvas.width, center + cellSize / 2)
  ctx.moveTo(center + cellSize / 2, 0)
  ctx.lineTo(center + cellSize / 2, canvas.height)
  ctx.stroke()
  ctx.strokeStyle = '#FFFFFF'
  ctx.strokeRect(center + 0.5, center + 0.5, cellSize - 1, cellSize - 1)
}

function commitTextEditor(): void {
  if (!textEditor.value) return
  const content = textEditor.value.text.replace(/\s+$/, '')
  if (content.trim()) {
    annotations.value = [
      ...annotations.value,
      {
        id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
        tool: 'text',
        color: textEditor.value.color,
        sizeKey: textEditor.value.sizeKey,
        x: textEditor.value.x,
        y: textEditor.value.y,
        text: content
      }
    ]
    redoStack.value = []
  }
  textEditor.value = null
  renderScene()
}

function resetSelection(): void {
  textEditor.value = null
  draftAnnotation.value = null
  dragMode = null
  isDraggingSelection.value = false
  selection.value = null
  activeTool.value = null
  annotations.value = []
  redoStack.value = []
  renderScene()
}

function selectTool(tool: AnnotationTool): void {
  if (textEditor.value) commitTextEditor()
  activeTool.value = activeTool.value === tool ? null : tool
}

function undo(): void {
  if (textEditor.value) {
    textEditor.value = null
    return
  }
  if (!annotations.value.length) return
  const popped = annotations.value[annotations.value.length - 1]
  annotations.value = annotations.value.slice(0, -1)
  redoStack.value = [...redoStack.value, popped]
  renderScene()
}

function redo(): void {
  if (!redoStack.value.length) return
  const restored = redoStack.value[redoStack.value.length - 1]
  redoStack.value = redoStack.value.slice(0, -1)
  annotations.value = [...annotations.value, restored]
  renderScene()
}

function cancelCapture(): void {
  window.screenshotTools?.cancel()
}

async function finishCopy(): Promise<void> {
  if (isSubmitting || !hasSelection.value || !selection.value || !sourceImage) return
  if (textEditor.value) commitTextEditor()
  isSubmitting = true
  try {
    const dataUrl = exportAnnotatedSelection({
      sourceImage,
      sourceImageData,
      viewportWidth: viewportWidth.value,
      viewportHeight: viewportHeight.value,
      selection: selection.value,
      annotations: annotations.value
    })
    await window.screenshotTools?.copy(dataUrl)
  } catch (error) {
    console.error('[快捷键截屏] 复制失败', error)
    isSubmitting = false
  }
}

async function finishSave(): Promise<void> {
  if (isSubmitting || !hasSelection.value || !selection.value || !sourceImage) return
  if (textEditor.value) commitTextEditor()
  isSubmitting = true
  try {
    const dataUrl = exportAnnotatedSelection({
      sourceImage,
      sourceImageData,
      viewportWidth: viewportWidth.value,
      viewportHeight: viewportHeight.value,
      selection: selection.value,
      annotations: annotations.value
    })
    await window.screenshotTools?.save(dataUrl)
  } catch (error) {
    console.error('[快捷键截屏] 保存失败', error)
    isSubmitting = false
  }
}

function startResize(handle: ResizeHandle, event: PointerEvent): void {
  if (event.button !== 0 || !selection.value) return
  if (textEditor.value) commitTextEditor()
  event.stopPropagation()
  isDraggingSelection.value = true
  dragMode = {
    kind: 'resize',
    handle,
    origin: { x: event.clientX, y: event.clientY },
    initial: { ...selection.value }
  }
  mainCanvasRef.value?.setPointerCapture(event.pointerId)
}

function handlePointerDown(event: PointerEvent): void {
  if (event.button === 2) return
  if (event.button !== 0) return

  const point = clampPoint({ x: event.clientX, y: event.clientY })
  cursorPos.value = point
  cursorInside.value = true

  if (textEditor.value) {
    commitTextEditor()
  }

  // 尚无选区：拖出新选区
  if (!hasSelection.value || !selection.value) {
    window.screenshotTools?.notifySelectionStarted(displayId)
    isDraggingSelection.value = true
    selection.value = { x: point.x, y: point.y, width: 0, height: 0 }
    dragMode = { kind: 'create', origin: point }
    ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
    renderScene()
    return
  }

  const sel = selection.value
  if (activeTool.value && isInsideSelection(point, sel)) {
    if (activeTool.value === 'text') {
      textEditor.value = {
        x: Math.min(point.x, sel.x + sel.width - 60),
        y: Math.min(point.y, sel.y + sel.height - 32),
        text: '',
        color: activeColor.value,
        sizeKey: activeSize.value
      }
      void nextTick(() => {
        textInputRef.value?.focus()
      })
      return
    }

    const id = `${Date.now()}-${Math.random().toString(16).slice(2)}`
    if (activeTool.value === 'pen' || activeTool.value === 'mosaic') {
      draftAnnotation.value = {
        id,
        tool: activeTool.value,
        color: activeColor.value,
        sizeKey: activeSize.value,
        points: [point]
      }
    } else {
      draftAnnotation.value = {
        id,
        tool: activeTool.value,
        color: activeColor.value,
        sizeKey: activeSize.value,
        start: point,
        end: point
      }
    }
    dragMode = { kind: 'annotate', tool: activeTool.value }
    ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
    renderScene()
    return
  }

  // 未选标注工具时，在选区内拖动移动选区
  if (!activeTool.value && isInsideSelection(point, sel)) {
    isDraggingSelection.value = true
    dragMode = {
      kind: 'move',
      origin: point,
      initial: { ...sel }
    }
    ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  }
}

function handlePointerMove(event: PointerEvent): void {
  const point = clampPoint({ x: event.clientX, y: event.clientY })
  cursorPos.value = point
  cursorInside.value = true

  if (showMagnifier.value) {
    updateMagnifier(point)
  }

  if (!dragMode) return

  if (dragMode.kind === 'create') {
    selection.value = normalizeRect(dragMode.origin, point)
    renderScene()
    return
  }

  if (dragMode.kind === 'move') {
    const dx = point.x - dragMode.origin.x
    const dy = point.y - dragMode.origin.y
    const nextX = Math.min(Math.max(0, dragMode.initial.x + dx), viewportWidth.value - dragMode.initial.width)
    const nextY = Math.min(Math.max(0, dragMode.initial.y + dy), viewportHeight.value - dragMode.initial.height)
    selection.value = {
      x: nextX,
      y: nextY,
      width: dragMode.initial.width,
      height: dragMode.initial.height
    }
    renderScene()
    return
  }

  if (dragMode.kind === 'resize') {
    const init = dragMode.initial
    let left = init.x
    let top = init.y
    let right = init.x + init.width
    let bottom = init.y + init.height

    if (dragMode.handle.includes('w')) left = point.x
    if (dragMode.handle.includes('e')) right = point.x
    if (dragMode.handle.includes('n')) top = point.y
    if (dragMode.handle.includes('s')) bottom = point.y

    selection.value = normalizeRect({ x: left, y: top }, { x: right, y: bottom })
    renderScene()
    return
  }

  if (dragMode.kind === 'annotate' && draftAnnotation.value && selection.value) {
    const clamped = clampToSelection(point, selection.value)
    if (draftAnnotation.value.tool === 'pen' || draftAnnotation.value.tool === 'mosaic') {
      draftAnnotation.value.points.push(clamped)
    } else if (
      draftAnnotation.value.tool === 'rect' ||
      draftAnnotation.value.tool === 'ellipse' ||
      draftAnnotation.value.tool === 'arrow'
    ) {
      draftAnnotation.value.end = clamped
    }
    renderScene()
  }
}

function handlePointerUp(): void {
  if (!dragMode) return
  const finishedMode = dragMode
  dragMode = null
  isDraggingSelection.value = false

  if (finishedMode.kind === 'create') {
    if (!selection.value || selection.value.width < 4 || selection.value.height < 4) {
      selection.value = null
    }
    renderScene()
    return
  }

  if (finishedMode.kind === 'annotate' && draftAnnotation.value) {
    const draft = draftAnnotation.value
    draftAnnotation.value = null
    const valid =
      draft.tool === 'pen' || draft.tool === 'mosaic'
        ? draft.points.length >= 1
        : draft.tool === 'text'
          ? Boolean(draft.text.trim())
          : Math.hypot(draft.end.x - draft.start.x, draft.end.y - draft.start.y) >= 3
    if (valid) {
      annotations.value = [...annotations.value, draft]
      redoStack.value = []
    }
    renderScene()
  }
}

function handleContextMenu(event: MouseEvent): void {
  event.preventDefault()
  if (textEditor.value) {
    textEditor.value = null
    return
  }
  if (hasSelection.value) {
    resetSelection()
  } else {
    cancelCapture()
  }
}

function handleDoubleClick(event: MouseEvent): void {
  if (!hasSelection.value || !selection.value || activeTool.value) return
  const point = { x: event.clientX, y: event.clientY }
  if (isInsideSelection(point, selection.value)) {
    void finishCopy()
  }
}

function handleKeydown(event: KeyboardEvent): void {
  if (textEditor.value) {
    if (event.key === 'Escape') {
      event.preventDefault()
      textEditor.value = null
    } else if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault()
      commitTextEditor()
    }
    return
  }

  if (event.key === 'Escape') {
    event.preventDefault()
    cancelCapture()
    return
  }

  if (event.key === 'Enter' && hasSelection.value) {
    event.preventDefault()
    void finishCopy()
    return
  }

  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
    event.preventDefault()
    if (event.shiftKey) redo()
    else undo()
    return
  }

  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
    event.preventDefault()
    redo()
    return
  }

  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's' && hasSelection.value) {
    event.preventDefault()
    void finishSave()
  }
}

function handleResizeWindow(): void {
  viewportWidth.value = window.innerWidth
  viewportHeight.value = window.innerHeight
  renderScene()
}

onMounted(async () => {
  window.addEventListener('keydown', handleKeydown)
  window.addEventListener('resize', handleResizeWindow)
  unsubscribeClearSelection = window.screenshotTools?.onClearSelection(() => {
    resetSelection()
  })

  try {
    const data = await window.screenshotTools?.getDisplayData(displayId)
    if (!data) {
      cancelCapture()
      return
    }
    payload.value = data
    const img = new Image()
    img.onload = () => {
      sourceImage = img
      const offscreen = document.createElement('canvas')
      offscreen.width = img.naturalWidth
      offscreen.height = img.naturalHeight
      const offCtx = offscreen.getContext('2d', { willReadFrequently: true })
      if (offCtx) {
        offCtx.drawImage(img, 0, 0)
        sourceImageData = offCtx.getImageData(0, 0, img.naturalWidth, img.naturalHeight)
      }
      imageReady.value = true
      renderScene()
    }
    img.onerror = () => cancelCapture()
    img.src = data.dataUrl
  } catch {
    cancelCapture()
  }
})

onUnmounted(() => {
  window.removeEventListener('keydown', handleKeydown)
  window.removeEventListener('resize', handleResizeWindow)
  unsubscribeClearSelection?.()
})
</script>

<template>
  <main
    class="wx-shot-root"
    @contextmenu="handleContextMenu"
    @pointerleave="cursorInside = false"
  >
    <canvas
      ref="mainCanvasRef"
      class="wx-shot-canvas"
      :style="{ cursor: canvasCursor }"
      @pointerdown="handlePointerDown"
      @pointermove="handlePointerMove"
      @pointerup="handlePointerUp"
      @dblclick="handleDoubleClick"
    />

    <!-- 选区 8 个拖拽缩放句柄 -->
    <template v-if="hasSelection && selection && !activeTool">
      <button
        v-for="handle in RESIZE_HANDLES"
        :key="handle"
        type="button"
        class="wx-shot-handle"
        :class="`handle-${handle}`"
        :style="{
          left: `${handle.includes('w') ? selection.x : handle.includes('e') ? selection.x + selection.width : selection.x + selection.width / 2}px`,
          top: `${handle.includes('n') ? selection.y : handle.includes('s') ? selection.y + selection.height : selection.y + selection.height / 2}px`
        }"
        @pointerdown="startResize(handle, $event)"
      />
    </template>

    <!-- 选区尺寸提示气泡 -->
    <div v-if="hasSelection && selection" class="wx-shot-size-badge" :style="sizeBadgeStyle">
      {{ selectionPixelSize.width }} × {{ selectionPixelSize.height }}
    </div>

    <!-- 放大镜（选区前或拖拽选区时显示） -->
    <aside v-show="showMagnifier" class="wx-shot-magnifier" :style="magnifierStyle">
      <canvas ref="magnifierCanvasRef" width="136" height="106" class="wx-shot-magnifier-canvas" />
      <div class="wx-shot-magnifier-info">
        <div class="wx-shot-magnifier-row">
          <span class="wx-shot-color-chip" :style="{ backgroundColor: cursorColorHex }" />
          <strong>{{ cursorColorHex }}</strong>
          <span>{{ Math.round(cursorPos.x) }}, {{ Math.round(cursorPos.y) }}</span>
        </div>
        <small>拖动框选 · 右键/Esc 退出</small>
      </div>
    </aside>

    <!-- 选区内文字输入浮层 -->
    <textarea
      v-if="textEditor"
      ref="textInputRef"
      v-model="textEditor.text"
      class="wx-shot-text-input"
      :style="textEditorStyle"
      rows="1"
      placeholder="输入文字…"
      @pointerdown.stop
      @blur="commitTextEditor"
    />

    <!-- 微信风格浮动标注工具栏 -->
    <section
      v-if="hasSelection && !isDraggingSelection"
      class="wx-shot-toolbar-wrap"
      :style="{ left: `${toolbarPlacement.left}px`, top: `${toolbarPlacement.top}px` }"
      @pointerdown.stop
      @dblclick.stop
    >
      <!-- 二级属性条（上置） -->
      <div v-if="activeTool && toolbarPlacement.subPosition === 'top'" class="wx-shot-subbar is-top">
        <div class="wx-shot-sizes">
          <button
            v-for="key in SIZE_KEYS"
            :key="key"
            type="button"
            class="wx-shot-size-btn"
            :class="{ active: activeSize === key }"
            :title="`粗细：${STROKE_SIZE_CONFIG[key].label}`"
            @click="activeSize = key"
          >
            <i :style="{ width: `${STROKE_SIZE_CONFIG[key].dotSize}px`, height: `${STROKE_SIZE_CONFIG[key].dotSize}px` }" />
          </button>
        </div>
        <span v-if="activeTool !== 'mosaic'" class="wx-shot-divider" />
        <div v-if="activeTool !== 'mosaic'" class="wx-shot-colors">
          <button
            v-for="color in WECHAT_COLORS"
            :key="color.id"
            type="button"
            class="wx-shot-color-btn"
            :class="{ active: activeColor === color.value, 'is-light': color.id === 'white' }"
            :style="{ backgroundColor: color.value }"
            :title="color.label"
            @click="activeColor = color.value"
          />
        </div>
      </div>

      <!-- 主工具栏 -->
      <div class="wx-shot-toolbar">
        <button type="button" class="wx-shot-btn" :class="{ active: activeTool === 'rect' }" title="矩形" @click="selectTool('rect')">
          <svg viewBox="0 0 24 24"><rect x="4" y="5" width="16" height="14" rx="1.5" /></svg>
        </button>
        <button type="button" class="wx-shot-btn" :class="{ active: activeTool === 'ellipse' }" title="椭圆" @click="selectTool('ellipse')">
          <svg viewBox="0 0 24 24"><ellipse cx="12" cy="12" rx="8.5" ry="6.5" /></svg>
        </button>
        <button type="button" class="wx-shot-btn" :class="{ active: activeTool === 'arrow' }" title="箭头" @click="selectTool('arrow')">
          <svg viewBox="0 0 24 24"><path d="M5 19L19 5M19 5h-7M19 5v7" /></svg>
        </button>
        <button type="button" class="wx-shot-btn" :class="{ active: activeTool === 'pen' }" title="画笔" @click="selectTool('pen')">
          <svg viewBox="0 0 24 24"><path d="M4 20l4.5-1.2L18.8 8.5a2.1 2.1 0 0 0-3-3L5.5 15.8 4 20z" /></svg>
        </button>
        <button type="button" class="wx-shot-btn" :class="{ active: activeTool === 'mosaic' }" title="马赛克" @click="selectTool('mosaic')">
          <svg viewBox="0 0 24 24">
            <rect x="4" y="4" width="5" height="5" fill="currentColor" stroke="none" />
            <rect x="14" y="4" width="5" height="5" fill="currentColor" stroke="none" />
            <rect x="9" y="9" width="5" height="5" fill="currentColor" stroke="none" />
            <rect x="4" y="14" width="5" height="5" fill="currentColor" stroke="none" />
            <rect x="14" y="14" width="5" height="5" fill="currentColor" stroke="none" />
          </svg>
        </button>
        <button type="button" class="wx-shot-btn" :class="{ active: activeTool === 'text' }" title="文字" @click="selectTool('text')">
          <svg viewBox="0 0 24 24"><path d="M5 6h14M12 6v13M8.5 19h7" /></svg>
        </button>

        <span class="wx-shot-divider" />

        <button type="button" class="wx-shot-btn" :disabled="!annotations.length" title="撤销 (Ctrl+Z)" @click="undo">
          <svg viewBox="0 0 24 24"><path d="M9 14L4 9l5-5" /><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" /></svg>
        </button>
        <button type="button" class="wx-shot-btn" :disabled="!redoStack.length" title="重做 (Ctrl+Y)" @click="redo">
          <svg viewBox="0 0 24 24"><path d="M15 14l5-5-5-5" /><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13" /></svg>
        </button>
        <button type="button" class="wx-shot-btn" title="保存为 PNG (Ctrl+S)" @click="finishSave">
          <svg viewBox="0 0 24 24"><path d="M12 3v12m0 0l-4-4m4 4l4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" /></svg>
        </button>

        <span class="wx-shot-divider" />

        <button type="button" class="wx-shot-btn is-danger" title="取消 (Esc)" @click="cancelCapture">
          <svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
        <button type="button" class="wx-shot-btn is-confirm" title="完成并复制 (Enter / 双击)" @click="finishCopy">
          <svg viewBox="0 0 24 24"><path d="M5 12.5l4.8 4.8L19 7.5" /></svg>
          <span>完成</span>
        </button>
      </div>

      <!-- 二级属性条（下置） -->
      <div v-if="activeTool && toolbarPlacement.subPosition === 'bottom'" class="wx-shot-subbar is-bottom">
        <div class="wx-shot-sizes">
          <button
            v-for="key in SIZE_KEYS"
            :key="key"
            type="button"
            class="wx-shot-size-btn"
            :class="{ active: activeSize === key }"
            :title="`粗细：${STROKE_SIZE_CONFIG[key].label}`"
            @click="activeSize = key"
          >
            <i :style="{ width: `${STROKE_SIZE_CONFIG[key].dotSize}px`, height: `${STROKE_SIZE_CONFIG[key].dotSize}px` }" />
          </button>
        </div>
        <span v-if="activeTool !== 'mosaic'" class="wx-shot-divider" />
        <div v-if="activeTool !== 'mosaic'" class="wx-shot-colors">
          <button
            v-for="color in WECHAT_COLORS"
            :key="color.id"
            type="button"
            class="wx-shot-color-btn"
            :class="{ active: activeColor === color.value, 'is-light': color.id === 'white' }"
            :style="{ backgroundColor: color.value }"
            :title="color.label"
            @click="activeColor = color.value"
          />
        </div>
      </div>
    </section>
  </main>
</template>

<style scoped>
.wx-shot-root {
  position: fixed;
  inset: 0;
  width: 100vw;
  height: 100vh;
  overflow: hidden;
  user-select: none;
  background: #000;
}

.wx-shot-canvas {
  position: fixed;
  inset: 0;
  width: 100vw;
  height: 100vh;
  display: block;
}

.wx-shot-handle {
  position: fixed;
  width: 8px;
  height: 8px;
  padding: 0;
  margin: -4px 0 0 -4px;
  border-radius: 50%;
  border: 1.5px solid #ffffff;
  background: #07c160;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.45);
  z-index: 20;
}

.wx-shot-handle.handle-nw,
.wx-shot-handle.handle-se {
  cursor: nwse-resize;
}

.wx-shot-handle.handle-ne,
.wx-shot-handle.handle-sw {
  cursor: nesw-resize;
}

.wx-shot-handle.handle-n,
.wx-shot-handle.handle-s {
  cursor: ns-resize;
}

.wx-shot-handle.handle-e,
.wx-shot-handle.handle-w {
  cursor: ew-resize;
}

.wx-shot-size-badge {
  position: fixed;
  z-index: 25;
  padding: 3px 8px;
  border-radius: 4px;
  background: rgba(20, 22, 26, 0.84);
  color: #f3f5f7;
  font-size: 12px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.02em;
  pointer-events: none;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.28);
}

.wx-shot-magnifier {
  position: fixed;
  z-index: 30;
  width: 148px;
  padding: 5px;
  border-radius: 8px;
  background: rgba(24, 26, 30, 0.92);
  border: 1px solid rgba(255, 255, 255, 0.14);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.42);
  pointer-events: none;
  color: #eef1f4;
}

.wx-shot-magnifier-canvas {
  width: 136px;
  height: 106px;
  display: block;
  border-radius: 4px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  image-rendering: pixelated;
}

.wx-shot-magnifier-info {
  margin-top: 5px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.wx-shot-magnifier-row {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.wx-shot-magnifier-row strong {
  font-weight: 600;
  color: #ffffff;
}

.wx-shot-magnifier-row span:last-child {
  margin-left: auto;
  color: rgba(255, 255, 255, 0.68);
}

.wx-shot-color-chip {
  width: 10px;
  height: 10px;
  border-radius: 2px;
  border: 1px solid rgba(255, 255, 255, 0.45);
  flex-shrink: 0;
}

.wx-shot-magnifier-info small {
  font-size: 10px;
  color: rgba(255, 255, 255, 0.58);
}

.wx-shot-text-input {
  position: fixed;
  z-index: 35;
  min-width: 96px;
  min-height: 28px;
  padding: 2px 6px;
  background: rgba(0, 0, 0, 0.2);
  border: 1.5px dashed #07c160;
  border-radius: 4px;
  outline: none;
  resize: none;
  overflow: hidden;
  font-family: "Microsoft YaHei", "PingFang SC", system-ui, sans-serif;
  font-weight: 600;
  line-height: 1.32;
  white-space: pre-wrap;
}

.wx-shot-toolbar-wrap {
  position: fixed;
  z-index: 40;
}

.wx-shot-toolbar {
  display: flex;
  align-items: center;
  gap: 3px;
  height: 40px;
  padding: 0 6px;
  border-radius: 8px;
  background: rgba(252, 253, 254, 0.96);
  border: 1px solid rgba(15, 23, 42, 0.12);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.24);
  backdrop-filter: blur(10px);
}

.wx-shot-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 30px;
  min-width: 30px;
  padding: 0 6px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: #2b2f36;
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease;
}

.wx-shot-btn svg {
  width: 17px;
  height: 17px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.9;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.wx-shot-btn:hover:not(:disabled) {
  background: rgba(15, 23, 42, 0.08);
}

.wx-shot-btn:disabled {
  opacity: 0.34;
  cursor: not-allowed;
}

.wx-shot-btn.active {
  background: rgba(7, 193, 96, 0.14);
  color: #07c160;
}

.wx-shot-btn.is-danger:hover {
  background: rgba(250, 81, 81, 0.12);
  color: #fa5151;
}

.wx-shot-btn.is-confirm {
  padding: 0 10px;
  background: #07c160;
  color: #ffffff;
  font-size: 13px;
  font-weight: 600;
}

.wx-shot-btn.is-confirm:hover {
  background: #06ad56;
}

.wx-shot-divider {
  width: 1px;
  height: 18px;
  margin: 0 3px;
  background: rgba(15, 23, 42, 0.14);
}

.wx-shot-subbar {
  position: absolute;
  left: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 36px;
  padding: 0 10px;
  border-radius: 8px;
  background: rgba(252, 253, 254, 0.96);
  border: 1px solid rgba(15, 23, 42, 0.12);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.2);
}

.wx-shot-subbar.is-bottom {
  top: 46px;
}

.wx-shot-subbar.is-top {
  bottom: 46px;
}

.wx-shot-sizes {
  display: flex;
  align-items: center;
  gap: 4px;
}

.wx-shot-size-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: none;
  border-radius: 5px;
  background: transparent;
  cursor: pointer;
}

.wx-shot-size-btn i {
  display: block;
  border-radius: 50%;
  background: #6b7280;
}

.wx-shot-size-btn.active {
  background: rgba(7, 193, 96, 0.15);
}

.wx-shot-size-btn.active i {
  background: #07c160;
}

.wx-shot-colors {
  display: flex;
  align-items: center;
  gap: 6px;
}

.wx-shot-color-btn {
  width: 18px;
  height: 18px;
  padding: 0;
  border-radius: 50%;
  border: 2px solid transparent;
  cursor: pointer;
  transition: transform 0.12s ease;
}

.wx-shot-color-btn.is-light {
  box-shadow: inset 0 0 0 1px rgba(15, 23, 42, 0.28);
}

.wx-shot-color-btn:hover {
  transform: scale(1.12);
}

.wx-shot-color-btn.active {
  transform: scale(1.14);
  box-shadow: 0 0 0 2px #ffffff, 0 0 0 3.5px #07c160;
}
</style>
