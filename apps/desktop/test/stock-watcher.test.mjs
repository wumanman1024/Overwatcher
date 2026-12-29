import test from 'node:test'
import assert from 'node:assert/strict'
import {
  applyTradeToHolding,
  buildEastMoneyChartUrl,
  buildEastMoneyDetailUrl,
  buildEastMoneySecid,
  calculateHoldingMetrics,
  getAvailableSellQuantity,
  inferEastMoneyMarket,
  isAShareTradingTime,
  normalizeStockCode,
  sanitizeWatcherSettings
} from '../../../packages/shared/dist/stock-watcher.js'

test('inferEastMoneyMarket & URL builders', () => {
  assert.equal(normalizeStockCode('sz000678'), '000678')
  assert.equal(inferEastMoneyMarket('000678'), 0)
  assert.equal(inferEastMoneyMarket('300750'), 0)
  assert.equal(inferEastMoneyMarket('600519'), 1)
  assert.equal(inferEastMoneyMarket('688981'), 1)
  assert.equal(inferEastMoneyMarket('510300'), 1)
  assert.equal(buildEastMoneySecid('000678', 0), '0.000678')
  assert.equal(
    buildEastMoneyChartUrl('000678', 0),
    'https://quote.eastmoney.com/basic/h5chart-iframe.html?code=000678&market=0'
  )
  assert.equal(buildEastMoneyDetailUrl('000678', 0), 'https://quote.eastmoney.com/sz000678.html')
  assert.equal(buildEastMoneyDetailUrl('600519', 1), 'https://quote.eastmoney.com/sh600519.html')
  assert.equal(buildEastMoneyDetailUrl('830799', 0), 'https://quote.eastmoney.com/bj830799.html')
})

test('isAShareTradingTime checks weekday Beijing time windows', () => {
  // 2026-12-29 是周二
  assert.equal(isAShareTradingTime(new Date('2026-12-29T09:30:00+08:00')), true)
  assert.equal(isAShareTradingTime(new Date('2026-12-29T12:00:00+08:00')), false)
  assert.equal(isAShareTradingTime(new Date('2026-12-29T14:30:00+08:00')), true)
  assert.equal(isAShareTradingTime(new Date('2026-12-29T15:05:00+08:00')), false)
  // 2026-12-27 是周日
  assert.equal(isAShareTradingTime(new Date('2026-12-27T10:00:00+08:00')), false)
})

test('calculateHoldingMetrics computes profit and distances accurately', () => {
  const holding = {
    id: 'h1',
    code: '000678',
    name: '襄阳轴承',
    market: 0,
    costPrice: 15,
    quantity: 1000,
    takeProfitPrice: 18,
    stopLossPrice: 14,
    enabled: true,
    createdAt: 1,
    updatedAt: 1
  }
  const quote = {
    code: '000678',
    name: '襄阳轴承',
    market: 0,
    price: 16.5,
    prevClose: 16,
    open: 16.1,
    high: 16.6,
    low: 15.9,
    change: 0.5,
    changePercent: 3.125,
    volume: 10000,
    amount: 16500000,
    turnoverRate: 2.5,
    precision: 2,
    suspended: false,
    updatedAt: 2
  }
  const metrics = calculateHoldingMetrics(holding, quote)
  assert.equal(metrics.marketValue, 16500)
  assert.equal(metrics.costValue, 15000)
  assert.equal(metrics.profit, 1500)
  assert.equal(metrics.profitPercent, 10)
  assert.equal(metrics.todayProfit, 500)
  assert.ok(Math.abs(metrics.distanceToTakeProfitPercent - ((18 - 16.5) / 16.5) * 100) < 1e-6)
})

test('sanitizeWatcherSettings clamps invalid inputs safely and migrates legacy periodicReportMin', () => {
  const safe = sanitizeWatcherSettings({
    pollIntervalSec: 1,
    periodicReportSec: -5,
    minuteChangeThreshold: 99,
    dailyChangeThreshold: 0,
    cooldownMin: 999
  })
  assert.equal(safe.pollIntervalSec, 15)
  assert.equal(safe.periodicReportSec, 0)
  assert.equal(safe.minuteChangeThreshold, 10)
  assert.equal(safe.dailyChangeThreshold, 1)
  assert.equal(safe.cooldownMin, 60)

  const migrated = sanitizeWatcherSettings({ periodicReportMin: 5 })
  assert.equal(migrated.periodicReportSec, 300)
  assert.equal(migrated.antiChatter, true)
})

test('applyTradeToHolding enforces A-share T+1 available quantity and recalculates cost', () => {
  const base = {
    id: 'h1',
    code: '000678',
    name: '襄阳轴承',
    market: 0,
    costPrice: 15,
    quantity: 1000,
    enabled: true,
    createdAt: 1,
    updatedAt: 1
  }
  const today = '2026-12-29'
  // 买入 500 股 @ 18 元：总持仓 1500，今日可卖仍为 1000（T+1），均价 (15000+9000)/1500 = 16
  const afterBuy = applyTradeToHolding(base, 'buy', 18, 500, today)
  assert.equal(afterBuy.quantity, 1500)
  assert.equal(afterBuy.costPrice, 16)
  assert.equal(getAvailableSellQuantity(afterBuy, today), 1000)

  // 卖出 400 股 @ 19 元：总持仓 1100，今日可卖 600
  const afterSell = applyTradeToHolding(afterBuy, 'sell', 19, 400, today)
  assert.equal(afterSell.quantity, 1100)
  assert.equal(getAvailableSellQuantity(afterSell, today), 600)

  // 超过今日可卖 600 股应报错
  assert.throws(() => applyTradeToHolding(afterSell, 'sell', 19, 700, today), /今日可卖股数不足/)

  // 次日自动复位可卖股数为总持仓 1100
  assert.equal(getAvailableSellQuantity(afterSell, '2026-12-30'), 1100)
})
