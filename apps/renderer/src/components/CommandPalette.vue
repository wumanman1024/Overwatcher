<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import SvgIcon from './SvgIcon.vue'
import { PORTAL_TOOLS, type PortalToolItem, useToolPreferences } from '../tool-registry'
import { useTheme } from '../use-theme'

interface CommandAction {
  kind: 'action'
  id: string
  title: string
  subtitle: string
  icon: string
  shortcut?: string
  run: () => void
}

interface ToolCommand {
  kind: 'tool'
  id: string
  tool: PortalToolItem
  favorite: boolean
}

type PaletteItem = ToolCommand | CommandAction

const emit = defineEmits<{
  close: []
  'open-settings': []
  'open-models': []
  'open-monitor': []
}>()

const router = useRouter()
const { isDark, toggleTheme } = useTheme()
const { isFavorite, recentIds, recordRecentTool } = useToolPreferences()

const query = ref('')
const activeIndex = ref(0)
const inputRef = ref<HTMLInputElement | null>(null)
const listRef = ref<HTMLElement | null>(null)

const quickActions = computed<CommandAction[]>(() => [
  {
    kind: 'action',
    id: 'action-theme',
    title: isDark.value ? '切换为浅色主题' : '切换为深色主题',
    subtitle: '立即切换全局界面外观并跨窗口同步',
    icon: 'palette',
    run: () => {
      toggleTheme()
      emit('close')
    }
  },
  {
    kind: 'action',
    id: 'action-monitor',
    title: '打开硬件监控中心',
    subtitle: '查看 CPU、内存、显卡、磁盘与网络实时监控',
    icon: 'monitor',
    run: () => {
      emit('open-monitor')
      emit('close')
    }
  },
  {
    kind: 'action',
    id: 'action-models',
    title: '管理大模型配置',
    subtitle: '配置 OpenAI 兼容服务地址、API Key 与默认模型',
    icon: 'agent',
    run: () => {
      emit('open-models')
      emit('close')
    }
  },
  {
    kind: 'action',
    id: 'action-settings',
    title: '打开偏好设置',
    subtitle: '外观主题、默认工具分类与 JSON 缩进设置',
    icon: 'settings',
    run: () => {
      emit('open-settings')
      emit('close')
    }
  }
])

const filteredItems = computed<PaletteItem[]>(() => {
  const q = query.value.trim().toLowerCase()
  const recentOrder = new Map(recentIds.value.map((id, idx) => [id, idx]))

  const matchedTools = PORTAL_TOOLS.filter((tool) => {
    if (!q) return true
    const haystack = `${tool.title} ${tool.description} ${tool.state} ${tool.id} ${tool.keywords ?? ''}`.toLowerCase()
    return haystack.includes(q)
  })
    .sort((a, b) => {
      const favDiff = Number(isFavorite(b.id)) - Number(isFavorite(a.id))
      if (favDiff !== 0) return favDiff
      const aRec = recentOrder.has(a.id) ? recentOrder.get(a.id)! : 999
      const bRec = recentOrder.has(b.id) ? recentOrder.get(b.id)! : 999
      return aRec - bRec
    })
    .map<ToolCommand>((tool) => ({
      kind: 'tool',
      id: `tool-${tool.id}`,
      tool,
      favorite: isFavorite(tool.id)
    }))

  const matchedActions = quickActions.value.filter((action) => {
    if (!q) return true
    return `${action.title} ${action.subtitle}`.toLowerCase().includes(q)
  })

  return q ? [...matchedTools, ...matchedActions] : [...matchedTools.slice(0, 12), ...matchedActions]
})

watch(query, () => {
  activeIndex.value = 0
})

watch(activeIndex, async () => {
  await nextTick()
  const el = listRef.value?.querySelector<HTMLElement>('[data-active="true"]')
  el?.scrollIntoView({ block: 'nearest' })
})

const executeItem = (item: PaletteItem | undefined) => {
  if (!item) return
  if (item.kind === 'tool') {
    recordRecentTool(item.tool.id)
    void router.push({ name: item.tool.id })
    emit('close')
    return
  }
  item.run()
}

const handleKeydown = (event: KeyboardEvent) => {
  if (event.key === 'Escape') {
    event.preventDefault()
    emit('close')
    return
  }
  if (!filteredItems.value.length) return
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    activeIndex.value = (activeIndex.value + 1) % filteredItems.value.length
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    activeIndex.value = (activeIndex.value - 1 + filteredItems.value.length) % filteredItems.value.length
  } else if (event.key === 'Enter') {
    event.preventDefault()
    executeItem(filteredItems.value[activeIndex.value])
  }
}

onMounted(async () => {
  window.addEventListener('keydown', handleKeydown)
  await nextTick()
  inputRef.value?.focus()
})

onUnmounted(() => {
  window.removeEventListener('keydown', handleKeydown)
})
</script>

<template>
  <div class="cmd-backdrop" @click.self="emit('close')">
    <section class="cmd-dialog" role="dialog" aria-modal="true" aria-label="全局命令面板">
      <div class="cmd-search-bar">
        <svg class="cmd-search-icon" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="10.5" cy="10.5" r="6.5" />
          <path d="m15.5 15.5 4.5 4.5" />
        </svg>
        <input
          ref="inputRef"
          v-model="query"
          type="text"
          placeholder="搜索任意工具、功能或快捷指令…"
          autocomplete="off"
          spellcheck="false"
        />
        <kbd class="cmd-kbd">ESC</kbd>
      </div>

      <div ref="listRef" class="cmd-list" role="listbox">
        <template v-if="filteredItems.length">
          <button
            v-for="(item, index) in filteredItems"
            :key="item.id"
            type="button"
            class="cmd-item"
            :class="{ active: index === activeIndex }"
            :data-active="index === activeIndex"
            role="option"
            :aria-selected="index === activeIndex"
            @mouseenter="activeIndex = index"
            @click="executeItem(item)"
          >
            <template v-if="item.kind === 'tool'">
              <i class="cmd-item-icon" :class="`portal-category-${item.tool.category}`">
                <SvgIcon :name="`tool-${item.tool.id}`" />
              </i>
              <span class="cmd-item-copy">
                <strong>
                  {{ item.tool.title }}
                  <em v-if="item.favorite" class="cmd-star" title="已收藏">★</em>
                </strong>
                <small>{{ item.tool.description }}</small>
              </span>
              <span class="cmd-item-tag">{{ item.tool.state }}</span>
            </template>
            <template v-else>
              <i class="cmd-item-icon cmd-action-icon">
                <SvgIcon :name="item.icon" />
              </i>
              <span class="cmd-item-copy">
                <strong>{{ item.title }}</strong>
                <small>{{ item.subtitle }}</small>
              </span>
              <span class="cmd-item-tag">快捷操作</span>
            </template>
          </button>
        </template>
        <p v-else class="cmd-empty">未找到与「{{ query }}」匹配的工具或指令</p>
      </div>

      <footer class="cmd-footer">
        <span><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
        <span><kbd>Enter</kbd> 打开</span>
        <span><kbd>ESC</kbd> 关闭</span>
        <span class="cmd-footer-count">共 {{ filteredItems.length }} 项</span>
      </footer>
    </section>
  </div>
</template>
