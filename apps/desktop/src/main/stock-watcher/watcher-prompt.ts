import {
  calculateHoldingMetrics,
  isAShareTradingTime,
  type StockHolding,
  type StockQuote,
  type StockWatcherSettings,
  type WatcherChatMessage,
  type WatcherTriggerType
} from '@localforge/shared/stock-watcher'
import type { LlmChatRequest } from '@localforge/shared/model-config'

export interface DetectedTrigger {
  type: Exclude<WatcherTriggerType, 'manual' | 'user'>
  label: string
  urgent: boolean
  reason: string
}

/**
 * 评估单只持仓在当前行情快照下是否触发盯盘条件（优先级：止损 > 止盈 > 1分钟急涨急跌 > 日内大幅波动 > 定时巡检）。
 */
export function evaluateHoldingTrigger(params: {
  holding: StockHolding
  quote: StockQuote
  settings: StockWatcherSettings
  now: number
  lastPeriodicAt: number
  cooldownMap: Map<string, number>
}): DetectedTrigger | null {
  const { holding, quote, settings, now, lastPeriodicAt, cooldownMap } = params
  if (!holding.enabled || quote.suspended || quote.price <= 0) return null

  const cooldownMs = settings.cooldownMin * 60_000
  const canTrigger = (type: string) => {
    const last = cooldownMap.get(`${holding.id}:${type}`)
    return !last || now - last >= cooldownMs
  }

  const p = (n: number) => n.toFixed(quote.precision)

  // 1. 止损触发
  if (holding.stopLossPrice && holding.stopLossPrice > 0 && quote.price <= holding.stopLossPrice) {
    if (canTrigger('stop-loss')) {
      return {
        type: 'stop-loss',
        label: `触及止损 ≤ ${p(holding.stopLossPrice)}`,
        urgent: true,
        reason: `现价 ${p(quote.price)} 已跌破/触及设定止损价 ${p(holding.stopLossPrice)}`
      }
    }
  }

  // 2. 止盈触发
  if (holding.takeProfitPrice && holding.takeProfitPrice > 0 && quote.price >= holding.takeProfitPrice) {
    if (canTrigger('take-profit')) {
      return {
        type: 'take-profit',
        label: `触及止盈 ≥ ${p(holding.takeProfitPrice)}`,
        urgent: true,
        reason: `现价 ${p(quote.price)} 已突破/触及设定止盈价 ${p(holding.takeProfitPrice)}`
      }
    }
  }

  // 3. 分钟级急涨急跌
  const minuteThreshold = holding.minuteChangeThreshold ?? settings.minuteChangeThreshold
  const oneMin = quote.oneMinuteChangePercent
  if (typeof oneMin === 'number' && Number.isFinite(oneMin) && Math.abs(oneMin) >= minuteThreshold) {
    const type = oneMin > 0 ? 'minute-surge' : 'minute-drop'
    if (canTrigger(type)) {
      const sign = oneMin > 0 ? '+' : ''
      return {
        type,
        label: oneMin > 0 ? `1分钟急拉 ${sign}${oneMin.toFixed(2)}%` : `1分钟急跌 ${oneMin.toFixed(2)}%`,
        urgent: true,
        reason: `最近 1 分钟快速波动 ${sign}${oneMin.toFixed(2)}%（阈值 ${minuteThreshold}%）`
      }
    }
  }

  // 4. 日内大幅波动
  const dailyThreshold = holding.dailyChangeThreshold ?? settings.dailyChangeThreshold
  if (Math.abs(quote.changePercent) >= dailyThreshold) {
    const type = quote.changePercent > 0 ? 'daily-surge' : 'daily-drop'
    if (canTrigger(type)) {
      const sign = quote.changePercent > 0 ? '+' : ''
      return {
        type,
        label: quote.changePercent > 0 ? `日内大涨 ${sign}${quote.changePercent.toFixed(2)}%` : `日内大跌 ${quote.changePercent.toFixed(2)}%`,
        urgent: true,
        reason: `今日涨跌幅达到 ${sign}${quote.changePercent.toFixed(2)}%（阈值 ${dailyThreshold}%）`
      }
    }
  }

  // 5. 定时巡检
  if (settings.periodicReportMin > 0) {
    const intervalMs = settings.periodicReportMin * 60_000
    if (now - lastPeriodicAt >= intervalMs) {
      return {
        type: 'periodic',
        label: `定时巡检（每 ${settings.periodicReportMin} 分钟）`,
        urgent: false,
        reason: `到达 ${settings.periodicReportMin} 分钟定时巡检周期`
      }
    }
  }

  return null
}

function formatAmount(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return '0'
  if (amount >= 1e8) return `${(amount / 1e8).toFixed(2)}亿`
  if (amount >= 1e4) return `${(amount / 1e4).toFixed(1)}万`
  return amount.toFixed(0)
}

function formatTime(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

export function buildSingleStockContextText(holding: StockHolding, quote?: StockQuote): string {
  const now = new Date()
  const tradingText = isAShareTradingTime(now) ? '交易时段内' : '非交易时段（盘前/午休/盘后）'
  const lines: string[] = [
    `当前时间：${formatTime(now)}（${tradingText}）`,
    `标的：${holding.name}（${holding.code}，${holding.market === 1 ? '沪市' : '深/北市'}）`,
    `持仓：${holding.quantity} 股，成本价 ${holding.costPrice.toFixed(quote?.precision ?? 2)} 元`
  ]
  if (holding.takeProfitPrice) lines.push(`目标止盈价：${holding.takeProfitPrice}`)
  if (holding.stopLossPrice) lines.push(`目标止损价：${holding.stopLossPrice}`)
  if (holding.notes?.trim()) lines.push(`个人备注/计划：${holding.notes.trim()}`)

  if (!quote) {
    lines.push('实时行情：暂未获取到最新行情数据')
    return lines.join('\n')
  }

  const p = (n: number) => n.toFixed(quote.precision)
  const metrics = calculateHoldingMetrics(holding, quote)
  const sign = (n: number) => (n > 0 ? '+' : '')

  if (quote.suspended) {
    lines.push(`实时行情：停牌/无成交（昨收 ${p(quote.prevClose)}）`)
  } else {
    lines.push(
      `实时行情：现价 ${p(quote.price)}（${sign(quote.changePercent)}${quote.changePercent.toFixed(2)}%，${sign(quote.change)}${p(quote.change)}），今开 ${p(quote.open)}，最高 ${p(quote.high)}，最低 ${p(quote.low)}，昨收 ${p(quote.prevClose)}`,
      `量能：成交额 ${formatAmount(quote.amount)}，换手率 ${quote.turnoverRate.toFixed(2)}%`,
      `持仓盈亏：浮盈亏 ${sign(metrics.profit)}${metrics.profit.toFixed(2)} 元（${sign(metrics.profitPercent)}${metrics.profitPercent.toFixed(2)}%），当日盈亏 ${sign(metrics.todayProfit)}${metrics.todayProfit.toFixed(2)} 元，当前市值 ${metrics.marketValue.toFixed(2)} 元`
    )
    if (typeof quote.oneMinuteChangePercent === 'number') {
      lines.push(`短线涨速：近1分钟 ${sign(quote.oneMinuteChangePercent)}${quote.oneMinuteChangePercent.toFixed(2)}%${typeof quote.fiveMinuteChangePercent === 'number' ? `，近5分钟 ${sign(quote.fiveMinuteChangePercent)}${quote.fiveMinuteChangePercent.toFixed(2)}%` : ''}`)
    }
    if (quote.recentTrends?.length) {
      const trendText = quote.recentTrends
        .slice(-10)
        .map((pt) => `${pt.time} ${p(pt.price)}(均${p(pt.avgPrice)})`)
        .join(' -> ')
      lines.push(`近10分钟分时：${trendText}`)
    }
  }

  return lines.join('\n')
}

const SYSTEM_PROMPT = `你是一名专注 A 股盘中实战的个股盯盘参谋，负责为用户的单个持仓提供分钟级盘面解读与操作建议。

风格与原则：
1. 紧扣 A 股交易规则（T+1 制度：当日买入不可当日卖出，仅已有底仓可做正 T / 倒 T；考虑涨跌幅限制与量价配合）。
2. 兼顾「止盈止损纪律提醒」与「日内做 T / 仓位调整思路」，给出的点位和条件要具体、可执行。
3. 语言简练干脆，盘中方便扫读，严格控制在 180~350 字以内，不要长篇大论。
4. 必须基于提供的实时行情与分时数据客观分析，严禁编造未提供的消息面或数据。
5. 每次建议末尾用一句话提示关键防守位，并附“以上仅供参考，不构成投资建议”。

固定输出结构（自动盯盘/立即分析时使用）：
- **盘面速览**：现价位置、分时均价强弱及短线动能
- **操作建议**：止盈/止损执行提醒 + 日内做 T 或仓位调整思路
- **风控提示**：关键支撑/压力位与风险说明`

export function buildLlmMessagesForStock(params: {
  holding: StockHolding
  quote?: StockQuote
  history: WatcherChatMessage[]
  triggerReason?: string
  userQuestion?: string
}): LlmChatRequest['messages'] {
  const { holding, quote, history, triggerReason, userQuestion } = params
  const messages: LlmChatRequest['messages'] = [{ role: 'system', content: SYSTEM_PROMPT }]

  // 携带最近 6 条已完成的历史对话，保持单股连续上下文且控制 Token
  const recentHistory = history
    .filter((m) => m.state === 'complete' && m.content.trim())
    .slice(-6)

  for (const item of recentHistory) {
    messages.push({ role: item.role, content: item.content })
  }

  const contextText = buildSingleStockContextText(holding, quote)
  if (userQuestion) {
    messages.push({
      role: 'user',
      content: `【最新个股持仓与行情】\n${contextText}\n\n【用户追问】\n${userQuestion}`
    })
  } else {
    messages.push({
      role: 'user',
      content: `【触发原因】${triggerReason || '手动立即分析'}\n\n【最新个股持仓与行情】\n${contextText}\n\n请给出本只股票当前的盯盘建议。`
    })
  }

  return messages
}
