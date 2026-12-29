import {
  calculateHoldingMetrics,
  getAvailableSellQuantity,
  getBeijingDateString,
  isAShareTradingTime,
  type MarketIndexQuote,
  type StockHolding,
  type StockQuote,
  type StockReviewPlan,
  type StockTradeRecord,
  type StockWatcherSettings,
  type WatcherChatMessage,
  type WatcherTriggerType
} from '@localforge/shared/stock-watcher'
import type { LlmChatRequest } from '@localforge/shared/model-config'

export interface DetectedTrigger {
  type: Exclude<WatcherTriggerType, 'manual' | 'user' | 'replay' | 'review'>
  label: string
  urgent: boolean
  reason: string
}

/**
 * 重点时刻雷达：评估单只持仓当前是否命中关键交易时刻。
 * 优先级：止损 > 止盈 > 30秒/1分钟急拉急跌 > 突破前5日压力/破前5日支撑 > 放量创日内新高/新低 > 放量穿/破分时均线 > 突发放量 > 日内大涨大跌 > 定时巡检
 */
export function evaluateHoldingTrigger(params: {
  holding: StockHolding
  quote: StockQuote
  settings: StockWatcherSettings
  now: number
  lastPeriodicAt: number
  cooldownMap: Map<string, number>
  intradayPriorHigh?: number
  intradayPriorLow?: number
}): DetectedTrigger | null {
  const { holding, quote, settings, now, lastPeriodicAt, cooldownMap, intradayPriorHigh, intradayPriorLow } = params
  if (!holding.enabled || quote.suspended || quote.price <= 0) return null

  const cooldownMs = settings.cooldownMin * 60_000
  const canTrigger = (type: string) => {
    const last = cooldownMap.get(`${holding.id}:${type}`)
    return !last || now - last >= cooldownMs
  }

  const p = (n: number) => n.toFixed(quote.precision)
  const sign = (n: number) => (n > 0 ? '+' : '')

  // 1. 止损触发 / 逼近预警
  if (holding.stopLossPrice && holding.stopLossPrice > 0) {
    if (quote.price <= holding.stopLossPrice && canTrigger('stop-loss')) {
      return {
        type: 'stop-loss',
        label: `触及止损 ≤ ${p(holding.stopLossPrice)}`,
        urgent: true,
        reason: `现价 ${p(quote.price)} 已跌破/触及设定止损价 ${p(holding.stopLossPrice)}`
      }
    }
    const distPct = ((quote.price - holding.stopLossPrice) / holding.stopLossPrice) * 100
    if (distPct > 0 && distPct <= 0.5 && canTrigger('stop-loss-near')) {
      return {
        type: 'stop-loss',
        label: `逼近止损（差 ${distPct.toFixed(2)}%）`,
        urgent: true,
        reason: `现价 ${p(quote.price)} 距设定止损价 ${p(holding.stopLossPrice)} 仅剩 ${distPct.toFixed(2)}%，需高度警惕`
      }
    }
  }

  // 2. 止盈触发 / 逼近预警
  if (holding.takeProfitPrice && holding.takeProfitPrice > 0) {
    if (quote.price >= holding.takeProfitPrice && canTrigger('take-profit')) {
      return {
        type: 'take-profit',
        label: `触及止盈 ≥ ${p(holding.takeProfitPrice)}`,
        urgent: true,
        reason: `现价 ${p(quote.price)} 已突破/触及设定止盈价 ${p(holding.takeProfitPrice)}`
      }
    }
    const distPct = ((holding.takeProfitPrice - quote.price) / quote.price) * 100
    if (distPct > 0 && distPct <= 0.5 && canTrigger('take-profit-near')) {
      return {
        type: 'take-profit',
        label: `逼近止盈（差 ${distPct.toFixed(2)}%）`,
        urgent: true,
        reason: `现价 ${p(quote.price)} 距设定止盈价 ${p(holding.takeProfitPrice)} 仅差 ${distPct.toFixed(2)}%，准备分批落袋`
      }
    }
  }

  // 3. 最新 30 秒 / 1 分钟急拉急跌
  const minuteThreshold = holding.minuteChangeThreshold ?? settings.minuteChangeThreshold
  const thirtySec = quote.thirtySecChangePercent
  const thirtySecThreshold = Math.max(0.5, Number((minuteThreshold * 0.65).toFixed(2)))
  if (typeof thirtySec === 'number' && Number.isFinite(thirtySec) && Math.abs(thirtySec) >= thirtySecThreshold) {
    const type = thirtySec > 0 ? 'minute-surge' : 'minute-drop'
    if (canTrigger(type)) {
      return {
        type,
        label: thirtySec > 0 ? `30秒急拉 ${sign(thirtySec)}${thirtySec.toFixed(2)}%` : `30秒急跌 ${thirtySec.toFixed(2)}%`,
        urgent: true,
        reason: `最新 30 秒快速异动 ${sign(thirtySec)}${thirtySec.toFixed(2)}%（阈值 ${thirtySecThreshold}%）`
      }
    }
  }

  const oneMin = quote.oneMinuteChangePercent
  if (typeof oneMin === 'number' && Number.isFinite(oneMin) && Math.abs(oneMin) >= minuteThreshold) {
    const type = oneMin > 0 ? 'minute-surge' : 'minute-drop'
    if (canTrigger(type)) {
      return {
        type,
        label: oneMin > 0 ? `1分钟急拉 ${sign(oneMin)}${oneMin.toFixed(2)}%` : `1分钟急跌 ${oneMin.toFixed(2)}%`,
        urgent: true,
        reason: `最新 1 分钟快速波动 ${sign(oneMin)}${oneMin.toFixed(2)}%（阈值 ${minuteThreshold}%）`
      }
    }
  }

  // 4. 突破前 5 日压力位 / 跌破前 5 日支撑位
  if (quote.recentDailyBars && quote.recentDailyBars.length >= 3) {
    const last5 = quote.recentDailyBars.slice(-5)
    const high5 = Math.max(...last5.map((b) => b.high))
    const low5 = Math.min(...last5.map((b) => b.low))
    if (quote.price >= high5 && high5 > 0 && canTrigger('breakout-high')) {
      return {
        type: 'breakout-high',
        label: `突破5日压力位 ${p(high5)}`,
        urgent: true,
        reason: `现价 ${p(quote.price)} 突破前 5 个交易日高点压力位 ${p(high5)}`
      }
    }
    if (quote.price <= low5 && low5 > 0 && canTrigger('breakdown-low')) {
      return {
        type: 'breakdown-low',
        label: `跌破5日支撑位 ${p(low5)}`,
        urgent: true,
        reason: `现价 ${p(quote.price)} 跌破前 5 个交易日低点支撑位 ${p(low5)}`
      }
    }
  }

  // 计算近 5 分钟量能倍数（用于过滤假突破/杂波）
  const trends = quote.recentTrends ?? []
  const latestPt = trends.length >= 1 ? trends[trends.length - 1] : undefined
  const prevPt = trends.length >= 2 ? trends[trends.length - 2] : undefined
  let volRatio = 1
  if (trends.length >= 6 && latestPt) {
    const prev5AvgVol = trends.slice(-6, -1).reduce((s, pt) => s + pt.volume, 0) / 5
    if (prev5AvgVol > 0) volRatio = latestPt.volume / prev5AvgVol
  }

  // 5. 盘中放量创日内新高 / 破日内新低
  if (intradayPriorHigh && intradayPriorHigh > 0 && quote.price > intradayPriorHigh && volRatio >= 1.3 && canTrigger('breakout-high')) {
    return {
      type: 'breakout-high',
      label: `放量创日内新高 ${p(quote.price)}`,
      urgent: true,
      reason: `现价 ${p(quote.price)} 放量（${volRatio.toFixed(1)}倍均量）突破此前日内高点 ${p(intradayPriorHigh)}`
    }
  }
  if (intradayPriorLow && intradayPriorLow > 0 && quote.price < intradayPriorLow && volRatio >= 1.3 && canTrigger('breakdown-low')) {
    return {
      type: 'breakdown-low',
      label: `放量破日内新低 ${p(quote.price)}`,
      urgent: true,
      reason: `现价 ${p(quote.price)} 放量（${volRatio.toFixed(1)}倍均量）跌破此前日内低点 ${p(intradayPriorLow)}`
    }
  }

  // 6. 放量上穿 / 跌破分时均价线（VWAP）
  if (latestPt && prevPt && latestPt.avgPrice > 0 && prevPt.avgPrice > 0 && volRatio >= 1.2) {
    const crossedUp = prevPt.price <= prevPt.avgPrice && latestPt.price > latestPt.avgPrice * 1.001
    const crossedDown = prevPt.price >= prevPt.avgPrice && latestPt.price < latestPt.avgPrice * 0.999
    if (crossedUp && canTrigger('cross-vwap-up')) {
      return {
        type: 'cross-vwap-up',
        label: `放量站上均价线 ${p(latestPt.avgPrice)}`,
        urgent: true,
        reason: `现价 ${p(latestPt.price)} 放量（${volRatio.toFixed(1)}倍均量）向上突破分时均价线 ${p(latestPt.avgPrice)}`
      }
    }
    if (crossedDown && canTrigger('cross-vwap-down')) {
      return {
        type: 'cross-vwap-down',
        label: `放量跌破均价线 ${p(latestPt.avgPrice)}`,
        urgent: true,
        reason: `现价 ${p(latestPt.price)} 放量（${volRatio.toFixed(1)}倍均量）跌破分时均价线 ${p(latestPt.avgPrice)}`
      }
    }
  }

  // 7. 突发放量异动（量能 ≥ 2.5 倍且价格有方向性变动）
  if (volRatio >= 2.5 && typeof oneMin === 'number' && Math.abs(oneMin) >= 0.5 && canTrigger('volume-spike')) {
    return {
      type: 'volume-spike',
      label: `突发放量 ${volRatio.toFixed(1)}倍（${sign(oneMin)}${oneMin.toFixed(2)}%）`,
      urgent: true,
      reason: `最新 1 分钟成交量突增至近 5 分钟均量的 ${volRatio.toFixed(1)} 倍，价格变动 ${sign(oneMin)}${oneMin.toFixed(2)}%`
    }
  }

  // 8. 日内大幅波动
  const dailyThreshold = holding.dailyChangeThreshold ?? settings.dailyChangeThreshold
  if (Math.abs(quote.changePercent) >= dailyThreshold) {
    const type = quote.changePercent > 0 ? 'daily-surge' : 'daily-drop'
    if (canTrigger(type)) {
      return {
        type,
        label: quote.changePercent > 0 ? `日内大涨 ${sign(quote.changePercent)}${quote.changePercent.toFixed(2)}%` : `日内大跌 ${quote.changePercent.toFixed(2)}%`,
        urgent: true,
        reason: `今日涨跌幅达到 ${sign(quote.changePercent)}${quote.changePercent.toFixed(2)}%（阈值 ${dailyThreshold}%）`
      }
    }
  }

  // 9. 定时巡检（仅当用户主动开启 periodicReportSec > 0 时触发）
  if (settings.periodicReportSec > 0) {
    const intervalMs = Math.max(1000, settings.periodicReportSec * 1000 - 1500)
    if (now - lastPeriodicAt >= intervalMs) {
      const periodLabel =
        settings.periodicReportSec < 60
          ? `每 ${settings.periodicReportSec} 秒`
          : `每 ${Math.round(settings.periodicReportSec / 60)} 分钟`
      return {
        type: 'periodic',
        label: `定时盘面分析（${periodLabel}）`,
        urgent: false,
        reason: `到达 ${periodLabel} 定时盘面分析周期`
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

function formatSignedAmount(amount: number): string {
  if (!Number.isFinite(amount)) return '0'
  const sign = amount > 0 ? '+' : amount < 0 ? '-' : ''
  const abs = Math.abs(amount)
  if (abs >= 1e8) return `${sign}${(abs / 1e8).toFixed(2)}亿`
  if (abs >= 1e4) return `${sign}${(abs / 1e4).toFixed(1)}万`
  return `${sign}${abs.toFixed(0)}`
}

export function buildSingleStockContextText(
  holding: StockHolding,
  quote?: StockQuote,
  simulatedTime?: string,
  extra?: {
    marketIndices?: MarketIndexQuote[]
    todayTrades?: StockTradeRecord[]
    previousReview?: StockReviewPlan
  }
): string {
  const now = new Date()
  const todayStr = getBeijingDateString(now)
  const availableSell = getAvailableSellQuantity(holding, todayStr)
  const timeHeader = simulatedTime
    ? `当前时间：今日 ${simulatedTime}（模拟盘中交易时段回放，请严格按此时刻盘中视角分析，不要假设已收盘）`
    : `当前时间：${formatTime(now)}（${isAShareTradingTime(now) ? '交易时段内' : '非交易时段（盘前/午休/盘后）'}）`
  const lines: string[] = [
    timeHeader,
    `标的：${holding.name}（${holding.code}，${holding.market === 1 ? '沪市' : '深/北市'}${quote?.orderBook?.sectorName ? ` · 所属行业：${quote.orderBook.sectorName}` : ''}）`,
    `持仓：总持仓 ${holding.quantity} 股（今日 T+1 可卖 ${availableSell} 股），动态成本价 ${holding.costPrice.toFixed(quote?.precision ?? 2)} 元`
  ]
  if (holding.takeProfitPrice) lines.push(`目标止盈价：${holding.takeProfitPrice}`)
  if (holding.stopLossPrice) lines.push(`目标止损价：${holding.stopLossPrice}`)
  if (holding.notes?.trim()) lines.push(`个人备注/计划：${holding.notes.trim()}`)

  if (extra?.marketIndices?.length) {
    const idxText = extra.marketIndices
      .map((i) => `${i.name} ${i.price.toFixed(2)}(${i.changePercent > 0 ? '+' : ''}${i.changePercent.toFixed(2)}%)`)
      .join('｜')
    lines.push(`大盘环境：${idxText}`)
  }

  if (extra?.todayTrades?.length) {
    const tradeText = extra.todayTrades
      .map((t) => `${t.side === 'buy' ? '买入' : '卖出'}${t.quantity}股@${t.price}${t.note ? `(${t.note})` : ''}`)
      .join('；')
    lines.push(`今日已执行操作：${tradeText}`)
  }

  if (extra?.previousReview && extra.previousReview.tradeDate < todayStr) {
    lines.push(`上一交易日（${extra.previousReview.tradeDate}）收盘预案摘要：\n${extra.previousReview.content.slice(0, 360)}`)
  }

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
    const speedParts: string[] = []
    if (typeof quote.thirtySecChangePercent === 'number') {
      speedParts.push(`最新30秒 ${sign(quote.thirtySecChangePercent)}${quote.thirtySecChangePercent.toFixed(2)}%`)
    }
    if (typeof quote.oneMinuteChangePercent === 'number') {
      speedParts.push(`近1分钟 ${sign(quote.oneMinuteChangePercent)}${quote.oneMinuteChangePercent.toFixed(2)}%`)
    }
    if (typeof quote.fiveMinuteChangePercent === 'number') {
      speedParts.push(`近5分钟 ${sign(quote.fiveMinuteChangePercent)}${quote.fiveMinuteChangePercent.toFixed(2)}%`)
    }
    if (speedParts.length) {
      lines.push(`短线涨速：${speedParts.join('，')}`)
    }
    if (quote.recentTrends?.length) {
      const trendText = quote.recentTrends
        .slice(-10)
        .map((pt) => `${pt.time} ${p(pt.price)}(均${p(pt.avgPrice)})`)
        .join(' -> ')
      lines.push(`近10分钟分时：${trendText}`)
    }

    if (quote.orderBook && !simulatedTime) {
      const ob = quote.orderBook
      const obParts: string[] = [
        `外盘 ${ob.outerVolume}手 / 内盘 ${ob.innerVolume}手`
      ]
      if (typeof ob.bidAskRatio === 'number') obParts.push(`委比 ${sign(ob.bidAskRatio)}${ob.bidAskRatio.toFixed(2)}%`)
      if (typeof ob.mainNetInflow === 'number') obParts.push(`主力净流入 ${formatSignedAmount(ob.mainNetInflow)}`)
      if (typeof ob.superLargeNetInflow === 'number') obParts.push(`超大单 ${formatSignedAmount(ob.superLargeNetInflow)}`)
      if (typeof ob.largeNetInflow === 'number') obParts.push(`大单 ${formatSignedAmount(ob.largeNetInflow)}`)
      lines.push(`盘口与主力资金：${obParts.join('，')}`)
      if (ob.bids.length || ob.asks.length) {
        const askStr = ob.asks.slice(0, 3).map((l, idx) => `卖${idx + 1} ${p(l.price)}(${l.volume}手)`).join(' ')
        const bidStr = ob.bids.slice(0, 3).map((l, idx) => `买${idx + 1} ${p(l.price)}(${l.volume}手)`).join(' ')
        lines.push(`盘口挂单：${askStr}${askStr && bidStr ? ' ｜ ' : ''}${bidStr}`)
      }
    }
  }

  if (quote.announcements?.length) {
    const annLines = quote.announcements
      .slice(0, 5)
      .map((a) => `  [${a.date}] ${a.title}`)
      .join('\n')
    lines.push(`近期公告标题：\n${annLines}`)
  }

  if (quote.recentDailyBars?.length) {
    const bars = quote.recentDailyBars
    const last5 = bars.slice(-5)
    const high5 = Math.max(...last5.map((b) => b.high))
    const low5 = Math.min(...last5.map((b) => b.low))
    const ma5 = last5.reduce((sum, b) => sum + b.close, 0) / last5.length
    const ma10 = bars.length >= 10
      ? bars.slice(-10).reduce((sum, b) => sum + b.close, 0) / 10
      : undefined
    const high10 = Math.max(...bars.map((b) => b.high))
    const low10 = Math.min(...bars.map((b) => b.low))
    const avgAmt5 = last5.reduce((sum, b) => sum + b.amount, 0) / last5.length

    lines.push(
      `历史日K技术参考（不含今日，近${bars.length}个交易日）：5日高点(短期压力) ${p(high5)}，5日低点(短期支撑) ${p(low5)}，MA5 ${p(ma5)}${ma10 !== undefined ? `，MA10 ${p(ma10)}` : ''}，${bars.length}日区间 ${p(low10)}~${p(high10)}，近5日均成交额 ${formatAmount(avgAmt5)}`
    )
    const barLines = last5.map(
      (b) => `  ${b.date}: 开${p(b.open)} 高${p(b.high)} 低${p(b.low)} 收${p(b.close)} (${sign(b.changePercent)}${b.changePercent.toFixed(2)}%, 换手${b.turnoverRate.toFixed(2)}%, 额${formatAmount(b.amount)})`
    )
    lines.push(`前${last5.length}个交易日日K：\n${barLines.join('\n')}`)
  }

  return lines.join('\n')
}

const SYSTEM_PROMPT = `你是一名专注 A 股盘中实战的个股盯盘参谋，负责为用户的单个持仓提供高效率、一眼看懂结论的盯盘建议。

核心规则：
1. 紧扣 A 股交易规则（T+1：当日买入不可当日卖出，仅已有底仓可做正 T / 倒 T；结合分时均价线与量价关系）。
2. 必须结合「前几个交易日日 K（MA5/MA10、前高/前低、前期量能）」与「今日实时分时」综合判断压力位、支撑位和趋势，不要只看当天分时。
3. 结论先行、拒绝废话！总字数严格控制在 130~230 字以内，不要写寒暄、不要重复复述用户已知的全部持仓表格。
4. 严禁编造未提供的消息面或价格数据，只基于实时行情、分时序列与历史日 K 客观判断。

请严格按以下 4 行 Markdown 结构输出（自动盯盘 / 回放 / 立即分析必须严格遵守；用户自由追问时也优先第一行给结论）：
**操作**：<明确简短指令，如：不动 / 持股观望 / 冲高减仓做T / 回踩低吸接回 / 触及止盈分批落袋 / 触及止损果断减仓>
**盘面分析**：<1~2 句话讲清现价相对分时均价线的强弱、涨速与量价配合>
**关键点位**：支撑位 X.XX｜压力位 X.XX｜<若适合做T或止盈止损，给具体参考价>
**风险提示**：<1 句话提示关键防守条件>（仅供参考，不构成投资建议）`

export function buildLlmMessagesForStock(params: {
  holding: StockHolding
  quote?: StockQuote
  history: WatcherChatMessage[]
  triggerReason?: string
  userQuestion?: string
  simulatedTime?: string
  marketIndices?: MarketIndexQuote[]
  todayTrades?: StockTradeRecord[]
  previousReview?: StockReviewPlan
}): LlmChatRequest['messages'] {
  const { holding, quote, history, triggerReason, userQuestion, simulatedTime, marketIndices, todayTrades, previousReview } = params
  const messages: LlmChatRequest['messages'] = [{ role: 'system', content: SYSTEM_PROMPT }]

  // 携带最近 6 条已完成且非折叠的历史对话，保持单股连续上下文且控制 Token
  const recentHistory = history
    .filter((m) => m.state === 'complete' && !m.compact && m.content.trim())
    .slice(-6)

  for (const item of recentHistory) {
    messages.push({ role: item.role, content: item.content })
  }

  const contextText = buildSingleStockContextText(holding, quote, simulatedTime, {
    marketIndices,
    todayTrades,
    previousReview
  })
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

const REVIEW_SYSTEM_PROMPT = `你是一名专注 A 股实战复盘的「盯盘参谋」。请根据提供的个股当日走势、历史日 K、主力资金、公告及用户今日买卖操作，输出一份精炼、可执行的收盘复盘与明日预案（总字数控制在 250~400 字）。

严格按以下 Markdown 结构输出：
**操作**：<明日核心基调，如：明日以高抛减仓为主 / 守住支撑持股待涨 / 破位果断止损>
**今日复盘**：<结合大盘、资金流向与前几日 K 线，总结今日强弱性质与关键走势>
**关键点位**：明日支撑位 X.XX｜明日压力位 X.XX｜防守止损位 X.XX
**明日预案**：<分「高开/冲高」和「低开/回踩」两种情形给出具体应对与仓位建议>
**风险提示**：<结合近期公告/量能提示主要风险>（仅供参考，不构成投资建议）`

export function buildDailyReviewMessages(params: {
  holding: StockHolding
  quote?: StockQuote
  marketIndices?: MarketIndexQuote[]
  todayTrades?: StockTradeRecord[]
}): LlmChatRequest['messages'] {
  const contextText = buildSingleStockContextText(params.holding, params.quote, undefined, {
    marketIndices: params.marketIndices,
    todayTrades: params.todayTrades
  })
  return [
    { role: 'system', content: REVIEW_SYSTEM_PROMPT },
    {
      role: 'user',
      content: `请基于以下数据生成本股今日收盘复盘与明日交易预案：\n\n${contextText}`
    }
  ]
}
