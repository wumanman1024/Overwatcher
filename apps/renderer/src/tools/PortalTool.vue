<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import ToolboxPage from '../ToolboxPage.vue'
import SvgIcon from '../components/SvgIcon.vue'
import {
  isValidCategory,
  PORTAL_TOOLS,
  TOOL_CATEGORIES,
  type ToolCategory,
  type ToolView,
  useToolPreferences
} from '../tool-registry'

const route = useRoute()
const router = useRouter()
const { favoriteTools, recentTools, isFavorite, toggleFavorite, recordRecentTool } = useToolPreferences()

const savedCategory = localStorage.getItem('localforge:default-category')
const initialCategory: ToolCategory = isValidCategory(savedCategory) ? savedCategory : 'all'

const activeCategory = computed<ToolCategory>(() => {
  const category = route.query.category
  return isValidCategory(category) ? category : initialCategory
})

const portalTitle = computed(() => TOOL_CATEGORIES.find((category) => category.id === activeCategory.value)?.label ?? '全部工具')
const searchQuery = ref('')

const visiblePortalTools = computed(() => {
  const query = searchQuery.value.trim().toLowerCase()
  return PORTAL_TOOLS.filter(
    (tool) =>
      (activeCategory.value === 'all' || tool.category === activeCategory.value) &&
      (!query || `${tool.title} ${tool.description} ${tool.state} ${tool.id} ${tool.keywords ?? ''}`.toLowerCase().includes(query))
  )
})

const showQuickShelf = computed(
  () => activeCategory.value === 'all' && !searchQuery.value.trim() && (favoriteTools.value.length > 0 || recentTools.value.length > 0)
)

const openTool = (tool: ToolView) => {
  recordRecentTool(tool)
  void router.push({ name: tool })
}
</script>

<template>
  <ToolboxPage>
    <header class="toolbox-heading portal-heading">
      <div>
        <p>LOCALFORGE / TOOL PORTAL</p>
        <h2>
          {{ portalTitle }}
          <em class="portal-count-badge">{{ visiblePortalTools.length }}</em>
        </h2>
        <span>本地优先的开发者工具箱 — 按 Ctrl+K 随时快速检索跳转，点击星标固定常用工具。</span>
      </div>
      <label class="portal-search">
        <span class="visually-hidden">搜索当前分类的工具</span>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="10.5" cy="10.5" r="6.5" />
          <path d="m15.5 15.5 4.5 4.5" />
        </svg>
        <input v-model="searchQuery" type="search" placeholder="筛选当前分类的工具…" />
      </label>
    </header>

    <section v-if="showQuickShelf" class="portal-quick-shelf" aria-label="快捷入口">
      <div v-if="favoriteTools.length" class="quick-group">
        <div class="quick-group-header">
          <span class="quick-group-title">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.4l2.65 5.37 5.93.86-4.29 4.18 1.01 5.91L12 16.93l-5.3 2.79 1.01-5.91-4.29-4.18 5.93-.86L12 3.4z" fill="currentColor" /></svg>
            常用收藏
          </span>
          <small>{{ favoriteTools.length }} 项</small>
        </div>
        <div class="quick-pills">
          <button
            v-for="tool in favoriteTools"
            :key="`fav-${tool.id}`"
            type="button"
            class="quick-pill"
            @click="openTool(tool.id)"
          >
            <i class="quick-pill-icon" :class="`portal-category-${tool.category}`">
              <SvgIcon :name="`tool-${tool.id}`" />
            </i>
            <span>{{ tool.title }}</span>
          </button>
        </div>
      </div>

      <div v-if="recentTools.length" class="quick-group">
        <div class="quick-group-header">
          <span class="quick-group-title">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8m0-5v5h5M12 7v5l3 2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
            最近使用
          </span>
          <small>最近 {{ recentTools.length }} 项</small>
        </div>
        <div class="quick-pills">
          <button
            v-for="tool in recentTools"
            :key="`recent-${tool.id}`"
            type="button"
            class="quick-pill"
            @click="openTool(tool.id)"
          >
            <i class="quick-pill-icon" :class="`portal-category-${tool.category}`">
              <SvgIcon :name="`tool-${tool.id}`" />
            </i>
            <span>{{ tool.title }}</span>
          </button>
        </div>
      </div>
    </section>

    <section class="portal-list" :aria-label="`${portalTitle}列表`">
      <div
        v-for="tool in visiblePortalTools"
        :key="tool.id"
        class="portal-item"
        role="button"
        tabindex="0"
        @click="openTool(tool.id)"
        @keydown.enter.prevent="openTool(tool.id)"
        @keydown.space.prevent="openTool(tool.id)"
      >
        <i class="portal-icon" :class="[`portal-icon-${tool.id}`, `portal-category-${tool.category}`]">
          <SvgIcon :name="`tool-${tool.id}`" />
        </i>
        <span class="portal-copy">
          <em>{{ tool.state }}</em>
          <strong>{{ tool.title }}</strong>
          <small>{{ tool.description }}</small>
        </span>
        <span class="portal-item-actions">
          <button
            type="button"
            class="portal-fav-btn"
            :class="{ active: isFavorite(tool.id) }"
            :title="isFavorite(tool.id) ? '取消收藏' : '加入收藏'"
            :aria-label="isFavorite(tool.id) ? `取消收藏${tool.title}` : `收藏${tool.title}`"
            @click.stop="toggleFavorite(tool.id)"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path
                d="M12 3.4l2.65 5.37 5.93.86-4.29 4.18 1.01 5.91L12 16.93l-5.3 2.79 1.01-5.91-4.29-4.18 5.93-.86L12 3.4z"
                :fill="isFavorite(tool.id) ? 'currentColor' : 'none'"
                stroke="currentColor"
                stroke-width="1.8"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </button>
          <span class="portal-chevron" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
          </span>
        </span>
      </div>
      <p v-if="!visiblePortalTools.length" class="portal-empty" role="status">
        {{ searchQuery.trim() ? '没有找到匹配的工具，请尝试其他关键词。' : '该分类暂时没有可用工具。' }}
      </p>
    </section>
  </ToolboxPage>
</template>
