<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import {
  createEmptyStandStats,
  DEFAULT_STAND_REMINDER_SETTINGS,
  formatCountdown,
  type StandReminderSettings,
  type StandReminderState
} from '@localforge/shared/system-timers'
import ToolboxPage from '../ToolboxPage.vue'

const router = useRouter()
const backToPortal = () => router.push({ name: 'portal' })

const standState = ref<StandReminderState>({
  enabled: false,
  phase: 'idle',
  remainingSec: 0,
  totalSec: 0,
  snoozed: false,
  settings: { ...DEFAULT_STAND_REMINDER_SETTINGS },
  stats: createEmptyStandStats()
})

const form = reactive<StandReminderSettings>({ ...DEFAULT_STAND_REMINDER_SETTINGS })
const busy = ref(false)
const saving = ref(false)
let unsubscribe: (() => void) | undefined

const intervalPresets = [30, 45, 60, 90]
const restPresets = [3, 5, 10]
const stretchTips = [
  '起身伸展双臂，做 5 次深呼吸放松肩颈',
  '眺望 6 米外景物 20 秒，缓解用眼疲劳',
  '喝一杯温水，原地活动脚踝与腰背'
]

const syncForm = (settings: StandReminderSettings) => {
  form.intervalMinutes = settings.intervalMinutes
  form.restMinutes = settings.restMinutes
  form.message = settings.message
  form.autoStart = settings.autoStart
  form.pauseOnIdle = settings.pauseOnIdle
  form.idleThresholdMinutes = settings.idleThresholdMinutes
  form.quietHoursEnabled = settings.quietHoursEnabled
  form.quietStart = settings.quietStart
  form.quietEnd = settings.quietEnd
}

const phaseLabel = computed(() => {
  switch (standState.value.phase) {
    case 'working':
      return standState.value.snoozed ? '已延后提醒' : '久坐计时中'
    case 'paused':
      return '已暂停'
    case 'reminding':
      return '该起身站立啦'
    case 'resting':
      return '站立休息中'
    case 'quiet':
      return '免打扰时段'
    default:
      return '未开启'
  }
})

const progressPercent = computed(() => {
  const { phase, totalSec, remainingSec } = standState.value
  if ((phase !== 'working' && phase !== 'resting') || totalSec <= 0) return phase === 'reminding' ? 100 : 0
  return Math.min(100, Math.max(0, Math.round(((totalSec - remainingSec) / totalSec) * 100)))
})

const lastStandFormatted = computed(() => {
  const ts = standState.value.stats.lastStandAt
  if (!ts) return '今日暂无记录'
  return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' })
})

const runAction = async (action: () => Promise<unknown>, successMsg?: string) => {
  if (!window.systemTimers) {
    ElMessage.error('定时服务未加载，请重启应用')
    return
  }
  busy.value = true
  try {
    const next = (await action()) as { stand: StandReminderState } | void
    if (next && 'stand' in next) {
      standState.value = next.stand
    }
    if (successMsg) ElMessage.success(successMsg)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    busy.value = false
  }
}

const startReminder = () => runAction(() => window.systemTimers!.startStand(), '站立提醒已开启')
const stopReminder = () => runAction(() => window.systemTimers!.stopStand(), '站立提醒已关闭')
const pauseReminder = () => runAction(() => window.systemTimers!.pauseStand())
const resumeReminder = () => runAction(() => window.systemTimers!.resumeStand())
const beginRest = () => runAction(() => window.systemTimers!.beginStandRest(), '已开始站立休息倒计时')
const completeStand = () => runAction(() => window.systemTimers!.completeStandNow(), '太棒了！已记录本次站立')
const snooze = (mins: number) => runAction(() => window.systemTimers!.snoozeStand(mins), `将在 ${mins} 分钟后再次提醒`)
const sendTest = () => runAction(() => window.systemTimers!.testStandNotification(), '已发送测试桌面通知')

const saveSettings = async () => {
  if (!window.systemTimers) {
    ElMessage.error('定时服务未加载，请重启应用')
    return
  }
  saving.value = true
  try {
    const next = await window.systemTimers.updateStandSettings({ ...form })
    standState.value = next.stand
    syncForm(next.stand.settings)
    ElMessage.success('提醒设置已保存')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    saving.value = false
  }
}

onMounted(async () => {
  if (!window.systemTimers) return
  try {
    const state = await window.systemTimers.getState()
    standState.value = state.stand
    syncForm(state.stand.settings)
  } catch {
    // 忽略初始化异常
  }
  unsubscribe = window.systemTimers.subscribe((state) => {
    standState.value = state.stand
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
        <p>系统工具 / 健康护航</p>
        <h2>站立提醒</h2>
        <span>定时提醒起身活动，支持空闲/锁屏自动暂停、免打扰时段与系统托盘后台常驻。</span>
      </div>
      <button class="back-button" type="button" @click="backToPortal">‹ 返回工具列表</button>
    </header>

    <section
      class="sr-hero"
      :class="{
        working: standState.phase === 'working',
        reminding: standState.phase === 'reminding',
        resting: standState.phase === 'resting'
      }"
    >
      <div class="sr-hero-top">
        <span class="sr-badge" :class="standState.phase">{{ phaseLabel }}</span>
        <span class="sr-cycle-meta">
          每 {{ standState.settings.intervalMinutes }} 分钟提醒 · 建议站立 {{ standState.settings.restMinutes }} 分钟
        </span>
      </div>

      <div v-if="standState.phase === 'reminding'" class="sr-remind-box">
        <h3>起来活动一下吧！</h3>
        <p>{{ standState.settings.message }}</p>
        <ul class="sr-tips">
          <li v-for="tip in stretchTips" :key="tip">{{ tip }}</li>
        </ul>
        <div class="sr-actions">
          <button class="primary" type="button" :disabled="busy" @click="beginRest">
            开始站立休息（{{ standState.settings.restMinutes }} 分钟）
          </button>
          <button class="secondary" type="button" :disabled="busy" @click="completeStand">
            已完成站立，开始下一轮
          </button>
          <button type="button" :disabled="busy" @click="snooze(5)">延后 5 分钟</button>
          <button type="button" :disabled="busy" @click="snooze(10)">延后 10 分钟</button>
        </div>
      </div>

      <template v-else>
        <div class="sr-clock">
          <strong>
            {{ standState.enabled && (standState.phase === 'working' || standState.phase === 'resting' || standState.phase === 'paused')
              ? formatCountdown(standState.remainingSec)
              : '--:--' }}
          </strong>
          <p v-if="standState.statusHint">{{ standState.statusHint }}</p>
          <p v-else-if="standState.phase === 'working'">距离下次站立提醒还有以上时间，保持良好坐姿。</p>
          <p v-else-if="standState.phase === 'resting'">正在站立活动中，倒计时结束后将自动开始下一轮计时。</p>
          <p v-else>点击下方“开启站立提醒”开始后台久坐守护。</p>
        </div>

        <div v-if="standState.enabled" class="sr-progress-track" aria-hidden="true">
          <div class="sr-progress-fill" :class="standState.phase" :style="{ width: `${progressPercent}%` }" />
        </div>

        <div class="sr-actions">
          <button v-if="!standState.enabled" class="primary" type="button" :disabled="busy" @click="startReminder">
            开启站立提醒
          </button>
          <template v-else>
            <button v-if="standState.phase === 'resting'" class="primary" type="button" :disabled="busy" @click="completeStand">
              提前完成休息
            </button>
            <button v-if="standState.phase === 'working'" type="button" :disabled="busy" @click="pauseReminder">
              暂停计时
            </button>
            <button v-if="standState.phase === 'paused'" class="primary" type="button" :disabled="busy" @click="resumeReminder">
              恢复计时
            </button>
            <button v-if="standState.phase === 'working'" type="button" :disabled="busy" @click="beginRest">
              立即开始休息
            </button>
            <button class="danger" type="button" :disabled="busy" @click="stopReminder">
              停止提醒
            </button>
          </template>
          <button type="button" :disabled="busy" @click="sendTest">发送测试通知</button>
        </div>
      </template>
    </section>

    <section class="sr-stats-grid" aria-label="今日站立统计">
      <article class="sr-stat-card">
        <small>今日已完成站立</small>
        <strong>{{ standState.stats.completedCount }} <em>次</em></strong>
      </article>
      <article class="sr-stat-card">
        <small>今日累计活动</small>
        <strong>{{ standState.stats.totalRestMinutes }} <em>分钟</em></strong>
      </article>
      <article class="sr-stat-card">
        <small>最近一次站立</small>
        <strong>{{ lastStandFormatted }}</strong>
      </article>
    </section>

    <section class="sr-card">
      <header class="sr-card-header">
        <h3>提醒规则与偏好设置</h3>
        <button class="primary" type="button" :disabled="saving" @click="saveSettings">
          {{ saving ? '保存中…' : '保存设置' }}
        </button>
      </header>

      <div class="sr-form-grid">
        <div class="sr-field">
          <label>久坐提醒间隔（分钟）</label>
          <div class="sr-preset-row">
            <button
              v-for="m in intervalPresets"
              :key="m"
              type="button"
              :class="{ active: form.intervalMinutes === m }"
              @click="form.intervalMinutes = m"
            >
              {{ m }} 分钟
            </button>
            <input v-model.number="form.intervalMinutes" type="number" min="1" max="240" />
          </div>
        </div>

        <div class="sr-field">
          <label>建议站立休息时长（分钟）</label>
          <div class="sr-preset-row">
            <button
              v-for="m in restPresets"
              :key="m"
              type="button"
              :class="{ active: form.restMinutes === m }"
              @click="form.restMinutes = m"
            >
              {{ m }} 分钟
            </button>
            <input v-model.number="form.restMinutes" type="number" min="1" max="30" />
          </div>
        </div>

        <div class="sr-field sr-field-full">
          <label>提醒文案</label>
          <input v-model="form.message" type="text" maxlength="200" placeholder="输入弹出提醒时显示的文案" />
        </div>

        <div class="sr-field sr-field-full sr-switches">
          <label class="sr-check">
            <input v-model="form.autoStart" type="checkbox" />
            <span>启动应用时自动开始站立提醒</span>
          </label>
          <label class="sr-check">
            <input v-model="form.pauseOnIdle" type="checkbox" />
            <span>
              锁屏或连续无操作超过
              <input
                v-model.number="form.idleThresholdMinutes"
                class="sr-inline-num"
                type="number"
                min="1"
                max="30"
                :disabled="!form.pauseOnIdle"
              />
              分钟时自动暂停，回到电脑后重新开始本轮计时
            </span>
          </label>
          <label class="sr-check">
            <input v-model="form.quietHoursEnabled" type="checkbox" />
            <span>
              开启免打扰时段（支持跨午夜）：
              <input v-model="form.quietStart" class="sr-inline-time" type="time" :disabled="!form.quietHoursEnabled" />
              至
              <input v-model="form.quietEnd" class="sr-inline-time" type="time" :disabled="!form.quietHoursEnabled" />
            </span>
          </label>
        </div>
      </div>
    </section>
  </ToolboxPage>
</template>

<style scoped>
.sr-hero {
  margin-bottom: 16px;
  padding: 22px 24px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-lg);
  background: var(--bg-surface);
  box-shadow: var(--shadow-sm);
}
.sr-hero.working {
  border-color: var(--accent-border);
  background: linear-gradient(155deg, var(--bg-surface), var(--accent-soft));
}
.sr-hero.reminding {
  border-color: var(--warning-border);
  background: linear-gradient(155deg, var(--bg-surface), var(--warning-soft));
}
.sr-hero.resting {
  border-color: var(--info-border);
  background: linear-gradient(155deg, var(--bg-surface), var(--info-soft));
}
.sr-hero-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  margin-bottom: 14px;
}
.sr-badge {
  display: inline-flex;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--border-default);
  background: var(--bg-subtle);
  color: var(--text-2);
  font-size: 12px;
  font-weight: 700;
}
.sr-badge.working {
  border-color: var(--accent-border);
  background: var(--accent-soft);
  color: var(--accent-text);
}
.sr-badge.reminding {
  border-color: var(--warning-border);
  background: var(--warning-soft);
  color: var(--warning);
}
.sr-badge.resting {
  border-color: var(--info-border);
  background: var(--info-soft);
  color: var(--info);
}
.sr-badge.paused,
.sr-badge.quiet {
  border-color: var(--border-default);
  background: var(--bg-subtle);
  color: var(--text-3);
}
.sr-cycle-meta {
  color: var(--text-3);
  font-size: 12px;
  font-weight: 600;
}
.sr-clock strong {
  display: block;
  font-size: 46px;
  line-height: 1.1;
  font-variant-numeric: tabular-nums;
  color: var(--text-1);
}
.sr-clock p {
  margin-top: 8px;
  color: var(--text-3);
  font-size: 13px;
}
.sr-remind-box h3 {
  margin: 0 0 8px;
  font-size: 22px;
  color: var(--warning);
}
.sr-remind-box p {
  color: var(--text-2);
  font-size: 14px;
  line-height: 1.6;
}
.sr-tips {
  margin: 12px 0 0;
  padding-left: 18px;
  color: var(--text-2);
  font-size: 13px;
  display: grid;
  gap: 4px;
}
.sr-progress-track {
  height: 7px;
  margin-top: 16px;
  border-radius: 999px;
  background: var(--bg-subtle);
  overflow: hidden;
}
.sr-progress-fill {
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, var(--accent), var(--accent-hover));
  transition: width 0.4s ease;
}
.sr-progress-fill.resting {
  background: linear-gradient(90deg, var(--info), #38bdf8);
}
.sr-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 18px;
}
.sr-actions button {
  padding: 8px 14px;
  border: 1px solid var(--border-default);
  border-radius: 8px;
  background: var(--bg-surface);
  color: var(--text-1);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
.sr-actions button:hover:not(:disabled) {
  border-color: var(--accent-border);
  color: var(--accent-text);
}
.sr-actions button.primary {
  border-color: var(--accent);
  background: var(--accent);
  color: var(--accent-fg);
}
.sr-actions button.primary:hover:not(:disabled) {
  background: var(--accent-hover);
  color: var(--accent-fg);
}
.sr-actions button.secondary {
  border-color: var(--accent-border);
  background: var(--accent-soft);
  color: var(--accent-text);
}
.sr-actions button.danger {
  border-color: var(--danger-border);
  background: var(--danger-soft);
  color: var(--danger);
}
.sr-stats-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
  margin-bottom: 16px;
}
.sr-stat-card {
  display: grid;
  gap: 6px;
  padding: 14px 16px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  box-shadow: var(--shadow-xs);
}
.sr-stat-card small {
  color: var(--text-3);
  font-size: 12px;
}
.sr-stat-card strong {
  color: var(--text-1);
  font-size: 22px;
  font-variant-numeric: tabular-nums;
}
.sr-stat-card em {
  font-style: normal;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-3);
}
.sr-card {
  padding: 20px 24px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-lg);
  background: var(--bg-surface);
  box-shadow: var(--shadow-sm);
}
.sr-card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  margin-bottom: 16px;
}
.sr-card-header h3 {
  margin: 0;
  font-size: 15px;
  color: var(--text-1);
}
.sr-card-header button.primary {
  padding: 7px 16px;
  border: 0;
  border-radius: 8px;
  background: var(--accent);
  color: var(--accent-fg);
  font-size: 13px;
  font-weight: 700;
  cursor: pointer;
}
.sr-card-header button.primary:hover:not(:disabled) {
  background: var(--accent-hover);
}
.sr-form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}
.sr-field {
  display: grid;
  gap: 8px;
}
.sr-field-full {
  grid-column: 1 / -1;
}
.sr-field > label {
  color: var(--text-2);
  font-size: 13px;
  font-weight: 600;
}
.sr-field > input[type='text'] {
  width: 100%;
  padding: 8px 12px;
  border: 1px solid var(--border-default);
  border-radius: 7px;
  background: var(--bg-input);
  font-size: 13px;
  color: var(--text-1);
}
.sr-preset-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.sr-preset-row button {
  padding: 6px 10px;
  border: 1px solid var(--border-default);
  border-radius: 7px;
  background: var(--bg-surface);
  color: var(--text-2);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.sr-preset-row button.active {
  border-color: var(--accent-border);
  background: var(--accent-soft);
  color: var(--accent-text);
}
.sr-preset-row input[type='number'] {
  width: 74px;
  padding: 6px 8px;
  border: 1px solid var(--border-default);
  border-radius: 7px;
  background: var(--bg-input);
  color: var(--text-1);
  font-size: 13px;
}
.sr-switches {
  gap: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--border-subtle);
}
.sr-check {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  color: var(--text-2);
  font-size: 13px;
  cursor: pointer;
}
.sr-inline-num {
  width: 58px;
  padding: 3px 6px;
  border: 1px solid var(--border-default);
  border-radius: 6px;
  background: var(--bg-input);
  color: var(--text-1);
  font-size: 13px;
}
.sr-inline-time {
  padding: 3px 6px;
  border: 1px solid var(--border-default);
  border-radius: 6px;
  background: var(--bg-input);
  color: var(--text-1);
  font-size: 13px;
}
@media (max-width: 720px) {
  .sr-stats-grid,
  .sr-form-grid {
    grid-template-columns: 1fr;
  }
}
</style>
