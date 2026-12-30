<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { formatCountdown, SHUTDOWN_ACTION_LABELS, type SystemTimersState } from '@localforge/shared/system-timers'
import SvgIcon from './components/SvgIcon.vue'
import BrandLogo from './components/BrandLogo.vue'
import ModelManagerDialog from './components/ModelManagerDialog.vue'
import CommandPalette from './components/CommandPalette.vue'
import { initModels } from './use-models'
import { useTheme, type ThemePreference } from './use-theme'
import {
  getToolById,
  isValidCategory,
  PORTAL_TOOLS,
  TOOL_CATEGORIES,
  type ToolCategory,
  useToolPreferences
} from './tool-registry'

const SIDEBAR_COLLAPSED_KEY = 'localforge:sidebar-collapsed'
const savedCategory = localStorage.getItem('localforge:default-category')
const initialCategory: ToolCategory = isValidCategory(savedCategory) ? savedCategory : 'all'
const savedIndent = Number(localStorage.getItem('localforge:json-indent'))

const route = useRoute()
const router = useRouter()
const { themePreference, isDark, setThemePreference, toggleTheme } = useTheme()
const { isFavorite, toggleFavorite, recordRecentTool } = useToolPreferences()

const activeCategory = ref<ToolCategory>(initialCategory)
const sidebarCollapsed = ref(localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1')
const commandPaletteOpen = ref(false)
const settingsOpen = ref(false)
const modelManagerOpen = ref(false)
const isMaximized = ref(false)
const defaultCategory = ref<ToolCategory>(initialCategory)
const settingsDefaultCategory = ref<ToolCategory>(initialCategory)
const settingsJsonIndent = ref<2 | 4>(savedIndent === 4 ? 4 : 2)
const settingsTheme = ref<ThemePreference>(themePreference.value)
const localIpv4 = ref<{ lan: LocalIpv4[]; wired: LocalIpv4[] }>({ lan: [], wired: [] })
const localIpv4Message = ref('正在读取…')

const activeTool = computed(() => String(route.name ?? 'portal'))
const currentToolMeta = computed(() => (activeTool.value === 'portal' ? undefined : getToolById(activeTool.value)))
const categories = TOOL_CATEGORIES

const categoryCounts = computed<Record<ToolCategory, number>>(() => {
  const counts: Record<ToolCategory, number> = {
    all: PORTAL_TOOLS.length,
    file: 0,
    data: 0,
    agent: 0,
    design: 0,
    network: 0,
    system: 0
  }
  for (const tool of PORTAL_TOOLS) counts[tool.category] += 1
  return counts
})

const systemTimerState = ref<SystemTimersState | null>(null)
let unsubscribeTimers: (() => void) | undefined
const hasActiveTimer = computed(() => Boolean(systemTimerState.value?.shutdown.active || systemTimerState.value?.stand.enabled))
const openTimerTool = (name: 'shutdown-timer' | 'stand-reminder') => router.push({ name })

const showPortal = (category: ToolCategory) => router.push({ name: 'portal', query: { category } })
const toggleSidebar = () => {
  sidebarCollapsed.value = !sidebarCollapsed.value
  try {
    localStorage.setItem(SIDEBAR_COLLAPSED_KEY, sidebarCollapsed.value ? '1' : '0')
  } catch {
    // 忽略存储写入异常
  }
}
const openMonitor = () => window.hardwareMonitor?.openPanel()
const minimizeWindow = () => window.windowControls?.minimize()
const toggleMaximizeWindow = async () => {
  window.windowControls?.toggleMaximize()
  isMaximized.value = (await window.windowControls?.isMaximized()) ?? false
}
const closeWindow = () => window.windowControls?.close()

const refreshLocalIpv4 = async () => {
  if (!window.networkTools?.getLocalIpv4) {
    localIpv4Message.value = '请重启应用以加载网络组件'
    return
  }
  try {
    localIpv4.value = await window.networkTools.getLocalIpv4()
    localIpv4Message.value = localIpv4.value.lan.length ? '' : '未发现活动网卡'
  } catch {
    localIpv4.value = { lan: [], wired: [] }
    localIpv4Message.value = '本机 IPv4 读取失败'
  }
}

const copyLocalIpv4 = async (address: string) => {
  await navigator.clipboard.writeText(address)
  ElMessage.success({ message: `已复制 ${address}`, duration: 1_800 })
}

const openSettings = () => {
  settingsDefaultCategory.value = defaultCategory.value
  settingsJsonIndent.value = Number(localStorage.getItem('localforge:json-indent')) === 4 ? 4 : 2
  settingsTheme.value = themePreference.value
  settingsOpen.value = true
}

const selectSettingsTheme = (next: ThemePreference) => {
  settingsTheme.value = next
  setThemePreference(next)
}

const saveSettings = () => {
  defaultCategory.value = settingsDefaultCategory.value
  localStorage.setItem('localforge:default-category', settingsDefaultCategory.value)
  localStorage.setItem('localforge:json-indent', String(settingsJsonIndent.value))
  setThemePreference(settingsTheme.value)
  window.dispatchEvent(new CustomEvent('localforge:json-indent-changed', { detail: settingsJsonIndent.value }))
  settingsOpen.value = false
}

const handleGlobalKeydown = (event: KeyboardEvent) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    commandPaletteOpen.value = !commandPaletteOpen.value
  }
}

watch(
  () => route.query.category,
  (category) => {
    activeCategory.value = isValidCategory(category) ? category : initialCategory
  },
  { immediate: true }
)

watch(
  () => route.name,
  (name) => {
    if (typeof name === 'string' && name !== 'portal') {
      recordRecentTool(name)
    }
  },
  { immediate: true }
)

onMounted(async () => {
  window.addEventListener('keydown', handleGlobalKeydown)
  if (!window.systemTimers) return
  try {
    systemTimerState.value = await window.systemTimers.getState()
  } catch {
    // 忽略状态读取失败
  }
  unsubscribeTimers = window.systemTimers.subscribe((next) => {
    systemTimerState.value = next
  })
})

onUnmounted(() => {
  window.removeEventListener('keydown', handleGlobalKeydown)
  unsubscribeTimers?.()
})

void refreshLocalIpv4()
void initModels()
void window.windowControls?.isMaximized().then((value) => {
  isMaximized.value = value
})
</script>

<template>
  <main class="toolbox-shell" :class="{ 'sidebar-collapsed': sidebarCollapsed }">
    <header class="toolbox-statusbar">
      <div class="statusbar-left">
        <button
          type="button"
          class="statusbar-icon-btn sidebar-toggle-btn"
          :title="sidebarCollapsed ? '展开侧边栏' : '折叠侧边栏'"
          :aria-label="sidebarCollapsed ? '展开侧边栏' : '折叠侧边栏'"
          @click="toggleSidebar"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect x="3" y="4" width="18" height="16" rx="2.5" />
            <path d="M9 4v16" />
          </svg>
        </button>

        <button type="button" class="toolbox-status-brand" title="返回工具门户" @click="showPortal(activeCategory)">
          <BrandLogo :size="26" />
          <div><strong>LocalForge</strong><small>DEV WORKSPACE</small></div>
        </button>

        <div v-if="currentToolMeta" class="statusbar-breadcrumb">
          <span class="crumb-sep">/</span>
          <button type="button" class="crumb-back" @click="showPortal(currentToolMeta.category)">{{ currentToolMeta.state }}</button>
          <span class="crumb-sep">/</span>
          <strong class="crumb-current">{{ currentToolMeta.title }}</strong>
          <button
            type="button"
            class="crumb-fav-btn"
            :class="{ active: isFavorite(currentToolMeta.id) }"
            :title="isFavorite(currentToolMeta.id) ? '取消收藏此工具' : '收藏此工具'"
            :aria-label="isFavorite(currentToolMeta.id) ? '取消收藏' : '收藏'"
            @click="toggleFavorite(currentToolMeta.id)"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path
                d="M12 3.4l2.65 5.37 5.93.86-4.29 4.18 1.01 5.91L12 16.93l-5.3 2.79 1.01-5.91-4.29-4.18 5.93-.86L12 3.4z"
                :fill="isFavorite(currentToolMeta.id) ? 'currentColor' : 'none'"
                stroke="currentColor"
                stroke-width="1.8"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </button>
        </div>
      </div>

      <div class="statusbar-center">
        <button
          type="button"
          class="cmd-trigger-btn"
          title="快速搜索工具与指令 (Ctrl+K)"
          @click="commandPaletteOpen = true"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="10.5" cy="10.5" r="6.5" />
            <path d="m15.5 15.5 4.5 4.5" />
          </svg>
          <span>快速跳转工具或指令…</span>
          <kbd>Ctrl K</kbd>
        </button>
      </div>

      <div class="statusbar-right">
        <button
          type="button"
          class="statusbar-icon-btn theme-toggle-btn"
          :title="isDark ? '切换为浅色模式' : '切换为深色模式'"
          :aria-label="isDark ? '切换为浅色模式' : '切换为深色模式'"
          @click="toggleTheme"
        >
          <svg v-if="isDark" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="12" r="4.2" />
            <path d="M12 2.5v2.2M12 19.3v2.2M4.9 4.9l1.6 1.6M17.5 17.5l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.9 19.1l1.6-1.6M17.5 6.5l1.6-1.6" />
          </svg>
          <svg v-else viewBox="0 0 24 24" aria-hidden="true">
            <path d="M20.2 14.4A8.2 8.2 0 1 1 9.6 3.8a6.6 6.6 0 0 0 10.6 10.6Z" />
          </svg>
        </button>

        <div class="window-controls" aria-label="窗口控制">
          <button type="button" aria-label="最小化" title="最小化" @click="minimizeWindow"><SvgIcon name="window-minimize" /></button>
          <button type="button" :aria-label="isMaximized ? '还原窗口' : '最大化'" :title="isMaximized ? '还原窗口' : '最大化'" @click="toggleMaximizeWindow"><SvgIcon :name="isMaximized ? 'window-restore' : 'window-maximize'" /></button>
          <button class="window-control-close" type="button" aria-label="关闭" title="关闭" @click="closeWindow"><SvgIcon name="window-close" /></button>
        </div>
      </div>
    </header>

    <div class="toolbox-main">
      <aside class="toolbox-sidebar" :class="{ collapsed: sidebarCollapsed }">
        <div class="toolbox-brand">
          <span>⌘</span>
          <div class="sidebar-label-group">
            <p>WORKSPACE</p>
            <h1>工具分类</h1>
          </div>
        </div>

        <nav aria-label="工具列表">
          <button
            v-for="category in categories"
            :key="category.id"
            :class="{ active: activeTool === 'portal' && activeCategory === category.id }"
            :title="category.label"
            @click="showPortal(category.id)"
          >
            <SvgIcon class="sidebar-icon" :name="category.icon" />
            <span class="sidebar-nav-label">{{ category.label }}</span>
            <em class="sidebar-nav-count">{{ categoryCounts[category.id] }}</em>
          </button>
        </nav>

        <section v-if="hasActiveTimer && systemTimerState" class="sidebar-timers" aria-label="后台计时状态">
          <button
            v-if="systemTimerState.shutdown.active"
            type="button"
            class="sidebar-timer-pill"
            :class="{ urgent: systemTimerState.shutdown.remainingSec <= 60 }"
            :title="`定时${SHUTDOWN_ACTION_LABELS[systemTimerState.shutdown.action]} ${formatCountdown(systemTimerState.shutdown.remainingSec)}`"
            @click="openTimerTool('shutdown-timer')"
          >
            <small>定时{{ SHUTDOWN_ACTION_LABELS[systemTimerState.shutdown.action] }}</small>
            <strong>{{ formatCountdown(systemTimerState.shutdown.remainingSec) }}</strong>
          </button>
          <button
            v-if="systemTimerState.stand.enabled"
            type="button"
            class="sidebar-timer-pill"
            :class="{ urgent: systemTimerState.stand.phase === 'reminding' }"
            :title="systemTimerState.stand.phase === 'reminding' ? '该站立啦' : '站立提醒'"
            @click="openTimerTool('stand-reminder')"
          >
            <small>{{ systemTimerState.stand.phase === 'reminding' ? '该站立啦' : systemTimerState.stand.phase === 'resting' ? '站立休息' : '站立提醒' }}</small>
            <strong>{{ systemTimerState.stand.phase === 'reminding' ? '点击查看' : systemTimerState.stand.phase === 'quiet' ? '免打扰' : systemTimerState.stand.phase === 'paused' ? '已暂停' : formatCountdown(systemTimerState.stand.remainingSec) }}</strong>
          </button>
        </section>

        <section v-if="!sidebarCollapsed" class="sidebar-local-ip" aria-label="本机 IPv4 地址">
          <div>
            <small>局域网 IPv4</small>
            <strong v-for="item in localIpv4.lan" :key="`lan-${item.name}-${item.address}`" :title="`${item.name} · 点击复制`" @click="copyLocalIpv4(item.address)">{{ item.address }}</strong>
            <span v-if="!localIpv4.lan.length">{{ localIpv4Message }}</span>
          </div>
          <div>
            <small>网线 IPv4</small>
            <strong v-for="item in localIpv4.wired" :key="`wired-${item.name}-${item.address}`" :title="`${item.name} · 点击复制`" @click="copyLocalIpv4(item.address)">{{ item.address }}</strong>
            <span v-if="!localIpv4.wired.length">未连接网线</span>
          </div>
        </section>

        <div class="sidebar-actions">
          <button type="button" title="打开系统监控" aria-label="打开系统监控" @click="openMonitor">
            <SvgIcon name="monitor" />
            <span>系统监控</span>
          </button>
          <button class="settings-action" type="button" title="管理大模型" aria-label="模型管理" @click="modelManagerOpen = true">
            <SvgIcon name="agent" />
            <span>模型管理</span>
          </button>
          <button class="settings-action" type="button" title="打开设置" aria-label="打开设置" @click="openSettings">
            <SvgIcon name="settings" />
            <span>设置</span>
          </button>
        </div>
      </aside>

      <section class="toolbox-content"><slot /></section>
    </div>

    <div v-if="settingsOpen" class="settings-backdrop" @click.self="settingsOpen = false">
      <section class="settings-dialog" role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <header>
          <div>
            <p>LOCALFORGE / PREFERENCES</p>
            <h2 id="settings-title">偏好设置</h2>
          </div>
          <button type="button" aria-label="关闭设置" @click="settingsOpen = false"><SvgIcon name="window-close" /></button>
        </header>

        <div class="settings-field">
          <span class="settings-field-label">外观主题</span>
          <div class="theme-segment" role="radiogroup" aria-label="外观主题">
            <button type="button" :class="{ active: settingsTheme === 'light' }" @click="selectSettingsTheme('light')">浅色</button>
            <button type="button" :class="{ active: settingsTheme === 'dark' }" @click="selectSettingsTheme('dark')">深色</button>
            <button type="button" :class="{ active: settingsTheme === 'system' }" @click="selectSettingsTheme('system')">跟随系统</button>
          </div>
        </div>

        <label>
          默认打开分类
          <select v-model="settingsDefaultCategory">
            <option v-for="category in categories" :key="category.id" :value="category.id">{{ category.label }}</option>
          </select>
        </label>

        <label>
          JSON 默认缩进
          <select v-model.number="settingsJsonIndent">
            <option :value="2">2 空格</option>
            <option :value="4">4 空格</option>
          </select>
        </label>

        <p>偏好设置仅保存在当前设备，外观主题会自动同步到监控中心与悬浮球。随时可按 Ctrl+K 打开全局命令面板。</p>

        <footer>
          <button type="button" @click="settingsOpen = false">取消</button>
          <button class="primary" type="button" @click="saveSettings">保存设置</button>
        </footer>
      </section>
    </div>

    <ModelManagerDialog v-if="modelManagerOpen" @close="modelManagerOpen = false" />
    <CommandPalette
      v-if="commandPaletteOpen"
      @close="commandPaletteOpen = false"
      @open-settings="openSettings"
      @open-models="modelManagerOpen = true"
      @open-monitor="openMonitor"
    />
  </main>
</template>
