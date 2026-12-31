export interface ScreenshotSettings {
  enabled: boolean
  shortcut: string
  hideToolboxOnCapture: boolean
}

export interface ScreenshotDisplayBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface ScreenshotDisplayPayload {
  displayId: string
  bounds: ScreenshotDisplayBounds
  scaleFactor: number
  imageWidth: number
  imageHeight: number
  dataUrl: string
}

export interface ScreenshotLastCapture {
  capturedAt: number
  width: number
  height: number
  action: 'copy' | 'save'
  filePath?: string
  previewDataUrl: string
}

export interface ScreenshotState {
  settings: ScreenshotSettings
  registeredShortcut: string | null
  shortcutError: string | null
  isCapturing: boolean
  lastCapture: ScreenshotLastCapture | null
}

export const DEFAULT_SCREENSHOT_SETTINGS: ScreenshotSettings = {
  enabled: true,
  shortcut: 'F1',
  hideToolboxOnCapture: true
}

const VALID_ACCELERATOR_PATTERN = /^[A-Za-z0-9+]+$/

export function normalizeShortcut(input: unknown): string {
  if (typeof input !== 'string') return DEFAULT_SCREENSHOT_SETTINGS.shortcut
  const trimmed = input.trim().replace(/\s+/g, '')
  if (!trimmed || trimmed.length > 64 || !VALID_ACCELERATOR_PATTERN.test(trimmed)) {
    return DEFAULT_SCREENSHOT_SETTINGS.shortcut
  }
  return trimmed
}

export function sanitizeScreenshotSettings(input?: Partial<ScreenshotSettings> | null): ScreenshotSettings {
  return {
    enabled: typeof input?.enabled === 'boolean' ? input.enabled : DEFAULT_SCREENSHOT_SETTINGS.enabled,
    shortcut:
      typeof input?.shortcut === 'string' && input.shortcut.trim()
        ? normalizeShortcut(input.shortcut)
        : DEFAULT_SCREENSHOT_SETTINGS.shortcut,
    hideToolboxOnCapture:
      typeof input?.hideToolboxOnCapture === 'boolean'
        ? input.hideToolboxOnCapture
        : DEFAULT_SCREENSHOT_SETTINGS.hideToolboxOnCapture
  }
}
