import { app, BrowserWindow, clipboard, desktopCapturer, dialog, globalShortcut, nativeImage, screen } from 'electron'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  sanitizeScreenshotSettings,
  type ScreenshotDisplayPayload,
  type ScreenshotLastCapture,
  type ScreenshotSettings,
  type ScreenshotState
} from '@localforge/shared/screenshot'
import { loadScreenshotSettings, saveScreenshotSettings } from './screenshot-store'

export interface ScreenshotManagerHooks {
  getToolboxWindow: () => BrowserWindow | undefined
  onStateChange: (state: ScreenshotState) => void
}

interface ActiveCaptureSession {
  overlayWindows: Map<string, BrowserWindow>
  displayPayloads: Map<string, ScreenshotDisplayPayload>
  restoreToolboxOnFinish: boolean
  activeDisplayId: string | null
}

function formatTimestampForFileName(timestamp: number): string {
  const date = new Date(timestamp)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export class ScreenshotManager {
  private settings: ScreenshotSettings
  private registeredShortcut: string | null = null
  private shortcutError: string | null = null
  private lastCapture: ScreenshotLastCapture | null = null
  private session: ActiveCaptureSession | null = null
  private startingCapture = false
  private readonly hooks: ScreenshotManagerHooks

  constructor(hooks: ScreenshotManagerHooks) {
    this.hooks = hooks
    this.settings = loadScreenshotSettings()
  }

  initialize(): void {
    this.applyShortcutRegistration()
    this.emitState()
  }

  dispose(): void {
    this.cancelCapture()
    if (this.registeredShortcut) {
      try {
        globalShortcut.unregister(this.registeredShortcut)
      } catch {
        // 退出阶段忽略快捷键注销异常
      }
      this.registeredShortcut = null
    }
  }

  getState(): ScreenshotState {
    return {
      settings: { ...this.settings },
      registeredShortcut: this.registeredShortcut,
      shortcutError: this.shortcutError,
      isCapturing: Boolean(this.session || this.startingCapture),
      lastCapture: this.lastCapture ? { ...this.lastCapture } : null
    }
  }

  updateSettings(patch: Partial<ScreenshotSettings>): ScreenshotState {
    this.settings = sanitizeScreenshotSettings({ ...this.settings, ...patch })
    saveScreenshotSettings(this.settings)
    this.applyShortcutRegistration()
    this.emitState()
    return this.getState()
  }

  getDisplayPayload(displayId: string): ScreenshotDisplayPayload | undefined {
    return this.session?.displayPayloads.get(displayId)
  }

  notifyDisplaySelectionStarted(displayId: string): void {
    if (!this.session) return
    if (this.session.activeDisplayId === displayId) return
    this.session.activeDisplayId = displayId
    for (const [id, win] of this.session.overlayWindows.entries()) {
      if (id !== displayId && !win.isDestroyed()) {
        win.webContents.send('screenshot:clear-selection')
      }
    }
  }

  async startCapture(options?: { fromToolbox?: boolean }): Promise<void> {
    if (this.session || this.startingCapture) return
    this.startingCapture = true
    this.emitState()

    let restoreToolboxOnFinish = false
    const toolboxWindow = this.hooks.getToolboxWindow()
    const shouldHideToolbox = Boolean(
      toolboxWindow &&
        !toolboxWindow.isDestroyed() &&
        toolboxWindow.isVisible() &&
        (options?.fromToolbox || this.settings.hideToolboxOnCapture)
    )

    try {
      if (shouldHideToolbox && toolboxWindow && !toolboxWindow.isDestroyed()) {
        restoreToolboxOnFinish = Boolean(options?.fromToolbox)
        toolboxWindow.hide()
        // 等待桌面合成器移除工具箱窗口，避免把工具箱自身截进画面。
        await delay(160)
      }

      const displays = screen.getAllDisplays()
      if (!displays.length) {
        throw new Error('未检测到可用显示器')
      }

      const maxWidth = Math.max(...displays.map((d) => Math.max(1, Math.round(d.bounds.width * d.scaleFactor))))
      const maxHeight = Math.max(...displays.map((d) => Math.max(1, Math.round(d.bounds.height * d.scaleFactor))))

      const sources = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width: maxWidth, height: maxHeight }
      })

      const displayPayloads = new Map<string, ScreenshotDisplayPayload>()
      displays.forEach((display, index) => {
        const displayId = String(display.id)
        const source = sources.find((item) => item.display_id === displayId) ?? sources[index]
        if (!source) return
        const image = source.thumbnail
        const size = image.getSize()
        if (!size.width || !size.height) return
        displayPayloads.set(displayId, {
          displayId,
          bounds: { ...display.bounds },
          scaleFactor: display.scaleFactor,
          imageWidth: size.width,
          imageHeight: size.height,
          dataUrl: image.toDataURL()
        })
      })

      if (!displayPayloads.size) {
        throw new Error('未能捕获任何显示器画面')
      }

      const cursorDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
      const cursorDisplayId = String(cursorDisplay.id)
      const overlayWindows = new Map<string, BrowserWindow>()

      const session: ActiveCaptureSession = {
        overlayWindows,
        displayPayloads,
        restoreToolboxOnFinish,
        activeDisplayId: null
      }
      this.session = session

      let readyCount = 0
      const expectedCount = displayPayloads.size
      const showAllOverlays = (): void => {
        if (this.session !== session) return
        for (const [id, win] of overlayWindows.entries()) {
          if (win.isDestroyed()) continue
          if (id === cursorDisplayId) {
            win.show()
            win.focus()
            win.webContents.focus()
          } else {
            win.showInactive()
          }
        }
      }

      for (const display of displays) {
        const displayId = String(display.id)
        if (!displayPayloads.has(displayId)) continue
        const overlay = this.createOverlayWindow(display)
        overlayWindows.set(displayId, overlay)

        overlay.once('ready-to-show', () => {
          readyCount += 1
          if (readyCount >= expectedCount) {
            showAllOverlays()
          }
        })

        overlay.webContents.once('did-fail-load', () => {
          if (this.session === session) {
            this.cancelCapture()
          }
        })

        overlay.on('closed', () => {
          if (this.session === session) {
            this.cancelCapture()
          }
        })
      }
    } catch (error) {
      console.error('[快捷键截屏] 启动截屏失败', error)
      if (restoreToolboxOnFinish && toolboxWindow && !toolboxWindow.isDestroyed()) {
        toolboxWindow.show()
        toolboxWindow.focus()
      }
      this.session = null
    } finally {
      this.startingCapture = false
      this.emitState()
    }
  }

  cancelCapture(): void {
    const session = this.session
    if (!session) return
    this.session = null
    this.destroySessionWindows(session)
    if (session.restoreToolboxOnFinish) {
      const toolbox = this.hooks.getToolboxWindow()
      if (toolbox && !toolbox.isDestroyed()) {
        toolbox.show()
        toolbox.focus()
      }
    }
    this.emitState()
  }

  completeCopy(dataUrl: string): ScreenshotState {
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
      throw new Error('截图数据无效')
    }
    const image = nativeImage.createFromDataURL(dataUrl)
    const size = image.getSize()
    if (!size.width || !size.height) {
      throw new Error('无法解析截图图像')
    }
    clipboard.writeImage(image)

    const session = this.session
    this.session = null
    if (session) {
      this.destroySessionWindows(session)
      if (session.restoreToolboxOnFinish) {
        const toolbox = this.hooks.getToolboxWindow()
        if (toolbox && !toolbox.isDestroyed()) {
          toolbox.show()
          toolbox.focus()
        }
      }
    }

    this.lastCapture = {
      capturedAt: Date.now(),
      width: size.width,
      height: size.height,
      action: 'copy',
      previewDataUrl: dataUrl
    }
    this.emitState()
    return this.getState()
  }

  async completeSave(dataUrl: string): Promise<{ saved: boolean; filePath?: string }> {
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
      throw new Error('截图数据无效')
    }
    const image = nativeImage.createFromDataURL(dataUrl)
    const size = image.getSize()
    if (!size.width || !size.height) {
      throw new Error('无法解析截图图像')
    }

    const session = this.session
    this.session = null
    if (session) {
      this.destroySessionWindows(session)
    }

    const defaultName = `LocalForge_${formatTimestampForFileName(Date.now())}.png`
    const defaultPath = join(app.getPath('pictures'), defaultName)
    const parentWindow = this.hooks.getToolboxWindow()
    const dialogOptions: Electron.SaveDialogOptions = {
      title: '保存截图',
      defaultPath,
      filters: [{ name: 'PNG 图片', extensions: ['png'] }]
    }
    const result =
      parentWindow && !parentWindow.isDestroyed() && parentWindow.isVisible()
        ? await dialog.showSaveDialog(parentWindow, dialogOptions)
        : await dialog.showSaveDialog(dialogOptions)

    if (session?.restoreToolboxOnFinish && parentWindow && !parentWindow.isDestroyed()) {
      parentWindow.show()
      parentWindow.focus()
    }

    if (result.canceled || !result.filePath) {
      this.emitState()
      return { saved: false }
    }

    await writeFile(result.filePath, image.toPNG())
    clipboard.writeImage(image)

    this.lastCapture = {
      capturedAt: Date.now(),
      width: size.width,
      height: size.height,
      action: 'save',
      filePath: result.filePath,
      previewDataUrl: dataUrl
    }
    this.emitState()
    return { saved: true, filePath: result.filePath }
  }

  copyLastCapture(): void {
    if (!this.lastCapture) throw new Error('暂无最近截图')
    const image = nativeImage.createFromDataURL(this.lastCapture.previewDataUrl)
    if (image.isEmpty()) throw new Error('截图数据已失效')
    clipboard.writeImage(image)
  }

  async saveLastCapture(): Promise<{ saved: boolean; filePath?: string }> {
    if (!this.lastCapture) throw new Error('暂无最近截图')
    return this.completeSave(this.lastCapture.previewDataUrl)
  }

  private applyShortcutRegistration(): void {
    if (this.registeredShortcut) {
      try {
        globalShortcut.unregister(this.registeredShortcut)
      } catch {
        // 忽略注销异常
      }
      this.registeredShortcut = null
    }
    this.shortcutError = null

    if (!this.settings.enabled) return

    const accelerator = this.settings.shortcut
    try {
      const ok = globalShortcut.register(accelerator, () => {
        void this.startCapture({ fromToolbox: false })
      })
      if (ok) {
        this.registeredShortcut = accelerator
      } else {
        this.shortcutError = `快捷键 ${accelerator} 注册失败，可能已被其他程序占用，请在下方更换快捷键。`
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.shortcutError = `快捷键 ${accelerator} 无效或注册失败：${message}`
    }
  }

  private createOverlayWindow(display: Electron.Display): BrowserWindow {
    const { x, y, width, height } = display.bounds
    const overlay = new BrowserWindow({
      x,
      y,
      width,
      height,
      show: false,
      frame: false,
      transparent: false,
      backgroundColor: '#000000',
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      enableLargerThanScreen: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      hasShadow: false,
      webPreferences: {
        preload: join(__dirname, '../preload/index.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false
      }
    })
    overlay.setBounds(display.bounds)
    overlay.setAlwaysOnTop(true, 'screen-saver')
    overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })

    const query = { surface: 'screenshot-overlay', displayId: String(display.id) }
    if (process.env.ELECTRON_RENDERER_URL) {
      void overlay.loadURL(`${process.env.ELECTRON_RENDERER_URL}?${new URLSearchParams(query).toString()}`)
    } else {
      void overlay.loadFile(join(__dirname, '../renderer/index.html'), { query })
    }
    return overlay
  }

  private destroySessionWindows(session: ActiveCaptureSession): void {
    for (const win of session.overlayWindows.values()) {
      if (!win.isDestroyed()) {
        win.destroy()
      }
    }
    session.overlayWindows.clear()
    session.displayPayloads.clear()
  }

  private emitState(): void {
    this.hooks.onStateChange(this.getState())
  }
}
