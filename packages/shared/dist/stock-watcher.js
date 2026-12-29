export const DEFAULT_STOCK_WATCHER_SETTINGS = {
    pollIntervalSec: 30,
    periodicReportSec: 0, // 默认 0：每 30 秒静默扫描，仅重点时刻出声提醒
    minuteChangeThreshold: 1.5,
    dailyChangeThreshold: 5,
    cooldownMin: 10,
    onlyTradingHours: true,
    desktopNotify: true,
    antiChatter: true,
    modelId: ''
};
export function normalizeStockCode(raw) {
    const digits = raw.replace(/[^0-9]/g, '');
    return digits.slice(0, 6);
}
export function isValidAShareCode(raw) {
    return /^\d{6}$/.test(normalizeStockCode(raw));
}
export function inferEastMoneyMarket(rawCode) {
    const code = normalizeStockCode(rawCode);
    if (code.startsWith('6') ||
        code.startsWith('5') ||
        code.startsWith('900')) {
        return 1;
    }
    return 0;
}
export function getMarketExchangePrefix(code, market) {
    const normalized = normalizeStockCode(code);
    if (market === 1)
        return 'sh';
    if (normalized.startsWith('4') || normalized.startsWith('8') || normalized.startsWith('92')) {
        return 'bj';
    }
    return 'sz';
}
export function buildEastMoneySecid(code, market) {
    return `${market}.${normalizeStockCode(code)}`;
}
export function buildEastMoneyChartUrl(code, market) {
    return `https://quote.eastmoney.com/basic/h5chart-iframe.html?code=${normalizeStockCode(code)}&market=${market}`;
}
export function buildEastMoneyDetailUrl(code, market) {
    const normalized = normalizeStockCode(code);
    const prefix = getMarketExchangePrefix(normalized, market);
    return `https://quote.eastmoney.com/${prefix}${normalized}.html`;
}
/** 按北京时间（UTC+8）判断当前是否处于 A 股连续/集合竞价交易时段（周一至周五 09:15-11:30, 13:00-15:00）。 */
export function isAShareTradingTime(now = new Date()) {
    const utcMs = now.getTime() + now.getTimezoneOffset() * 60_000;
    const bj = new Date(utcMs + 8 * 60 * 60_000);
    const day = bj.getDay();
    if (day === 0 || day === 6)
        return false;
    const minutes = bj.getHours() * 60 + bj.getMinutes();
    const morning = minutes >= 9 * 60 + 15 && minutes <= 11 * 60 + 30;
    const afternoon = minutes >= 13 * 60 && minutes <= 15 * 60;
    return morning || afternoon;
}
export function calculateHoldingMetrics(holding, quote) {
    const price = quote && quote.price > 0 ? quote.price : holding.costPrice;
    const prevClose = quote && quote.prevClose > 0 ? quote.prevClose : price;
    const marketValue = price * holding.quantity;
    const costValue = holding.costPrice * holding.quantity;
    const profit = marketValue - costValue;
    const profitPercent = costValue > 0 ? (profit / costValue) * 100 : 0;
    const todayProfit = quote && !quote.suspended && quote.price > 0 && prevClose > 0
        ? (quote.price - prevClose) * holding.quantity
        : 0;
    const distanceToTakeProfitPercent = holding.takeProfitPrice && holding.takeProfitPrice > 0 && price > 0
        ? ((holding.takeProfitPrice - price) / price) * 100
        : undefined;
    const distanceToStopLossPercent = holding.stopLossPrice && holding.stopLossPrice > 0 && price > 0
        ? ((price - holding.stopLossPrice) / price) * 100
        : undefined;
    return {
        marketValue,
        costValue,
        profit,
        profitPercent,
        todayProfit,
        distanceToTakeProfitPercent,
        distanceToStopLossPercent
    };
}
export function sanitizeWatcherSettings(raw) {
    const src = raw ?? {};
    const clampNum = (value, fallback, min, max) => {
        const n = typeof value === 'number' ? value : Number(value);
        if (!Number.isFinite(n))
            return fallback;
        return Math.min(max, Math.max(min, n));
    };
    const rawPeriodicSec = src.periodicReportSec !== undefined
        ? src.periodicReportSec
        : src.periodicReportMin !== undefined
            ? Number(src.periodicReportMin) * 60
            : DEFAULT_STOCK_WATCHER_SETTINGS.periodicReportSec;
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
    };
}
export function getBeijingDateString(now = new Date()) {
    const utcMs = now.getTime() + now.getTimezoneOffset() * 60_000;
    const bj = new Date(utcMs + 8 * 60 * 60_000);
    const pad = (n) => String(n).padStart(2, '0');
    return `${bj.getFullYear()}-${pad(bj.getMonth() + 1)}-${pad(bj.getDate())}`;
}
/** 计算当前交易日可用的 T+1 可卖股数（跨日自动复位为总持仓）。 */
export function getAvailableSellQuantity(holding, todayStr = getBeijingDateString()) {
    if (holding.availableDate === todayStr && typeof holding.availableQuantity === 'number') {
        return Math.max(0, Math.min(holding.quantity, Math.floor(holding.availableQuantity)));
    }
    return Math.max(0, Math.floor(holding.quantity));
}
/** 按 A 股 T+1 规则记账一笔日内买入/卖出，返回更新后的持仓数量、动态成本与今日可卖股数。 */
export function applyTradeToHolding(holding, side, price, quantity, todayStr = getBeijingDateString()) {
    const qty = Math.floor(quantity);
    if (!Number.isFinite(price) || price <= 0)
        throw new Error('成交价必须大于 0');
    if (!Number.isFinite(qty) || qty <= 0)
        throw new Error('成交股数必须大于 0');
    const currentAvailable = getAvailableSellQuantity(holding, todayStr);
    if (side === 'buy') {
        const newQty = holding.quantity + qty;
        const totalCost = holding.costPrice * holding.quantity + price * qty;
        const newCost = newQty > 0 ? Number((totalCost / newQty).toFixed(4)) : holding.costPrice;
        return {
            ...holding,
            quantity: newQty,
            costPrice: newCost,
            availableQuantity: currentAvailable, // T+1: 今日新买不可当日卖出
            availableDate: todayStr,
            updatedAt: Date.now()
        };
    }
    if (qty > currentAvailable) {
        throw new Error(`今日可卖股数不足（T+1 可卖 ${currentAvailable} 股）`);
    }
    const newQty = holding.quantity - qty;
    const newAvailable = currentAvailable - qty;
    let newCost = holding.costPrice;
    if (newQty > 0) {
        const remainingCost = holding.costPrice * holding.quantity - price * qty;
        newCost = Number(Math.max(0.001, remainingCost / newQty).toFixed(4));
    }
    return {
        ...holding,
        quantity: newQty,
        costPrice: newCost,
        availableQuantity: newAvailable,
        availableDate: todayStr,
        updatedAt: Date.now()
    };
}
