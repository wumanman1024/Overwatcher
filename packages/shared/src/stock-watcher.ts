export type StockMarket = 0 | 1 // 0: 深市/北交所, 1: 沪市

export interface StockHolding {
  id: string
  code: string
  name: string
  market: StockMarket
  costPrice: number
  quantity: number
  availableQuantity?: number // 今日可卖股数（A股 T+1）
  availableDate?: string // 可卖股数对应的北京时间交易日 YYYY-MM-DD
  takeProfitPrice?: number
  stopLossPrice?: number
  minuteChangeThreshold?: number
  dailyChangeThreshold?: number
  enabled: boolean
  notes?: string
  createdAt: number
  updatedAt: number
}

export interface StockHoldingInput {
  code: string
  name?: string
  market?: StockMarket
  costPrice: number
  quantity: number
  takeProfitPrice?: number | null
  stopLossPrice?: number | null
  minuteChangeThreshold?: number | null
  dailyChangeThreshold?: number | null
  enabled?: boolean
  notes?: string
}

export interface StockTrendPoint {
  time: string
  price: number
  avgPrice: number
  volume: number
}

export interface StockDailyBar {
  date: string
  open: number
  close: number
  high: number
  low: number
  volume: number
  amount: number
  changePercent: number
  turnoverRate: number
}

export interface MarketIndexQuote {
  code: string
  name: string
  price: number
  changePercent: number
  updatedAt: number
}

export interface OrderBookLevel {
  price: number
  volume: number // 手
}

export interface StockOrderBook {
  sectorName?: string // 所属行业板块
  outerVolume: number // 外盘（主动买，手）
  innerVolume: number // 内盘（主动卖，手）
  bidAskRatio?: number // 委比 (%)
  bidAskDiff?: number // 委差 (手)
  mainNetInflow?: number // 主力净流入 (元)
  superLargeNetInflow?: number // 超大单净流入 (元)
  largeNetInflow?: number // 大单净流入 (元)
  bids: OrderBookLevel[] // 买一 ~ 买五
  asks: OrderBookLevel[] // 卖一 ~ 卖五
  updatedAt: number
}

export interface StockAnnouncement {
  title: string
  date: string
}

export interface StockTradeRecord {
  id: string
  holdingId: string
  side: 'buy' | 'sell'
  price: number
  quantity: number
  note?: string
  tradeDate: string
  createdAt: number
}

export interface StockReviewPlan {
  holdingId: string
  tradeDate: string
  content: string
  createdAt: number
}

export interface StockQuote {
  code: string
  name: string
  market: StockMarket
  price: number
  prevClose: number
  open: number
  high: number
  low: number
  change: number
  changePercent: number
  volume: number
  amount: number
  turnoverRate: number
  precision: number
  suspended: boolean
  updatedAt: number
  recentTrends?: StockTrendPoint[]
  recentDailyBars?: StockDailyBar[]
  orderBook?: StockOrderBook
  announcements?: StockAnnouncement[]
  thirtySecChangePercent?: number
  oneMinuteChangePercent?: number
  fiveMinuteChangePercent?: number
}

export interface StockSearchItem {
  code: string
  name: string
  market: StockMarket
  marketLabel: string
}

export type WatcherTriggerType =
  | 'take-profit'
  | 'stop-loss'
  | 'minute-surge'
  | 'minute-drop'
  | 'daily-surge'
  | 'daily-drop'
  | 'breakout-high'
  | 'breakdown-low'
  | 'cross-vwap-up'
  | 'cross-vwap-down'
  | 'volume-spike'
  | 'periodic'
  | 'replay'
  | 'review'
  | 'manual'
  | 'user'

export interface HoldingLiveStatus {
  checkedAt: number
  price: number
  changePercent: number
  thirtySecChangePercent?: number
  summary: string
  isKeyMoment: boolean
}

export interface ReplayProgress {
  running: boolean
  step: number
  total: number
  currentTime: string
}

export interface WatcherQuoteSummary {
  price: number
  changePercent: number
  profitPercent: number
  oneMinuteChangePercent?: number
}

export interface WatcherChatMessage {
  id: string
  holdingId: string
  role: 'user' | 'assistant'
  content: string
  triggerType: WatcherTriggerType
  triggerLabel?: string
  quoteSummary?: WatcherQuoteSummary
  compact?: boolean // 防横盘唠叨折叠行
  state: 'complete' | 'pending' | 'failed'
  createdAt: number
}

export interface StockWatcherSettings {
  pollIntervalSec: number
  periodicReportSec: number // 0 表示关闭定时巡检，默认 30 秒
  minuteChangeThreshold: number // 默认 1.5 (%)
  dailyChangeThreshold: number // 默认 5.0 (%)
  cooldownMin: number // 同股同类型异动冷却分钟数，默认 10
  onlyTradingHours: boolean
  desktopNotify: boolean
  antiChatter: boolean // 30秒防横盘唠叨（无明显变化折叠为简短状态行）
  modelId: string // 空字符串表示跟随全局默认模型
}

export interface StockWatcherState {
  running: boolean
  inTradingHours: boolean
  lastPollAt?: number
  lastError?: string
  marketIndices: MarketIndexQuote[]
  holdings: StockHolding[]
  quotes: Record<string, StockQuote> // key: holding.id
  messagesByHolding: Record<string, WatcherChatMessage[]>
  unreadByHolding: Record<string, number>
  busyByHolding: Record<string, boolean>
  replayByHolding: Record<string, ReplayProgress>
  liveStatusByHolding: Record<string, HoldingLiveStatus>
  tradesByHolding: Record<string, StockTradeRecord[]>
  reviewByHolding: Record<string, StockReviewPlan>
  settings: StockWatcherSettings
}

export interface HoldingMetrics {
  marketValue: number
  costValue: number
  profit: number
  profitPercent: number
  todayProfit: number
  distanceToTakeProfitPercent?: number
  distanceToStopLossPercent?: number
}

export const DEFAULT_STOCK_WATCHER_SETTINGS: StockWatcherSettings = {
  pollIntervalSec: 30,
  periodicReportSec: 0, // 默认 0：每 30 秒静默扫描，仅重点时刻出声提醒
  minuteChangeThreshold: 1.5,
  dailyChangeThreshold: 5,
  cooldownMin: 10,
  onlyTradingHours: true,
  desktopNotify: true,
  antiChatter: true,
  modelId: ''
}

export function normalizeStockCode(raw: string): string {
  const digits = raw.replace(/[^0-9]/g, '')
  return digits.slice(0, 6)
}

export function isValidAShareCode(raw: string): boolean {
  return /^\d{6}$/.test(normalizeStockCode(raw))
}

export function inferEastMoneyMarket(rawCode: string): StockMarket {
  const code = normalizeStockCode(rawCode)
  if (
    code.startsWith('6') ||
    code.startsWith('5') ||
    code.startsWith('900')
  ) {
    return 1
  }
  return 0
}

export function getMarketExchangePrefix(code: string, market: StockMarket): 'sh' | 'sz' | 'bj' {
  const normalized = normalizeStockCode(code)
  if (market === 1) return 'sh'
  if (normalized.startsWith('4') || normalized.startsWith('8') || normalized.startsWith('92')) {
    return 'bj'
  }
  return 'sz'
}

export function buildEastMoneySecid(code: string, market: StockMarket): string {
  return `${market}.${normalizeStockCode(code)}`
}

export function buildEastMoneyChartUrl(code: string, market: StockMarket): string {
  return `https://quote.eastmoney.com/basic/h5chart-iframe.html?code=${normalizeStockCode(code)}&market=${market}`
}

export function buildEastMoneyDetailUrl(code: string, market: StockMarket): string {
  const normalized = normalizeStockCode(code)
  const prefix = getMarketExchangePrefix(normalized, market)
  return `https://quote.eastmoney.com/${prefix}${normalized}.html`
}

/** 按北京时间（UTC+8）判断当前是否处于 A 股连续/集合竞价交易时段（周一至周五 09:15-11:30, 13:00-15:00）。 */
export function isAShareTradingTime(now: Date = new Date()): boolean {
  const utcMs = now.getTime() + now.getTimezoneOffset() * 60_000
  const bj = new Date(utcMs + 8 * 60 * 60_000)
  const day = bj.getDay()
  if (day === 0 || day === 6) return false
  const minutes = bj.getHours() * 60 + bj.getMinutes()
  const morning = minutes >= 9 * 60 + 15 && minutes <= 11 * 60 + 30
  const afternoon = minutes >= 13 * 60 && minutes <= 15 * 60
  return morning || afternoon
}

export function calculateHoldingMetrics(holding: StockHolding, quote?: StockQuote): HoldingMetrics {
  const price = quote && quote.price > 0 ? quote.price : holding.costPrice
  const prevClose = quote && quote.prevClose > 0 ? quote.prevClose : price
  const marketValue = price * holding.quantity
  const costValue = holding.costPrice * holding.quantity
  const profit = marketValue - costValue
  const profitPercent = costValue > 0 ? (profit / costValue) * 100 : 0
  const todayProfit = quote && !quote.suspended && quote.price > 0 && prevClose > 0
    ? (quote.price - prevClose) * holding.quantity
    : 0
  const distanceToTakeProfitPercent =
    holding.takeProfitPrice && holding.takeProfitPrice > 0 && price > 0
      ? ((holding.takeProfitPrice - price) / price) * 100
      : undefined
  const distanceToStopLossPercent =
    holding.stopLossPrice && holding.stopLossPrice > 0 && price > 0
      ? ((price - holding.stopLossPrice) / price) * 100
      : undefined

  return {
    marketValue,
    costValue,
    profit,
    profitPercent,
    todayProfit,
    distanceToTakeProfitPercent,
    distanceToStopLossPercent
  }
}

export function sanitizeWatcherSettings(raw: Partial<StockWatcherSettings & { periodicReportMin?: number }> | undefined | null): StockWatcherSettings {
  const src = raw ?? {}
  const clampNum = (value: unknown, fallback: number, min: number, max: number): number => {
    const n = typeof value === 'number' ? value : Number(value)
    if (!Number.isFinite(n)) return fallback
    return Math.min(max, Math.max(min, n))
  }
  const rawPeriodicSec =
    src.periodicReportSec !== undefined
      ? src.periodicReportSec
      : src.periodicReportMin !== undefined
        ? Number(src.periodicReportMin) * 60
        : DEFAULT_STOCK_WATCHER_SETTINGS.periodicReportSec
  return {
    pollIntervalSec: clampNum(src.pollIntervalSec, DEFAULT_STOCK_WATCHER_SETTINGS.pollIntervalSec, 15, 300),
    periodicReportSec: clampNum(rawPeriodicSec, DEFAULT_STOCK_WATCHER_SETTINGS.periodicReportSec, 0, 7200),
    minuteChangeThreshold: clampNum(src.minuteChangeThreshold, DEFAULT_STOCK_WATCHER_SETTINGS.minuteChangeThreshold, 0.3, 10),
    dailyChangeThreshold: clampNum(src.dailyChangeThreshold, DEFAULT_STOCK_WATCHER_SETTINGS.dailyChangeThreshold, 1, 20),
    cooldownMin: clampNum(src.cooldownMin, DEFAULT_STOCK_WATCHER_SETTINGS.cooldownMin, 1, 60),
    onlyTradingHours: typeof src.onlyTradingHours === 'boolean' ? src.onlyTradingHours : DEFAULT_STOCK_WATCHER_SETTINGS.onlyTradingHours,
    desktopNotify: typeof src.desktopNotify === 'boolean' ? src.desktopNotify : DEFAULT_STOCK_WATCHER_SETTINGS.desktopNotify,
    antiChatter: typeof src.antiChatter === 'boolean' ? src.antiChatter : DEFAULT_STOCK_WATCHER_SETTINGS.antiChatter,
    modelId: typeof src.modelId === 'string' ? src.modelId.trim() : ''
  }
}

export function getBeijingDateString(now: Date = new Date()): string {
  const utcMs = now.getTime() + now.getTimezoneOffset() * 60_000
  const bj = new Date(utcMs + 8 * 60 * 60_000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${bj.getFullYear()}-${pad(bj.getMonth() + 1)}-${pad(bj.getDate())}`
}

/** 计算当前交易日可用的 T+1 可卖股数（跨日自动复位为总持仓）。 */
export function getAvailableSellQuantity(holding: StockHolding, todayStr: string = getBeijingDateString()): number {
  if (holding.availableDate === todayStr && typeof holding.availableQuantity === 'number') {
    return Math.max(0, Math.min(holding.quantity, Math.floor(holding.availableQuantity)))
  }
  return Math.max(0, Math.floor(holding.quantity))
}

/** 按 A 股 T+1 规则记账一笔日内买入/卖出，返回更新后的持仓数量、动态成本与今日可卖股数。 */
export function applyTradeToHolding(
  holding: StockHolding,
  side: 'buy' | 'sell',
  price: number,
  quantity: number,
  todayStr: string = getBeijingDateString()
): StockHolding {
  const qty = Math.floor(quantity)
  if (!Number.isFinite(price) || price <= 0) throw new Error('成交价必须大于 0')
  if (!Number.isFinite(qty) || qty <= 0) throw new Error('成交股数必须大于 0')

  const currentAvailable = getAvailableSellQuantity(holding, todayStr)
  if (side === 'buy') {
    const newQty = holding.quantity + qty
    const totalCost = holding.costPrice * holding.quantity + price * qty
    const newCost = newQty > 0 ? Number((totalCost / newQty).toFixed(4)) : holding.costPrice
    return {
      ...holding,
      quantity: newQty,
      costPrice: newCost,
      availableQuantity: currentAvailable, // T+1: 今日新买不可当日卖出
      availableDate: todayStr,
      updatedAt: Date.now()
    }
  }

  if (qty > currentAvailable) {
    throw new Error(`今日可卖股数不足（T+1 可卖 ${currentAvailable} 股）`)
  }
  const newQty = holding.quantity - qty
  const newAvailable = currentAvailable - qty
  let newCost = holding.costPrice
  if (newQty > 0) {
    const remainingCost = holding.costPrice * holding.quantity - price * qty
    newCost = Number(Math.max(0.001, remainingCost / newQty).toFixed(4))
  }
  return {
    ...holding,
    quantity: newQty,
    costPrice: newCost,
    availableQuantity: newAvailable,
    availableDate: todayStr,
    updatedAt: Date.now()
  }
}
