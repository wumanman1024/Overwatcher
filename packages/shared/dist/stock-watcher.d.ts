export type StockMarket = 0 | 1;
export interface StockHolding {
    id: string;
    code: string;
    name: string;
    market: StockMarket;
    costPrice: number;
    quantity: number;
    availableQuantity?: number;
    availableDate?: string;
    takeProfitPrice?: number;
    stopLossPrice?: number;
    minuteChangeThreshold?: number;
    dailyChangeThreshold?: number;
    enabled: boolean;
    notes?: string;
    createdAt: number;
    updatedAt: number;
}
export interface StockHoldingInput {
    code: string;
    name?: string;
    market?: StockMarket;
    costPrice: number;
    quantity: number;
    takeProfitPrice?: number | null;
    stopLossPrice?: number | null;
    minuteChangeThreshold?: number | null;
    dailyChangeThreshold?: number | null;
    enabled?: boolean;
    notes?: string;
}
export interface StockTrendPoint {
    time: string;
    price: number;
    avgPrice: number;
    volume: number;
}
export interface StockDailyBar {
    date: string;
    open: number;
    close: number;
    high: number;
    low: number;
    volume: number;
    amount: number;
    changePercent: number;
    turnoverRate: number;
}
export interface MarketIndexQuote {
    code: string;
    name: string;
    price: number;
    changePercent: number;
    updatedAt: number;
}
export interface OrderBookLevel {
    price: number;
    volume: number;
}
export interface StockOrderBook {
    sectorName?: string;
    outerVolume: number;
    innerVolume: number;
    bidAskRatio?: number;
    bidAskDiff?: number;
    mainNetInflow?: number;
    superLargeNetInflow?: number;
    largeNetInflow?: number;
    bids: OrderBookLevel[];
    asks: OrderBookLevel[];
    updatedAt: number;
}
export interface StockAnnouncement {
    title: string;
    date: string;
}
export interface StockTradeRecord {
    id: string;
    holdingId: string;
    side: 'buy' | 'sell';
    price: number;
    quantity: number;
    note?: string;
    tradeDate: string;
    createdAt: number;
}
export interface StockReviewPlan {
    holdingId: string;
    tradeDate: string;
    content: string;
    createdAt: number;
}
export interface StockQuote {
    code: string;
    name: string;
    market: StockMarket;
    price: number;
    prevClose: number;
    open: number;
    high: number;
    low: number;
    change: number;
    changePercent: number;
    volume: number;
    amount: number;
    turnoverRate: number;
    precision: number;
    suspended: boolean;
    updatedAt: number;
    recentTrends?: StockTrendPoint[];
    recentDailyBars?: StockDailyBar[];
    orderBook?: StockOrderBook;
    announcements?: StockAnnouncement[];
    thirtySecChangePercent?: number;
    oneMinuteChangePercent?: number;
    fiveMinuteChangePercent?: number;
}
export interface StockSearchItem {
    code: string;
    name: string;
    market: StockMarket;
    marketLabel: string;
}
export type WatcherTriggerType = 'take-profit' | 'stop-loss' | 'minute-surge' | 'minute-drop' | 'daily-surge' | 'daily-drop' | 'breakout-high' | 'breakdown-low' | 'cross-vwap-up' | 'cross-vwap-down' | 'volume-spike' | 'periodic' | 'replay' | 'review' | 'manual' | 'user';
export interface HoldingLiveStatus {
    checkedAt: number;
    price: number;
    changePercent: number;
    thirtySecChangePercent?: number;
    summary: string;
    isKeyMoment: boolean;
}
export interface ReplayProgress {
    running: boolean;
    step: number;
    total: number;
    currentTime: string;
}
export interface WatcherQuoteSummary {
    price: number;
    changePercent: number;
    profitPercent: number;
    oneMinuteChangePercent?: number;
}
export interface WatcherChatMessage {
    id: string;
    holdingId: string;
    role: 'user' | 'assistant';
    content: string;
    triggerType: WatcherTriggerType;
    triggerLabel?: string;
    quoteSummary?: WatcherQuoteSummary;
    compact?: boolean;
    state: 'complete' | 'pending' | 'failed';
    createdAt: number;
}
export interface StockWatcherSettings {
    pollIntervalSec: number;
    periodicReportSec: number;
    minuteChangeThreshold: number;
    dailyChangeThreshold: number;
    cooldownMin: number;
    onlyTradingHours: boolean;
    desktopNotify: boolean;
    antiChatter: boolean;
    modelId: string;
}
export interface StockWatcherState {
    running: boolean;
    inTradingHours: boolean;
    lastPollAt?: number;
    lastError?: string;
    marketIndices: MarketIndexQuote[];
    holdings: StockHolding[];
    quotes: Record<string, StockQuote>;
    messagesByHolding: Record<string, WatcherChatMessage[]>;
    unreadByHolding: Record<string, number>;
    busyByHolding: Record<string, boolean>;
    replayByHolding: Record<string, ReplayProgress>;
    liveStatusByHolding: Record<string, HoldingLiveStatus>;
    tradesByHolding: Record<string, StockTradeRecord[]>;
    reviewByHolding: Record<string, StockReviewPlan>;
    settings: StockWatcherSettings;
}
export interface HoldingMetrics {
    marketValue: number;
    costValue: number;
    profit: number;
    profitPercent: number;
    todayProfit: number;
    distanceToTakeProfitPercent?: number;
    distanceToStopLossPercent?: number;
}
export declare const DEFAULT_STOCK_WATCHER_SETTINGS: StockWatcherSettings;
export declare function normalizeStockCode(raw: string): string;
export declare function isValidAShareCode(raw: string): boolean;
export declare function inferEastMoneyMarket(rawCode: string): StockMarket;
export declare function getMarketExchangePrefix(code: string, market: StockMarket): 'sh' | 'sz' | 'bj';
export declare function buildEastMoneySecid(code: string, market: StockMarket): string;
export declare function buildEastMoneyChartUrl(code: string, market: StockMarket): string;
export declare function buildEastMoneyDetailUrl(code: string, market: StockMarket): string;
/** 按北京时间（UTC+8）判断当前是否处于 A 股连续/集合竞价交易时段（周一至周五 09:15-11:30, 13:00-15:00）。 */
export declare function isAShareTradingTime(now?: Date): boolean;
export declare function calculateHoldingMetrics(holding: StockHolding, quote?: StockQuote): HoldingMetrics;
export declare function sanitizeWatcherSettings(raw: Partial<StockWatcherSettings & {
    periodicReportMin?: number;
}> | undefined | null): StockWatcherSettings;
export declare function getBeijingDateString(now?: Date): string;
/** 计算当前交易日可用的 T+1 可卖股数（跨日自动复位为总持仓）。 */
export declare function getAvailableSellQuantity(holding: StockHolding, todayStr?: string): number;
/** 按 A 股 T+1 规则记账一笔日内买入/卖出，返回更新后的持仓数量、动态成本与今日可卖股数。 */
export declare function applyTradeToHolding(holding: StockHolding, side: 'buy' | 'sell', price: number, quantity: number, todayStr?: string): StockHolding;
