import { Notification } from 'electron'
import { randomUUID } from 'node:crypto'
import {
  applyTradeToHolding,
  calculateHoldingMetrics,
  getBeijingDateString,
  inferEastMoneyMarket,
  isAShareTradingTime,
  isValidAShareCode,
  normalizeStockCode,
  sanitizeWatcherSettings,
  type HoldingLiveStatus,
  type MarketIndexQuote,
  type ReplayProgress,
  type StockAnnouncement,
  type StockDailyBar,
  type StockHolding,
  type StockHoldingInput,
  type StockQuote,
  type StockReviewPlan,
  type StockSearchItem,
  type StockTradeRecord,
  type StockTrendPoint,
  type StockWatcherSettings,
  type StockWatcherState,
  type WatcherChatMessage,
  type WatcherTriggerType
} from '@localforge/shared/stock-watcher'
import type { ModelConfig } from '@localforge/shared/model-config'
import { listModels } from '../model-store'
import { requestLlmChatStream } from '../llm-bridge'
import {
  fetchBatchQuotes,
  fetchFullDayTrends,
  fetchMarketIndices,
  fetchRecentDailyBars,
  fetchRecentTrends,
  fetchStockAnnouncements,
  fetchStockOrderBook,
  searchEastMoneyStocks
} from './eastmoney-client'
import { loadWatcherData, saveWatcherData } from './watcher-store'
import { buildDailyReviewMessages, buildLlmMessagesForStock, evaluateHoldingTrigger } from './watcher-prompt'

export interface WatcherEngineHooks {
  onStateChange: (state: StockWatcherState) => void
  onNotificationClick: (holdingId: string) => void
  isHoldingFocused: (holdingId: string) => boolean
  getNotificationIcon?: () => string | undefined
}

export class StockWatcherEngine {
  private running = false
  private timer: NodeJS.Timeout | null = null
  private polling = false
  private lastPollAt?: number
  private lastError?: string
  private marketIndices: MarketIndexQuote[] = []
  private holdings: StockHolding[] = []
  private quotes: Record<string, StockQuote> = {}
  private messagesByHolding: Record<string, WatcherChatMessage[]> = {}
  private unreadByHolding: Record<string, number> = {}
  private busyByHolding: Record<string, boolean> = {}
  private replayByHolding: Record<string, ReplayProgress> = {}
  private liveStatusByHolding: Record<string, HoldingLiveStatus> = {}
  private tradesByHolding: Record<string, StockTradeRecord[]> = {}
  private reviewByHolding: Record<string, StockReviewPlan> = {}
  private replayTimers = new Map<string, NodeJS.Timeout>()
  private settings: StockWatcherSettings
  private cooldownMap = new Map<string, number>()
  private lastPeriodicByHolding = new Map<string, number>()
  private dailyBarsCache = new Map<string, { bars: StockDailyBar[]; fetchedAt: number }>()
  private announcementsCache = new Map<string, { items: StockAnnouncement[]; fetchedAt: number }>()
  private lastFullAnalysisByHolding = new Map<string, { price: number; at: number }>()
  private hooks: WatcherEngineHooks

  constructor(hooks: WatcherEngineHooks) {
    this.hooks = hooks
    const persisted = loadWatcherData()
    this.holdings = persisted.holdings
    this.settings = persisted.settings
    this.messagesByHolding = persisted.messagesByHolding
    this.unreadByHolding = persisted.unreadByHolding
    this.tradesByHolding = persisted.tradesByHolding
    this.reviewByHolding = persisted.reviewByHolding
  }

  getState(): StockWatcherState {
    return {
      running: this.running,
      inTradingHours: isAShareTradingTime(),
      lastPollAt: this.lastPollAt,
      lastError: this.lastError,
      marketIndices: this.marketIndices,
      holdings: this.holdings,
      quotes: this.quotes,
      messagesByHolding: this.messagesByHolding,
      unreadByHolding: this.unreadByHolding,
      busyByHolding: this.busyByHolding,
      replayByHolding: this.replayByHolding,
      liveStatusByHolding: this.liveStatusByHolding,
      tradesByHolding: this.tradesByHolding,
      reviewByHolding: this.reviewByHolding,
      settings: this.settings
    }
  }

  private persist(): void {
    try {
      saveWatcherData({
        holdings: this.holdings,
        settings: this.settings,
        messagesByHolding: this.messagesByHolding,
        unreadByHolding: this.unreadByHolding,
        tradesByHolding: this.tradesByHolding,
        reviewByHolding: this.reviewByHolding
      })
    } catch {
      // 忽略落盘异常，避免影响内存态运行
    }
  }

  private emit(): void {
    this.hooks.onStateChange(this.getState())
  }

  private resolveModel(): ModelConfig | null {
    const models = listModels()
    if (!models.length) return null
    if (this.settings.modelId) {
      const matched = models.find((m) => m.id === this.settings.modelId)
      if (matched) return matched
    }
    return models.find((m) => m.isDefault) ?? models[0] ?? null
  }

  private async getRecentDailyBars(holding: StockHolding): Promise<StockDailyBar[]> {
    const key = `${holding.market}.${holding.code}`
    const cached = this.dailyBarsCache.get(key)
    if (cached && Date.now() - cached.fetchedAt < 10 * 60_000) {
      return cached.bars
    }
    try {
      const bars = await fetchRecentDailyBars(holding.code, holding.market, 10)
      if (bars.length) {
        this.dailyBarsCache.set(key, { bars, fetchedAt: Date.now() })
      }
      return bars
    } catch {
      return cached?.bars ?? []
    }
  }

  private async getRecentAnnouncements(holding: StockHolding): Promise<StockAnnouncement[]> {
    const key = holding.code
    const cached = this.announcementsCache.get(key)
    if (cached && Date.now() - cached.fetchedAt < 30 * 60_000) {
      return cached.items
    }
    try {
      const items = await fetchStockAnnouncements(holding.code, 5)
      this.announcementsCache.set(key, { items, fetchedAt: Date.now() })
      return items
    } catch {
      return cached?.items ?? []
    }
  }

  private getTodayTrades(holdingId: string): StockTradeRecord[] {
    const today = getBeijingDateString()
    return (this.tradesByHolding[holdingId] ?? []).filter((t) => t.tradeDate === today)
  }

  async searchStock(keyword: string): Promise<StockSearchItem[]> {
    return searchEastMoneyStocks(keyword)
  }

  async saveHolding(input: StockHoldingInput, id?: string): Promise<StockHolding> {
    const code = normalizeStockCode(input.code)
    if (!isValidAShareCode(code)) {
      throw new Error('请输入有效的 6 位 A 股或 ETF 代码')
    }
    const costPrice = Number(input.costPrice)
    const quantity = Math.floor(Number(input.quantity))
    if (!Number.isFinite(costPrice) || costPrice <= 0) throw new Error('成本价必须大于 0')
    if (!Number.isFinite(quantity) || quantity <= 0) throw new Error('持仓股数必须大于 0')

    const market = input.market === 0 || input.market === 1 ? input.market : inferEastMoneyMarket(code)
    const optionalPositive = (v: unknown): number | undefined => {
      if (v === null || v === undefined || v === '') return undefined
      const n = Number(v)
      return Number.isFinite(n) && n > 0 ? n : undefined
    }

    const now = Date.now()
    const existing = id ? this.holdings.find((h) => h.id === id) : undefined
    let name = (input.name ?? '').trim()

    // 若未填名称，尝试直接从东方财富拉一次实时行情补全名称
    let fetchedQuote: StockQuote | undefined
    try {
      const tempId = existing?.id ?? 'temp'
      const batch = await fetchBatchQuotes([{ id: tempId, code, market }])
      fetchedQuote = batch[tempId]
      if (!name && fetchedQuote?.name) name = fetchedQuote.name
    } catch {
      // 联网失败不阻塞保存
    }
    if (!name) name = code

    let saved: StockHolding
    if (existing) {
      saved = {
        ...existing,
        code,
        name,
        market,
        costPrice,
        quantity,
        takeProfitPrice: optionalPositive(input.takeProfitPrice),
        stopLossPrice: optionalPositive(input.stopLossPrice),
        minuteChangeThreshold: optionalPositive(input.minuteChangeThreshold),
        dailyChangeThreshold: optionalPositive(input.dailyChangeThreshold),
        enabled: input.enabled ?? existing.enabled,
        notes: typeof input.notes === 'string' ? input.notes.trim() : existing.notes,
        updatedAt: now
      }
      this.holdings = this.holdings.map((h) => (h.id === existing.id ? saved : h))
    } else {
      saved = {
        id: randomUUID(),
        code,
        name,
        market,
        costPrice,
        quantity,
        takeProfitPrice: optionalPositive(input.takeProfitPrice),
        stopLossPrice: optionalPositive(input.stopLossPrice),
        minuteChangeThreshold: optionalPositive(input.minuteChangeThreshold),
        dailyChangeThreshold: optionalPositive(input.dailyChangeThreshold),
        enabled: input.enabled ?? true,
        notes: typeof input.notes === 'string' ? input.notes.trim() : '',
        createdAt: now,
        updatedAt: now
      }
      this.holdings = [...this.holdings, saved]
      this.messagesByHolding[saved.id] = []
    }

    if (fetchedQuote) {
      this.quotes[saved.id] = fetchedQuote
    }
    this.persist()
    this.emit()
    return saved
  }

  removeHolding(id: string): void {
    this.stopReplay(id)
    this.holdings = this.holdings.filter((h) => h.id !== id)
    delete this.quotes[id]
    delete this.messagesByHolding[id]
    delete this.unreadByHolding[id]
    delete this.busyByHolding[id]
    delete this.liveStatusByHolding[id]
    delete this.tradesByHolding[id]
    delete this.reviewByHolding[id]
    this.lastPeriodicByHolding.delete(id)
    this.lastFullAnalysisByHolding.delete(id)
    for (const key of Array.from(this.cooldownMap.keys())) {
      if (key.startsWith(`${id}:`)) this.cooldownMap.delete(key)
    }
    this.persist()
    this.emit()
  }

  markHoldingRead(holdingId: string): void {
    if (!this.unreadByHolding[holdingId]) return
    delete this.unreadByHolding[holdingId]
    this.persist()
    this.emit()
  }

  clearMessages(holdingId: string): void {
    this.messagesByHolding[holdingId] = []
    delete this.unreadByHolding[holdingId]
    this.persist()
    this.emit()
  }

  updateSettings(patch: Partial<StockWatcherSettings>): StockWatcherSettings {
    const prevInterval = this.settings.pollIntervalSec
    this.settings = sanitizeWatcherSettings({ ...this.settings, ...patch })
    this.persist()
    if (this.running && prevInterval !== this.settings.pollIntervalSec) {
      this.rescheduleTimer()
    }
    this.emit()
    return this.settings
  }

  start(): StockWatcherState {
    if (!this.running) {
      this.running = true
      this.lastError = undefined
      this.rescheduleTimer()
      this.emit()
      void this.pollOnce({ allowAutoTrigger: true })
    }
    return this.getState()
  }

  stop(): StockWatcherState {
    this.running = false
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    this.emit()
    return this.getState()
  }

  dispose(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    for (const timer of this.replayTimers.values()) {
      clearInterval(timer)
    }
    this.replayTimers.clear()
    this.replayByHolding = {}
    this.running = false
  }

  private rescheduleTimer(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = setInterval(() => {
      void this.pollOnce({ allowAutoTrigger: true })
    }, this.settings.pollIntervalSec * 1000)
  }

  async refreshQuotes(): Promise<StockWatcherState> {
    await this.pollOnce({ allowAutoTrigger: false, forceRefresh: true })
    return this.getState()
  }

  private async pollOnce(options: { allowAutoTrigger: boolean; forceRefresh?: boolean }): Promise<void> {
    if (this.polling) return
    if (!this.holdings.length) {
      this.emit()
      return
    }
    const inTrading = isAShareTradingTime()
    if (!options.forceRefresh && this.settings.onlyTradingHours && !inTrading) {
      this.emit()
      return
    }

    this.polling = true
    try {
      const [batch, indices] = await Promise.all([
        fetchBatchQuotes(this.holdings),
        fetchMarketIndices().catch(() => this.marketIndices)
      ])
      if (indices.length) this.marketIndices = indices
      const now = Date.now()
      this.lastPollAt = now
      this.lastError = undefined

      // 合并行情快照；补充近 10 分钟分时、五档盘口/主力资金、历史日 K 与近期公告
      await Promise.all(
        this.holdings.map(async (holding) => {
          const fresh = batch[holding.id]
          if (!fresh) return
          const prevQuote = this.quotes[holding.id]
          let merged: StockQuote = { ...fresh }

          if (holding.enabled && !fresh.suspended) {
            // 精确计算最新 30 秒涨跌幅（基于上一轮 30 秒前实时快照）
            if (prevQuote && prevQuote.price > 0 && fresh.price > 0 && now - prevQuote.updatedAt <= 90_000) {
              merged.thirtySecChangePercent = ((fresh.price - prevQuote.price) / prevQuote.price) * 100
            }
            const [trendResult, orderBook] = await Promise.all([
              fetchRecentTrends(holding.code, holding.market, 10).catch(() => null),
              fetchStockOrderBook(holding.code, holding.market).catch(() => undefined)
            ])
            if (trendResult) {
              merged.recentTrends = trendResult.points
              merged.oneMinuteChangePercent = trendResult.oneMinuteChangePercent
              merged.fiveMinuteChangePercent = trendResult.fiveMinuteChangePercent
            } else if (prevQuote && prevQuote.price > 0 && fresh.price > 0) {
              merged.oneMinuteChangePercent = ((fresh.price - prevQuote.price) / prevQuote.price) * 100
            }
            if (orderBook) merged.orderBook = orderBook
          }

          if (fresh.name && fresh.name !== holding.name && holding.name === holding.code) {
            holding.name = fresh.name
          }
          const [bars, announcements] = await Promise.all([
            this.getRecentDailyBars(holding),
            this.getRecentAnnouncements(holding)
          ])
          merged.recentDailyBars = bars
          merged.announcements = announcements
          this.quotes[holding.id] = merged
        })
      )

      this.emit()

      if (options.allowAutoTrigger && this.running) {
        for (const holding of this.holdings) {
          const quote = this.quotes[holding.id]
          if (!quote) continue
          const trigger = evaluateHoldingTrigger({
            holding,
            quote,
            settings: this.settings,
            now,
            lastPeriodicAt: this.lastPeriodicByHolding.get(holding.id) ?? 0,
            cooldownMap: this.cooldownMap
          })

          // 非重点时刻：不污染聊天流，只在个股顶部状态条静默更新最新 30 秒雷达状态
          if (!trigger) {
            this.liveStatusByHolding[holding.id] = {
              checkedAt: now,
              price: quote.price,
              changePercent: quote.changePercent,
              thirtySecChangePercent: quote.thirtySecChangePercent,
              summary: quote.suspended ? '当前停牌，静默等待中' : '走势平稳，暂无操作信号（静默盯盘中）',
              isKeyMoment: false
            }
            continue
          }

          if (trigger.type === 'periodic') {
            this.lastPeriodicByHolding.set(holding.id, now)
            if (this.shouldCompactPeriodic(holding, quote, now)) {
              this.liveStatusByHolding[holding.id] = {
                checkedAt: now,
                price: quote.price,
                changePercent: quote.changePercent,
                thirtySecChangePercent: quote.thirtySecChangePercent,
                summary: '盘面横盘维持观察，已跳过重复播报',
                isKeyMoment: false
              }
              continue
            }
          } else {
            this.cooldownMap.set(`${holding.id}:${trigger.type}`, now)
          }

          this.liveStatusByHolding[holding.id] = {
            checkedAt: now,
            price: quote.price,
            changePercent: quote.changePercent,
            thirtySecChangePercent: quote.thirtySecChangePercent,
            summary: `命中重点时刻：${trigger.label}`,
            isKeyMoment: trigger.urgent
          }

          void this.runStockAnalysis({
            holding,
            triggerType: trigger.type,
            triggerLabel: trigger.label,
            triggerReason: trigger.reason,
            urgent: trigger.urgent
          })
        }
        this.emit()
      }
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error)
      this.emit()
    } finally {
      this.polling = false
    }
  }

  private shouldCompactPeriodic(holding: StockHolding, quote: StockQuote, now: number): boolean {
    if (!this.settings.antiChatter) return false
    const last = this.lastFullAnalysisByHolding.get(holding.id)
    if (!last) return false
    // 超过 3 分钟强制做一次完整 AI 分析
    if (now - last.at >= 3 * 60_000) return false
    const diffPct = last.price > 0 ? Math.abs((quote.price - last.price) / last.price) * 100 : 100
    if (diffPct >= 0.35) return false
    // 接近止盈或止损价 1% 以内时不做折叠
    if (holding.takeProfitPrice && Math.abs((holding.takeProfitPrice - quote.price) / quote.price) * 100 <= 1) return false
    if (holding.stopLossPrice && Math.abs((quote.price - holding.stopLossPrice) / quote.price) * 100 <= 1) return false
    return true
  }

  private appendCompactHeartbeat(holding: StockHolding, quote: StockQuote): void {
    const metrics = calculateHoldingMetrics(holding, quote)
    const sign = (n: number) => (n > 0 ? '+' : '')
    const text = `盘面横盘维持观察 · 现价 ${quote.price.toFixed(quote.precision)}（${sign(quote.changePercent)}${quote.changePercent.toFixed(2)}%），浮盈 ${sign(metrics.profitPercent)}${metrics.profitPercent.toFixed(2)}%，相对上次分析无明显异动`
    const list = this.messagesByHolding[holding.id] ?? []
    const lastMsg = list[list.length - 1]
    // 若上一条本身就是折叠心跳行，直接原地更新时间与价格，避免连续堆砌多行
    if (lastMsg && lastMsg.compact) {
      this.messagesByHolding[holding.id] = [
        ...list.slice(0, -1),
        {
          ...lastMsg,
          content: text,
          createdAt: Date.now(),
          quoteSummary: {
            price: quote.price,
            changePercent: quote.changePercent,
            profitPercent: metrics.profitPercent,
            oneMinuteChangePercent: quote.oneMinuteChangePercent
          }
        }
      ]
      this.persist()
      this.emit()
      return
    }
    this.appendMessage(holding.id, {
      id: randomUUID(),
      holdingId: holding.id,
      role: 'assistant',
      content: text,
      triggerType: 'periodic',
      triggerLabel: '静默巡检',
      compact: true,
      quoteSummary: {
        price: quote.price,
        changePercent: quote.changePercent,
        profitPercent: metrics.profitPercent,
        oneMinuteChangePercent: quote.oneMinuteChangePercent
      },
      state: 'complete',
      createdAt: Date.now()
    })
  }

  async recordTrade(
    holdingId: string,
    payload: { side: 'buy' | 'sell'; price: number; quantity: number; note?: string }
  ): Promise<StockHolding> {
    const holding = this.holdings.find((h) => h.id === holdingId)
    if (!holding) throw new Error('未找到对应持仓')

    const todayStr = getBeijingDateString()
    const updated = applyTradeToHolding(holding, payload.side, payload.price, payload.quantity, todayStr)
    this.holdings = this.holdings.map((h) => (h.id === holdingId ? updated : h))

    const record: StockTradeRecord = {
      id: randomUUID(),
      holdingId,
      side: payload.side,
      price: payload.price,
      quantity: Math.floor(payload.quantity),
      note: payload.note?.trim() || undefined,
      tradeDate: todayStr,
      createdAt: Date.now()
    }
    const prevTrades = this.tradesByHolding[holdingId] ?? []
    this.tradesByHolding[holdingId] = [...prevTrades.slice(-99), record]

    const actionText = payload.side === 'buy' ? '买入' : '卖出'
    this.appendMessage(holdingId, {
      id: randomUUID(),
      holdingId,
      role: 'assistant',
      content: `已记账：${actionText} ${record.quantity} 股 @ ${record.price} 元${record.note ? `（${record.note}）` : ''} → 当前总持仓 ${updated.quantity} 股，今日 T+1 可卖 ${updated.availableQuantity ?? updated.quantity} 股，动态成本 ${updated.costPrice} 元`,
      triggerType: 'manual',
      triggerLabel: '日内记账',
      compact: true,
      state: 'complete',
      createdAt: Date.now()
    })

    this.persist()
    this.emit()
    return updated
  }

  async generateDailyReview(holdingId: string): Promise<void> {
    const holding = this.holdings.find((h) => h.id === holdingId)
    if (!holding) throw new Error('未找到对应持仓')
    if (this.busyByHolding[holdingId]) throw new Error('该股票正在生成内容，请稍候')

    const model = this.resolveModel()
    if (!model) throw new Error('尚未配置大模型，请先在左下角「模型管理」添加模型')

    // 拉取最新数据
    try {
      const [batch, indices, orderBook, bars, announcements] = await Promise.all([
        fetchBatchQuotes([holding]),
        fetchMarketIndices().catch(() => this.marketIndices),
        fetchStockOrderBook(holding.code, holding.market).catch(() => undefined),
        this.getRecentDailyBars(holding),
        this.getRecentAnnouncements(holding)
      ])
      if (indices.length) this.marketIndices = indices
      const q = batch[holding.id] ?? this.quotes[holding.id]
      if (q) {
        const trend = await fetchRecentTrends(holding.code, holding.market, 10).catch(() => ({ points: [] }))
        this.quotes[holding.id] = {
          ...q,
          recentTrends: trend.points,
          orderBook: orderBook ?? q.orderBook,
          recentDailyBars: bars,
          announcements
        }
      }
    } catch {
      // 允许在缓存数据下生成复盘
    }

    this.busyByHolding[holdingId] = true
    const assistantId = randomUUID()
    const quote = this.quotes[holdingId]
    const metrics = calculateHoldingMetrics(holding, quote)
    this.appendMessage(holdingId, {
      id: assistantId,
      holdingId,
      role: 'assistant',
      content: '',
      triggerType: 'review',
      triggerLabel: '收盘复盘 & 明日预案',
      quoteSummary: quote
        ? {
            price: quote.price,
            changePercent: quote.changePercent,
            profitPercent: metrics.profitPercent
          }
        : undefined,
      state: 'pending',
      createdAt: Date.now()
    })

    let lastEmitAt = 0
    try {
      const messages = buildDailyReviewMessages({
        holding,
        quote,
        marketIndices: this.marketIndices,
        todayTrades: this.getTodayTrades(holdingId)
      })
      let streamed = ''
      const result = await requestLlmChatStream({ config: model, messages }, (delta) => {
        streamed += delta
        this.updateMessage(holdingId, assistantId, { content: streamed })
        const now = Date.now()
        if (now - lastEmitAt >= 80) {
          lastEmitAt = now
          this.emit()
        }
      })
      this.updateMessage(holdingId, assistantId, { content: result.content, state: 'complete' })
      this.reviewByHolding[holdingId] = {
        holdingId,
        tradeDate: getBeijingDateString(),
        content: result.content,
        createdAt: Date.now()
      }
      this.persist()
      this.emit()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.updateMessage(holdingId, assistantId, {
        content: `复盘生成失败：${message}`,
        state: 'failed'
      })
      this.persist()
      this.emit()
    } finally {
      this.busyByHolding[holdingId] = false
      this.emit()
    }
  }

  async analyzeNow(holdingId: string): Promise<void> {
    const holding = this.holdings.find((h) => h.id === holdingId)
    if (!holding) throw new Error('未找到对应持仓')

    // 先刷新该只股票最新行情、分时、五档/资金、日K与公告
    try {
      const [batch, indices, orderBook, bars, announcements] = await Promise.all([
        fetchBatchQuotes([holding]),
        fetchMarketIndices().catch(() => this.marketIndices),
        fetchStockOrderBook(holding.code, holding.market).catch(() => undefined),
        this.getRecentDailyBars(holding),
        this.getRecentAnnouncements(holding)
      ])
      if (indices.length) this.marketIndices = indices
      const quote = batch[holding.id]
      if (quote) {
        if (!quote.suspended) {
          const trend = await fetchRecentTrends(holding.code, holding.market, 10).catch(() => ({ points: [] }))
          quote.recentTrends = trend.points
          if ('oneMinuteChangePercent' in trend) quote.oneMinuteChangePercent = trend.oneMinuteChangePercent
          if ('fiveMinuteChangePercent' in trend) quote.fiveMinuteChangePercent = trend.fiveMinuteChangePercent
        }
        quote.orderBook = orderBook
        quote.recentDailyBars = bars
        quote.announcements = announcements
        this.quotes[holding.id] = quote
        this.lastPollAt = Date.now()
        this.emit()
      }
    } catch {
      // 允许在缓存行情下继续分析
    }

    await this.runStockAnalysis({
      holding,
      triggerType: 'manual',
      triggerLabel: '手动立即分析',
      triggerReason: '用户点击立即分析当前盘面',
      urgent: false
    })
  }

  /**
   * 今日重点时刻回放测试（每 30 秒推进一个重点时刻）：
   * 逐分钟扫描今日全天真实分时，精准筛选出真正的「重点时刻」（放量创新高/新低、站上/跌破均线、急拉急跌、突发放量、突破5日压力支撑、触及止盈止损），
   * 平淡时刻绝不刷屏，每 30 秒只把真正的重点时刻推送给 AI 分析并提醒。
   */
  async startReplay(holdingId: string): Promise<void> {
    const holding = this.holdings.find((h) => h.id === holdingId)
    if (!holding) throw new Error('未找到对应持仓')

    this.stopReplay(holdingId)

    const [fullDay, batch, dailyBars, announcements] = await Promise.all([
      fetchFullDayTrends(holding.code, holding.market),
      fetchBatchQuotes([holding]).catch(() => ({} as Record<string, StockQuote>)),
      this.getRecentDailyBars(holding),
      this.getRecentAnnouncements(holding)
    ])

    const baseQuote = batch[holding.id] ?? this.quotes[holding.id]
    const allPoints = fullDay.points
    if (allPoints.length < 6) {
      throw new Error('暂未获取到今日有效分时数据（可能停牌或尚未开盘）')
    }

    const preClose = fullDay.preClose > 0 ? fullDay.preClose : (baseQuote?.prevClose || allPoints[0].price)
    const precision = baseQuote?.precision ?? 2

    const buildSimulatedQuote = (endIdx: number): { quote: StockQuote; priorHigh: number; priorLow: number } => {
      const slice: StockTrendPoint[] = allPoints.slice(0, endIdx + 1)
      const latest = slice[slice.length - 1]
      const open = slice[0].price
      let priorHigh = open
      let priorLow = open
      let high = open
      let low = open
      let volume = 0
      for (let i = 0; i < slice.length; i++) {
        const pt = slice[i]
        if (i < slice.length - 1) {
          if (pt.price > priorHigh) priorHigh = pt.price
          if (pt.price < priorLow) priorLow = pt.price
        }
        if (pt.price > high) high = pt.price
        if (pt.price < low) low = pt.price
        volume += pt.volume
      }
      const change = latest.price - preClose
      const changePercent = preClose > 0 ? (change / preClose) * 100 : 0
      const prev1 = slice.length >= 2 ? slice[slice.length - 2].price : latest.price
      const oneMinuteChangePercent = prev1 > 0 ? ((latest.price - prev1) / prev1) * 100 : 0
      const prev5 = slice.length >= 6 ? slice[slice.length - 6].price : open
      const fiveMinuteChangePercent = prev5 > 0 ? ((latest.price - prev5) / prev5) * 100 : 0

      return {
        priorHigh,
        priorLow,
        quote: {
          code: holding.code,
          name: baseQuote?.name || holding.name,
          market: holding.market,
          price: latest.price,
          prevClose: preClose,
          open,
          high,
          low,
          change,
          changePercent,
          volume,
          amount: volume * latest.avgPrice * 100,
          turnoverRate: baseQuote?.turnoverRate ?? 0,
          precision,
          suspended: false,
          updatedAt: Date.now(),
          recentTrends: slice.slice(-10),
          recentDailyBars: dailyBars,
          announcements,
          thirtySecChangePercent: oneMinuteChangePercent,
          oneMinuteChangePercent,
          fiveMinuteChangePercent
        }
      }
    }

    // 逐分钟扫描全天，按盘中虚拟时间冷却（15 分钟）筛出真正的重点时刻
    type KeyMoment = {
      idx: number
      time: string
      quote: StockQuote
      triggerType: WatcherTriggerType
      label: string
      reason: string
      urgent: boolean
    }
    const keyMoments: KeyMoment[] = []
    const simCooldown = new Map<string, number>()
    let lastMomentMinute = -99

    for (let idx = 5; idx < allPoints.length; idx++) {
      const { quote, priorHigh, priorLow } = buildSimulatedQuote(idx)
      const simNowMs = idx * 60_000
      const detected = evaluateHoldingTrigger({
        holding,
        quote,
        settings: { ...this.settings, periodicReportSec: 0, cooldownMin: 20 },
        now: simNowMs,
        lastPeriodicAt: simNowMs,
        cooldownMap: simCooldown,
        intradayPriorHigh: idx >= 15 ? priorHigh : undefined,
        intradayPriorLow: idx >= 15 ? priorLow : undefined
      })
      if (!detected || !detected.urgent) continue
      // 任意两个重点时刻至少间隔 8 分钟，避免同一波拉升连续报好几条
      if (idx - lastMomentMinute < 8 && detected.type !== 'stop-loss' && detected.type !== 'take-profit') continue

      simCooldown.set(`${holding.id}:${detected.type}`, simNowMs)
      lastMomentMinute = idx
      keyMoments.push({
        idx,
        time: allPoints[idx].time,
        quote,
        triggerType: detected.type,
        label: detected.label,
        reason: detected.reason,
        urgent: true
      })
      if (keyMoments.length >= 8) break
    }

    // 若今天全天走势极其平淡，兜底提取 3 个最具代表性的盘面转折点（早盘、日内极值、尾盘）
    if (!keyMoments.length) {
      let maxIdx = 5
      let minIdx = 5
      for (let i = 5; i < allPoints.length; i++) {
        if (allPoints[i].price > allPoints[maxIdx].price) maxIdx = i
        if (allPoints[i].price < allPoints[minIdx].price) minIdx = i
      }
      const fallbackIndices = Array.from(new Set([5, minIdx, maxIdx, allPoints.length - 1])).sort((a, b) => a - b)
      for (const idx of fallbackIndices) {
        const { quote } = buildSimulatedQuote(idx)
        const tag =
          idx === maxIdx ? '日内高点测试' : idx === minIdx ? '日内低点回踩' : idx === allPoints.length - 1 ? '尾盘定调' : '早盘开局观察'
        keyMoments.push({
          idx,
          time: allPoints[idx].time,
          quote,
          triggerType: 'replay',
          label: tag,
          reason: `今日走势整体平稳，选取关键转折时刻 ${allPoints[idx].time}（${tag}）进行盘面评估`,
          urgent: false
        })
      }
    }

    let stepIndex = 0
    const runStep = async (): Promise<void> => {
      if (!this.replayByHolding[holdingId]?.running) return
      if (this.busyByHolding[holdingId]) return
      if (stepIndex >= keyMoments.length) {
        this.stopReplay(holdingId)
        return
      }

      const moment = keyMoments[stepIndex]
      const currentStepNum = stepIndex + 1
      stepIndex += 1

      this.replayByHolding[holdingId] = {
        running: true,
        step: currentStepNum,
        total: keyMoments.length,
        currentTime: moment.time
      }
      this.liveStatusByHolding[holdingId] = {
        checkedAt: Date.now(),
        price: moment.quote.price,
        changePercent: moment.quote.changePercent,
        thirtySecChangePercent: moment.quote.thirtySecChangePercent,
        summary: `回放命中重点时刻 ${moment.time} · ${moment.label}`,
        isKeyMoment: moment.urgent
      }
      this.emit()

      await this.runStockAnalysis({
        holding,
        triggerType: moment.triggerType,
        triggerLabel: `重点时刻 ${currentStepNum}/${keyMoments.length} · ${moment.time} · ${moment.label}`,
        triggerReason: `今日 ${moment.time} 命中重点时刻：${moment.reason}（已自动过滤平淡时段）`,
        urgent: moment.urgent,
        quoteOverride: moment.quote,
        simulatedTime: moment.time
      })

      if (stepIndex >= keyMoments.length) {
        this.stopReplay(holdingId)
      }
    }

    this.replayByHolding[holdingId] = {
      running: true,
      step: 0,
      total: keyMoments.length,
      currentTime: keyMoments[0].time
    }
    this.emit()

    // 立即推送第 1 个重点时刻，随后每 30 秒推送下一个重点时刻
    void runStep()
    const timer = setInterval(() => {
      void runStep()
    }, 30_000)
    this.replayTimers.set(holdingId, timer)
  }

  stopReplay(holdingId: string): void {
    const timer = this.replayTimers.get(holdingId)
    if (timer) {
      clearInterval(timer)
      this.replayTimers.delete(holdingId)
    }
    if (this.replayByHolding[holdingId]) {
      delete this.replayByHolding[holdingId]
      this.emit()
    }
  }

  async sendUserMessage(holdingId: string, content: string): Promise<void> {
    const text = content.trim()
    if (!text) return
    const holding = this.holdings.find((h) => h.id === holdingId)
    if (!holding) throw new Error('未找到对应持仓')
    if (this.busyByHolding[holdingId]) throw new Error('该股票正在生成建议，请稍候')

    const quote = this.quotes[holdingId]
    const metrics = calculateHoldingMetrics(holding, quote)
    const userMsg: WatcherChatMessage = {
      id: randomUUID(),
      holdingId,
      role: 'user',
      content: text,
      triggerType: 'user',
      quoteSummary: quote
        ? {
            price: quote.price,
            changePercent: quote.changePercent,
            profitPercent: metrics.profitPercent,
            oneMinuteChangePercent: quote.oneMinuteChangePercent
          }
        : undefined,
      state: 'complete',
      createdAt: Date.now()
    }

    this.appendMessage(holdingId, userMsg)
    await this.runStockAnalysis({
      holding,
      triggerType: 'user',
      userQuestion: text,
      urgent: false
    })
  }

  private appendMessage(holdingId: string, message: WatcherChatMessage): void {
    const list = this.messagesByHolding[holdingId] ?? []
    this.messagesByHolding[holdingId] = [...list.slice(-99), message]
    this.persist()
    this.emit()
  }

  private updateMessage(holdingId: string, messageId: string, patch: Partial<WatcherChatMessage>): void {
    const list = this.messagesByHolding[holdingId]
    if (!list) return
    this.messagesByHolding[holdingId] = list.map((m) => (m.id === messageId ? { ...m, ...patch } : m))
  }

  private maybeSendDesktopNotification(holding: StockHolding, title: string, body: string): void {
    if (!this.settings.desktopNotify) return
    if (!Notification.isSupported()) return
    if (this.hooks.isHoldingFocused(holding.id)) return
    const notification = new Notification({
      title,
      body: body.slice(0, 180),
      icon: this.hooks.getNotificationIcon?.()
    })
    notification.on('click', () => {
      this.hooks.onNotificationClick(holding.id)
    })
    notification.show()
  }

  private async runStockAnalysis(params: {
    holding: StockHolding
    triggerType: WatcherTriggerType
    triggerLabel?: string
    triggerReason?: string
    userQuestion?: string
    urgent: boolean
    quoteOverride?: StockQuote
    simulatedTime?: string
  }): Promise<void> {
    const { holding, triggerType, triggerLabel, triggerReason, userQuestion, urgent, quoteOverride, simulatedTime } = params
    if (this.busyByHolding[holding.id]) return

    let quote = quoteOverride ?? this.quotes[holding.id]
    if (quote && (!quote.recentDailyBars?.length || !quote.announcements)) {
      const [bars, announcements] = await Promise.all([
        quote.recentDailyBars?.length ? Promise.resolve(quote.recentDailyBars) : this.getRecentDailyBars(holding),
        quote.announcements ? Promise.resolve(quote.announcements) : this.getRecentAnnouncements(holding)
      ])
      quote = { ...quote, recentDailyBars: bars, announcements }
      if (!quoteOverride) this.quotes[holding.id] = quote
    }
    const metrics = calculateHoldingMetrics(holding, quote)
    const quoteSummary = quote
      ? {
          price: quote.price,
          changePercent: quote.changePercent,
          profitPercent: metrics.profitPercent,
          oneMinuteChangePercent: quote.oneMinuteChangePercent
        }
      : undefined

    const model = this.resolveModel()
    if (!model) {
      const tipMsg: WatcherChatMessage = {
        id: randomUUID(),
        holdingId: holding.id,
        role: 'assistant',
        content: triggerLabel
          ? `【${triggerLabel}】${triggerReason ?? ''}\n\n尚未配置大模型，请先点击左下角「模型管理」添加模型，即可自动生成 AI 盯盘建议。`
          : '尚未配置大模型，请先点击左下角「模型管理」添加模型后再试。',
        triggerType,
        triggerLabel,
        quoteSummary,
        state: 'failed',
        createdAt: Date.now()
      }
      this.appendMessage(holding.id, tipMsg)
      if (urgent) {
        this.maybeSendDesktopNotification(
          holding,
          `盯盘提醒：${holding.name}（${holding.code}）`,
          `${triggerLabel ?? ''} ${triggerReason ?? ''}`.trim()
        )
      }
      return
    }

    this.busyByHolding[holding.id] = true
    const history = (this.messagesByHolding[holding.id] ?? []).slice()
    const assistantId = randomUUID()
    const pendingMsg: WatcherChatMessage = {
      id: assistantId,
      holdingId: holding.id,
      role: 'assistant',
      content: '',
      triggerType,
      triggerLabel,
      quoteSummary,
      state: 'pending',
      createdAt: Date.now()
    }
    this.appendMessage(holding.id, pendingMsg)

    let lastEmitAt = 0
    try {
      const messages = buildLlmMessagesForStock({
        holding,
        quote,
        history: userQuestion ? history.slice(0, -1) : history,
        triggerReason,
        userQuestion,
        simulatedTime,
        marketIndices: this.marketIndices,
        todayTrades: this.getTodayTrades(holding.id),
        previousReview: this.reviewByHolding[holding.id]
      })

      let streamed = ''
      const result = await requestLlmChatStream({ config: model, messages }, (delta) => {
        streamed += delta
        this.updateMessage(holding.id, assistantId, { content: streamed })
        const now = Date.now()
        if (now - lastEmitAt >= 80) {
          lastEmitAt = now
          this.emit()
        }
      })

      this.updateMessage(holding.id, assistantId, { content: result.content, state: 'complete' })
      if (quote && quote.price > 0 && !quoteOverride) {
        this.lastFullAnalysisByHolding.set(holding.id, { price: quote.price, at: Date.now() })
      }
      if (!this.hooks.isHoldingFocused(holding.id) && triggerType !== 'user') {
        this.unreadByHolding[holding.id] = (this.unreadByHolding[holding.id] ?? 0) + 1
      }
      this.persist()
      this.emit()

      if (urgent) {
        const summaryLine = result.content.replace(/\s+/g, ' ').trim()
        this.maybeSendDesktopNotification(
          holding,
          `盯盘提醒：${holding.name}（${holding.code}）· ${triggerLabel ?? ''}`,
          summaryLine
        )
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.updateMessage(holding.id, assistantId, {
        content: `AI 建议生成失败：${message}`,
        state: 'failed'
      })
      this.persist()
      this.emit()
    } finally {
      this.busyByHolding[holding.id] = false
      this.emit()
    }
  }
}
