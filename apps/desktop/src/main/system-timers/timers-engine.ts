import { Notification, powerMonitor } from 'electron'
import { spawn } from 'node:child_process'
import {
  computeNextClockTarget,
  createEmptyStandStats,
  getLocalDateString,
  isInQuietHours,
  sanitizeStandReminderSettings,
  SHUTDOWN_ACTION_LABELS,
  type ShutdownAction,
  type ShutdownTimerState,
  type StandReminderPhase,
  type StandReminderSettings,
  type StandReminderState,
  type StandReminderStats,
  type StartShutdownTimerInput,
  type SystemTimersState,
  type SystemTimerToolName
} from '@localforge/shared/system-timers'
import { loadSystemTimersData, saveSystemTimersData } from './timers-store'

export interface SystemTimersHooks {
  onStateChange: (state: SystemTimersState) => void
  onTraySummaryChange: () => void
  onNotificationClick: (tool: SystemTimerToolName) => void
  getNotificationIcon?: () => string | undefined
}

const MAX_SHUTDOWN_SEC = 24 * 60 * 60

function executePowerCommand(action: ShutdownAction, force: boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    let command: string
    let args: string[]

    if (process.platform === 'win32') {
      if (action === 'shutdown') {
        command = 'shutdown.exe'
        args = force ? ['/s', '/f', '/t', '0'] : ['/s', '/t', '0']
      } else if (action === 'restart') {
        command = 'shutdown.exe'
        args = force ? ['/r', '/f', '/t', '0'] : ['/r', '/t', '0']
      } else {
        command = 'powershell.exe'
        args = [
          '-NoProfile',
          '-NonInteractive',
          '-WindowStyle',
          'Hidden',
          '-Command',
          "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false)"
        ]
      }
    } else if (process.platform === 'darwin') {
      command = 'osascript'
      const script =
        action === 'shutdown'
          ? 'tell app "System Events" to shut down'
          : action === 'restart'
            ? 'tell app "System Events" to restart'
            : 'tell app "System Events" to sleep'
      args = ['-e', script]
    } else {
      command = 'systemctl'
      args = [action === 'shutdown' ? 'poweroff' : action === 'restart' ? 'reboot' : 'suspend']
    }

    const child = spawn(command, args, { windowsHide: true, detached: false })
    let stderr = ''
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    child.once('error', (error) => reject(error))
    child.once('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(stderr.trim() || `系统电源命令退出异常（代码 ${code ?? '未知'}）`))
    })
  })
}

export class SystemTimersEngine {
  private hooks: SystemTimersHooks
  private tickTimer: NodeJS.Timeout | null = null
  private lastTraySignature = ''

  // 倒计时关机状态
  private shutdown: ShutdownTimerState = {
    active: false,
    action: 'shutdown',
    mode: 'countdown',
    force: false,
    durationSec: 30 * 60,
    remainingSec: 0,
    targetAt: null,
    warned60s: false
  }
  private executingPowerAction = false

  // 站立提醒状态
  private standSettings: StandReminderSettings
  private standStats: StandReminderStats
  private standEnabled = false
  private standPhase: StandReminderPhase = 'idle'
  private standRemainingSec = 0
  private standTotalSec = 0
  private standStatusHint: string | undefined
  private standSnoozed = false
  private autoPausedByIdle = false
  private screenLocked = false

  private readonly handleLockOrSuspend = (): void => {
    this.screenLocked = true
    if (this.standEnabled && this.standSettings.pauseOnIdle && this.standPhase === 'working') {
      this.standPhase = 'paused'
      this.autoPausedByIdle = true
      this.standStatusHint = '系统锁屏或休眠，已自动暂停计时'
      this.emitState()
    }
  }

  private readonly handleUnlockOrResume = (): void => {
    this.screenLocked = false
    if (this.standEnabled && this.autoPausedByIdle && this.standPhase === 'paused') {
      this.autoPausedByIdle = false
      this.beginWorkCycle(false, '已从锁屏/休眠恢复，重新开始本轮计时')
      this.emitState()
    }
  }

  constructor(hooks: SystemTimersHooks) {
    this.hooks = hooks
    const persisted = loadSystemTimersData()
    this.standSettings = persisted.standSettings
    this.standStats = persisted.standStats

    powerMonitor.on('lock-screen', this.handleLockOrSuspend)
    powerMonitor.on('suspend', this.handleLockOrSuspend)
    powerMonitor.on('unlock-screen', this.handleUnlockOrResume)
    powerMonitor.on('resume', this.handleUnlockOrResume)

    if (this.standSettings.autoStart) {
      this.standEnabled = true
      if (isInQuietHours(this.standSettings)) {
        this.standPhase = 'quiet'
        this.standTotalSec = this.standSettings.intervalMinutes * 60
        this.standRemainingSec = this.standTotalSec
        this.standStatusHint = '当前处于免打扰时段，将在时段结束后自动开始'
      } else {
        this.beginWorkCycle(false)
      }
      this.ensureTicker()
    }
  }

  getState(): SystemTimersState {
    this.rolloverStatsIfNeeded()
    const stand: StandReminderState = {
      enabled: this.standEnabled,
      phase: this.standPhase,
      remainingSec: this.standRemainingSec,
      totalSec: this.standTotalSec,
      statusHint: this.standStatusHint,
      snoozed: this.standSnoozed,
      settings: { ...this.standSettings },
      stats: { ...this.standStats }
    }
    return {
      shutdown: { ...this.shutdown },
      stand
    }
  }

  getTraySummary(): { shutdownLabel?: string; standLabel?: string } {
    let shutdownLabel: string | undefined
    if (this.shutdown.active) {
      const actionLabel = SHUTDOWN_ACTION_LABELS[this.shutdown.action]
      const mins = Math.ceil(this.shutdown.remainingSec / 60)
      shutdownLabel =
        this.shutdown.remainingSec <= 60
          ? `定时${actionLabel}：剩余不足 1 分钟`
          : `定时${actionLabel}：剩余约 ${mins} 分钟`
    }

    let standLabel: string | undefined
    if (this.standEnabled) {
      if (this.standPhase === 'reminding') {
        standLabel = '站立提醒：该起身活动啦'
      } else if (this.standPhase === 'resting') {
        const mins = Math.max(1, Math.ceil(this.standRemainingSec / 60))
        standLabel = `站立休息中：剩余约 ${mins} 分钟`
      } else if (this.standPhase === 'quiet') {
        standLabel = '站立提醒：免打扰时段'
      } else if (this.standPhase === 'paused') {
        standLabel = '站立提醒：已暂停'
      } else {
        const mins = Math.max(1, Math.ceil(this.standRemainingSec / 60))
        standLabel = `站立提醒：${mins} 分钟后提醒`
      }
    }
    return { shutdownLabel, standLabel }
  }

  // ===================== 倒计时关机 =====================

  startShutdown(input: StartShutdownTimerInput): SystemTimersState {
    const action: ShutdownAction =
      input.action === 'restart' || input.action === 'sleep' ? input.action : 'shutdown'
    const mode = input.mode === 'clock' ? 'clock' : 'countdown'
    const force = Boolean(input.force)

    let durationSec: number
    let targetAt: number

    if (mode === 'clock') {
      if (typeof input.targetTime !== 'string' || !input.targetTime.trim()) {
        throw new Error('请选择有效的目标时间')
      }
      const computed = computeNextClockTarget(input.targetTime)
      durationSec = computed.durationSec
      targetAt = computed.targetAt
    } else {
      const rawSec = Math.floor(Number(input.durationSec))
      if (!Number.isFinite(rawSec) || rawSec < 10) {
        throw new Error('倒计时时间不能少于 10 秒')
      }
      if (rawSec > MAX_SHUTDOWN_SEC) {
        throw new Error('倒计时最长支持 24 小时')
      }
      durationSec = rawSec
      targetAt = Date.now() + durationSec * 1000
    }

    this.shutdown = {
      active: true,
      action,
      mode,
      force,
      durationSec,
      remainingSec: durationSec,
      targetAt,
      warned60s: durationSec <= 60,
      lastError: undefined
    }
    this.ensureTicker()
    this.emitState()
    return this.getState()
  }

  extendShutdown(extraMinutes: number): SystemTimersState {
    if (!this.shutdown.active || !this.shutdown.targetAt) {
      throw new Error('当前没有运行中的关机倒计时')
    }
    const mins = Math.floor(Number(extraMinutes))
    if (!Number.isFinite(mins) || mins < 1 || mins > 240) {
      throw new Error('延后时长需在 1 到 240 分钟之间')
    }
    const extraSec = mins * 60
    const nextTargetAt = this.shutdown.targetAt + extraSec * 1000
    const nextRemainingSec = Math.min(MAX_SHUTDOWN_SEC, Math.max(1, Math.ceil((nextTargetAt - Date.now()) / 1000)))
    this.shutdown = {
      ...this.shutdown,
      targetAt: Date.now() + nextRemainingSec * 1000,
      durationSec: Math.max(this.shutdown.durationSec, nextRemainingSec),
      remainingSec: nextRemainingSec,
      warned60s: nextRemainingSec <= 60
    }
    this.emitState()
    return this.getState()
  }

  cancelShutdown(): SystemTimersState {
    this.shutdown = {
      ...this.shutdown,
      active: false,
      remainingSec: 0,
      targetAt: null,
      warned60s: false,
      lastError: undefined
    }
    this.maybeStopTicker()
    this.emitState()
    return this.getState()
  }

  // ===================== 站立提醒 =====================

  updateStandSettings(patch: Partial<StandReminderSettings>): SystemTimersState {
    const prevInterval = this.standSettings.intervalMinutes
    const prevRest = this.standSettings.restMinutes
    this.standSettings = sanitizeStandReminderSettings({ ...this.standSettings, ...patch })

    if (this.standEnabled) {
      if (this.standPhase === 'working' && !this.standSnoozed && this.standSettings.intervalMinutes !== prevInterval) {
        const nextTotal = this.standSettings.intervalMinutes * 60
        this.standTotalSec = nextTotal
        this.standRemainingSec = Math.min(this.standRemainingSec, nextTotal)
      } else if (this.standPhase === 'resting' && this.standSettings.restMinutes !== prevRest) {
        const nextTotal = this.standSettings.restMinutes * 60
        this.standTotalSec = nextTotal
        this.standRemainingSec = Math.min(this.standRemainingSec, nextTotal)
      }
    }

    this.persist()
    this.emitState()
    return this.getState()
  }

  startStandReminder(): SystemTimersState {
    this.standEnabled = true
    this.autoPausedByIdle = false
    if (isInQuietHours(this.standSettings)) {
      this.standPhase = 'quiet'
      this.standTotalSec = this.standSettings.intervalMinutes * 60
      this.standRemainingSec = this.standTotalSec
      this.standSnoozed = false
      this.standStatusHint = '当前处于免打扰时段，将在时段结束后自动开始'
    } else {
      this.beginWorkCycle(false)
    }
    this.ensureTicker()
    this.emitState()
    return this.getState()
  }

  stopStandReminder(): SystemTimersState {
    this.standEnabled = false
    this.standPhase = 'idle'
    this.standRemainingSec = 0
    this.standTotalSec = 0
    this.standSnoozed = false
    this.autoPausedByIdle = false
    this.standStatusHint = undefined
    this.maybeStopTicker()
    this.emitState()
    return this.getState()
  }

  pauseStandReminder(): SystemTimersState {
    if (!this.standEnabled) return this.getState()
    if (this.standPhase === 'working' || this.standPhase === 'resting') {
      this.standPhase = 'paused'
      this.autoPausedByIdle = false
      this.standStatusHint = '已手动暂停计时'
      this.emitState()
    }
    return this.getState()
  }

  resumeStandReminder(): SystemTimersState {
    if (!this.standEnabled) return this.startStandReminder()
    if (this.standPhase === 'paused') {
      this.autoPausedByIdle = false
      this.standStatusHint = undefined
      this.standPhase = 'working'
      if (this.standRemainingSec <= 0) {
        this.beginWorkCycle(false)
      }
      this.ensureTicker()
      this.emitState()
    }
    return this.getState()
  }

  beginStandRest(): SystemTimersState {
    if (!this.standEnabled) {
      this.standEnabled = true
    }
    this.autoPausedByIdle = false
    this.standSnoozed = false
    this.standPhase = 'resting'
    this.standTotalSec = this.standSettings.restMinutes * 60
    this.standRemainingSec = this.standTotalSec
    this.standStatusHint = '正在站立休息，活动一下肩颈与双腿吧'
    this.ensureTicker()
    this.emitState()
    return this.getState()
  }

  completeStandNow(): SystemTimersState {
    this.recordStandCompletion(this.standSettings.restMinutes)
    if (this.standEnabled) {
      this.beginWorkCycle(false, '已记录本次站立，开始新一轮久坐计时')
      this.ensureTicker()
    } else {
      this.standPhase = 'idle'
      this.standRemainingSec = 0
      this.standTotalSec = 0
      this.standStatusHint = undefined
    }
    this.persist()
    this.emitState()
    return this.getState()
  }

  snoozeStandReminder(minutes: number): SystemTimersState {
    const mins = Math.min(60, Math.max(1, Math.round(Number(minutes) || 5)))
    this.standEnabled = true
    this.autoPausedByIdle = false
    this.standPhase = 'working'
    this.standSnoozed = true
    this.standTotalSec = mins * 60
    this.standRemainingSec = this.standTotalSec
    this.standStatusHint = `已延后 ${mins} 分钟再次提醒`
    this.ensureTicker()
    this.emitState()
    return this.getState()
  }

  sendTestStandNotification(): void {
    this.sendNotification(
      '站立提醒（测试通知）',
      this.standSettings.message,
      'stand-reminder'
    )
  }

  dispose(): void {
    if (this.tickTimer) {
      clearInterval(this.tickTimer)
      this.tickTimer = null
    }
    powerMonitor.removeListener('lock-screen', this.handleLockOrSuspend)
    powerMonitor.removeListener('suspend', this.handleLockOrSuspend)
    powerMonitor.removeListener('unlock-screen', this.handleUnlockOrResume)
    powerMonitor.removeListener('resume', this.handleUnlockOrResume)
  }

  // ===================== 内部调度 =====================

  private beginWorkCycle(snoozed: boolean, hint?: string): void {
    this.standPhase = 'working'
    this.standSnoozed = snoozed
    this.standTotalSec = this.standSettings.intervalMinutes * 60
    this.standRemainingSec = this.standTotalSec
    this.standStatusHint = hint
  }

  private recordStandCompletion(minutes: number): void {
    this.rolloverStatsIfNeeded()
    this.standStats = {
      date: this.standStats.date,
      completedCount: this.standStats.completedCount + 1,
      totalRestMinutes: this.standStats.totalRestMinutes + Math.max(1, Math.round(minutes)),
      lastStandAt: Date.now()
    }
  }

  private rolloverStatsIfNeeded(): void {
    const today = getLocalDateString()
    if (this.standStats.date !== today) {
      this.standStats = createEmptyStandStats()
      this.persist()
    }
  }

  private ensureTicker(): void {
    if (this.tickTimer) return
    this.tickTimer = setInterval(() => {
      this.tick()
    }, 1000)
  }

  private maybeStopTicker(): void {
    if (!this.shutdown.active && !this.standEnabled && this.tickTimer) {
      clearInterval(this.tickTimer)
      this.tickTimer = null
    }
  }

  private tick(): void {
    let changed = false

    // 1. 处理倒计时关机
    if (this.shutdown.active && this.shutdown.targetAt) {
      const remaining = Math.max(0, Math.ceil((this.shutdown.targetAt - Date.now()) / 1000))
      if (remaining !== this.shutdown.remainingSec) {
        this.shutdown.remainingSec = remaining
        changed = true
      }
      if (!this.shutdown.warned60s && remaining > 0 && remaining <= 60) {
        this.shutdown.warned60s = true
        const actionLabel = SHUTDOWN_ACTION_LABELS[this.shutdown.action]
        this.sendNotification(
          `即将执行定时${actionLabel}`,
          `电脑将在 ${remaining} 秒后${actionLabel}，请及时保存文件。点击此通知可打开窗口取消或延后。`,
          'shutdown-timer'
        )
        changed = true
      }
      if (remaining <= 0 && !this.executingPowerAction) {
        this.executingPowerAction = true
        const { action, force } = this.shutdown
        this.shutdown = {
          ...this.shutdown,
          active: false,
          remainingSec: 0,
          targetAt: null,
          warned60s: false
        }
        changed = true
        void executePowerCommand(action, force)
          .catch((error) => {
            this.shutdown.lastError = error instanceof Error ? error.message : String(error)
            this.sendNotification(
              `定时${SHUTDOWN_ACTION_LABELS[action]}执行失败`,
              this.shutdown.lastError,
              'shutdown-timer'
            )
            this.emitState()
          })
          .finally(() => {
            this.executingPowerAction = false
            this.maybeStopTicker()
          })
      }
    }

    // 2. 处理站立提醒
    if (this.standEnabled) {
      this.rolloverStatsIfNeeded()
      const quietNow = isInQuietHours(this.standSettings)

      if (quietNow) {
        if (this.standPhase !== 'quiet') {
          this.standPhase = 'quiet'
          this.standStatusHint = `免打扰时段（${this.standSettings.quietStart} - ${this.standSettings.quietEnd}）内已暂停`
          changed = true
        }
      } else if (this.standPhase === 'quiet') {
        this.beginWorkCycle(false, '免打扰时段已结束，自动恢复久坐计时')
        changed = true
      } else if (this.standSettings.pauseOnIdle && !this.screenLocked) {
        const idleSec = powerMonitor.getSystemIdleTime()
        const thresholdSec = this.standSettings.idleThresholdMinutes * 60
        if (this.standPhase === 'working' && idleSec >= thresholdSec) {
          this.standPhase = 'paused'
          this.autoPausedByIdle = true
          this.standStatusHint = `检测到连续 ${this.standSettings.idleThresholdMinutes} 分钟无操作，已自动暂停`
          changed = true
        } else if (this.standPhase === 'paused' && this.autoPausedByIdle && idleSec < 10) {
          this.autoPausedByIdle = false
          this.beginWorkCycle(false, '检测到回到电脑前，已重新开始本轮计时')
          changed = true
        }
      }

      if (this.standPhase === 'working') {
        this.standRemainingSec = Math.max(0, this.standRemainingSec - 1)
        changed = true
        if (this.standRemainingSec <= 0) {
          this.standPhase = 'reminding'
          this.standSnoozed = false
          this.standStatusHint = '久坐时间到，请起身活动一下吧'
          this.sendNotification('站立提醒 · 该起身活动啦', this.standSettings.message, 'stand-reminder')
        }
      } else if (this.standPhase === 'resting') {
        this.standRemainingSec = Math.max(0, this.standRemainingSec - 1)
        changed = true
        if (this.standRemainingSec <= 0) {
          this.recordStandCompletion(this.standSettings.restMinutes)
          this.persist()
          this.beginWorkCycle(false, '站立休息完成，已开始新一轮久坐计时')
          this.sendNotification(
            '站立休息完成',
            `本次已活动 ${this.standSettings.restMinutes} 分钟，今日累计完成 ${this.standStats.completedCount} 次站立。`,
            'stand-reminder'
          )
        }
      }
    }

    if (changed) {
      this.emitState()
    }
    this.maybeStopTicker()
  }

  private sendNotification(title: string, body: string, targetTool: SystemTimerToolName): void {
    try {
      if (!Notification.isSupported()) return
      const icon = this.hooks.getNotificationIcon?.()
      const notification = new Notification({
        title,
        body,
        ...(icon ? { icon } : {})
      })
      notification.on('click', () => {
        this.hooks.onNotificationClick(targetTool)
      })
      notification.show()
    } catch {
      // 忽略通知异常，避免中断计时主流程
    }
  }

  private persist(): void {
    try {
      saveSystemTimersData({
        standSettings: this.standSettings,
        standStats: this.standStats
      })
    } catch {
      // 忽略落盘失败
    }
  }

  private emitState(): void {
    this.hooks.onStateChange(this.getState())
    const summary = this.getTraySummary()
    const signature = `${summary.shutdownLabel ?? ''}|${summary.standLabel ?? ''}`
    if (signature !== this.lastTraySignature) {
      this.lastTraySignature = signature
      this.hooks.onTraySummaryChange()
    }
  }
}
