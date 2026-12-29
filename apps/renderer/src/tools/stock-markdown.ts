export interface ParsedStockAdvice {
  action?: {
    text: string
    tone: 'hold' | 'buy' | 'sell' | 'warn'
  }
  html: string
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function formatInline(escaped: string): string {
  return escaped
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_]+)__/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, '$1<em>$2</em>')
}

function classifyActionTone(text: string): 'hold' | 'buy' | 'sell' | 'warn' {
  if (/止损|清仓|离场|跌破|警惕|风险/.test(text)) return 'warn'
  if (/止盈|减仓|高抛|卖出|落袋|兑现/.test(text)) return 'sell'
  if (/加仓|低吸|买入|接回|回补|建仓/.test(text)) return 'buy'
  return 'hold'
}

/**
 * 提取 AI 回复中的「操作：xxx」核心指令，并将正文渲染为安全的 HTML（支持常用 Markdown）。
 */
export function parseStockAdviceMarkdown(raw: string): ParsedStockAdvice {
  const normalized = raw.replace(/\r\n/g, '\n').trim()
  if (!normalized) return { html: '' }

  const lines = normalized.split('\n')
  let action: ParsedStockAdvice['action']
  const bodyLines: string[] = []

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!action && i <= 3) {
      const match = line.match(/^\s*(?:[-*•]\s*)?(?:\*\*)?(?:操作建议|操作指令|操作)(?:\*\*)?\s*[：:]\s*(.+?)\s*$/)
      if (match) {
        const cleanText = match[1].replace(/\*\*/g, '').replace(/^【|】$/g, '').trim()
        if (cleanText) {
          action = { text: cleanText, tone: classifyActionTone(cleanText) }
          continue
        }
      }
    }
    bodyLines.push(line)
  }

  const out: string[] = []
  let listType: 'ul' | 'ol' | null = null
  const closeList = () => {
    if (listType) {
      out.push(`</${listType}>`)
      listType = null
    }
  }

  for (const rawLine of bodyLines) {
    const trimmed = rawLine.trim()
    if (!trimmed) {
      closeList()
      continue
    }

    if (/^[-*_]{3,}$/.test(trimmed)) {
      closeList()
      out.push('<hr />')
      continue
    }

    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/)
    if (headingMatch) {
      closeList()
      const level = Math.min(4, headingMatch[1].length + 2)
      out.push(`<h${level}>${formatInline(escapeHtml(headingMatch[2]))}</h${level}>`)
      continue
    }

    const quoteMatch = trimmed.match(/^>\s?(.*)$/)
    if (quoteMatch) {
      closeList()
      out.push(`<blockquote>${formatInline(escapeHtml(quoteMatch[1]))}</blockquote>`)
      continue
    }

    const ulMatch = trimmed.match(/^[-*•]\s+(.+)$/)
    if (ulMatch) {
      if (listType !== 'ul') {
        closeList()
        listType = 'ul'
        out.push('<ul>')
      }
      out.push(`<li>${formatInline(escapeHtml(ulMatch[1]))}</li>`)
      continue
    }

    const olMatch = trimmed.match(/^\d+[.)、]\s+(.+)$/)
    if (olMatch) {
      if (listType !== 'ol') {
        closeList()
        listType = 'ol'
        out.push('<ol>')
      }
      out.push(`<li>${formatInline(escapeHtml(olMatch[1]))}</li>`)
      continue
    }

    closeList()
    // 识别「盘面分析：xxx」「关键点位：xxx」「今日复盘：xxx」「明日预案：xxx」「风险提示：xxx」结构行
    const fieldMatch = trimmed.match(/^(?:\*\*)?(盘面分析|盘面速览|关键点位|操作建议|做T思路|今日复盘|明日预案|风控提示|风险提示)(?:\*\*)?\s*[：:]\s*(.+)$/)
    if (fieldMatch) {
      const label = escapeHtml(fieldMatch[1])
      const content = formatInline(escapeHtml(fieldMatch[2]))
      const isRisk = label === '风险提示' || label === '风控提示'
      out.push(
        `<div class="md-field${isRisk ? ' is-risk' : ''}"><span class="md-field-label">${label}</span><span class="md-field-value">${content}</span></div>`
      )
      continue
    }

    out.push(`<p>${formatInline(escapeHtml(trimmed))}</p>`)
  }

  closeList()
  return { action, html: out.join('') }
}
