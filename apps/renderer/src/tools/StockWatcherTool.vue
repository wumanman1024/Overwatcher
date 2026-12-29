<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import ToolboxPage from '../ToolboxPage.vue'
import { confirmAction } from '../confirm-dialog'
import { useModels } from '../use-models'
import { parseStockAdviceMarkdown } from './stock-markdown'
import {
  buildEastMoneyChartUrl,
  calculateHoldingMetrics,
  DEFAULT_STOCK_WATCHER_SETTINGS,
  getAvailableSellQuantity,
  inferEastMoneyMarket,
  normalizeStockCode,
  type StockHolding,
  type StockHoldingInput,
  type StockMarket,
  type StockSearchItem,
  type StockWatcherSettings,
  type StockWatcherState
} from '@localforge/shared/stock-watcher'

const route = useRoute()
const router = useRouter()
const { models, activeModel } = useModels()

const state = ref<StockWatcherState>({
  running: false,
  inTradingHours: false,
  marketIndices: [],
  holdings: [],
  quotes: {},
  messagesByHolding: {},
  unreadByHolding: {},
  busyByHolding: {},
  replayByHolding: {},
  liveStatusByHolding: {},
  tradesByHolding: {},
  reviewByHolding: {},
  settings: { ...DEFAULT_STOCK_WATCHER_SETTINGS }
})

const selectedHoldingId = ref<string>('')
const showChart = ref(true)
const input = ref('')
const transcriptEl = ref<HTMLElement>()
const refreshingQuotes = ref(false)
const savingHolding = ref(false)
const bridgeError = ref('')

// 添加/编辑持仓弹窗
const holdingDialogOpen = ref(false)
const editingHoldingId = ref<string | undefined>(undefined)
const searchKeyword = ref('')
const searchResults = ref<StockSearchItem[]>([])
const searching = ref(false)
let searchTimer: ReturnType<typeof setTimeout> | undefined

const holdingForm = ref<{
  code: string
  name: string
  market: StockMarket
  costPrice: string
  quantity: string
  takeProfitPrice: string
  stopLossPrice: string
  minuteChangeThreshold: string
  dailyChangeThreshold: string
  notes: string
  enabled: boolean
}>({
  code: '',
  name: '',
  market: 0,
  costPrice: '',
  quantity: '100',
  takeProfitPrice: '',
  stopLossPrice: '',
  minuteChangeThreshold: '',
  dailyChangeThreshold: '',
  notes: '',
  enabled: true
})

// 盯盘规则弹窗
const settingsDialogOpen = ref(false)
const settingsForm = ref<StockWatcherSettings>({ ...DEFAULT_STOCK_WATCHER_SETTINGS })

// 日内记账弹窗（T+1 联动）
const tradeDialogOpen = ref(false)
const savingTrade = ref(false)
const tradeForm = ref<{
  side: 'buy' | 'sell'
  price: string
  quantity: string
  note: string
}>({
  side: 'sell',
  price: '',
  quantity: '100',
  note: ''
})

let unsubscribeState: (() => void) | undefined

const quickPrompts = [
  '现在适合做 T 吗？给具体点位思路',
  '帮我评估止盈止损位怎么设更合理',
  '结合当前分时量价，分析短线强弱与风险',
  '如果尾盘走弱，应该减仓还是继续拿？'
]

const selectedHolding = computed(() =>
  state.value.holdings.find((h) => h.id === selectedHoldingId.value) ?? null
)
const selectedQuote = computed(() =>
  selectedHolding.value ? state.value.quotes[selectedHolding.value.id] : undefined
)
const selectedMetrics = computed(() =>
  selectedHolding.value ? calculateHoldingMetrics(selectedHolding.value, selectedQuote.value) : null
)
const selectedMessages = computed(() =>
  selectedHolding.value ? state.value.messagesByHolding[selectedHolding.value.id] ?? [] : []
)
const selectedBusy = computed(() =>
  selectedHolding.value ? Boolean(state.value.busyByHolding[selectedHolding.value.id]) : false
)
const selectedReplay = computed(() =>
  selectedHolding.value ? state.value.replayByHolding?.[selectedHolding.value.id] : undefined
)
const selectedLiveStatus = computed(() =>
  selectedHolding.value ? state.value.liveStatusByHolding?.[selectedHolding.value.id] : undefined
)
const selectedAvailableSell = computed(() =>
  selectedHolding.value ? getAvailableSellQuantity(selectedHolding.value) : 0
)
const chartUrl = computed(() =>
  selectedHolding.value ? buildEastMoneyChartUrl(selectedHolding.value.code, selectedHolding.value.market) : ''
)

const portfolioSummary = computed(() => {
  let marketValue = 0
  let costValue = 0
  let todayProfit = 0
  for (const holding of state.value.holdings) {
    const m = calculateHoldingMetrics(holding, state.value.quotes[holding.id])
    marketValue += m.marketValue
    costValue += m.costValue
    todayProfit += m.todayProfit
  }
  const profit = marketValue - costValue
  const profitPercent = costValue > 0 ? (profit / costValue) * 100 : 0
  return { marketValue, costValue, profit, profitPercent, todayProfit }
})

const activeModelLabel = computed(() => {
  if (state.value.settings.modelId) {
    const found = models.value.find((m) => m.id === state.value.settings.modelId)
    if (found) return found.name
  }
  return activeModel.value ? `跟随默认（${activeModel.value.name}）` : '未配置模型'
})

const scrollToBottom = () =>
  nextTick(() => {
    if (transcriptEl.value) transcriptEl.value.scrollTop = transcriptEl.value.scrollHeight
  })

function syncSelectedHolding(preferredId?: string) {
  const holdings = state.value.holdings
  if (!holdings.length) {
    selectedHoldingId.value = ''
    window.stockWatcher?.setActiveHolding(null)
    return
  }
  if (preferredId && holdings.some((h) => h.id === preferredId)) {
    selectedHoldingId.value = preferredId
  } else if (!holdings.some((h) => h.id === selectedHoldingId.value)) {
    selectedHoldingId.value = holdings[0].id
  }
  window.stockWatcher?.setActiveHolding(selectedHoldingId.value || null)
}

function selectHolding(id: string) {
  selectedHoldingId.value = id
  window.stockWatcher?.setActiveHolding(id)
  void window.stockWatcher?.markRead(id)
  void scrollToBottom()
}

watch(
  () => route.query.holdingId,
  (holdingId) => {
    if (typeof holdingId === 'string' && holdingId) {
      syncSelectedHolding(holdingId)
    }
  }
)

watch(
  () => selectedMessages.value.length,
  () => { void scrollToBottom() }
)

watch(
  () => selectedMessages.value[selectedMessages.value.length - 1]?.content,
  () => { void scrollToBottom() }
)

onMounted(async () => {
  if (!window.stockWatcher) {
    bridgeError.value = '盯盘组件未加载，请重启应用。'
    return
  }
  unsubscribeState = window.stockWatcher.subscribe((next) => {
    state.value = next
    syncSelectedHolding()
  })
  try {
    state.value = await window.stockWatcher.getState()
    const queryId = typeof route.query.holdingId === 'string' ? route.query.holdingId : undefined
    syncSelectedHolding(queryId)
    if (state.value.holdings.length && !Object.keys(state.value.quotes).length) {
      void refreshQuotes()
    }
  } catch (error) {
    bridgeError.value = error instanceof Error ? error.message : String(error)
  }
  void scrollToBottom()
})

onBeforeUnmount(() => {
  unsubscribeState?.()
  window.stockWatcher?.setActiveHolding(null)
  if (searchTimer) clearTimeout(searchTimer)
})

async function toggleRunning() {
  if (!window.stockWatcher) return
  if (!state.value.holdings.length && !state.value.running) {
    ElMessage.warning('请先添加至少一只持仓股票')
    openAddDialog()
    return
  }
  try {
    state.value = state.value.running
      ? await window.stockWatcher.stop()
      : await window.stockWatcher.start()
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '切换盯盘状态失败')
  }
}

async function refreshQuotes() {
  if (!window.stockWatcher || refreshingQuotes.value) return
  refreshingQuotes.value = true
  try {
    state.value = await window.stockWatcher.refreshQuotes()
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '刷新行情失败')
  } finally {
    refreshingQuotes.value = false
  }
}

async function analyzeSelected() {
  if (!window.stockWatcher || !selectedHolding.value || selectedBusy.value) return
  try {
    await window.stockWatcher.analyzeNow(selectedHolding.value.id)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '分析失败')
  }
}

async function toggleReplaySelected() {
  if (!window.stockWatcher || !selectedHolding.value) return
  try {
    if (selectedReplay.value?.running) {
      await window.stockWatcher.stopReplay(selectedHolding.value.id)
      ElMessage.info('已停止今日走势回放测试')
    } else {
      await window.stockWatcher.startReplay(selectedHolding.value.id)
      ElMessage.success('已筛出今日重点时刻，每 30 秒推送一个重点时刻分析（平淡时段自动跳过）')
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '启动走势回放测试失败')
  }
}

function openTradeDialog() {
  if (!selectedHolding.value) return
  const q = selectedQuote.value
  tradeForm.value = {
    side: selectedAvailableSell.value > 0 ? 'sell' : 'buy',
    price: q && q.price > 0 ? q.price.toFixed(q.precision) : String(selectedHolding.value.costPrice),
    quantity: String(Math.min(100, selectedAvailableSell.value > 0 ? selectedAvailableSell.value : 100)),
    note: ''
  }
  tradeDialogOpen.value = true
}

async function submitTrade() {
  if (!window.stockWatcher || !selectedHolding.value || savingTrade.value) return
  savingTrade.value = true
  try {
    await window.stockWatcher.recordTrade(selectedHolding.value.id, {
      side: tradeForm.value.side,
      price: Number(tradeForm.value.price),
      quantity: Math.floor(Number(tradeForm.value.quantity)),
      note: tradeForm.value.note.trim() || undefined
    })
    tradeDialogOpen.value = false
    ElMessage.success('已记录交易并更新动态成本与 T+1 可卖股数')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '记账失败')
  } finally {
    savingTrade.value = false
  }
}

async function generateReviewSelected() {
  if (!window.stockWatcher || !selectedHolding.value || selectedBusy.value) return
  try {
    await window.stockWatcher.generateReview(selectedHolding.value.id)
    ElMessage.success('已生成收盘复盘与明日预案，次日盯盘将自动带入参考')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '生成复盘失败')
  }
}

function fmtFlow(amount?: number): string {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return '—'
  const sign = amount > 0 ? '+' : amount < 0 ? '-' : ''
  const abs = Math.abs(amount)
  if (abs >= 1e8) return `${sign}${(abs / 1e8).toFixed(2)}亿`
  if (abs >= 1e4) return `${sign}${(abs / 1e4).toFixed(1)}万`
  return `${sign}${abs.toFixed(0)}`
}

async function sendPrompt(text?: string) {
  if (!window.stockWatcher || !selectedHolding.value || selectedBusy.value) return
  const content = (text ?? input.value).trim()
  if (!content) return
  if (!text) input.value = ''
  try {
    await window.stockWatcher.sendMessage(selectedHolding.value.id, content)
  } catch (error) {
    if (!text) input.value = content
    ElMessage.error(error instanceof Error ? error.message : '发送失败')
  }
}

function onComposerKeydown(event: KeyboardEvent) {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    void sendPrompt()
  }
}

async function clearSelectedMessages() {
  if (!window.stockWatcher || !selectedHolding.value || !selectedMessages.value.length || selectedBusy.value) return
  if (!(await confirmAction(`清空「${selectedHolding.value.name}」的对话记录？此操作无法撤销。`, '清空对话'))) return
  await window.stockWatcher.clearMessages(selectedHolding.value.id)
}

async function openEastMoneyExternal(holding: StockHolding) {
  if (!window.stockWatcher) return
  try {
    await window.stockWatcher.openExternal(holding.code, holding.market)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '打开东方财富页面失败')
  }
}

async function onModelChange(modelId: string) {
  if (!window.stockWatcher) return
  await window.stockWatcher.updateSettings({ modelId })
}

function openAddDialog() {
  editingHoldingId.value = undefined
  searchKeyword.value = ''
  searchResults.value = []
  holdingForm.value = {
    code: '',
    name: '',
    market: 0,
    costPrice: '',
    quantity: '100',
    takeProfitPrice: '',
    stopLossPrice: '',
    minuteChangeThreshold: '',
    dailyChangeThreshold: '',
    notes: '',
    enabled: true
  }
  holdingDialogOpen.value = true
}

function openEditDialog(holding: StockHolding) {
  editingHoldingId.value = holding.id
  searchKeyword.value = ''
  searchResults.value = []
  holdingForm.value = {
    code: holding.code,
    name: holding.name,
    market: holding.market,
    costPrice: String(holding.costPrice),
    quantity: String(holding.quantity),
    takeProfitPrice: holding.takeProfitPrice ? String(holding.takeProfitPrice) : '',
    stopLossPrice: holding.stopLossPrice ? String(holding.stopLossPrice) : '',
    minuteChangeThreshold: holding.minuteChangeThreshold ? String(holding.minuteChangeThreshold) : '',
    dailyChangeThreshold: holding.dailyChangeThreshold ? String(holding.dailyChangeThreshold) : '',
    notes: holding.notes ?? '',
    enabled: holding.enabled
  }
  holdingDialogOpen.value = true
}

function onSearchInput() {
  if (searchTimer) clearTimeout(searchTimer)
  const keyword = searchKeyword.value.trim()
  if (!keyword) {
    searchResults.value = []
    return
  }
  searchTimer = setTimeout(async () => {
    if (!window.stockWatcher) return
    searching.value = true
    try {
      searchResults.value = await window.stockWatcher.search(keyword)
    } catch {
      searchResults.value = []
    } finally {
      searching.value = false
    }
  }, 260)
}

function pickSearchItem(item: StockSearchItem) {
  holdingForm.value.code = item.code
  holdingForm.value.name = item.name
  holdingForm.value.market = item.market
  searchKeyword.value = ''
  searchResults.value = []
}

function onCodeBlur() {
  const code = normalizeStockCode(holdingForm.value.code)
  holdingForm.value.code = code
  if (code.length === 6) {
    holdingForm.value.market = inferEastMoneyMarket(code)
  }
}

async function submitHolding() {
  if (!window.stockWatcher || savingHolding.value) return
  const payload: StockHoldingInput = {
    code: normalizeStockCode(holdingForm.value.code),
    name: holdingForm.value.name.trim(),
    market: holdingForm.value.market,
    costPrice: Number(holdingForm.value.costPrice),
    quantity: Math.floor(Number(holdingForm.value.quantity)),
    takeProfitPrice: holdingForm.value.takeProfitPrice ? Number(holdingForm.value.takeProfitPrice) : null,
    stopLossPrice: holdingForm.value.stopLossPrice ? Number(holdingForm.value.stopLossPrice) : null,
    minuteChangeThreshold: holdingForm.value.minuteChangeThreshold ? Number(holdingForm.value.minuteChangeThreshold) : null,
    dailyChangeThreshold: holdingForm.value.dailyChangeThreshold ? Number(holdingForm.value.dailyChangeThreshold) : null,
    notes: holdingForm.value.notes.trim(),
    enabled: holdingForm.value.enabled
  }
  savingHolding.value = true
  try {
    const saved = await window.stockWatcher.saveHolding(payload, editingHoldingId.value)
    holdingDialogOpen.value = false
    selectHolding(saved.id)
    ElMessage.success(editingHoldingId.value ? '持仓已更新' : '持仓已添加')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存持仓失败')
  } finally {
    savingHolding.value = false
  }
}

async function toggleHoldingEnabled(holding: StockHolding) {
  if (!window.stockWatcher) return
  await window.stockWatcher.saveHolding(
    {
      code: holding.code,
      name: holding.name,
      market: holding.market,
      costPrice: holding.costPrice,
      quantity: holding.quantity,
      takeProfitPrice: holding.takeProfitPrice ?? null,
      stopLossPrice: holding.stopLossPrice ?? null,
      minuteChangeThreshold: holding.minuteChangeThreshold ?? null,
      dailyChangeThreshold: holding.dailyChangeThreshold ?? null,
      notes: holding.notes ?? '',
      enabled: !holding.enabled
    },
    holding.id
  )
}

async function deleteHolding(holding: StockHolding) {
  if (!window.stockWatcher) return
  if (!(await confirmAction(`确定移除「${holding.name}（${holding.code}）」及其全部对话记录？`, '移除持仓'))) return
  await window.stockWatcher.removeHolding(holding.id)
  ElMessage.success('已移除持仓')
}

function openSettingsDialog() {
  settingsForm.value = { ...state.value.settings }
  settingsDialogOpen.value = true
}

async function submitSettings() {
  if (!window.stockWatcher) return
  await window.stockWatcher.updateSettings(settingsForm.value)
  settingsDialogOpen.value = false
  ElMessage.success('盯盘规则已保存')
}

async function copyText(content: string) {
  try {
    await navigator.clipboard.writeText(content)
    ElMessage.success({ message: '已复制建议内容', duration: 1500 })
  } catch {
    ElMessage.error('复制失败')
  }
}

function priceClass(value: number | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) < 1e-6) return 'flat'
  return value > 0 ? 'up' : 'down'
}

function fmtSigned(value: number | undefined, digits = 2, suffix = ''): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  const sign = value > 0 ? '+' : ''
  return `${sign}${value.toFixed(digits)}${suffix}`
}

function fmtMoney(value: number): string {
  if (!Number.isFinite(value)) return '—'
  return value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

function fmtTime(ts?: number): string {
  if (!ts) return '—'
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function triggerBadgeClass(type: string): string {
  if (type === 'stop-loss' || type === 'minute-drop' || type === 'daily-drop' || type === 'breakdown-low' || type === 'cross-vwap-down') {
    return 'badge-down'
  }
  if (type === 'take-profit' || type === 'minute-surge' || type === 'daily-surge' || type === 'breakout-high' || type === 'cross-vwap-up' || type === 'volume-spike') {
    return 'badge-up'
  }
  return 'badge-info'
}
</script>

<template>
  <ToolboxPage>
    <header class="toolbox-heading sw-heading">
      <div>
        <p>智能体 / MARKET ADVISOR</p>
        <h2>盯盘参谋</h2>
        <span>每 30 秒结合前几日 K 线支撑压力与东方财富实时分时，按个股独立窗口给出操作建议。</span>
      </div>
      <div class="sw-heading-actions">
        <button class="back-button" @click="router.push({ name: 'portal', query: { category: 'agent' } })">‹ 返回工具列表</button>
      </div>
    </header>

    <p v-if="bridgeError" class="sw-banner error">{{ bridgeError }}</p>

    <section class="sw-toolbar" aria-label="盯盘控制栏">
      <div class="sw-status-group">
        <span class="sw-status-pill" :class="{ running: state.running }">
          <i />{{ state.running ? '后台盯盘运行中' : '盯盘已暂停' }}
        </span>
        <span class="sw-meta-tag" :class="{ trading: state.inTradingHours }">
          {{ state.inTradingHours ? '交易时段内' : '非交易时段' }}
        </span>
        <span v-if="state.lastPollAt" class="sw-meta-text">行情更新 {{ fmtTime(state.lastPollAt) }}</span>
        <span v-if="state.lastError" class="sw-meta-error" :title="state.lastError">行情异常：{{ state.lastError }}</span>
        <div v-if="state.marketIndices?.length" class="sw-indices-strip" aria-label="大盘指数">
          <span v-for="idx in state.marketIndices" :key="idx.code" class="sw-index-item">
            <small>{{ idx.name.replace('指数', '').replace('成指', '') }}</small>
            <strong :class="priceClass(idx.changePercent)">{{ fmtSigned(idx.changePercent, 2, '%') }}</strong>
          </span>
        </div>
      </div>

      <div class="sw-controls-group">
        <label class="sw-model-select" :title="`当前模型：${activeModelLabel}`">
          <span>模型</span>
          <select :value="state.settings.modelId" @change="onModelChange(($event.target as HTMLSelectElement).value)">
            <option value="">跟随默认{{ activeModel ? `（${activeModel.name}）` : '' }}</option>
            <option v-for="model in models" :key="model.id" :value="model.id">{{ model.name }}</option>
          </select>
        </label>
        <button type="button" :disabled="refreshingQuotes || !state.holdings.length" @click="refreshQuotes">
          {{ refreshingQuotes ? '刷新中…' : '刷新行情' }}
        </button>
        <button type="button" @click="openSettingsDialog">盯盘规则</button>
        <button type="button" class="sw-toggle-btn" :class="{ active: state.running }" @click="toggleRunning">
          {{ state.running ? '暂停盯盘' : '开始盯盘' }}
        </button>
      </div>
    </section>

    <div class="sw-workspace">
      <!-- 左栏：持仓汇总 + 个股列表 + 东方财富分时图 -->
      <aside class="sw-left">
        <div class="sw-summary">
          <div class="sw-summary-card">
            <small>持仓总市值</small>
            <strong>¥{{ fmtMoney(portfolioSummary.marketValue) }}</strong>
          </div>
          <div class="sw-summary-card">
            <small>当日盈亏</small>
            <strong :class="priceClass(portfolioSummary.todayProfit)">
              {{ fmtSigned(portfolioSummary.todayProfit, 2) }}
            </strong>
          </div>
          <div class="sw-summary-card">
            <small>累计浮盈亏</small>
            <strong :class="priceClass(portfolioSummary.profit)">
              {{ fmtSigned(portfolioSummary.profit, 2) }}
              <small>({{ fmtSigned(portfolioSummary.profitPercent, 2, '%') }})</small>
            </strong>
          </div>
        </div>

        <div class="sw-list-header">
          <strong>我的持仓（{{ state.holdings.length }}）</strong>
          <button type="button" class="primary" @click="openAddDialog">+ 添加持仓</button>
        </div>

        <div class="sw-holding-list" role="listbox" aria-label="持仓个股列表">
          <div v-if="!state.holdings.length" class="sw-empty-holdings">
            <p>还没有录入持仓</p>
            <small>点击右上角「添加持仓」，输入 6 位 A 股/ETF 代码或名称即可开始盯盘。</small>
          </div>

          <article
            v-for="holding in state.holdings"
            :key="holding.id"
            class="sw-holding-card"
            :class="{ selected: holding.id === selectedHoldingId, disabled: !holding.enabled }"
            @click="selectHolding(holding.id)"
          >
            <div class="sw-holding-top">
              <div class="sw-holding-name">
                <strong>{{ holding.name }}</strong>
                <span class="sw-code">{{ holding.code }}</span>
                <span class="sw-market-tag">{{ holding.market === 1 ? '沪' : '深' }}</span>
                <span v-if="!holding.enabled" class="sw-muted-tag">已暂停</span>
                <span v-if="state.unreadByHolding[holding.id]" class="sw-unread-badge">
                  {{ state.unreadByHolding[holding.id] }}
                </span>
              </div>
              <div class="sw-holding-price" :class="priceClass(state.quotes[holding.id]?.changePercent)">
                <strong>
                  {{
                    state.quotes[holding.id]
                      ? state.quotes[holding.id].suspended
                        ? '停牌'
                        : state.quotes[holding.id].price.toFixed(state.quotes[holding.id].precision)
                      : '—'
                  }}
                </strong>
                <span>{{ fmtSigned(state.quotes[holding.id]?.changePercent, 2, '%') }}</span>
              </div>
            </div>

            <div class="sw-holding-mid">
              <span>{{ holding.quantity }}股 · 成本 {{ holding.costPrice }}</span>
              <span :class="priceClass(calculateHoldingMetrics(holding, state.quotes[holding.id]).profit)">
                盈亏 {{ fmtSigned(calculateHoldingMetrics(holding, state.quotes[holding.id]).profit, 2) }}
                ({{ fmtSigned(calculateHoldingMetrics(holding, state.quotes[holding.id]).profitPercent, 2, '%') }})
              </span>
            </div>

            <div class="sw-holding-bottom">
              <div class="sw-targets">
                <span
                  v-if="holding.takeProfitPrice"
                  class="sw-target-chip tp"
                  :class="{ hit: state.quotes[holding.id] && state.quotes[holding.id].price >= holding.takeProfitPrice }"
                >
                  止盈 {{ holding.takeProfitPrice }}
                </span>
                <span
                  v-if="holding.stopLossPrice"
                  class="sw-target-chip sl"
                  :class="{ hit: state.quotes[holding.id] && state.quotes[holding.id].price > 0 && state.quotes[holding.id].price <= holding.stopLossPrice }"
                >
                  止损 {{ holding.stopLossPrice }}
                </span>
              </div>
              <div class="sw-card-ops" @click.stop>
                <button type="button" @click="toggleHoldingEnabled(holding)">{{ holding.enabled ? '静默' : '启用' }}</button>
                <button type="button" @click="openEditDialog(holding)">编辑</button>
                <button type="button" class="sw-btn-danger" @click="deleteHolding(holding)">删除</button>
              </div>
            </div>
          </article>
        </div>

        <!-- 内嵌东方财富分时图 -->
        <section v-if="selectedHolding" class="sw-chart-panel">
          <header class="sw-chart-header">
            <strong>{{ selectedHolding.name }} 东方财富分时图</strong>
            <div>
              <button type="button" @click="openEastMoneyExternal(selectedHolding)">浏览器打开 ↗</button>
              <button type="button" @click="showChart = !showChart">{{ showChart ? '收起' : '展开' }}</button>
            </div>
          </header>
          <div v-if="showChart" class="sw-chart-body">
            <iframe
              :key="chartUrl"
              :src="chartUrl"
              :title="`${selectedHolding.name} 东方财富分时图`"
              frameborder="0"
              referrerpolicy="no-referrer"
            />
          </div>
        </section>
      </aside>

      <!-- 右栏：当前个股专属 AI 盯盘对话窗口 -->
      <section class="sw-right" aria-label="个股盯盘对话窗口">
        <div v-if="!selectedHolding" class="sw-empty-chat-shell">
          <strong>请选择或添加一只持仓股票</strong>
          <p>每只持仓拥有独立的 AI 盯盘对话窗口，上下文互不干扰；触发止盈/止损或分钟急涨急跌时，会自动在该股票窗口推送建议并弹出系统通知。</p>
          <button type="button" class="primary" @click="openAddDialog">+ 添加第一只持仓</button>
        </div>

        <template v-else>
          <header class="sw-chat-header">
            <div class="sw-chat-stock">
              <div class="sw-chat-title">
                <h3>{{ selectedHolding.name }}</h3>
                <span>{{ selectedHolding.code }}</span>
                <strong v-if="selectedQuote && !selectedQuote.suspended" :class="priceClass(selectedQuote.changePercent)">
                  {{ selectedQuote.price.toFixed(selectedQuote.precision) }}
                  ({{ fmtSigned(selectedQuote.changePercent, 2, '%') }})
                </strong>
                <span v-if="typeof selectedQuote?.oneMinuteChangePercent === 'number'" class="sw-speed-tag" :class="priceClass(selectedQuote.oneMinuteChangePercent)">
                  1m {{ fmtSigned(selectedQuote.oneMinuteChangePercent, 2, '%') }}
                </span>
              </div>
              <div v-if="selectedMetrics" class="sw-chat-sub">
                <span>持仓 {{ selectedHolding.quantity }} 股（可卖 {{ selectedAvailableSell }}）· 成本 {{ selectedHolding.costPrice }}</span>
                <span :class="priceClass(selectedMetrics.profit)">
                  {{ selectedMetrics.profit < 0 ? '浮亏' : '浮盈' }} {{ fmtSigned(selectedMetrics.profit, 2) }} ({{ fmtSigned(selectedMetrics.profitPercent, 2, '%') }})
                </span>
                <span v-if="selectedQuote?.orderBook?.sectorName">板块 {{ selectedQuote.orderBook.sectorName }}</span>
                <span v-if="typeof selectedQuote?.orderBook?.mainNetInflow === 'number'" :class="priceClass(selectedQuote.orderBook.mainNetInflow)">
                  主力 {{ fmtFlow(selectedQuote.orderBook.mainNetInflow) }}
                </span>
                <span v-if="selectedQuote?.announcements?.length" class="sw-ann-chip" :title="selectedQuote.announcements.map(a => `[${a.date}] ${a.title}`).join('\n')">
                  公告 {{ selectedQuote.announcements.length }}
                </span>
              </div>
            </div>

            <div class="sw-chat-actions">
              <span v-if="selectedReplay?.running" class="sw-replay-badge">
                回放 {{ selectedReplay.step }}/{{ selectedReplay.total }} · {{ selectedReplay.currentTime }}
              </span>
              <button type="button" @click="openTradeDialog">记一笔T</button>
              <button type="button" :disabled="selectedBusy" @click="generateReviewSelected">收盘复盘</button>
              <button
                type="button"
                class="sw-replay-btn"
                :class="{ active: selectedReplay?.running }"
                @click="toggleReplaySelected"
              >
                {{ selectedReplay?.running ? '停止回放' : '今日重点测试(30s)' }}
              </button>
              <button type="button" class="primary" :disabled="selectedBusy" @click="analyzeSelected">
                {{ selectedBusy ? '分析中…' : '立即分析' }}
              </button>
              <button type="button" :disabled="!selectedMessages.length || selectedBusy" @click="clearSelectedMessages">
                清空
              </button>
            </div>
          </header>

          <!-- 30 秒静默雷达状态条：平时只在这里安静刷新，不污染聊天流 -->
          <div v-if="selectedLiveStatus" class="sw-radar-bar" :class="{ alert: selectedLiveStatus.isKeyMoment }">
            <span class="sw-radar-dot" />
            <small>30s雷达 {{ fmtTime(selectedLiveStatus.checkedAt) }}</small>
            <span v-if="typeof selectedLiveStatus.thirtySecChangePercent === 'number'" :class="priceClass(selectedLiveStatus.thirtySecChangePercent)">
              最新30s {{ fmtSigned(selectedLiveStatus.thirtySecChangePercent, 2, '%') }}
            </span>
            <strong class="sw-radar-summary">{{ selectedLiveStatus.summary }}</strong>
          </div>

          <div ref="transcriptEl" class="sw-transcript" role="log" aria-live="polite">
            <div v-if="!selectedMessages.length" class="sw-chat-empty">
              <strong>{{ selectedHolding.name }} 专属盯盘窗口已就绪</strong>
              <span>开启顶部「开始盯盘」后，触及止盈止损、盘中异动或达到定时巡检周期时，AI 会在这里推送建议；你也可以随时点击「立即分析」或直接提问。</span>
            </div>

            <article
              v-for="msg in selectedMessages"
              :key="msg.id"
              :class="msg.compact ? 'sw-compact-row' : ['sw-msg', msg.role, msg.state]"
            >
              <template v-if="msg.compact">
                <span class="sw-compact-tag">{{ msg.triggerLabel || '状态' }}</span>
                <span class="sw-compact-text">{{ msg.content }}</span>
                <small class="sw-compact-time">{{ fmtTime(msg.createdAt) }}</small>
              </template>
              <template v-else>
                <div class="sw-msg-avatar">{{ msg.role === 'user' ? '我' : 'AI' }}</div>
                <div class="sw-msg-bubble">
                  <div class="sw-msg-meta">
                    <strong>{{ msg.role === 'user' ? '你' : `${selectedHolding.name} · 盯盘参谋` }}</strong>
                    <span v-if="msg.triggerLabel" class="sw-trigger-badge" :class="triggerBadgeClass(msg.triggerType)">
                      {{ msg.triggerLabel }}
                    </span>
                    <small>{{ fmtTime(msg.createdAt) }}</small>
                    <button v-if="msg.role === 'assistant' && msg.content" type="button" @click="copyText(msg.content)">复制</button>
                  </div>

                  <div v-if="msg.quoteSummary && msg.role === 'assistant'" class="sw-quote-strip">
                    <span>当时现价 {{ msg.quoteSummary.price }}</span>
                    <span :class="priceClass(msg.quoteSummary.changePercent)">当日 {{ fmtSigned(msg.quoteSummary.changePercent, 2, '%') }}</span>
                    <span :class="priceClass(msg.quoteSummary.profitPercent)">{{ msg.quoteSummary.profitPercent < 0 ? '浮亏' : '浮盈' }} {{ fmtSigned(msg.quoteSummary.profitPercent, 2, '%') }}</span>
                    <span v-if="typeof msg.quoteSummary.oneMinuteChangePercent === 'number'" :class="priceClass(msg.quoteSummary.oneMinuteChangePercent)">
                      1分钟 {{ fmtSigned(msg.quoteSummary.oneMinuteChangePercent, 2, '%') }}
                    </span>
                  </div>

                  <template v-if="msg.content">
                    <div v-if="msg.role === 'user'" class="sw-msg-content">{{ msg.content }}</div>
                    <div v-else class="sw-md-wrap">
                      <div
                        v-if="parseStockAdviceMarkdown(msg.content).action"
                        class="sw-action-banner"
                        :class="`tone-${parseStockAdviceMarkdown(msg.content).action!.tone}`"
                      >
                        <span class="sw-action-key">操作</span>
                        <strong class="sw-action-val">{{ parseStockAdviceMarkdown(msg.content).action!.text }}</strong>
                      </div>
                      <div class="sw-md-body" v-html="parseStockAdviceMarkdown(msg.content).html" />
                    </div>
                  </template>
                  <p v-else-if="msg.state === 'pending'" class="sw-thinking">正在结合最新分时与持仓生成建议…</p>
                </div>
              </template>
            </article>
          </div>

          <div class="sw-quick-prompts">
            <button
              v-for="prompt in quickPrompts"
              :key="prompt"
              type="button"
              :disabled="selectedBusy"
              @click="sendPrompt(prompt)"
            >
              {{ prompt }}
            </button>
          </div>

          <form class="sw-composer" @submit.prevent="sendPrompt()">
            <textarea
              v-model="input"
              rows="2"
              :placeholder="`向 AI 追问「${selectedHolding.name}」的盘面走势、做 T 点位或仓位建议…（Enter 发送，Shift+Enter 换行）`"
              @keydown="onComposerKeydown"
            />
            <button type="submit" class="primary" :disabled="!input.trim() || selectedBusy">
              {{ selectedBusy ? '生成中…' : '发送' }}
            </button>
          </form>
        </template>
      </section>
    </div>

    <!-- 添加 / 编辑持仓弹窗 -->
    <div v-if="holdingDialogOpen" class="sw-modal-backdrop" @click.self="holdingDialogOpen = false">
      <section class="sw-modal" role="dialog" aria-modal="true">
        <header>
          <h3>{{ editingHoldingId ? '编辑持仓' : '添加 A 股持仓' }}</h3>
          <button type="button" @click="holdingDialogOpen = false">×</button>
        </header>

        <div class="sw-form-body">
          <div v-if="!editingHoldingId" class="sw-search-box">
            <label>快速搜索股票 / ETF（东方财富）</label>
            <input
              v-model="searchKeyword"
              type="text"
              placeholder="输入代码或简称，如 000678 或 襄阳轴承"
              @input="onSearchInput"
            />
            <div v-if="searching" class="sw-search-hint">正在搜索…</div>
            <ul v-else-if="searchResults.length" class="sw-search-list">
              <li v-for="item in searchResults" :key="`${item.market}.${item.code}`" @click="pickSearchItem(item)">
                <strong>{{ item.name }}</strong>
                <span>{{ item.code }} · {{ item.marketLabel }}</span>
              </li>
            </ul>
          </div>

          <div class="sw-form-grid">
            <label>
              <span>股票代码 *</span>
              <input v-model="holdingForm.code" type="text" maxlength="6" placeholder="如 000678" @blur="onCodeBlur" />
            </label>
            <label>
              <span>股票名称（留空自动获取）</span>
              <input v-model="holdingForm.name" type="text" placeholder="如 襄阳轴承" />
            </label>
            <label>
              <span>所属市场</span>
              <select v-model.number="holdingForm.market">
                <option :value="0">深市 / 北交所 (market=0)</option>
                <option :value="1">沪市 (market=1)</option>
              </select>
            </label>
            <label>
              <span>持仓成本价（元）*</span>
              <input v-model="holdingForm.costPrice" type="number" step="0.001" min="0" placeholder="如 15.50" />
            </label>
            <label>
              <span>持仓股数 *</span>
              <input v-model="holdingForm.quantity" type="number" step="100" min="1" placeholder="如 1000" />
            </label>
            <label>
              <span>目标止盈价（选填）</span>
              <input v-model="holdingForm.takeProfitPrice" type="number" step="0.001" min="0" placeholder="达到即提醒" />
            </label>
            <label>
              <span>目标止损价（选填）</span>
              <input v-model="holdingForm.stopLossPrice" type="number" step="0.001" min="0" placeholder="跌破即提醒" />
            </label>
            <label>
              <span>单股 1 分钟异动阈值 %（选填）</span>
              <input v-model="holdingForm.minuteChangeThreshold" type="number" step="0.1" min="0.3" placeholder="留空用全局默认" />
            </label>
          </div>

          <label class="sw-form-full">
            <span>个人交易计划/备注（会提供给 AI 参考）</span>
            <textarea v-model="holdingForm.notes" rows="2" placeholder="例如：短线博弈反弹，若冲高放量滞涨考虑先减半仓做 T" />
          </label>
        </div>

        <footer>
          <button type="button" @click="holdingDialogOpen = false">取消</button>
          <button type="button" class="primary" :disabled="savingHolding" @click="submitHolding">
            {{ savingHolding ? '保存中…' : '保存持仓' }}
          </button>
        </footer>
      </section>
    </div>

    <!-- 盯盘规则弹窗 -->
    <div v-if="settingsDialogOpen" class="sw-modal-backdrop" @click.self="settingsDialogOpen = false">
      <section class="sw-modal" role="dialog" aria-modal="true">
        <header>
          <h3>盯盘触发规则</h3>
          <button type="button" @click="settingsDialogOpen = false">×</button>
        </header>

        <div class="sw-form-body">
          <div class="sw-form-grid">
            <label>
              <span>行情轮询频率</span>
              <select v-model.number="settingsForm.pollIntervalSec">
                <option :value="30">每 30 秒（推荐）</option>
                <option :value="60">每 60 秒</option>
                <option :value="120">每 120 秒</option>
              </select>
            </label>
            <label>
              <span>AI 定时盘面播报（非重点时刻）</span>
              <select v-model.number="settingsForm.periodicReportSec">
                <option :value="0">关闭（推荐 · 仅重点时刻出声提醒）</option>
                <option :value="30">每 30 秒播报</option>
                <option :value="60">每 1 分钟播报</option>
                <option :value="300">每 5 分钟播报</option>
                <option :value="600">每 10 分钟播报</option>
                <option :value="900">每 15 分钟播报</option>
              </select>
            </label>
            <label>
              <span>1 分钟急涨/急跌阈值（%）</span>
              <input v-model.number="settingsForm.minuteChangeThreshold" type="number" step="0.1" min="0.3" max="10" />
            </label>
            <label>
              <span>日内涨跌幅异动阈值（%）</span>
              <input v-model.number="settingsForm.dailyChangeThreshold" type="number" step="0.5" min="1" max="20" />
            </label>
            <label>
              <span>同类型异动冷却时间（分钟）</span>
              <input v-model.number="settingsForm.cooldownMin" type="number" step="1" min="1" max="60" />
            </label>
          </div>

          <label class="sw-checkbox">
            <input v-model="settingsForm.onlyTradingHours" type="checkbox" />
            <span>仅在 A 股交易时段自动轮询（周一至周五 09:15–11:30、13:00–15:00；关闭可用于盘外测试）</span>
          </label>
          <label class="sw-checkbox">
            <input v-model="settingsForm.desktopNotify" type="checkbox" />
            <span>后台触发止盈/止损或急涨急跌时，弹出 Windows 桌面通知</span>
          </label>
          <label class="sw-checkbox">
            <input v-model="settingsForm.antiChatter" type="checkbox" />
            <span>开启 30 秒防横盘唠叨（价格波动极小且未靠近关键位时折叠为单行状态，减少刷屏与 Token 消耗）</span>
          </label>
        </div>

        <footer>
          <button type="button" @click="settingsDialogOpen = false">取消</button>
          <button type="button" class="primary" @click="submitSettings">保存规则</button>
        </footer>
      </section>
    </div>

    <!-- 日内做T / 买卖记账弹窗 -->
    <div v-if="tradeDialogOpen && selectedHolding" class="sw-modal-backdrop" @click.self="tradeDialogOpen = false">
      <section class="sw-modal" role="dialog" aria-modal="true">
        <header>
          <h3>日内做 T / 买卖记账 · {{ selectedHolding.name }}</h3>
          <button type="button" @click="tradeDialogOpen = false">×</button>
        </header>

        <div class="sw-form-body">
          <p class="sw-trade-tip">
            当前总持仓 <strong>{{ selectedHolding.quantity }}</strong> 股，今日 T+1 可卖 <strong>{{ selectedAvailableSell }}</strong> 股，当前成本 <strong>{{ selectedHolding.costPrice }}</strong> 元。
          </p>
          <div class="sw-form-grid">
            <label>
              <span>交易方向</span>
              <select v-model="tradeForm.side">
                <option value="sell">卖出 / 高抛减仓（扣减今日可卖）</option>
                <option value="buy">买入 / 低吸加仓（T+1 今日不可卖）</option>
              </select>
            </label>
            <label>
              <span>成交价格（元）*</span>
              <input v-model="tradeForm.price" type="number" step="0.001" min="0" />
            </label>
            <label>
              <span>成交股数 *</span>
              <input v-model="tradeForm.quantity" type="number" step="100" min="1" />
            </label>
            <label>
              <span>备注（选填）</span>
              <input v-model="tradeForm.note" type="text" placeholder="如：冲高做T / 回踩接回" />
            </label>
          </div>
        </div>

        <footer>
          <button type="button" @click="tradeDialogOpen = false">取消</button>
          <button type="button" class="primary" :disabled="savingTrade" @click="submitTrade">
            {{ savingTrade ? '记账中…' : '确认记账' }}
          </button>
        </footer>
      </section>
    </div>
  </ToolboxPage>
</template>

<style scoped>
.sw-heading {
  margin-bottom: 10px;
}

.sw-banner.error {
  margin: 0 0 10px;
  padding: 8px 12px;
  border-radius: 8px;
  background: rgba(239, 68, 68, 0.12);
  color: #dc2626;
  font-size: 13px;
}

.sw-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--border, #e5e7eb);
  border-radius: 12px;
  background: var(--surface, #ffffff);
  margin-bottom: 12px;
}

.sw-status-group,
.sw-controls-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.sw-status-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  background: rgba(100, 116, 139, 0.12);
  color: #475569;
}

.sw-status-pill i {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #94a3b8;
}

.sw-status-pill.running {
  background: rgba(16, 185, 129, 0.14);
  color: #059669;
}

.sw-status-pill.running i {
  background: #10b981;
  box-shadow: 0 0 0 3px rgba(16, 185, 129, 0.25);
}

.sw-meta-tag {
  font-size: 12px;
  padding: 3px 8px;
  border-radius: 6px;
  background: rgba(148, 163, 184, 0.14);
  color: #64748b;
}

.sw-meta-tag.trading {
  background: rgba(59, 130, 246, 0.12);
  color: #2563eb;
}

.sw-meta-text {
  font-size: 12px;
  color: #64748b;
}

.sw-meta-error {
  font-size: 12px;
  color: #dc2626;
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sw-indices-strip {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 2px 8px;
  border-radius: 6px;
  background: rgba(248, 250, 252, 0.9);
  border: 1px solid #e2e8f0;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.sw-index-item {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
}

.sw-index-item small {
  color: #64748b;
  font-size: 11px;
}

.sw-ann-chip {
  padding: 0 6px;
  border-radius: 4px;
  background: rgba(59, 130, 246, 0.12);
  color: #2563eb;
  cursor: help;
}

.sw-compact-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 10px;
  border-radius: 8px;
  background: rgba(241, 245, 249, 0.8);
  border: 1px dashed #cbd5e1;
  font-size: 12px;
  color: #475569;
}

.sw-compact-tag {
  font-size: 10px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 999px;
  background: #e2e8f0;
  color: #334155;
  flex-shrink: 0;
}

.sw-compact-text {
  flex: 1;
  min-width: 0;
}

.sw-compact-time {
  color: #94a3b8;
  font-size: 11px;
  flex-shrink: 0;
}

.sw-trade-tip {
  margin: 0;
  padding: 8px 10px;
  border-radius: 8px;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  font-size: 12px;
  color: #334155;
}

.sw-model-select {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: #475569;
}

.sw-model-select select {
  height: 30px;
  padding: 0 8px;
  border-radius: 7px;
  border: 1px solid var(--border, #d1d5db);
  background: var(--surface, #fff);
  color: inherit;
  font-size: 12px;
  max-width: 180px;
}

.sw-controls-group button,
.sw-list-header button,
.sw-chat-actions button,
.sw-chart-header button,
.sw-composer button,
.sw-modal footer button {
  height: 30px;
  padding: 0 12px;
  border-radius: 8px;
  border: 1px solid var(--border, #d1d5db);
  background: var(--surface, #fff);
  color: #1f2937;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.sw-controls-group button:disabled,
.sw-chat-actions button:disabled,
.sw-composer button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

button.primary {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
}

.sw-toggle-btn {
  background: #059669 !important;
  border-color: #059669 !important;
  color: #ffffff !important;
}

.sw-toggle-btn.active {
  background: #dc2626 !important;
  border-color: #dc2626 !important;
}

.sw-workspace {
  display: grid;
  grid-template-columns: 370px minmax(0, 1fr);
  gap: 12px;
  height: calc(100vh - 205px);
  min-height: 500px;
}

.sw-left,
.sw-right {
  display: flex;
  flex-direction: column;
  min-height: 0;
  border: 1px solid var(--border, #e5e7eb);
  border-radius: 12px;
  background: var(--surface, #ffffff);
  overflow: hidden;
}

.sw-summary {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
  padding: 10px;
  border-bottom: 1px solid var(--border, #e5e7eb);
  background: rgba(248, 250, 252, 0.8);
}

.sw-summary-card {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.sw-summary-card small {
  font-size: 11px;
  color: #64748b;
}

.sw-summary-card strong {
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}

.sw-summary-card strong small {
  font-size: 11px;
  font-weight: 500;
}

.up {
  color: #dc2626 !important;
}

.down {
  color: #16a34a !important;
}

.flat {
  color: #475569 !important;
}

.sw-list-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 10px;
  border-bottom: 1px solid var(--border, #e5e7eb);
  font-size: 13px;
}

.sw-holding-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.sw-empty-holdings {
  text-align: center;
  padding: 28px 14px;
  color: #64748b;
}

.sw-empty-holdings p {
  margin: 0 0 6px;
  font-weight: 600;
  color: #334155;
}

.sw-holding-card {
  padding: 10px;
  border-radius: 10px;
  border: 1px solid var(--border, #e5e7eb);
  background: #ffffff;
  cursor: pointer;
  transition: border-color 0.15s, background-color 0.15s;
}

.sw-holding-card:hover {
  border-color: #93c5fd;
}

.sw-holding-card.selected {
  border-color: #2563eb;
  background: rgba(37, 99, 235, 0.04);
}

.sw-holding-card.disabled {
  opacity: 0.65;
}

.sw-holding-top,
.sw-holding-mid,
.sw-holding-bottom {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.sw-holding-name {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.sw-holding-name strong {
  font-size: 14px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sw-code {
  font-size: 11px;
  color: #64748b;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}

.sw-market-tag,
.sw-muted-tag {
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 4px;
  background: rgba(148, 163, 184, 0.16);
  color: #475569;
}

.sw-unread-badge {
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: #dc2626;
  color: #ffffff;
  font-size: 11px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.sw-holding-price {
  display: flex;
  align-items: baseline;
  gap: 5px;
  font-variant-numeric: tabular-nums;
}

.sw-holding-price strong {
  font-size: 15px;
}

.sw-holding-price span {
  font-size: 12px;
  font-weight: 600;
}

.sw-holding-mid {
  margin-top: 5px;
  font-size: 12px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}

.sw-holding-bottom {
  margin-top: 6px;
}

.sw-targets {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.sw-target-chip {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(148, 163, 184, 0.14);
  color: #475569;
}

.sw-target-chip.tp.hit {
  background: rgba(220, 38, 38, 0.16);
  color: #dc2626;
  font-weight: 600;
}

.sw-target-chip.sl.hit {
  background: rgba(22, 163, 74, 0.16);
  color: #15803d;
  font-weight: 600;
}

.sw-card-ops {
  display: flex;
  gap: 4px;
}

.sw-card-ops button {
  padding: 2px 6px;
  font-size: 11px;
  border-radius: 5px;
  border: 1px solid #e2e8f0;
  background: #f8fafc;
  color: #475569;
  cursor: pointer;
}

.sw-card-ops button.sw-btn-danger {
  border-color: #fca5a5;
  background: #fef2f2;
  color: #dc2626;
}

.sw-card-ops button.sw-btn-danger:hover {
  border-color: #ef4444;
  background: #fee2e2;
  color: #b91c1c;
}

.sw-chart-panel {
  border-top: 1px solid var(--border, #e5e7eb);
  background: #fafafa;
}

.sw-chart-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 10px;
  font-size: 12px;
}

.sw-chart-header > div {
  display: flex;
  gap: 6px;
}

.sw-chart-header button {
  height: 24px;
  padding: 0 8px;
  font-size: 11px;
}

.sw-chart-body {
  height: 220px;
  border-top: 1px solid var(--border, #e5e7eb);
  background: #ffffff;
}

.sw-chart-body iframe {
  width: 100%;
  height: 100%;
  display: block;
}

.sw-empty-chat-shell {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  padding: 32px;
  gap: 10px;
  color: #64748b;
}

.sw-empty-chat-shell strong {
  font-size: 16px;
  color: #1f2937;
}

.sw-empty-chat-shell p {
  max-width: 420px;
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
}

.sw-chat-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border, #e5e7eb);
  background: rgba(248, 250, 252, 0.8);
}

.sw-radar-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 14px;
  border-bottom: 1px solid var(--border, #e5e7eb);
  background: rgba(241, 245, 249, 0.65);
  font-size: 12px;
  color: #475569;
  font-variant-numeric: tabular-nums;
}

.sw-radar-bar.alert {
  background: rgba(245, 158, 11, 0.12);
  color: #92400e;
}

.sw-radar-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #10b981;
  flex-shrink: 0;
}

.sw-radar-bar.alert .sw-radar-dot {
  background: #f59e0b;
  box-shadow: 0 0 0 3px rgba(245, 158, 11, 0.25);
}

.sw-radar-summary {
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sw-chat-title {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 8px;
}

.sw-chat-title h3 {
  margin: 0;
  font-size: 16px;
}

.sw-chat-title > span {
  font-size: 12px;
  color: #64748b;
}

.sw-speed-tag {
  font-size: 11px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(148, 163, 184, 0.12);
}

.sw-chat-sub {
  margin-top: 3px;
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  font-size: 12px;
  color: #64748b;
}

.sw-chat-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  flex-shrink: 0;
}

.sw-replay-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 3px 8px;
  border-radius: 999px;
  background: rgba(245, 158, 11, 0.16);
  color: #b45309;
  font-variant-numeric: tabular-nums;
}

.sw-replay-btn {
  border-color: #f59e0b !important;
  color: #b45309 !important;
  background: rgba(245, 158, 11, 0.08) !important;
}

.sw-replay-btn.active {
  background: #f59e0b !important;
  color: #ffffff !important;
}

.sw-transcript {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.sw-chat-empty {
  margin: auto;
  text-align: center;
  max-width: 420px;
  color: #64748b;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.sw-chat-empty strong {
  color: #1f2937;
  font-size: 15px;
}

.sw-chat-empty span {
  font-size: 13px;
  line-height: 1.6;
}

.sw-msg {
  display: flex;
  gap: 10px;
  align-items: flex-start;
}

.sw-msg.user {
  flex-direction: row-reverse;
}

.sw-msg-avatar {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  background: #e2e8f0;
  color: #334155;
  font-size: 11px;
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.sw-msg.assistant .sw-msg-avatar {
  background: #dbeafe;
  color: #1d4ed8;
}

.sw-msg-bubble {
  max-width: 84%;
  padding: 10px 12px;
  border-radius: 12px;
  border: 1px solid var(--border, #e5e7eb);
  background: #f8fafc;
}

.sw-msg.user .sw-msg-bubble {
  background: #eff6ff;
  border-color: #bfdbfe;
}

.sw-msg.failed .sw-msg-bubble {
  border-color: #fecaca;
  background: #fef2f2;
}

.sw-msg-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 6px;
  font-size: 12px;
}

.sw-msg-meta small {
  color: #94a3b8;
  font-size: 11px;
}

.sw-msg-meta button {
  margin-left: auto;
  border: none;
  background: transparent;
  color: #64748b;
  font-size: 11px;
  cursor: pointer;
}

.sw-trigger-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 1px 7px;
  border-radius: 999px;
}

.badge-up {
  background: rgba(220, 38, 38, 0.14);
  color: #dc2626;
}

.badge-down {
  background: rgba(22, 163, 74, 0.14);
  color: #15803d;
}

.badge-info {
  background: rgba(37, 99, 235, 0.12);
  color: #2563eb;
}

.sw-quote-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  padding: 4px 8px;
  margin-bottom: 8px;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.85);
  border: 1px solid rgba(226, 232, 240, 0.9);
  font-size: 11px;
  color: #475569;
  font-variant-numeric: tabular-nums;
}

.sw-msg-content {
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 13px;
  line-height: 1.65;
  color: #1f2937;
}

.sw-md-wrap {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.sw-action-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid #cbd5e1;
  background: #f1f5f9;
}

.sw-action-key {
  font-size: 11px;
  font-weight: 700;
  padding: 2px 7px;
  border-radius: 5px;
  background: #475569;
  color: #ffffff;
  flex-shrink: 0;
}

.sw-action-val {
  font-size: 14px;
  color: #0f172a;
}

.sw-action-banner.tone-buy {
  background: rgba(220, 38, 38, 0.08);
  border-color: rgba(220, 38, 38, 0.3);
}

.sw-action-banner.tone-buy .sw-action-key {
  background: #dc2626;
}

.sw-action-banner.tone-buy .sw-action-val {
  color: #b91c1c;
}

.sw-action-banner.tone-sell {
  background: rgba(245, 158, 11, 0.12);
  border-color: rgba(245, 158, 11, 0.4);
}

.sw-action-banner.tone-sell .sw-action-key {
  background: #d97706;
}

.sw-action-banner.tone-sell .sw-action-val {
  color: #92400e;
}

.sw-action-banner.tone-warn {
  background: rgba(22, 163, 74, 0.1);
  border-color: rgba(22, 163, 74, 0.35);
}

.sw-action-banner.tone-warn .sw-action-key {
  background: #15803d;
}

.sw-action-banner.tone-warn .sw-action-val {
  color: #166534;
}

.sw-md-body {
  font-size: 13px;
  line-height: 1.65;
  color: #1f2937;
  word-break: break-word;
}

.sw-md-body :deep(p) {
  margin: 0 0 6px;
}

.sw-md-body :deep(p:last-child) {
  margin-bottom: 0;
}

.sw-md-body :deep(h3),
.sw-md-body :deep(h4),
.sw-md-body :deep(h5),
.sw-md-body :deep(h6) {
  margin: 8px 0 4px;
  font-size: 13px;
  font-weight: 700;
  color: #0f172a;
}

.sw-md-body :deep(ul),
.sw-md-body :deep(ol) {
  margin: 4px 0 6px;
  padding-left: 18px;
}

.sw-md-body :deep(li) {
  margin: 2px 0;
}

.sw-md-body :deep(blockquote) {
  margin: 6px 0;
  padding: 4px 10px;
  border-left: 3px solid #93c5fd;
  background: rgba(239, 246, 255, 0.6);
  color: #334155;
  border-radius: 0 6px 6px 0;
}

.sw-md-body :deep(code) {
  padding: 1px 5px;
  border-radius: 4px;
  background: rgba(148, 163, 184, 0.18);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
}

.sw-md-body :deep(hr) {
  border: none;
  border-top: 1px solid #e2e8f0;
  margin: 8px 0;
}

.sw-md-body :deep(.md-field) {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin: 5px 0;
}

.sw-md-body :deep(.md-field-label) {
  font-size: 11px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 4px;
  background: #e2e8f0;
  color: #334155;
  flex-shrink: 0;
}

.sw-md-body :deep(.md-field.is-risk .md-field-label) {
  background: rgba(239, 68, 68, 0.12);
  color: #b91c1c;
}

.sw-md-body :deep(.md-field.is-risk .md-field-value) {
  color: #64748b;
  font-size: 12px;
}

.sw-thinking {
  margin: 0;
  font-size: 12px;
  color: #64748b;
}

.sw-quick-prompts {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 8px 12px 0;
  border-top: 1px solid var(--border, #e5e7eb);
}

.sw-quick-prompts button {
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid #e2e8f0;
  background: #f8fafc;
  color: #334155;
  font-size: 11px;
  cursor: pointer;
}

.sw-quick-prompts button:hover:not(:disabled) {
  border-color: #93c5fd;
  color: #1d4ed8;
}

.sw-composer {
  display: flex;
  gap: 8px;
  padding: 10px 12px;
  align-items: flex-end;
}

.sw-composer textarea {
  flex: 1;
  resize: none;
  border-radius: 10px;
  border: 1px solid var(--border, #d1d5db);
  padding: 8px 10px;
  font-size: 13px;
  font-family: inherit;
  line-height: 1.5;
}

.sw-composer button {
  height: 36px;
  padding: 0 16px;
}

.sw-modal-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(15, 23, 42, 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
}

.sw-modal {
  width: min(540px, 92vw);
  max-height: 86vh;
  display: flex;
  flex-direction: column;
  background: #ffffff;
  border-radius: 14px;
  box-shadow: 0 20px 50px rgba(15, 23, 42, 0.25);
  overflow: hidden;
}

.sw-modal header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  border-bottom: 1px solid #e5e7eb;
}

.sw-modal header h3 {
  margin: 0;
  font-size: 15px;
}

.sw-modal header button {
  border: none;
  background: transparent;
  font-size: 20px;
  cursor: pointer;
  color: #64748b;
}

.sw-form-body {
  padding: 14px 16px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.sw-search-box {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.sw-search-box label,
.sw-form-grid label span,
.sw-form-full span {
  font-size: 12px;
  color: #475569;
  font-weight: 500;
}

.sw-search-box input,
.sw-form-grid input,
.sw-form-grid select,
.sw-form-full textarea {
  width: 100%;
  box-sizing: border-box;
  border-radius: 8px;
  border: 1px solid #d1d5db;
  padding: 7px 10px;
  font-size: 13px;
  font-family: inherit;
}

.sw-search-hint {
  font-size: 12px;
  color: #64748b;
}

.sw-search-list {
  list-style: none;
  margin: 2px 0 0;
  padding: 4px;
  border: 1px solid #d1d5db;
  border-radius: 8px;
  max-height: 160px;
  overflow-y: auto;
  background: #ffffff;
}

.sw-search-list li {
  display: flex;
  justify-content: space-between;
  padding: 6px 8px;
  border-radius: 6px;
  cursor: pointer;
  font-size: 13px;
}

.sw-search-list li:hover {
  background: #eff6ff;
}

.sw-search-list li span {
  color: #64748b;
  font-size: 12px;
}

.sw-form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.sw-form-grid label,
.sw-form-full {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.sw-checkbox {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: 12px;
  color: #334155;
  cursor: pointer;
}

.sw-modal footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 16px;
  border-top: 1px solid #e5e7eb;
}

@media (max-width: 960px) {
  .sw-workspace {
    grid-template-columns: 1fr;
    height: auto;
  }
  .sw-right {
    min-height: 460px;
  }
}
</style>
