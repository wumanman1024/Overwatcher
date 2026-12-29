import { app } from 'electron'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  createEmptyStandStats,
  DEFAULT_STAND_REMINDER_SETTINGS,
  getLocalDateString,
  sanitizeStandReminderSettings,
  type StandReminderSettings,
  type StandReminderStats
} from '@localforge/shared/system-timers'

export interface PersistedSystemTimersData {
  standSettings: StandReminderSettings
  standStats: StandReminderStats
}

function storePath(): string {
  return join(app.getPath('userData'), 'system-timers.json')
}

export function loadSystemTimersData(): PersistedSystemTimersData {
  const today = getLocalDateString()
  const fallback: PersistedSystemTimersData = {
    standSettings: { ...DEFAULT_STAND_REMINDER_SETTINGS },
    standStats: createEmptyStandStats()
  }
  try {
    const raw = readFileSync(storePath(), 'utf-8')
    const parsed = JSON.parse(raw) as Partial<PersistedSystemTimersData>
    const standSettings = sanitizeStandReminderSettings(parsed.standSettings)
    const rawStats = parsed.standStats
    const standStats: StandReminderStats =
      rawStats && typeof rawStats === 'object' && rawStats.date === today
        ? {
            date: today,
            completedCount: Math.max(0, Math.floor(Number(rawStats.completedCount) || 0)),
            totalRestMinutes: Math.max(0, Math.floor(Number(rawStats.totalRestMinutes) || 0)),
            lastStandAt: typeof rawStats.lastStandAt === 'number' && Number.isFinite(rawStats.lastStandAt) ? rawStats.lastStandAt : null
          }
        : createEmptyStandStats()
    return { standSettings, standStats }
  } catch {
    return fallback
  }
}

export function saveSystemTimersData(data: PersistedSystemTimersData): void {
  const filePath = storePath()
  mkdirSync(dirname(filePath), { recursive: true })
  writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8')
}
