import { app } from 'electron'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  DEFAULT_STOCK_WATCHER_SETTINGS,
  sanitizeWatcherSettings,
  type StockHolding,
  type StockWatcherSettings,
  type WatcherChatMessage
} from '@localforge/shared/stock-watcher'

const MAX_MESSAGES_PER_HOLDING = 100

export interface PersistedWatcherData {
  holdings: StockHolding[]
  settings: StockWatcherSettings
  messagesByHolding: Record<string, WatcherChatMessage[]>
  unreadByHolding: Record<string, number>
}

function storePath(): string {
  return join(app.getPath('userData'), 'stock-watcher.json')
}

export function loadWatcherData(): PersistedWatcherData {
  const empty: PersistedWatcherData = {
    holdings: [],
    settings: { ...DEFAULT_STOCK_WATCHER_SETTINGS },
    messagesByHolding: {},
    unreadByHolding: {}
  }
  try {
    const raw = readFileSync(storePath(), 'utf-8')
    const parsed = JSON.parse(raw) as Partial<PersistedWatcherData>
    const holdings = Array.isArray(parsed.holdings) ? parsed.holdings : []
    const validIds = new Set(holdings.map((h) => h.id))
    const messagesByHolding: Record<string, WatcherChatMessage[]> = {}
    if (parsed.messagesByHolding && typeof parsed.messagesByHolding === 'object') {
      for (const [id, list] of Object.entries(parsed.messagesByHolding)) {
        if (!validIds.has(id) || !Array.isArray(list)) continue
        messagesByHolding[id] = list
          .slice(-MAX_MESSAGES_PER_HOLDING)
          .map((item) => (item.state === 'pending' ? { ...item, state: 'failed' as const } : item))
      }
    }
    const unreadByHolding: Record<string, number> = {}
    if (parsed.unreadByHolding && typeof parsed.unreadByHolding === 'object') {
      for (const [id, count] of Object.entries(parsed.unreadByHolding)) {
        if (validIds.has(id) && typeof count === 'number' && count > 0) {
          unreadByHolding[id] = Math.floor(count)
        }
      }
    }
    return {
      holdings,
      settings: sanitizeWatcherSettings(parsed.settings),
      messagesByHolding,
      unreadByHolding
    }
  } catch {
    return empty
  }
}

export function saveWatcherData(data: PersistedWatcherData): void {
  const target = storePath()
  mkdirSync(dirname(target), { recursive: true })
  const trimmedMessages: Record<string, WatcherChatMessage[]> = {}
  for (const [id, list] of Object.entries(data.messagesByHolding)) {
    trimmedMessages[id] = list.slice(-MAX_MESSAGES_PER_HOLDING)
  }
  const snapshot: PersistedWatcherData = {
    holdings: data.holdings,
    settings: data.settings,
    messagesByHolding: trimmedMessages,
    unreadByHolding: data.unreadByHolding
  }
  writeFileSync(target, JSON.stringify(snapshot, null, 2), 'utf-8')
}
