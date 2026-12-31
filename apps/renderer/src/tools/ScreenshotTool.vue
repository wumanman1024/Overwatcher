<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { DEFAULT_SCREENSHOT_SETTINGS, type ScreenshotState } from '@localforge/shared/screenshot'
import ToolboxPage from '../ToolboxPage.vue'

const router = useRouter()
const backToPortal = () => router.push({ name: 'portal' })

const supported = Boolean(window.screenshotTools)
const state = ref<ScreenshotState>({
  settings: { ...DEFAULT_SCREENSHOT_SETTINGS },
  registeredShortcut: null,
  shortcutError: null,
  isCapturing: false,
  lastCapture: null
})
const recordingShortcut = ref(false)
const busy = ref(false)
let unsubscribe: (() => void) | undefined

const presetShortcuts = [
  { label: 'F1', desc: '单键快截（默认）' },
  { label: 'Alt+A', desc: '微信同款' },
  { label: 'Alt+Shift+A', desc: '防冲突组合' },
  { label: 'Ctrl+Shift+A', desc: '常用组合' }
]

const statusBadgeText = computed(() => {
  if (!state.value.settings.enabled) return '全局快捷键已停用'
  if (state.value.shortcutError) return '快捷键冲突或无效'
  if (state.value.registeredShortcut) return `已生效 · ${state.value.registeredShortcut}`
  return '待注册'
})

const statusBadgeTone = computed(() => {
  if (!state.value.settings.enabled) return 'muted'
  if (state.value.shortcutError) return 'danger'
  return 'success'
})

const lastCaptureTime = computed(() => {
  if (!state.value.lastCapture) return ''
  return new Date(state.value.lastCapture.capturedAt).toLocaleTimeString('zh-CN', { hour12: false })
})

function keyEventToAccelerator(event: KeyboardEvent): string | null {
  const key = event.key
  if (key === 'Control' || key === 'Shift' || key === 'Alt' || key === 'Meta') {
    return null
  }

  const modifiers: string[] = []
  if (event.ctrlKey) modifiers.push('CommandOrControl')
  if (event.altKey) modifiers.push('Alt')
  if (event.shiftKey) modifiers.push('Shift')
  if (event.metaKey && !event.ctrlKey) modifiers.push('Super')

  let mainKey = ''
  if (/^F([1-9]|1[0-2])$/i.test(key)) {
    mainKey = key.toUpperCase()
  } else if (/^[a-zA-Z0-9]$/.test(key)) {
    mainKey = key.toUpperCase()
  } else if (key === 'PrintScreen') {
    mainKey = 'PrintScreen'
  } else if (key === 'Insert') {
    mainKey = 'Insert'
  } else if (key === 'Delete') {
    mainKey = 'Delete'
  } else if (key === 'Home' || key === 'End' || key === 'PageUp' || key === 'PageDown') {
    mainKey = key
  } else if (key === 'Space' || key === ' ') {
    mainKey = 'Space'
  } else {
    return null
  }

  // 非功能键至少需要一个修饰键，避免把普通打字键注册成全局热键。
  const isFunctionKey = /^F([1-9]|1[0-2])$/.test(mainKey) || mainKey === 'PrintScreen'
  if (!isFunctionKey && !modifiers.length) {
    return null
  }

  return [...modifiers, mainKey].join('+')
}

async function applySettings(patch: Partial<ScreenshotState['settings']>): Promise<void> {
  if (!window.screenshotTools) return
  try {
    state.value = await window.screenshotTools.updateSettings(patch)
    if (state.value.shortcutError) {
      ElMessage.warning(state.value.shortcutError)
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '更新截屏配置失败')
  }
}

function startRecordingShortcut(): void {
  recordingShortcut.value = true
}

function stopRecordingShortcut(): void {
  recordingShortcut.value = false
}

function handleRecordKeydown(event: KeyboardEvent): void {
  if (!recordingShortcut.value) return
  event.preventDefault()
  event.stopPropagation()

  if (event.key === 'Escape') {
    recordingShortcut.value = false
    return
  }

  const accelerator = keyEventToAccelerator(event)
  if (!accelerator) {
    if (!['Control', 'Shift', 'Alt', 'Meta'].includes(event.key)) {
      ElMessage.info('请按 F1~F12 功能键，或按 Ctrl/Alt/Shift + 字母/数字 组合键')
    }
    return
  }

  recordingShortcut.value = false
  void applySettings({ shortcut: accelerator, enabled: true })
}

async function startCaptureNow(): Promise<void> {
  if (!window.screenshotTools || busy.value) return
  busy.value = true
  try {
    await window.screenshotTools.start({ fromToolbox: true })
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '启动截屏失败')
  } finally {
    busy.value = false
  }
}

async function copyLast(): Promise<void> {
  if (!window.screenshotTools) return
  try {
    await window.screenshotTools.copyLast()
    ElMessage.success('已重新复制到剪贴板')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '复制失败')
  }
}

async function saveLast(): Promise<void> {
  if (!window.screenshotTools) return
  try {
    const result = await window.screenshotTools.saveLast()
    if (result.saved && result.filePath) {
      ElMessage.success(`已保存到 ${result.filePath}`)
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存失败')
  }
}

onMounted(async () => {
  window.addEventListener('keydown', handleRecordKeydown, true)
  if (!window.screenshotTools) return
  unsubscribe = window.screenshotTools.subscribe((next) => {
    state.value = next
  })
  try {
    state.value = await window.screenshotTools.getState()
  } catch (error) {
    console.error('[快捷键截屏] 读取状态失败', error)
  }
})

onUnmounted(() => {
  window.removeEventListener('keydown', handleRecordKeydown, true)
  unsubscribe?.()
})
</script>

<template>
  <ToolboxPage>
    <header class="toolbox-heading">
      <div>
        <p>设计工具 / SCREENSHOT</p>
        <h2>快捷键截屏</h2>
        <span>参考微信截图交互：全局热键冻结多屏画面，支持矩形、椭圆、箭头、画笔、马赛克与文字标注。</span>
      </div>
      <button class="back-button" @click="backToPortal">‹ 返回工具列表</button>
    </header>

    <section class="shot-hero-card">
      <div class="shot-hero-copy">
        <div class="shot-status-row">
          <span class="shot-status-pill" :class="`tone-${statusBadgeTone}`">{{ statusBadgeText }}</span>
          <span v-if="state.isCapturing" class="shot-status-pill tone-info">正在截屏中…</span>
        </div>
        <h3>随时按下 <kbd>{{ state.settings.shortcut }}</kbd> 即可框选截屏</h3>
        <p>支持多显示器独立冻结高清画面，选区后可直接标注，按 Enter 或双击选区写入剪贴板，Ctrl+S 保存 PNG。</p>
      </div>
      <div class="shot-hero-actions">
        <button
          type="button"
          class="shot-primary-btn"
          :disabled="!supported || busy || state.isCapturing"
          @click="startCaptureNow"
        >
          立即开始截屏
        </button>
      </div>
    </section>

    <p v-if="!supported" class="shot-warning-banner">
      截屏组件未加载，请完全退出并重新启动 LocalForge。
    </p>
    <p v-else-if="state.shortcutError" class="shot-warning-banner">
      {{ state.shortcutError }}
    </p>

    <div class="shot-grid">
      <section class="shot-card">
        <header class="shot-card-header">
          <h4>快捷键与行为设置</h4>
          <label class="shot-switch">
            <input
              type="checkbox"
              :checked="state.settings.enabled"
              :disabled="!supported"
              @change="applySettings({ enabled: ($event.target as HTMLInputElement).checked })"
            />
            <span>启用全局快捷键</span>
          </label>
        </header>

        <div class="shot-field">
          <label>全局截屏热键</label>
          <div class="shot-recorder-row">
            <button
              type="button"
              class="shot-recorder"
              :class="{ recording: recordingShortcut }"
              :disabled="!supported"
              @click="recordingShortcut ? stopRecordingShortcut() : startRecordingShortcut()"
            >
              {{ recordingShortcut ? '请按下新的快捷键（Esc 取消）…' : state.settings.shortcut }}
            </button>
            <button
              type="button"
              class="shot-ghost-btn"
              :disabled="!supported || state.settings.shortcut === DEFAULT_SCREENSHOT_SETTINGS.shortcut"
              @click="applySettings({ shortcut: DEFAULT_SCREENSHOT_SETTINGS.shortcut, enabled: true })"
            >
              恢复默认 F1
            </button>
          </div>
          <div class="shot-presets">
            <button
              v-for="preset in presetShortcuts"
              :key="preset.label"
              type="button"
              class="shot-preset-chip"
              :class="{ active: state.settings.shortcut === preset.label }"
              :disabled="!supported"
              @click="applySettings({ shortcut: preset.label, enabled: true })"
            >
              <strong>{{ preset.label }}</strong>
              <span>{{ preset.desc }}</span>
            </button>
          </div>
        </div>

        <label class="shot-checkbox-row">
          <input
            type="checkbox"
            :checked="state.settings.hideToolboxOnCapture"
            :disabled="!supported"
            @change="applySettings({ hideToolboxOnCapture: ($event.target as HTMLInputElement).checked })"
          />
          <div>
            <strong>截屏时自动隐藏 LocalForge 主窗口</strong>
            <small>防止主窗口遮挡桌面内容；从工具页点击截屏完成后会自动恢复。</small>
          </div>
        </label>
      </section>

      <section class="shot-card">
        <header class="shot-card-header">
          <h4>操作快捷键一览</h4>
        </header>
        <ul class="shot-tips-list">
          <li><span>{{ state.settings.shortcut }}</span><p>任意界面一键唤起截屏，冻结当前全部显示器</p></li>
          <li><span>拖动 / 锚点</span><p>框选区域、整体拖动移动位置，或拖拽 8 个绿点微调边界</p></li>
          <li><span>双击 / Enter</span><p>完成截屏并直接复制到系统剪贴板</p></li>
          <li><span>Ctrl + S</span><p>将带标注的高清截图保存为 PNG 文件</p></li>
          <li><span>Ctrl + Z / Y</span><p>多步撤销或重做标注（矩形、椭圆、箭头、画笔、马赛克、文字）</p></li>
          <li><span>右键 / Esc</span><p>有选区时右键清空重选，无选区或按 Esc 退出截屏</p></li>
        </ul>
      </section>
    </div>

    <section v-if="state.lastCapture" class="shot-card shot-preview-card">
      <header class="shot-card-header">
        <div>
          <h4>最近一次截图</h4>
          <small>
            {{ state.lastCapture.width }} × {{ state.lastCapture.height }} px · {{ lastCaptureTime }} ·
            {{ state.lastCapture.action === 'save' ? `已保存至 ${state.lastCapture.filePath}` : '已复制到剪贴板' }}
          </small>
        </div>
        <div class="shot-preview-actions">
          <button type="button" class="shot-ghost-btn" @click="copyLast">再次复制</button>
          <button type="button" class="shot-ghost-btn" @click="saveLast">另存为 PNG</button>
        </div>
      </header>
      <div class="shot-preview-stage">
        <img :src="state.lastCapture.previewDataUrl" alt="最近一次截图预览" />
      </div>
    </section>
  </ToolboxPage>
</template>

<style scoped>
.shot-hero-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  padding: 20px 22px;
  border-radius: 14px;
  background: var(--lf-surface, rgba(255, 255, 255, 0.86));
  border: 1px solid var(--lf-border, rgba(15, 23, 42, 0.1));
  margin-bottom: 16px;
}

.shot-hero-copy h3 {
  margin: 8px 0 6px;
  font-size: 18px;
  font-weight: 600;
}

.shot-hero-copy kbd {
  display: inline-block;
  padding: 2px 8px;
  margin: 0 3px;
  border-radius: 6px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 14px;
  background: rgba(7, 193, 96, 0.14);
  color: #07c160;
  border: 1px solid rgba(7, 193, 96, 0.32);
}

.shot-hero-copy p {
  margin: 0;
  font-size: 13px;
  color: var(--lf-text-muted, #64748b);
  line-height: 1.55;
}

.shot-status-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.shot-status-pill {
  display: inline-flex;
  align-items: center;
  padding: 3px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
}

.shot-status-pill.tone-success {
  background: rgba(7, 193, 96, 0.14);
  color: #07c160;
}

.shot-status-pill.tone-danger {
  background: rgba(250, 81, 81, 0.14);
  color: #fa5151;
}

.shot-status-pill.tone-muted {
  background: rgba(148, 163, 184, 0.16);
  color: var(--lf-text-muted, #64748b);
}

.shot-status-pill.tone-info {
  background: rgba(16, 174, 255, 0.16);
  color: #10aeff;
}

.shot-primary-btn {
  padding: 11px 22px;
  border: none;
  border-radius: 10px;
  background: #07c160;
  color: #ffffff;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.15s ease, transform 0.12s ease;
}

.shot-primary-btn:hover:not(:disabled) {
  background: #06ad56;
  transform: translateY(-1px);
}

.shot-primary-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.shot-warning-banner {
  margin: 0 0 16px;
  padding: 10px 14px;
  border-radius: 10px;
  background: rgba(250, 81, 81, 0.12);
  border: 1px solid rgba(250, 81, 81, 0.28);
  color: #e04646;
  font-size: 13px;
}

.shot-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
  margin-bottom: 16px;
}

@media (max-width: 860px) {
  .shot-grid {
    grid-template-columns: 1fr;
  }
  .shot-hero-card {
    flex-direction: column;
    align-items: flex-start;
  }
}

.shot-card {
  padding: 18px 20px;
  border-radius: 14px;
  background: var(--lf-surface, rgba(255, 255, 255, 0.86));
  border: 1px solid var(--lf-border, rgba(15, 23, 42, 0.1));
}

.shot-card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
}

.shot-card-header h4 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
}

.shot-card-header small {
  display: block;
  margin-top: 3px;
  font-size: 12px;
  color: var(--lf-text-muted, #64748b);
}

.shot-switch {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  cursor: pointer;
}

.shot-field {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-bottom: 16px;
}

.shot-field > label {
  font-size: 13px;
  font-weight: 500;
  color: var(--lf-text-muted, #64748b);
}

.shot-recorder-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.shot-recorder {
  flex: 1;
  height: 38px;
  padding: 0 14px;
  border-radius: 9px;
  border: 1.5px solid var(--lf-border, rgba(15, 23, 42, 0.16));
  background: var(--lf-bg-subtle, rgba(15, 23, 42, 0.03));
  color: inherit;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 14px;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
}

.shot-recorder.recording {
  border-color: #07c160;
  background: rgba(7, 193, 96, 0.08);
  color: #07c160;
}

.shot-ghost-btn {
  height: 36px;
  padding: 0 14px;
  border-radius: 9px;
  border: 1px solid var(--lf-border, rgba(15, 23, 42, 0.15));
  background: transparent;
  color: inherit;
  font-size: 13px;
  cursor: pointer;
  white-space: nowrap;
}

.shot-ghost-btn:hover:not(:disabled) {
  background: rgba(148, 163, 184, 0.14);
}

.shot-ghost-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.shot-presets {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.shot-preset-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-radius: 8px;
  border: 1px solid var(--lf-border, rgba(15, 23, 42, 0.12));
  background: transparent;
  color: inherit;
  font-size: 12px;
  cursor: pointer;
}

.shot-preset-chip strong {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.shot-preset-chip span {
  color: var(--lf-text-muted, #64748b);
}

.shot-preset-chip.active {
  border-color: #07c160;
  background: rgba(7, 193, 96, 0.12);
  color: #07c160;
}

.shot-preset-chip.active span {
  color: #07c160;
}

.shot-checkbox-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  cursor: pointer;
}

.shot-checkbox-row input {
  margin-top: 3px;
}

.shot-checkbox-row strong {
  display: block;
  font-size: 13px;
  font-weight: 600;
}

.shot-checkbox-row small {
  display: block;
  margin-top: 2px;
  font-size: 12px;
  color: var(--lf-text-muted, #64748b);
}

.shot-tips-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.shot-tips-list li {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 13px;
}

.shot-tips-list li span {
  min-width: 96px;
  padding: 3px 8px;
  border-radius: 6px;
  text-align: center;
  font-size: 12px;
  font-weight: 600;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  background: var(--lf-bg-subtle, rgba(15, 23, 42, 0.06));
}

.shot-tips-list li p {
  margin: 0;
  color: var(--lf-text-muted, #64748b);
}

.shot-preview-actions {
  display: flex;
  gap: 8px;
}

.shot-preview-stage {
  display: flex;
  align-items: center;
  justify-content: center;
  max-height: 360px;
  padding: 12px;
  border-radius: 10px;
  background: repeating-conic-gradient(rgba(148, 163, 184, 0.14) 0% 25%, transparent 0% 50%) 50% / 16px 16px;
  overflow: hidden;
}

.shot-preview-stage img {
  max-width: 100%;
  max-height: 336px;
  border-radius: 6px;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.2);
}
</style>
