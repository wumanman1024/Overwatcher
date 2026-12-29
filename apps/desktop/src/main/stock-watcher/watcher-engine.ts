import { Notification } from 'electron'
import { randomUUID } from 'node:crypto'
import {
  calculateHoldingMetrics,
  inferEastMoneyMarket,
  isAShareTradingTime,
  isValidAShareCode,
  normalizeStockCode,
  sanitizeWatcherSettings,
  type StockHolding,
  type StockHoldingInput,
  type StockQuote,
  type StockSearchItem,
  type StockWatcherSettings,
  type StockWatcherState,
  type WatcherChatMessage,
  type WatcherTriggerType
} from '@localforge/shared/stock-watcher'
import type { ModelConfig } from '@localforge/shared/model-config'
import { listModels } from '../model-store'
import { requestLlmChatStream } from '../llm-bridge'
import { fetchBatchQuotes, fetchRecentTrends, searchEastMoneyStocks } from './eastmoney-client'
import { loadWatcherData, saveWatcherData } from './watcher-store'
import { buildLlmMessagesForStock, evaluateHoldingTrigger } from './watcher-prompt'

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
  private holdings: StockHolding[] = []
  private quotes: Record<string, StockQuote> = {}
  private messagesByHolding: Record<string, WatcherChatMessage[]> = {}
  private unreadByHolding: Record<string, number> = {}
  private busyByHolding: Record<string, boolean> = {}
  private settings: StockWatcherSettings
  private cooldownMap = new Map<string, number>()
  private lastPeriodicByHolding = new Map<string, number>()
  private hooks: WatcherEngineHooks

  constructor(hooks: WatcherEngineHooks) {
    this.hooks = hooks
    const persisted = loadWatcherData()
    this.holdings = persisted.holdings
    this.settings = persisted.settings
    this.messagesByHolding = persisted.messagesByHolding
    this.unreadByHolding = persisted.unreadByHolding
  }

  getState(): StockWatcherState {
    return {
      running: this.running,
      inTradingHours: isAShareTradingTime(),
      lastPollAt: this.lastPollAt,
      lastError: this.lastError,
      holdings: this.holdings,
      quotes: this.quotes,
      messagesByHolding: this.messagesByHolding,
      unreadByHolding: this.unreadByHolding,
      busyByHolding: this.busyByHolding,
      settings: this.settings
    }
  }

  private persist(): void {
    try {
      saveWatcherData({
        holdings: this.holdings,
        settings: this.settings,
        messagesByHolding: this.messagesByHolding,
        unreadByHolding: this.unreadByHolding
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
    this.holdings = this.holdings.filter((h) => h.id !== id)
    delete this.quotes[id]
    delete this.messagesByHolding[id]
    delete this.unreadByHolding[id]
    delete this.busyByHolding[id]
    this.lastPeriodicByHolding.delete(id)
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
      const batch = await fetchBatchQuotes(this.holdings)
      const now = Date.now()
      this.lastPollAt = now
      this.lastError = undefined

      // 合并行情快照；并对启用的持仓补充近 10 分钟分时数据（用于计算 1 分钟涨速）
      await Promise.all(
        this.holdings.map(async (holding) => {
          const fresh = batch[holding.id]
          if (!fresh) return
          const prevQuote = this.quotes[holding.id]
          let merged: StockQuote = { ...fresh }

          if (holding.enabled && !fresh.suspended) {
            try {
              const trend = await fetchRecentTrends(holding.code, holding.market, 10)
              merged.recentTrends = trend.points
              merged.oneMinuteChangePercent = trend.oneMinuteChangePercent
              merged.fiveMinuteChangePercent = trend.fiveMinuteChangePercent
            } catch {
              // 分时拉取失败时用上一轮快照退化计算 1 分钟涨跌
              if (prevQuote && prevQuote.price > 0 && fresh.price > 0) {
                merged.oneMinuteChangePercent = ((fresh.price - prevQuote.price) / prevQuote.price) * 100
              }
            }
          }

          if (fresh.name && fresh.name !== holding.name && holding.name === holding.code) {
            holding.name = fresh.name
          }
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
          if (!trigger) continue

          if (trigger.type === 'periodic') {
            this.lastPeriodicByHolding.set(holding.id, now)
          } else {
            this.cooldownMap.set(`${holding.id}:${trigger.type}`, now)
          }

          void this.runStockAnalysis({
            holding,
            triggerType: trigger.type,
            triggerLabel: trigger.label,
            triggerReason: trigger.reason,
            urgent: trigger.urgent
          })
        }
      }
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error)
      this.emit()
    } finally {
      this.polling = false
    }
  }

  async analyzeNow(holdingId: string): Promise<void> {
    const holding = this.holdings.find((h) => h.id === holdingId)
    if (!holding) throw new Error('未找到对应持仓')

    // 先刷新该只股票最新行情与分时
    try {
      const batch = await fetchBatchQuotes([holding])
      const quote = batch[holding.id]
      if (quote) {
        if (!quote.suspended) {
          const trend = await fetchRecentTrends(holding.code, holding.market, 10).catch(() => ({ points: [] }))
          quote.recentTrends = trend.points
          if ('oneMinuteChangePercent' in trend) quote.oneMinuteChangePercent = trend.oneMinuteChangePercent
          if ('fiveMinuteChangePercent' in trend) quote.fiveMinuteChangePercent = trend.fiveMinuteChangePercent
        }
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
  }): Promise<void> {
    const { holding, triggerType, triggerLabel, triggerReason, userQuestion, urgent } = params
    if (this.busyByHolding[holding.id]) return

    const quote = this.quotes[holding.id]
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
        userQuestion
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
