export type ShutdownAction = 'shutdown' | 'restart' | 'sleep'

export type ShutdownScheduleMode = 'countdown' | 'clock'

export interface ShutdownTimerState {
  active: boolean
  action: ShutdownAction
  mode: ShutdownScheduleMode
  force: boolean
  durationSec: number
  remainingSec: number
  targetAt: number | null
  warned60s: boolean
  lastError?: string
}

export interface StartShutdownTimerInput {
  action: ShutdownAction
  mode: ShutdownScheduleMode
  /** 倒计时总秒数（mode === 'countdown' 时使用，或由前端换算后传入） */
  durationSec?: number
  /** 指定时刻 HH:mm（mode === 'clock' 时使用） */
  targetTime?: string
  /** 是否强制关闭未响应应用（Windows 对应 /f） */
  force?: boolean
}

export type StandReminderPhase = 'idle' | 'working' | 'paused' | 'reminding' | 'resting' | 'quiet'

export interface StandReminderSettings {
  /** 久坐提醒间隔（分钟） */
  intervalMinutes: number
  /** 建议站立休息时长（分钟） */
  restMinutes: number
  /** 提醒文案 */
  message: string
  /** 启动应用时自动开始 */
  autoStart: boolean
  /** 锁屏/空闲时自动暂停 */
  pauseOnIdle: boolean
  /** 判定为空闲的阈值（分钟） */
  idleThresholdMinutes: number
  /** 是否开启免打扰时段 */
  quietHoursEnabled: boolean
  /** 免打扰开始时刻 HH:mm */
  quietStart: string
  /** 免打扰结束时刻 HH:mm */
  quietEnd: string
}

export interface StandReminderStats {
  /** YYYY-MM-DD 本地日期 */
  date: string
  /** 今日完成站立次数 */
  completedCount: number
  /** 今日累计站立分钟数 */
  totalRestMinutes: number
  /** 最近一次完成站立的时间戳 */
  lastStandAt: number | null
}

export interface StandReminderState {
  enabled: boolean
  phase: StandReminderPhase
  /** 当前阶段剩余秒数（working/resting/snoozed 有效） */
  remainingSec: number
  /** 当前阶段总秒数 */
  totalSec: number
  /** 当前状态说明（例如“免打扰时段中”“系统空闲已暂停”） */
  statusHint?: string
  /** 本次提醒是否处于延后倒计时 */
  snoozed: boolean
  settings: StandReminderSettings
  stats: StandReminderStats
}

export interface SystemTimersState {
  shutdown: ShutdownTimerState
  stand: StandReminderState
}

export type SystemTimerToolName = 'shutdown-timer' | 'stand-reminder'

export const DEFAULT_STAND_REMINDER_SETTINGS: StandReminderSettings = {
  intervalMinutes: 45,
  restMinutes: 5,
  message: '已经久坐一段时间啦，起身活动 5 分钟、喝口水并远眺放松一下眼睛吧！',
  autoStart: false,
  pauseOnIdle: true,
  idleThresholdMinutes: 5,
  quietHoursEnabled: false,
  quietStart: '12:00',
  quietEnd: '13:30'
}

export const SHUTDOWN_ACTION_LABELS: Record<ShutdownAction, string> = {
  shutdown: '关机',
  restart: '重启',
  sleep: '睡眠'
}

export function getLocalDateString(now: Date = new Date()): string {
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function createEmptyStandStats(now: Date = new Date()): StandReminderStats {
  return {
    date: getLocalDateString(now),
    completedCount: 0,
    totalRestMinutes: 0,
    lastStandAt: null
  }
}

export function parseClockMinutes(clock: string): number | null {
  const match = clock.trim().match(/^(\d{1,2}):(\d{2})$/)
  if (!match) return null
  const hours = Number(match[1])
  const minutes = Number(match[2])
  if (!Number.isInteger(hours) || !Number.isInteger(minutes) || hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
    return null
  }
  return hours * 60 + minutes
}

export function normalizeClockString(clock: unknown, fallback: string): string {
  if (typeof clock !== 'string') return fallback
  const minutes = parseClockMinutes(clock)
  if (minutes === null) return fallback
  const h = String(Math.floor(minutes / 60)).padStart(2, '0')
  const m = String(minutes % 60).padStart(2, '0')
  return `${h}:${m}`
}

export function sanitizeStandReminderSettings(raw?: Partial<StandReminderSettings> | null): StandReminderSettings {
  const src = raw ?? {}
  const clampInt = (value: unknown, min: number, max: number, fallback: number): number => {
    const num = Number(value)
    if (!Number.isFinite(num)) return fallback
    return Math.min(max, Math.max(min, Math.round(num)))
  }
  const message =
    typeof src.message === 'string' && src.message.trim()
      ? src.message.trim().slice(0, 200)
      : DEFAULT_STAND_REMINDER_SETTINGS.message

  return {
    intervalMinutes: clampInt(src.intervalMinutes, 1, 240, DEFAULT_STAND_REMINDER_SETTINGS.intervalMinutes),
    restMinutes: clampInt(src.restMinutes, 1, 30, DEFAULT_STAND_REMINDER_SETTINGS.restMinutes),
    message,
    autoStart: Boolean(src.autoStart),
    pauseOnIdle: src.pauseOnIdle === undefined ? DEFAULT_STAND_REMINDER_SETTINGS.pauseOnIdle : Boolean(src.pauseOnIdle),
    idleThresholdMinutes: clampInt(src.idleThresholdMinutes, 1, 30, DEFAULT_STAND_REMINDER_SETTINGS.idleThresholdMinutes),
    quietHoursEnabled: Boolean(src.quietHoursEnabled),
    quietStart: normalizeClockString(src.quietStart, DEFAULT_STAND_REMINDER_SETTINGS.quietStart),
    quietEnd: normalizeClockString(src.quietEnd, DEFAULT_STAND_REMINDER_SETTINGS.quietEnd)
  }
}

/**
 * 判断指定时间是否落在免打扰时段内（支持跨午夜，如 22:00 - 09:00）。
 */
export function isInQuietHours(settings: StandReminderSettings, now: Date = new Date()): boolean {
  if (!settings.quietHoursEnabled) return false
  const start = parseClockMinutes(settings.quietStart)
  const end = parseClockMinutes(settings.quietEnd)
  if (start === null || end === null || start === end) return false
  const current = now.getHours() * 60 + now.getMinutes()
  if (start < end) {
    return current >= start && current < end
  }
  return current >= start || current < end
}

/**
 * 根据 HH:mm 计算下一次到达该时刻的目标时间戳（毫秒）和剩余秒数。
 */
export function computeNextClockTarget(targetTime: string, nowMs: number = Date.now()): { targetAt: number; durationSec: number; isTomorrow: boolean } {
  const minutes = parseClockMinutes(targetTime)
  if (minutes === null) {
    throw new Error('请输入有效的时间格式（如 23:30）')
  }
  const now = new Date(nowMs)
  const target = new Date(nowMs)
  target.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0)
  let isTomorrow = false
  if (target.getTime() <= now.getTime()) {
    target.setDate(target.getDate() + 1)
    isTomorrow = true
  }
  const durationSec = Math.max(1, Math.ceil((target.getTime() - nowMs) / 1000))
  return { targetAt: target.getTime(), durationSec, isTomorrow }
}

export function formatCountdown(totalSec: number): string {
  const safe = Math.max(0, Math.floor(totalSec))
  const hours = Math.floor(safe / 3600)
  const minutes = Math.floor((safe % 3600) / 60)
  const seconds = safe % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return hours > 0 ? `${pad(hours)}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`
}
