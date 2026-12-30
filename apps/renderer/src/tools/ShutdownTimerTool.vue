<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import {
  computeNextClockTarget,
  formatCountdown,
  SHUTDOWN_ACTION_LABELS,
  type ShutdownAction,
  type ShutdownScheduleMode,
  type ShutdownTimerState
} from '@localforge/shared/system-timers'
import ToolboxPage from '../ToolboxPage.vue'
import { confirmAction } from '../confirm-dialog'

const router = useRouter()
const backToPortal = () => router.push({ name: 'portal' })

const timerState = ref<ShutdownTimerState>({
  active: false,
  action: 'shutdown',
  mode: 'countdown',
  force: false,
  durationSec: 30 * 60,
  remainingSec: 0,
  targetAt: null,
  warned60s: false
})

const selectedAction = ref<ShutdownAction>('shutdown')
const scheduleMode = ref<ShutdownScheduleMode>('countdown')
const customHours = ref(0)
const customMinutes = ref(30)
const targetClock = ref('23:30')
const forceCloseApps = ref(false)
const busy = ref(false)
let unsubscribe: (() => void) | undefined

const presets = [
  { label: '15 分钟', minutes: 15 },
  { label: '30 分钟', minutes: 30 },
  { label: '45 分钟', minutes: 45 },
  { label: '1 小时', minutes: 60 },
  { label: '2 小时', minutes: 120 },
  { label: '3 小时', minutes: 180 }
]

const actionOptions: Array<{ value: ShutdownAction; label: string; desc: string }> = [
  { value: 'shutdown', label: '关机', desc: '安全关闭系统电源' },
  { value: 'restart', label: '重启', desc: '关闭并重新启动计算机' },
  { value: 'sleep', label: '睡眠', desc: '进入低功耗待机状态' }
]

const selectedCountdownSec = computed(() => {
  const h = Math.max(0, Math.min(24, Math.floor(Number(customHours.value) || 0)))
  const m = Math.max(0, Math.min(59, Math.floor(Number(customMinutes.value) || 0)))
  return h * 3600 + m * 60
})

const activeActionLabel = computed(() => SHUTDOWN_ACTION_LABELS[timerState.value.action])
const selectedActionLabel = computed(() => SHUTDOWN_ACTION_LABELS[selectedAction.value])

const progressPercent = computed(() => {
  if (!timerState.value.active || timerState.value.durationSec <= 0) return 0
  const elapsed = timerState.value.durationSec - timerState.value.remainingSec
  return Math.min(100, Math.max(0, Math.round((elapsed / timerState.value.durationSec) * 100)))
})

const isUrgent = computed(() => timerState.value.active && timerState.value.remainingSec <= 60)

const targetAtFormatted = computed(() => {
  if (!timerState.value.targetAt) return ''
  const date = new Date(timerState.value.targetAt)
  const now = new Date()
  const isSameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  const timeStr = date.toLocaleTimeString('zh-CN', { hour12: false })
  return isSameDay ? `今日 ${timeStr}` : `次日 ${timeStr}`
})

const clockPreviewText = computed(() => {
  try {
    const { durationSec, isTomorrow } = computeNextClockTarget(targetClock.value)
    const hours = Math.floor(durationSec / 3600)
    const minutes = Math.ceil((durationSec % 3600) / 60)
    const span = hours > 0 ? `${hours} 小时 ${minutes} 分钟` : `${minutes} 分钟`
    return `预计于${isTomorrow ? '次日' : '今日'} ${targetClock.value} 执行${selectedActionLabel.value}（约 ${span} 后）`
  } catch {
    return '请选择有效的目标时间'
  }
})

const applyPreset = (minutes: number) => {
  scheduleMode.value = 'countdown'
  customHours.value = Math.floor(minutes / 60)
  customMinutes.value = minutes % 60
}

const isPresetActive = (minutes: number) =>
  scheduleMode.value === 'countdown' && selectedCountdownSec.value === minutes * 60

const startTimer = async () => {
  if (!window.systemTimers) {
    ElMessage.error('定时服务未加载，请重启应用')
    return
  }
  if (scheduleMode.value === 'countdown' && selectedCountdownSec.value < 60) {
    ElMessage.warning('倒计时时长至少为 1 分钟')
    return
  }

  const summary =
    scheduleMode.value === 'clock'
      ? clockPreviewText.value
      : `将在 ${formatCountdown(selectedCountdownSec.value)} 后执行${selectedActionLabel.value}`
  const extraWarn =
    forceCloseApps.value && selectedAction.value !== 'sleep'
      ? '已勾选“强制关闭未响应程序”，未保存的数据可能会丢失。'
      : '执行前 60 秒将弹出桌面通知提醒，期间可随时取消或延后。'
  const ok = await confirmAction(`${summary}。${extraWarn}是否确认启动？`, `启动定时${selectedActionLabel.value}`)
  if (!ok) return

  busy.value = true
  try {
    const next = await window.systemTimers.startShutdown({
      action: selectedAction.value,
      mode: scheduleMode.value,
      durationSec: scheduleMode.value === 'countdown' ? selectedCountdownSec.value : undefined,
      targetTime: scheduleMode.value === 'clock' ? targetClock.value : undefined,
      force: selectedAction.value === 'sleep' ? false : forceCloseApps.value
    })
    timerState.value = next.shutdown
    ElMessage.success(`已启动定时${selectedActionLabel.value}`)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    busy.value = false
  }
}

const extendTimer = async (minutes: number) => {
  if (!window.systemTimers) return
  busy.value = true
  try {
    const next = await window.systemTimers.extendShutdown(minutes)
    timerState.value = next.shutdown
    ElMessage.success(`已延后 ${minutes} 分钟`)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    busy.value = false
  }
}

const cancelTimer = async () => {
  if (!window.systemTimers) return
  busy.value = true
  try {
    const next = await window.systemTimers.cancelShutdown()
    timerState.value = next.shutdown
    ElMessage.info(`已取消定时${activeActionLabel.value}`)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    busy.value = false
  }
}

onMounted(async () => {
  if (!window.systemTimers) return
  try {
    const state = await window.systemTimers.getState()
    timerState.value = state.shutdown
    selectedAction.value = state.shutdown.action
    forceCloseApps.value = state.shutdown.force
  } catch {
    // 忽略初始化失败
  }
  unsubscribe = window.systemTimers.subscribe((state) => {
    timerState.value = state.shutdown
  })
})

onUnmounted(() => {
  unsubscribe?.()
})
</script>

<template>
  <ToolboxPage>
    <header class="toolbox-heading">
      <div>
        <p>系统工具 / 电源计划</p>
        <h2>倒计时关机</h2>
        <span>设定倒计时或指定时刻自动关机、重启或睡眠，关闭窗口后仍由系统托盘后台可靠计时。</span>
      </div>
      <button class="back-button" type="button" @click="backToPortal">‹ 返回工具列表</button>
    </header>

    <section class="st-hero" :class="{ active: timerState.active, urgent: isUrgent }">
      <div class="st-hero-top">
        <span class="st-badge" :class="{ active: timerState.active, urgent: isUrgent }">
          {{ timerState.active ? (isUrgent ? `即将${activeActionLabel}` : `定时${activeActionLabel}运行中`) : '未设定计划' }}
        </span>
        <span v-if="timerState.active" class="st-target-time">预计执行：{{ targetAtFormatted }}</span>
      </div>

      <div class="st-clock-display">
        <strong>{{ timerState.active ? formatCountdown(timerState.remainingSec) : '--:--' }}</strong>
        <p v-if="timerState.active">
          倒计时结束后将自动执行「{{ activeActionLabel }}」{{ timerState.force && timerState.action !== 'sleep' ? '（强制关闭未响应程序）' : '' }}
        </p>
        <p v-else>在下方选择倒计时或目标时刻，启动后即可放心离开电脑。</p>
      </div>

      <div v-if="timerState.active" class="st-progress-track" aria-hidden="true">
        <div class="st-progress-fill" :style="{ width: `${progressPercent}%` }" />
      </div>

      <div v-if="timerState.active" class="st-hero-actions">
        <button type="button" :disabled="busy" @click="extendTimer(10)">延后 10 分钟</button>
        <button type="button" :disabled="busy" @click="extendTimer(30)">延后 30 分钟</button>
        <button class="danger" type="button" :disabled="busy" @click="cancelTimer">取消定时{{ activeActionLabel }}</button>
      </div>

      <p v-if="timerState.lastError" class="st-error">上次执行失败：{{ timerState.lastError }}</p>
    </section>

    <section class="st-card">
      <div class="st-section">
        <label class="st-label">电源动作</label>
        <div class="st-action-grid">
          <button
            v-for="item in actionOptions"
            :key="item.value"
            type="button"
            class="st-action-option"
            :class="{ selected: selectedAction === item.value }"
            @click="selectedAction = item.value"
          >
            <strong>{{ item.label }}</strong>
            <small>{{ item.desc }}</small>
          </button>
        </div>
      </div>

      <div class="st-section">
        <label class="st-label">定时方式</label>
        <div class="st-mode-tabs">
          <button type="button" :class="{ active: scheduleMode === 'countdown' }" @click="scheduleMode = 'countdown'">
            按倒计时
          </button>
          <button type="button" :class="{ active: scheduleMode === 'clock' }" @click="scheduleMode = 'clock'">
            按指定时刻
          </button>
        </div>

        <template v-if="scheduleMode === 'countdown'">
          <div class="st-presets">
            <button
              v-for="preset in presets"
              :key="preset.minutes"
              type="button"
              class="st-preset-btn"
              :class="{ active: isPresetActive(preset.minutes) }"
              @click="applyPreset(preset.minutes)"
            >
              {{ preset.label }}
            </button>
          </div>
          <div class="st-custom-row">
            <label class="st-num-field">
              <span>小时</span>
              <input v-model.number="customHours" type="number" min="0" max="24" />
            </label>
            <label class="st-num-field">
              <span>分钟</span>
              <input v-model.number="customMinutes" type="number" min="0" max="59" />
            </label>
            <span class="st-preview-inline">
              合计：{{ selectedCountdownSec >= 60 ? formatCountdown(selectedCountdownSec) : '请至少设定 1 分钟' }}
            </span>
          </div>
        </template>

        <template v-else>
          <div class="st-clock-picker">
            <input v-model="targetClock" type="time" />
            <span>{{ clockPreviewText }}</span>
          </div>
        </template>
      </div>

      <div v-if="selectedAction !== 'sleep'" class="st-section">
        <label class="st-checkbox">
          <input v-model="forceCloseApps" type="checkbox" />
          <span>强制关闭未响应程序（勾选后将跳过系统保存提示，请提前保存工作）</span>
        </label>
      </div>

      <div class="st-footer">
        <button class="primary st-start-btn" type="button" :disabled="busy" @click="startTimer">
          {{ timerState.active ? `重新设定定时${selectedActionLabel}` : `启动定时${selectedActionLabel}` }}
        </button>
        <small>提示：关闭主窗口不影响倒计时运行；执行前 60 秒会弹出系统通知，托盘右键也可随时取消。</small>
      </div>
    </section>
  </ToolboxPage>
</template>

<style scoped>
.st-hero {
  margin-bottom: 18px;
  padding: 22px 24px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-lg);
  background: var(--bg-surface);
  box-shadow: var(--shadow-sm);
  transition: border-color 0.2s, background 0.2s;
}
.st-hero.active {
  border-color: var(--accent-border);
  background: linear-gradient(155deg, var(--bg-surface), var(--accent-soft));
}
.st-hero.urgent {
  border-color: var(--warning-border);
  background: linear-gradient(155deg, var(--bg-surface), var(--warning-soft));
}
.st-hero-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  margin-bottom: 14px;
}
.st-badge {
  display: inline-flex;
  align-items: center;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--border-default);
  background: var(--bg-subtle);
  color: var(--text-2);
  font-size: 12px;
  font-weight: 700;
}
.st-badge.active {
  border-color: var(--accent-border);
  background: var(--accent-soft);
  color: var(--accent-text);
}
.st-badge.urgent {
  border-color: var(--warning-border);
  background: var(--warning-soft);
  color: var(--warning);
}
.st-target-time {
  color: var(--text-2);
  font-size: 13px;
  font-weight: 600;
}
.st-clock-display strong {
  display: block;
  font-size: 46px;
  line-height: 1.1;
  letter-spacing: 0.02em;
  font-variant-numeric: tabular-nums;
  color: var(--text-1);
}
.st-hero.urgent .st-clock-display strong {
  color: var(--warning);
}
.st-clock-display p {
  margin-top: 8px;
  color: var(--text-3);
  font-size: 13px;
}
.st-progress-track {
  height: 7px;
  margin-top: 16px;
  border-radius: 999px;
  background: var(--bg-subtle);
  overflow: hidden;
}
.st-progress-fill {
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, var(--accent), var(--accent-hover));
  transition: width 0.4s ease;
}
.st-hero.urgent .st-progress-fill {
  background: linear-gradient(90deg, var(--warning), #f59e0b);
}
.st-hero-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 18px;
}
.st-hero-actions button {
  padding: 8px 14px;
  border: 1px solid var(--border-default);
  border-radius: 8px;
  background: var(--bg-surface);
  color: var(--text-1);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
.st-hero-actions button:hover:not(:disabled) {
  border-color: var(--accent-border);
  color: var(--accent-text);
}
.st-hero-actions button.danger {
  border-color: var(--danger-border);
  background: var(--danger-soft);
  color: var(--danger);
}
.st-error {
  margin-top: 12px;
  color: var(--danger);
  font-size: 13px;
}
.st-card {
  display: grid;
  gap: 20px;
  padding: 22px 24px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-lg);
  background: var(--bg-surface);
  box-shadow: var(--shadow-sm);
}
.st-section {
  display: grid;
  gap: 10px;
}
.st-label {
  color: var(--text-1);
  font-size: 13px;
  font-weight: 700;
}
.st-action-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}
.st-action-option {
  display: grid;
  gap: 3px;
  padding: 12px 14px;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s;
}
.st-action-option strong {
  color: var(--text-1);
  font-size: 14px;
}
.st-action-option small {
  color: var(--text-3);
  font-size: 12px;
}
.st-action-option.selected {
  border-color: var(--accent-border);
  background: var(--accent-soft);
}
.st-action-option.selected strong {
  color: var(--accent-text);
}
.st-mode-tabs {
  display: inline-flex;
  gap: 6px;
  padding: 4px;
  border: 1px solid var(--border-subtle);
  border-radius: 9px;
  background: var(--bg-subtle);
  justify-self: start;
}
.st-mode-tabs button {
  padding: 6px 14px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-2);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
.st-mode-tabs button.active {
  background: var(--bg-surface);
  color: var(--accent-text);
  box-shadow: var(--shadow-xs);
}
.st-presets {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.st-preset-btn {
  padding: 7px 14px;
  border: 1px solid var(--border-default);
  border-radius: 8px;
  background: var(--bg-surface);
  color: var(--text-2);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
.st-preset-btn:hover {
  border-color: var(--accent-border);
  color: var(--accent-text);
}
.st-preset-btn.active {
  border-color: var(--accent-border);
  background: var(--accent-soft);
  color: var(--accent-text);
}
.st-custom-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 14px;
  margin-top: 4px;
}
.st-num-field {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--text-2);
}
.st-num-field input {
  width: 78px;
  padding: 7px 10px;
  border: 1px solid var(--border-default);
  border-radius: 7px;
  background: var(--bg-input);
  font-size: 14px;
  color: var(--text-1);
}
.st-preview-inline {
  color: var(--text-3);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
.st-clock-picker {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 14px;
}
.st-clock-picker input[type='time'] {
  padding: 8px 12px;
  border: 1px solid var(--border-default);
  border-radius: 7px;
  background: var(--bg-input);
  font-size: 15px;
  font-weight: 600;
  color: var(--text-1);
}
.st-clock-picker span {
  color: var(--text-2);
  font-size: 13px;
}
.st-checkbox {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--text-2);
  font-size: 13px;
  cursor: pointer;
}
.st-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 14px;
  padding-top: 10px;
  border-top: 1px solid var(--border-subtle);
}
.st-start-btn {
  padding: 10px 20px;
  border: 0;
  border-radius: 8px;
  background: var(--accent);
  color: var(--accent-fg);
  font-size: 14px;
  font-weight: 700;
  cursor: pointer;
}
.st-start-btn:hover:not(:disabled) {
  background: var(--accent-hover);
}
.st-start-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
.st-footer small {
  color: var(--text-3);
  font-size: 12px;
}
</style>
