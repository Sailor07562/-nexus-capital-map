'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { compareCloses, compareHistory } = require('../scripts/stock_history.cjs')

const card = { ticker: 'TEST', card_id: 'synthetic', created_at: '2020-07-03 01:00:00+00' }
const dates = ['2020-07-02', '2020-07-06', '2020-07-07', '2020-07-08', '2020-07-09']
const end = dates.at(-1)

function sample(ticker, amounts) {
  return { ticker, currency: 'USD', company: 'Example',
    series: amounts.map((close, i) => ({ date: dates[i], close })) }
}

const stock = sample('TEST', [10, 100, 200, 120, 150])
const reference = sample('SPY', [1000, 200, 206, 213, 220])
const lookup = {
  ticker: 'TEST', state: 'card_found', issues: ['missing_identity_link'],
  routes: { cards: { rows: [card] }, clarifo: { rows: [
    { name: 'Example', ticker: 'TEST', market: 'us', source: 'ticker_exact' },
  ] } },
}

test('use the next NY session, exclude prior prices and measure drawdown from a running peak', () => {
  const out = compareCloses(card, stock, reference, end)
  assert.equal(out.created, '2020-07-02')
  assert.equal(out.observations[0].date, '2020-07-06')
  assert.equal(out.observations[0].change, 0)
  assert.equal(out.observations.at(-1).sessions, 3)
  assert.equal(out.observations.at(-1).change, 50)
  assert.ok(Math.abs(out.observations.at(-1).spread - 40) < 1e-9)
  assert.deepEqual(out.worst, { from: dates[2], to: dates[3], pct: -40 })
  assert.deepEqual(compareCloses(card, stock, reference, dates[3]).observations, out.observations.slice(0, 3))
})

test('require valid closes, complete windows, USD and exact symbol alignment', () => {
  for (const value of [
    { ...stock, series: stock.series.slice(2) },
    { ...stock, series: stock.series.concat(stock.series[0]) },
    { ...stock, currency: 'CAD' }, { ...stock, ticker: 'OTHER' },
    sample('TEST', [10, 100, 0, 120, 150]), sample('TEST', [10, 100, NaN, 120, 150]),
  ]) assert.throws(() => compareCloses(card, value, reference, end))
  assert.throws(() => compareCloses(card, stock, reference, '2020-07-10'))
  assert.throws(() => compareCloses(card, stock, { ...reference, series: reference.series.slice(1) }, end))
  assert.throws(() => compareCloses({ ...card, created_at: '2020-07-02 01:00:00' }, stock, reference, end))
})

test('skip ambiguous identities before sending any request', async () => {
  let called = false
  const tools = { mcp__codex_apps__clarifo_get_stock_price: () => { called = true } }
  for (const result of [{ ...lookup, state: 'ambiguous_cards' }, { ...lookup, issues: ['cik_conflict'] }]) {
    assert.equal((await compareHistory(tools, result, end)).status, 'identity_unresolved')
  }
  assert.equal(called, false)
})

test('history lookup sends only symbols and dates and preserves gaps', async () => {
  const calls = []
  const tools = { mcp__codex_apps__clarifo_get_stock_price: async args => {
    calls.push(args)
    return { structuredContent: { result: args.ticker === 'SPY' ? reference : stock } }
  } }
  const out = await compareHistory(tools, lookup, end)
  assert.equal(out.status, 'observed')
  assert.deepEqual(out.issues, ['missing_identity_link'])
  assert.deepEqual(calls, [
    { ticker: 'TEST', start_date: dates[0], end_date: end },
    { ticker: 'SPY', start_date: '2020-06-25', end_date: end },
  ])
  assert.equal((await compareHistory({}, lookup, end)).status, 'retrieval_unavailable')
  assert.equal((await compareHistory(tools, lookup, '2020-07-10')).status, 'history_unusable')
})
