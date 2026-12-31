import { app } from 'electron'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  DEFAULT_SCREENSHOT_SETTINGS,
  sanitizeScreenshotSettings,
  type ScreenshotSettings
} from '@localforge/shared/screenshot'

function storePath(): string {
  return join(app.getPath('userData'), 'screenshot-settings.json')
}

export function loadScreenshotSettings(): ScreenshotSettings {
  try {
    const raw = readFileSync(storePath(), 'utf-8')
    const parsed = JSON.parse(raw) as Partial<ScreenshotSettings>
    return sanitizeScreenshotSettings(parsed)
  } catch {
    return { ...DEFAULT_SCREENSHOT_SETTINGS }
  }
}

export function saveScreenshotSettings(settings: ScreenshotSettings): void {
  const filePath = storePath()
  mkdirSync(dirname(filePath), { recursive: true })
  writeFileSync(filePath, JSON.stringify(settings, null, 2), 'utf-8')
}
