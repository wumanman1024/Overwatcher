export type StockMarket = 0 | 1;
export interface StockHolding {
    id: string;
    code: string;
    name: string;
    market: StockMarket;
    costPrice: number;
    quantity: number;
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
    oneMinuteChangePercent?: number;
    fiveMinuteChangePercent?: number;
}
export interface StockSearchItem {
    code: string;
    name: string;
    market: StockMarket;
    marketLabel: string;
}
export type WatcherTriggerType = 'take-profit' | 'stop-loss' | 'minute-surge' | 'minute-drop' | 'daily-surge' | 'daily-drop' | 'periodic' | 'manual' | 'user';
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
    state: 'complete' | 'pending' | 'failed';
    createdAt: number;
}
export interface StockWatcherSettings {
    pollIntervalSec: number;
    periodicReportMin: number;
    minuteChangeThreshold: number;
    dailyChangeThreshold: number;
    cooldownMin: number;
    onlyTradingHours: boolean;
    desktopNotify: boolean;
    modelId: string;
}
export interface StockWatcherState {
    running: boolean;
    inTradingHours: boolean;
    lastPollAt?: number;
    lastError?: string;
    holdings: StockHolding[];
    quotes: Record<string, StockQuote>;
    messagesByHolding: Record<string, WatcherChatMessage[]>;
    unreadByHolding: Record<string, number>;
    busyByHolding: Record<string, boolean>;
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
export declare function sanitizeWatcherSettings(raw: Partial<StockWatcherSettings> | undefined | null): StockWatcherSettings;
