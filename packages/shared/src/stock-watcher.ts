export type StockMarket = 0 | 1 // 0: 深市/北交所, 1: 沪市

export interface StockHolding {
  id: string
  code: string
  name: string
  market: StockMarket
  costPrice: number
  quantity: number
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
  | 'periodic'
  | 'manual'
  | 'user'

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
  state: 'complete' | 'pending' | 'failed'
  createdAt: number
}

export interface StockWatcherSettings {
  pollIntervalSec: number
  periodicReportMin: number // 0 表示关闭定时巡检，仅保留异动触发
  minuteChangeThreshold: number // 默认 1.5 (%)
  dailyChangeThreshold: number // 默认 5.0 (%)
  cooldownMin: number // 同股同类型异动冷却分钟数，默认 10
  onlyTradingHours: boolean
  desktopNotify: boolean
  modelId: string // 空字符串表示跟随全局默认模型
}

export interface StockWatcherState {
  running: boolean
  inTradingHours: boolean
  lastPollAt?: number
  lastError?: string
  holdings: StockHolding[]
  quotes: Record<string, StockQuote> // key: holding.id
  messagesByHolding: Record<string, WatcherChatMessage[]>
  unreadByHolding: Record<string, number>
  busyByHolding: Record<string, boolean>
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
  pollIntervalSec: 60,
  periodicReportMin: 10,
  minuteChangeThreshold: 1.5,
  dailyChangeThreshold: 5,
  cooldownMin: 10,
  onlyTradingHours: true,
  desktopNotify: true,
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

export function sanitizeWatcherSettings(raw: Partial<StockWatcherSettings> | undefined | null): StockWatcherSettings {
  const src = raw ?? {}
  const clampNum = (value: unknown, fallback: number, min: number, max: number): number => {
    const n = typeof value === 'number' ? value : Number(value)
    if (!Number.isFinite(n)) return fallback
    return Math.min(max, Math.max(min, n))
  }
  return {
    pollIntervalSec: clampNum(src.pollIntervalSec, DEFAULT_STOCK_WATCHER_SETTINGS.pollIntervalSec, 15, 300),
    periodicReportMin: clampNum(src.periodicReportMin, DEFAULT_STOCK_WATCHER_SETTINGS.periodicReportMin, 0, 120),
    minuteChangeThreshold: clampNum(src.minuteChangeThreshold, DEFAULT_STOCK_WATCHER_SETTINGS.minuteChangeThreshold, 0.3, 10),
    dailyChangeThreshold: clampNum(src.dailyChangeThreshold, DEFAULT_STOCK_WATCHER_SETTINGS.dailyChangeThreshold, 1, 20),
    cooldownMin: clampNum(src.cooldownMin, DEFAULT_STOCK_WATCHER_SETTINGS.cooldownMin, 1, 60),
    onlyTradingHours: typeof src.onlyTradingHours === 'boolean' ? src.onlyTradingHours : DEFAULT_STOCK_WATCHER_SETTINGS.onlyTradingHours,
    desktopNotify: typeof src.desktopNotify === 'boolean' ? src.desktopNotify : DEFAULT_STOCK_WATCHER_SETTINGS.desktopNotify,
    modelId: typeof src.modelId === 'string' ? src.modelId.trim() : ''
  }
}
