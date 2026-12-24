'use strict'

// Descriptive US equity price comparison. No position, order or simulated fill.
function validDay(day) {
  return typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) &&
    Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day
}

function marketDay(timestamp) {
  // The connector returns PostgreSQL timestamptz, with an explicit offset.
  const utc = String(timestamp).replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00')
  if (!/(Z|[+-]\d\d:\d\d)$/.test(utc)) throw new Error('Missing timestamp offset')
  const fmt = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  })
  return fmt.format(new Date(utc))
}

function closeSeries(history, ticker, day, end) {
  if (history.ticker !== ticker || history.currency !== 'USD' || !Array.isArray(history.series)) {
    throw new Error('Unexpected instrument or currency')
  }
  const prices = new Map()
  const seen = new Set()
  for (const { date, close } of history.series) {
    if (!validDay(date) || !(Number.isFinite(close) && close > 0) || seen.has(date)) {
      throw new Error('Invalid or duplicate daily observation')
    }
    seen.add(date)
    if (date > day && date <= end) prices.set(date, close)
  }
  return prices
}

function compareCloses(card, stock, spy, end) {
  const day = marketDay(card.created_at)
  if (!validDay(end) || end <= day) throw new Error('Invalid comparison window')
  const prices = closeSeries(stock, card.ticker, day, end)
  const reference = closeSeries(spy, 'SPY', day, end)
  const dates = [...reference.keys()].sort()
  if (dates.length < 2 || dates.at(-1) !== end || dates.length !== prices.size ||
      !dates.every(date => prices.has(date))) throw new Error('Incomplete or misaligned history')
  // A truncated provider response must not silently move the start forward.
  if (!spy.series.some(p => p.date <= day)) throw new Error('Missing benchmark baseline')
  const first = dates[0]
  let peak = prices.get(first)
  let peakDate = first
  let worst = { from: first, to: first, pct: 0 }
  const observations = dates.map((date, sessions) => {
    const close = prices.get(date)
    const benchmarkClose = reference.get(date)
    if (close > peak) {
      peak = close
      peakDate = date
    }
    const drawdown = 100 * (close / peak - 1)
    if (drawdown < worst.pct) worst = { from: peakDate, to: date, pct: drawdown }
    const change = 100 * (close / prices.get(first) - 1)
    const benchmark = 100 * (benchmarkClose / reference.get(first) - 1)
    return { date, sessions, close, benchmarkClose, change, benchmark, spread: change - benchmark }
  })
  return { cardId: card.card_id, ticker: card.ticker, created: day, observations, worst }
}

// Accept an explicit past US session as end. Do not send card data to the provider.
async function compareHistory(tools, result, end) {
  const cards = result.routes.cards.rows
  const issuer = result.routes.clarifo.rows
  const ticker = result.ticker
  if (result.state !== 'card_found' || cards.length !== 1 || cards[0].ticker !== ticker ||
      !/^[A-Z][A-Z0-9.-]{0,19}$/.test(ticker) || issuer.length !== 1 ||
      issuer[0].ticker !== ticker || issuer[0].market !== 'us' || issuer[0].source !== 'ticker_exact' ||
      result.issues.some(k => ['identity_conflict', 'multiple_identity_links', 'cik_conflict'].includes(k))) {
    return { status: 'identity_unresolved' }
  }
  const day = marketDay(cards[0].created_at)
  if (!validDay(end) || end <= day || end >= marketDay(new Date().toISOString())) {
    throw new Error('Specify a completed session after the card date')
  }
  // Include a preceding benchmark week for cards created on weekends or holidays.
  const prior = new Date(Date.parse(day) - 7 * 86400000).toISOString().slice(0, 10)
  async function fetchCloses(symbol, start) {
    const response = await tools.mcp__codex_apps__clarifo_get_stock_price({
      ticker: symbol, start_date: start, end_date: end,
    })
    if (response.isError) throw new Error('No history')
    const body = response.structuredContent ?? JSON.parse(response.content[0].text)
    return body.result ?? body
  }
  let stock, spy
  try {
    [stock, spy] = await Promise.all([fetchCloses(ticker, day), fetchCloses('SPY', prior)])
  } catch {
    return { status: 'retrieval_unavailable' }
  }
  if (!stock?.series || !spy?.series) return { status: 'retrieval_unavailable' }
  if (stock.company !== issuer[0].name) return { status: 'identity_unresolved' }
  try {
    return { status: 'observed', source: 'Clarifo', retrievedAt: new Date().toISOString(),
      issues: result.issues, ...compareCloses(cards[0], stock, spy, end) }
  } catch {
    return { status: 'history_unusable' }
  }
}

module.exports = { compareCloses, compareHistory }
