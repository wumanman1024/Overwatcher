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
  border: 1px solid #dfe5e2;
  border-radius: 10px;
  background: #fff;
  box-shadow: 0 6px 18px rgba(24, 67, 47, 0.04);
}
.sr-hero.working {
  border-color: #9ad4b1;
  background: linear-gradient(155deg, #ffffff, #f2fbf6);
}
.sr-hero.reminding {
  border-color: #f0b37e;
  background: linear-gradient(155deg, #fffbf5, #fff1e2);
}
.sr-hero.resting {
  border-color: #8cc5e8;
  background: linear-gradient(155deg, #ffffff, #eef8fd);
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
  border: 1px solid #d7e0db;
  background: #f4f7f5;
  color: #5b6961;
  font-size: 12px;
  font-weight: 700;
}
.sr-badge.working {
  border-color: #9cd4b2;
  background: #e8f8ef;
  color: #078f46;
}
.sr-badge.reminding {
  border-color: #ed9d5c;
  background: #fde8d7;
  color: #c25510;
}
.sr-badge.resting {
  border-color: #96cbe8;
  background: #e6f5fc;
  color: #1c6e9c;
}
.sr-badge.paused,
.sr-badge.quiet {
  border-color: #d6dce0;
  background: #f1f4f6;
  color: #5b6973;
}
.sr-cycle-meta {
  color: #5b6c62;
  font-size: 12px;
  font-weight: 600;
}
.sr-clock strong {
  display: block;
  font-size: 46px;
  line-height: 1.1;
  font-variant-numeric: tabular-nums;
  color: #1a2b22;
}
.sr-clock p {
  margin-top: 8px;
  color: #5a6b62;
  font-size: 13px;
}
.sr-remind-box h3 {
  margin: 0 0 8px;
  font-size: 22px;
  color: #b54c0b;
}
.sr-remind-box p {
  color: #5d4635;
  font-size: 14px;
  line-height: 1.6;
}
.sr-tips {
  margin: 12px 0 0;
  padding-left: 18px;
  color: #6b5342;
  font-size: 13px;
  display: grid;
  gap: 4px;
}
.sr-progress-track {
  height: 7px;
  margin-top: 16px;
  border-radius: 999px;
  background: #e5eee9;
  overflow: hidden;
}
.sr-progress-fill {
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #06ad56, #3cc47c);
  transition: width 0.4s ease;
}
.sr-progress-fill.resting {
  background: linear-gradient(90deg, #2788bd, #57b1e0);
}
.sr-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 18px;
}
.sr-actions button {
  padding: 8px 14px;
  border: 1px solid #cfdcd4;
  border-radius: 6px;
  background: #fff;
  color: #2b4034;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
.sr-actions button:hover:not(:disabled) {
  border-color: #06ad56;
  color: #06ad56;
}
.sr-actions button.primary {
  border-color: #06ad56;
  background: #06ad56;
  color: #fff;
}
.sr-actions button.primary:hover:not(:disabled) {
  background: #079447;
  color: #fff;
}
.sr-actions button.secondary {
  border-color: #9ad4b1;
  background: #eefaf3;
  color: #078f46;
}
.sr-actions button.danger {
  border-color: #f0b9b4;
  background: #fff5f5;
  color: #c93b32;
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
  border: 1px solid #dfe5e2;
  border-radius: 8px;
  background: #fff;
}
.sr-stat-card small {
  color: #6b7b72;
  font-size: 12px;
}
.sr-stat-card strong {
  color: #1d3227;
  font-size: 22px;
  font-variant-numeric: tabular-nums;
}
.sr-stat-card em {
  font-style: normal;
  font-size: 12px;
  font-weight: 600;
  color: #6b7b72;
}
.sr-card {
  padding: 20px 24px;
  border: 1px solid #dfe5e2;
  border-radius: 10px;
  background: #fff;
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
  color: #1f3227;
}
.sr-card-header button.primary {
  padding: 7px 16px;
  border: 0;
  border-radius: 6px;
  background: #06ad56;
  color: #fff;
  font-size: 13px;
  font-weight: 700;
  cursor: pointer;
}
.sr-card-header button.primary:hover:not(:disabled) {
  background: #079447;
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
  color: #36493f;
  font-size: 13px;
  font-weight: 600;
}
.sr-field > input[type='text'] {
  width: 100%;
  padding: 8px 12px;
  border: 1px solid #d4dfd8;
  border-radius: 6px;
  font-size: 13px;
  color: #1f3227;
}
.sr-preset-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.sr-preset-row button {
  padding: 6px 10px;
  border: 1px solid #d6e0da;
  border-radius: 6px;
  background: #fff;
  color: #3e5247;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.sr-preset-row button.active {
  border-color: #06ad56;
  background: #e9f8ef;
  color: #078f46;
}
.sr-preset-row input[type='number'] {
  width: 74px;
  padding: 6px 8px;
  border: 1px solid #d4dfd8;
  border-radius: 6px;
  font-size: 13px;
}
.sr-switches {
  gap: 10px;
  padding-top: 6px;
  border-top: 1px solid #edf2ef;
}
.sr-check {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  color: #3c4f44;
  font-size: 13px;
  cursor: pointer;
}
.sr-inline-num {
  width: 58px;
  padding: 3px 6px;
  border: 1px solid #d4dfd8;
  border-radius: 4px;
  font-size: 13px;
}
.sr-inline-time {
  padding: 3px 6px;
  border: 1px solid #d4dfd8;
  border-radius: 4px;
  font-size: 13px;
}
@media (max-width: 720px) {
  .sr-stats-grid,
  .sr-form-grid {
    grid-template-columns: 1fr;
  }
}
</style>
