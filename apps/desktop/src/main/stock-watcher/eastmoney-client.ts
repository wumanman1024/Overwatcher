import { net as electronNet } from 'electron'
import {
  buildEastMoneySecid,
  inferEastMoneyMarket,
  normalizeStockCode,
  type MarketIndexQuote,
  type OrderBookLevel,
  type StockAnnouncement,
  type StockDailyBar,
  type StockMarket,
  type StockOrderBook,
  type StockQuote,
  type StockSearchItem,
  type StockTrendPoint
} from '@localforge/shared/stock-watcher'

const REQUEST_TIMEOUT_MS = 10_000
const DEFAULT_HEADERS: Record<string, string> = {
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
  referer: 'https://quote.eastmoney.com/'
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() && value !== '-') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

function scaleByPrecision(value: unknown, precision: number): number {
  const num = toFiniteNumber(value)
  if (num === null) return 0
  return num / Math.pow(10, precision)
}

function scalePercent(value: unknown): number {
  const num = toFiniteNumber(value)
  if (num === null) return 0
  return num / 100
}

export interface BatchQuoteTarget {
  id: string
  code: string
  market: StockMarket
  name?: string
}

interface EastMoneyUlistRow {
  f2?: unknown // 最新价
  f3?: unknown // 涨跌幅 (%) * 100
  f4?: unknown // 涨跌额
  f5?: unknown // 成交量（手）
  f6?: unknown // 成交额（元）
  f8?: unknown // 换手率 (%) * 100
  f12?: unknown // 代码
  f13?: unknown // 市场 0/1
  f14?: unknown // 名称
  f15?: unknown // 最高
  f16?: unknown // 最低
  f17?: unknown // 今开
  f18?: unknown // 昨收
  f152?: unknown // 小数位数精度
}

/**
 * 批量拉取东方财富实时行情快照。
 * 返回以 holding.id 为键的 StockQuote 映射。
 */
export async function fetchBatchQuotes(targets: BatchQuoteTarget[]): Promise<Record<string, StockQuote>> {
  if (!targets.length) return {}
  const secids = Array.from(new Set(targets.map((t) => buildEastMoneySecid(t.code, t.market))))
  const url = new URL('https://push2.eastmoney.com/api/qt/ulist.np/get')
  url.searchParams.set('fltt', '1')
  url.searchParams.set('invt', '2')
  url.searchParams.set('fields', 'f2,f3,f4,f5,f6,f8,f12,f13,f14,f15,f16,f17,f18,f152')
  url.searchParams.set('secids', secids.join(','))

  const response = await electronNet.fetch(url.toString(), {
    headers: DEFAULT_HEADERS,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  })
  if (!response.ok) {
    throw new Error(`东方财富行情接口响应异常（${response.status}）`)
  }
  const payload = (await response.json()) as { data?: { diff?: EastMoneyUlistRow[] } }
  const rows = Array.isArray(payload.data?.diff) ? payload.data.diff : []
  const now = Date.now()
  const bySecid = new Map<string, StockQuote>()

  for (const row of rows) {
    const code = typeof row.f12 === 'string' ? normalizeStockCode(row.f12) : ''
    if (!code) continue
    const market: StockMarket = row.f13 === 1 || row.f13 === '1' ? 1 : 0
    const precisionNum = toFiniteNumber(row.f152)
    const precision = precisionNum !== null && precisionNum >= 0 && precisionNum <= 4 ? Math.round(precisionNum) : 2
    const rawPrice = toFiniteNumber(row.f2)
    const suspended = rawPrice === null || rawPrice <= 0
    const prevClose = scaleByPrecision(row.f18, precision)
    const price = suspended ? prevClose : scaleByPrecision(rawPrice, precision)

    const quote: StockQuote = {
      code,
      name: typeof row.f14 === 'string' && row.f14.trim() ? row.f14.trim() : code,
      market,
      price,
      prevClose,
      open: scaleByPrecision(row.f17, precision),
      high: scaleByPrecision(row.f15, precision),
      low: scaleByPrecision(row.f16, precision),
      change: suspended ? 0 : scaleByPrecision(row.f4, precision),
      changePercent: suspended ? 0 : scalePercent(row.f3),
      volume: toFiniteNumber(row.f5) ?? 0,
      amount: toFiniteNumber(row.f6) ?? 0,
      turnoverRate: scalePercent(row.f8),
      precision,
      suspended,
      updatedAt: now
    }
    bySecid.set(buildEastMoneySecid(code, market), quote)
  }

  const result: Record<string, StockQuote> = {}
  for (const target of targets) {
    const matched = bySecid.get(buildEastMoneySecid(target.code, target.market))
    if (matched) {
      result[target.id] = matched
    }
  }
  return result
}

/**
 * 拉取单只标的最近 N 个 1 分钟分时点，并计算 1 分钟与 5 分钟涨跌幅。
 */
export async function fetchRecentTrends(
  code: string,
  market: StockMarket,
  limit = 10
): Promise<{
  points: StockTrendPoint[]
  oneMinuteChangePercent?: number
  fiveMinuteChangePercent?: number
}> {
  const url = new URL('https://push2his.eastmoney.com/api/qt/stock/trends2/get')
  url.searchParams.set('fields1', 'f1,f2,f3,f4,f5,f6,f7,f8,f9,f10,f11,f12,f13')
  url.searchParams.set('fields2', 'f51,f52,f53,f54,f55,f56,f57,f58')
  url.searchParams.set('ndays', '1')
  url.searchParams.set('iscr', '0')
  url.searchParams.set('secid', buildEastMoneySecid(code, market))

  const response = await electronNet.fetch(url.toString(), {
    headers: DEFAULT_HEADERS,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  })
  if (!response.ok) return { points: [] }

  const payload = (await response.json()) as { data?: { trends?: string[] } }
  const rawList = Array.isArray(payload.data?.trends) ? payload.data.trends : []
  if (!rawList.length) return { points: [] }

  const parsed: StockTrendPoint[] = []
  for (const line of rawList.slice(-Math.max(limit, 6))) {
    // 格式: "2026-12-29 14:55,16.10,16.13,16.14,16.09,1234,1988000,16.05"
    const parts = line.split(',')
    if (parts.length < 8) continue
    const time = parts[0].split(' ')[1] || parts[0]
    const price = Number(parts[2])
    const volume = Number(parts[5])
    const avgPrice = Number(parts[7])
    if (!Number.isFinite(price) || price <= 0) continue
    parsed.push({
      time,
      price,
      avgPrice: Number.isFinite(avgPrice) ? avgPrice : price,
      volume: Number.isFinite(volume) ? volume : 0
    })
  }

  const recent = parsed.slice(-limit)
  let oneMinuteChangePercent: number | undefined
  let fiveMinuteChangePercent: number | undefined

  if (recent.length >= 2) {
    const latest = recent[recent.length - 1].price
    const prev1 = recent[recent.length - 2].price
    if (prev1 > 0) oneMinuteChangePercent = ((latest - prev1) / prev1) * 100
  }
  if (recent.length >= 6) {
    const latest = recent[recent.length - 1].price
    const prev5 = recent[recent.length - 6].price
    if (prev5 > 0) fiveMinuteChangePercent = ((latest - prev5) / prev5) * 100
  }

  return { points: recent, oneMinuteChangePercent, fiveMinuteChangePercent }
}

/**
 * 拉取单只标的今日全天 1 分钟分时序列及昨收价，供「今日走势逐步回放测试」使用。
 */
export async function fetchFullDayTrends(
  code: string,
  market: StockMarket
): Promise<{
  preClose: number
  points: StockTrendPoint[]
}> {
  const url = new URL('https://push2his.eastmoney.com/api/qt/stock/trends2/get')
  url.searchParams.set('fields1', 'f1,f2,f3,f4,f5,f6,f7,f8,f9,f10,f11,f12,f13')
  url.searchParams.set('fields2', 'f51,f52,f53,f54,f55,f56,f57,f58')
  url.searchParams.set('ndays', '1')
  url.searchParams.set('iscr', '0')
  url.searchParams.set('secid', buildEastMoneySecid(code, market))

  const response = await electronNet.fetch(url.toString(), {
    headers: DEFAULT_HEADERS,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  })
  if (!response.ok) {
    throw new Error(`东方财富分时接口响应异常（${response.status}）`)
  }

  const payload = (await response.json()) as { data?: { preClose?: unknown; trends?: string[] } }
  const preClose = toFiniteNumber(payload.data?.preClose) ?? 0
  const rawList = Array.isArray(payload.data?.trends) ? payload.data.trends : []
  const points: StockTrendPoint[] = []

  for (const line of rawList) {
    const parts = line.split(',')
    if (parts.length < 8) continue
    const time = parts[0].split(' ')[1] || parts[0]
    const price = Number(parts[2])
    const volume = Number(parts[5])
    const avgPrice = Number(parts[7])
    if (!Number.isFinite(price) || price <= 0) continue
    points.push({
      time,
      price,
      avgPrice: Number.isFinite(avgPrice) ? avgPrice : price,
      volume: Number.isFinite(volume) ? volume : 0
    })
  }

  return { preClose, points }
}

function getBeijingTodayDateString(now: Date = new Date()): string {
  const utcMs = now.getTime() + now.getTimezoneOffset() * 60_000
  const bj = new Date(utcMs + 8 * 60 * 60_000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${bj.getFullYear()}-${pad(bj.getMonth() + 1)}-${pad(bj.getDate())}`
}

/**
 * 拉取前复权历史日 K 线（自动排除今天未收盘/当日数据，仅返回前 N 个已完成交易日），
 * 用于计算 MA5/MA10、前期压力位/支撑位和量能对比。
 */
export async function fetchRecentDailyBars(
  code: string,
  market: StockMarket,
  limit = 10
): Promise<StockDailyBar[]> {
  const url = new URL('https://push2his.eastmoney.com/api/qt/stock/kline/get')
  url.searchParams.set('secid', buildEastMoneySecid(code, market))
  url.searchParams.set('klt', '101')
  url.searchParams.set('fqt', '1')
  url.searchParams.set('end', '20500101')
  url.searchParams.set('lmt', String(limit + 2))
  url.searchParams.set('fields1', 'f1,f2,f3,f4,f5,f6')
  url.searchParams.set('fields2', 'f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61')

  const response = await electronNet.fetch(url.toString(), {
    headers: DEFAULT_HEADERS,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  })
  if (!response.ok) return []

  const payload = (await response.json()) as { data?: { klines?: string[] } }
  const rawList = Array.isArray(payload.data?.klines) ? payload.data.klines : []
  const today = getBeijingTodayDateString()
  const bars: StockDailyBar[] = []

  for (const line of rawList) {
    // 格式: "日期,开盘,收盘,最高,最低,成交量,成交额,振幅,涨跌幅,涨跌额,换手率"
    const parts = line.split(',')
    if (parts.length < 11) continue
    const date = parts[0].trim()
    if (!date || date >= today) continue
    const open = Number(parts[1])
    const close = Number(parts[2])
    const high = Number(parts[3])
    const low = Number(parts[4])
    const volume = Number(parts[5])
    const amount = Number(parts[6])
    const changePercent = Number(parts[8])
    const turnoverRate = Number(parts[10])
    if (!Number.isFinite(close) || close <= 0) continue
    bars.push({
      date,
      open: Number.isFinite(open) ? open : close,
      close,
      high: Number.isFinite(high) ? high : close,
      low: Number.isFinite(low) ? low : close,
      volume: Number.isFinite(volume) ? volume : 0,
      amount: Number.isFinite(amount) ? amount : 0,
      changePercent: Number.isFinite(changePercent) ? changePercent : 0,
      turnoverRate: Number.isFinite(turnoverRate) ? turnoverRate : 0
    })
  }

  return bars.slice(-limit)
}

/**
 * 批量拉取 A 股三大核心指数（上证指数、深证成指、创业板指），供大盘联动参考。
 */
export async function fetchMarketIndices(): Promise<MarketIndexQuote[]> {
  const url = new URL('https://push2.eastmoney.com/api/qt/ulist.np/get')
  url.searchParams.set('fltt', '2')
  url.searchParams.set('invt', '2')
  url.searchParams.set('fields', 'f2,f3,f12,f14')
  url.searchParams.set('secids', '1.000001,0.399001,0.399006')

  const response = await electronNet.fetch(url.toString(), {
    headers: DEFAULT_HEADERS,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  })
  if (!response.ok) return []

  const payload = (await response.json()) as {
    data?: { diff?: Array<{ f2?: unknown; f3?: unknown; f12?: unknown; f14?: unknown }> }
  }
  const rows = Array.isArray(payload.data?.diff) ? payload.data.diff : []
  const now = Date.now()
  const result: MarketIndexQuote[] = []

  for (const row of rows) {
    const code = typeof row.f12 === 'string' ? row.f12 : ''
    const name = typeof row.f14 === 'string' ? row.f14 : code
    const price = toFiniteNumber(row.f2)
    const changePercent = toFiniteNumber(row.f3) ?? 0
    if (!code || price === null || price <= 0) continue
    result.push({ code, name, price, changePercent, updatedAt: now })
  }
  return result
}

/**
 * 拉取单只个股的五档盘口、委比委差、内外盘、主力资金流向与所属行业板块。
 */
export async function fetchStockOrderBook(code: string, market: StockMarket): Promise<StockOrderBook | undefined> {
  const secid = buildEastMoneySecid(code, market)
  const stockUrl = new URL('https://push2.eastmoney.com/api/qt/stock/get')
  stockUrl.searchParams.set('secid', secid)
  stockUrl.searchParams.set('invt', '2')
  stockUrl.searchParams.set('fltt', '2')
  stockUrl.searchParams.set(
    'fields',
    'f11,f12,f13,f14,f15,f16,f17,f18,f19,f20,f31,f32,f33,f34,f35,f36,f37,f38,f39,f40,f49,f127,f137,f161,f191,f192'
  )

  const flowUrl = new URL('https://push2.eastmoney.com/api/qt/stock/fflow/kline/get')
  flowUrl.searchParams.set('secid', secid)
  flowUrl.searchParams.set('lmt', '1')
  flowUrl.searchParams.set('klt', '1')
  flowUrl.searchParams.set('fields1', 'f1,f2,f3')
  flowUrl.searchParams.set('fields2', 'f51,f52,f53,f54,f55,f56')

  const [stockRes, flowRes] = await Promise.all([
    electronNet.fetch(stockUrl.toString(), { headers: DEFAULT_HEADERS, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }).catch(() => null),
    electronNet.fetch(flowUrl.toString(), { headers: DEFAULT_HEADERS, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }).catch(() => null)
  ])

  if (!stockRes || !stockRes.ok) return undefined
  const stockPayload = (await stockRes.json()) as { data?: Record<string, unknown> }
  const d = stockPayload.data
  if (!d) return undefined

  const parseLevels = (pairs: Array<[string, string]>): OrderBookLevel[] => {
    const levels: OrderBookLevel[] = []
    for (const [pKey, vKey] of pairs) {
      const price = toFiniteNumber(d[pKey])
      const volume = toFiniteNumber(d[vKey])
      if (price !== null && price > 0 && volume !== null && volume >= 0) {
        levels.push({ price, volume })
      }
    }
    return levels
  }

  // 买一(f19/f20) ~ 买五(f11/f12)，卖一(f39/f40) ~ 卖五(f31/f32)
  const bids = parseLevels([['f19', 'f20'], ['f17', 'f18'], ['f15', 'f16'], ['f13', 'f14'], ['f11', 'f12']])
  const asks = parseLevels([['f39', 'f40'], ['f37', 'f38'], ['f35', 'f36'], ['f33', 'f34'], ['f31', 'f32']])

  let mainNetInflow = toFiniteNumber(d.f137) ?? undefined
  let largeNetInflow: number | undefined
  let superLargeNetInflow: number | undefined

  if (flowRes && flowRes.ok) {
    try {
      const flowPayload = (await flowRes.json()) as { data?: { klines?: string[] } }
      const latestLine = Array.isArray(flowPayload.data?.klines) ? flowPayload.data.klines.slice(-1)[0] : undefined
      if (latestLine) {
        // 时间, 主力净流入, 小单, 中单, 大单, 超大单
        const parts = latestLine.split(',')
        if (parts.length >= 6) {
          const m = toFiniteNumber(parts[1])
          const l = toFiniteNumber(parts[4])
          const sl = toFiniteNumber(parts[5])
          if (m !== null) mainNetInflow = m
          if (l !== null) largeNetInflow = l
          if (sl !== null) superLargeNetInflow = sl
        }
      }
    } catch {
      // 忽略分时资金解析失败
    }
  }

  return {
    sectorName: typeof d.f127 === 'string' && d.f127.trim() && d.f127 !== '-' ? d.f127.trim() : undefined,
    outerVolume: toFiniteNumber(d.f49) ?? 0,
    innerVolume: toFiniteNumber(d.f161) ?? 0,
    bidAskRatio: toFiniteNumber(d.f191) ?? undefined,
    bidAskDiff: toFiniteNumber(d.f192) ?? undefined,
    mainNetInflow,
    largeNetInflow,
    superLargeNetInflow,
    bids,
    asks,
    updatedAt: Date.now()
  }
}

/**
 * 拉取个股最近 5 条公告标题与日期（东方财富公告中心公开接口）。
 */
export async function fetchStockAnnouncements(code: string, limit = 5): Promise<StockAnnouncement[]> {
  const normalized = normalizeStockCode(code)
  if (!normalized) return []
  const url = new URL('https://np-anotice-stock.eastmoney.com/api/security/ann')
  url.searchParams.set('sr', '-1')
  url.searchParams.set('page_size', String(limit))
  url.searchParams.set('page_index', '1')
  url.searchParams.set('ann_type', 'A')
  url.searchParams.set('stock_list', normalized)

  const response = await electronNet.fetch(url.toString(), {
    headers: DEFAULT_HEADERS,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  })
  if (!response.ok) return []

  const payload = (await response.json()) as {
    data?: { list?: Array<{ title_ch?: unknown; notice_date?: unknown }> }
  }
  const rows = Array.isArray(payload.data?.list) ? payload.data.list : []
  const items: StockAnnouncement[] = []
  for (const row of rows) {
    const title = typeof row.title_ch === 'string' ? row.title_ch.trim() : ''
    const rawDate = typeof row.notice_date === 'string' ? row.notice_date.trim() : ''
    if (!title) continue
    items.push({ title, date: rawDate.slice(0, 10) || '' })
  }
  return items
}

interface EastMoneySuggestRow {
  Code?: string
  Name?: string
  MktNum?: string
  Classify?: string
  SecurityTypeName?: string
}

/**
 * 东方财富股票/ETF 搜索联想，用于添加持仓时快速匹配代码和市场。
 */
export async function searchEastMoneyStocks(keyword: string): Promise<StockSearchItem[]> {
  const query = keyword.trim()
  if (!query) return []
  const url = new URL('https://searchapi.eastmoney.com/api/suggest/get')
  url.searchParams.set('input', query)
  url.searchParams.set('type', '14')
  url.searchParams.set('token', 'D43BF722C8E33BDC906FB84D85E326E8')
  url.searchParams.set('count', '10')

  const response = await electronNet.fetch(url.toString(), {
    headers: DEFAULT_HEADERS,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  })
  if (!response.ok) return []

  const payload = (await response.json()) as { QuotationCodeTable?: { Data?: EastMoneySuggestRow[] } }
  const rows = Array.isArray(payload.QuotationCodeTable?.Data) ? payload.QuotationCodeTable.Data : []
  const allowedMarkets = new Set(['0', '1'])
  const items: StockSearchItem[] = []
  const seen = new Set<string>()

  for (const row of rows) {
    const code = typeof row.Code === 'string' ? normalizeStockCode(row.Code) : ''
    const name = typeof row.Name === 'string' ? row.Name.trim() : ''
    if (!/^\d{6}$/.test(code) || !name) continue
    if (row.MktNum && !allowedMarkets.has(String(row.MktNum))) continue
    const market: StockMarket = row.MktNum === '1' ? 1 : row.MktNum === '0' ? 0 : inferEastMoneyMarket(code)
    const key = `${market}.${code}`
    if (seen.has(key)) continue
    seen.add(key)
    const label = row.SecurityTypeName || (market === 1 ? '沪A' : '深A')
    items.push({ code, name, market, marketLabel: label })
  }
  return items
}
