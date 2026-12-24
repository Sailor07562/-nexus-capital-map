'use strict'

// On-demand read model. The host supplies authenticated, read-only MCP methods.
// Keep outputs in the private research context. No local database credentials.
const catalog = `WITH mentions AS (
  SELECT upper(btrim(ticker)) AS ticker, 'card' AS route FROM nexus.equity_research_cards
  UNION ALL SELECT upper(btrim(ticker)), 'use_case' FROM nexus.v_research_use_cases
  UNION ALL SELECT upper(btrim(ticker)), 'clarifo' FROM nexus.clarifo_latest_packets
  UNION ALL SELECT upper(btrim(ticker)), 'radar' FROM nexus.research_radar_ticker_links
  UNION ALL SELECT upper(btrim(metadata->>'ticker')), 'archive' FROM nexus.cloud_evidence_artifacts
    WHERE metadata ? 'ticker' AND artifact_path LIKE 'research%'
  UNION ALL SELECT DISTINCT upper(btrim(c.ticker)), 'archive'
    FROM nexus.cloud_evidence_artifacts a JOIN nexus.equity_research_cards c
      ON a.metadata->>'card_id' = c.equity_research_card_id::text
  UNION ALL SELECT DISTINCT upper(btrim(symbol)), 'ct_activity' FROM nexus_live_trading.v_live_trade_state
)
SELECT ticker, count(*) FILTER (WHERE route = 'card') AS card_count,
       array_agg(DISTINCT route ORDER BY route) AS routes
FROM mentions WHERE ticker IS NOT NULL AND ticker <> ''
GROUP BY ticker ORDER BY ticker`

function stockQueries(input, projectId) {
  const ticker = String(input).trim().toUpperCase()
  if (typeof input !== 'string' || !/^[A-Z0-9][A-Z0-9.-]{0,19}$/.test(ticker)) {
    throw new Error('Expected one ticker, e.g. BRK.B')
  }
  if (!/^[a-z0-9]{20}$/.test(projectId) || typeof projectId !== 'string') {
    throw new Error('Expected a verified Supabase project reference')
  }
  // Only validated tokens are interpolated. No retrieved message or artifact text enters SQL.
  const symbol = `'${ticker}'`
  const pattern = `'(^|[^A-Z0-9])${ticker.replaceAll('.', '[.]')}([^A-Z0-9]|$)'`
  return {
    cards: `SELECT c.equity_research_card_id AS card_id, c.ticker, c.company_name, c.exchange_code,
       c.created_at, c.review_status, c.evidence_status, c.current_research_question,
       c.company_thesis_status, c.security_thesis_readiness, c.source_receipt_path
FROM nexus.equity_research_cards c
WHERE upper(btrim(c.ticker)) = ${symbol}
ORDER BY c.equity_research_card_id`,
    evidence: `SELECT e.research_card_id AS card_id, e.equity_research_evidence_item_id AS id,
       e.source_as_of AS date, e.source_title AS title, e.source_url AS url
FROM nexus.equity_research_evidence_items e
JOIN nexus.equity_research_cards c ON c.equity_research_card_id = e.research_card_id
WHERE upper(btrim(c.ticker)) = ${symbol}
ORDER BY e.source_as_of DESC, id`,
    gates: `SELECT g.research_card_id AS card_id, g.gate_code AS code, g.gate_status AS status
FROM nexus.equity_research_proof_gates g
JOIN nexus.equity_research_cards c ON c.equity_research_card_id = g.research_card_id
WHERE upper(btrim(c.ticker)) = ${symbol}
ORDER BY card_id, code`,
    identity: `SELECT l.source_record_id AS card_id, l.identity_status,
       l.instrument_id, l.company_id, i.ticker AS instrument_ticker,
       i.exchange, i.issuer_company_id, co.name, co.cik, l.resolved_at
FROM nexus.research_identity_links l
LEFT JOIN nexus.instruments i ON i.instrument_id = l.instrument_id
LEFT JOIN nexus.companies co ON co.company_id = l.company_id
WHERE l.source_record_type = 'EQUITY_RESEARCH_CARD'
  AND (upper(btrim(l.source_ticker)) = ${symbol} OR l.source_record_id IN
       (SELECT equity_research_card_id FROM nexus.equity_research_cards
        WHERE upper(btrim(ticker)) = ${symbol}))
ORDER BY l.source_record_id, l.research_identity_link_id`,
    archive: `WITH hits AS (
  SELECT a.artifact_id,
    CASE WHEN a.metadata->>'card_id' IN
         (SELECT equity_research_card_id::text FROM nexus.equity_research_cards
          WHERE upper(btrim(ticker)) = ${symbol}) THEN 'card_id'
         WHEN upper(btrim(a.metadata->>'ticker')) = ${symbol} THEN 'ticker'
         ELSE 'path_or_mission' END AS basis
  FROM nexus.cloud_evidence_artifacts a
  WHERE a.metadata->>'card_id' IN
        (SELECT equity_research_card_id::text FROM nexus.equity_research_cards
         WHERE upper(btrim(ticker)) = ${symbol})
     OR upper(btrim(a.metadata->>'ticker')) = ${symbol}
     OR ((a.artifact_path LIKE 'research%' OR a.metadata ? 'mission_id')
         AND concat_ws('/', a.artifact_path, a.metadata->>'mission_id') ~* ${pattern})
), candidates AS (
  SELECT artifact_id, basis FROM hits
  UNION ALL
  SELECT DISTINCT p.artifact_id, 'parent'
    FROM hits h JOIN nexus.cloud_evidence_artifacts a USING (artifact_id)
    JOIN nexus.cloud_evidence_artifacts p
      ON (a.metadata->'parent_artifact_ids') ? (p.artifact_id::text)
   WHERE p.artifact_path LIKE 'research%'
     AND NOT EXISTS (SELECT 1 FROM hits WHERE artifact_id = p.artifact_id)
)
SELECT a.artifact_id, a.collection_id, a.artifact_path, a.captured_at, a.byte_length, a.sha256,
       encode(sha256(convert_to(a.content_text, 'UTF8')), 'hex') AS computed_sha256,
       octet_length(convert_to(a.content_text, 'UTF8')) AS computed_bytes,
       c.basis, a.metadata->>'review_status' AS review_status,
       a.metadata->>'card_id' AS card_id, a.metadata->>'ticker' AS ticker,
       a.metadata->>'mission_id' AS mission_id, a.metadata->>'procedure_id' AS procedure_id,
       a.metadata->>'slack_channel_id' AS channel_id, a.metadata->>'slack_parent_ts' AS thread_ts,
       a.metadata->'parent_artifact_ids' AS parents,
       ARRAY(SELECT json_build_object('id', r.receipt_id, 'state', r.receipt_state,
                                      'code', r.receipt_code, 'date', r.created_at,
                                      'scope', CASE WHEN r.evidence_path =
                                        'supabase://${projectId}/nexus.cloud_evidence_artifacts/' || a.artifact_id::text
                                        THEN 'artifact' ELSE 'procedure' END)
             FROM nexus_remote_ops.remote_receipts r
             WHERE r.evidence_path = 'supabase://${projectId}/nexus.cloud_evidence_artifacts/' || a.artifact_id::text
                OR r.receipt_code = (a.metadata->>'procedure_id') || '-VERIFIED'
             ORDER BY r.created_at, r.receipt_id) AS receipts
FROM candidates c JOIN nexus.cloud_evidence_artifacts a USING (artifact_id)
ORDER BY a.captured_at DESC, a.artifact_id`,
    useCases: `SELECT registry_id, revision, use_case_id, ticker, issuer, research_status,
       entry_json->>'source_model_path' AS model_path, entry_json->>'source_receipt_path' AS receipt_path,
       entry_json->>'source_artifact_sha256' AS expected_sha256, entry_json->>'updated_date' AS updated
FROM nexus.v_research_use_cases WHERE upper(btrim(ticker)) = ${symbol}
ORDER BY registry_id, use_case_id`,
    clarifoLinks: `SELECT equity_research_card_id AS card_id, clarifo_evidence_item_id AS id,
       ticker, source_title, source_url, source_as_of, retrieved_at
FROM nexus.clarifo_card_evidence WHERE upper(btrim(ticker)) = ${symbol}
ORDER BY retrieved_at, clarifo_evidence_item_id`,
    clarifoPackets: `SELECT clarifo_ingestion_packet_id AS packet_id, ticker, company_name, cik,
       market, evidence_status, review_status, retrieved_at
FROM nexus.clarifo_latest_packets WHERE upper(btrim(ticker)) = ${symbol}
ORDER BY retrieved_at DESC, packet_id`,
    radar: `SELECT research_radar_ticker_link_id AS id, research_radar_signal_id AS signal_id,
       ticker, relationship_code, created_at FROM nexus.research_radar_ticker_links
WHERE upper(btrim(ticker)) = ${symbol} ORDER BY created_at, id`,
    handoffs: `SELECT handoff_id, handoff_key, topic_key, verification_status, created_at
FROM nexus.v_cross_surface_latest_handoff
WHERE concat_ws('/', handoff_key, topic_key) ~* ${pattern} ORDER BY created_at DESC`,
    ct: `SELECT symbol, latest_event_type, reconciliation_state, count(*) AS records,
       max(latest_event_at) AS last_event
FROM nexus_live_trading.v_live_trade_state WHERE upper(btrim(symbol)) = ${symbol}
GROUP BY symbol, latest_event_type, reconciliation_state ORDER BY 1, 2, 3`,
  }
}

function decode(result) {
  if (!result || result.isError) throw new Error('Read unavailable')
  return result.structuredContent ?? JSON.parse(result.content[0].text)
}

async function queryRows(read, projectId, query) {
  const { result } = decode(await read.supabase_execute_sql({ project_id: projectId, query }))
  const envelope = result.match(/^<untrusted-data-([a-f0-9-]+)>\s*(\[[\s\S]*?\])\s*<\/untrusted-data-\1>/m)
  if (!envelope) throw new Error('Missing SQL result')
  const rows = JSON.parse(envelope[2])
  if (!Array.isArray(rows)) throw new Error('Expected SQL rows')
  return rows
}

async function observe(operation) {
  try {
    const rows = await operation()
    if (!Array.isArray(rows)) throw new Error('Missing rows')
    return { status: rows.length ? 'observed' : 'no_match_in_scope', rows,
      partial: rows.some(r => r.more === true) }
  } catch {
    // Do not propagate raw connector errors or invent empty, successful reads.
    return { status: 'retrieval_unavailable', rows: [] }
  }
}

async function dotReferences(read, ticker) {
  const { results, pagination_info } = decode(await read.slack_slack_search_public_and_private({
    keywords: [ticker], natural_language_query: 'Find Nexus stock research and backtest references',
    include_bots: true, include_context: false, content_types: 'messages', limit: 20,
    response_format: 'detailed',
  }))
  if (results.includes('No results found.') && !results.includes('### Result ')) return []
  const rows = results.split(/^### Result \d+ of \d+$/m).slice(1).map(part => {
    const header = part.split(/^Text:/m)[0]
    const url = header.match(/^Permalink: .*?\((https:\/\/[\w.-]+\.slack\.com\/archives\/[^)\s]+)\)/m)?.[1]
    if (!url) throw new Error('Missing Slack link')
    return { url, date: header.match(/^Time: (.+)/m)?.[1], more: /cursor/i.test(pagination_info) }
  })
  if (!rows.length) throw new Error('Unknown Slack result')
  return rows
}

async function trackerReferences(read, spreadsheetId, sheets, name, ticker) {
  const tab = sheets.find(s => s.properties.title === name)?.properties
  const { rowCount, columnCount, frozenRowCount = 0 } = tab.gridProperties
  const first = frozenRowCount + 1
  if (!rowCount || !columnCount || columnCount > 50000 || first > rowCount) throw new Error('Invalid grid')
  const last = Math.min(rowCount, first + Math.floor(50000 / columnCount) - 1)
  let column = ''
  for (let n = columnCount; n > 0; n = Math.floor((n - 1) / 26)) {
    column = String.fromCharCode(65 + (n - 1) % 26) + column
  }
  const range = `A${first}:${column}${last}`
  const result = decode(await read.google_drive_search_spreadsheet_rows({
    spreadsheet_id: spreadsheetId, sheet_name: name, range, header_row: null,
    query: ticker, return_columns: ['A'], max_matching_rows: 30,
  }))
  const refs = Array.from(result.markdown.matchAll(/^\|\s*(\d+)\s*\|/gm), m => ({
    sheet: name, row: Number(m[1]), range, modified: result.modified_time,
    more: last < rowCount || !!result.truncated_rows,
    url: `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit#gid=${tab.sheetId}&range=A${m[1]}`,
  }))
  if (refs.length !== (result.returned_matching_row_count ?? result.matched_row_count) ||
      (!refs.length && (last < rowCount || result.truncated_rows))) {
    throw new Error('Incomplete sheet coverage')
  }
  return refs
}

function reconcile(ticker, routes) {
  const rows = key => routes[key]?.rows ?? []
  const linked = (key, id) => routes[key]?.status === 'retrieval_unavailable' || !routes[key]
    ? null : rows(key).filter(r => r.card_id === id)
  const cards = rows('cards').map(c => ({
    ...c, evidence: linked('evidence', c.card_id), gates: linked('gates', c.card_id),
  }))
  const ids = new Set(cards.map(c => c.card_id))
  const issues = new Set()
  const state = !routes.cards || routes.cards.status === 'retrieval_unavailable' ? 'retrieval_unavailable'
    : cards.length > 1 ? 'ambiguous_cards' : cards.length ? 'card_found' : 'no_card_match'
  if (state === 'ambiguous_cards') issues.add('multiple_cards_for_symbol')
  if (state === 'no_card_match' && ['archive', 'useCases', 'clarifoLinks', 'clarifoPackets', 'ct',
    'radar', 'dot', 'tracker', 'missions', 'transactions', 'exceptions', 'handoffs', 'chats', 'discovery', 'gmail']
    .some(key => rows(key).length)) issues.add('evidence_without_card_match')
  for (const card of cards) {
    const links = rows('identity').filter(l => l.card_id === card.card_id)
    if (!links.length && ['observed', 'no_match_in_scope'].includes(routes.identity?.status)) {
      issues.add('missing_identity_link')
    }
    if (links.length > 1) issues.add('multiple_identity_links')
    if (card.evidence?.length === 0) issues.add('no_card_evidence')
    const urls = (card.evidence ?? []).map(e => e.url).filter(Boolean)
    if (new Set(urls).size < urls.length) issues.add('repeated_evidence_url')
    for (const link of links) {
      if (/PENDING_REVIEW/i.test(link.identity_status)) issues.add('identity_pending_review')
      if (link.company_id && !link.cik) issues.add('issuer_cik_missing')
      if (!link.instrument_id || !link.company_id || !link.issuer_company_id) issues.add('incomplete_identity')
      if ((link.instrument_ticker && link.instrument_ticker.trim().toUpperCase() !== ticker) ||
          (link.company_id && link.issuer_company_id && link.company_id !== link.issuer_company_id) ||
          (link.exchange && card.exchange_code && link.exchange !== card.exchange_code)) {
        issues.add('identity_conflict')
      }
    }
  }
  const ciks = [...rows('identity'), ...rows('clarifo'), ...rows('clarifoPackets')]
    .filter(r => r.cik).map(r => String(r.cik).padStart(10, '0'))
  if (new Set(ciks).size > 1) issues.add('cik_conflict')
  if (['identity', 'clarifoLinks', 'evidence', 'gates'].some(k => rows(k).some(l => !ids.has(l.card_id))) &&
      state !== 'retrieval_unavailable') issues.add('unmatched_card_reference')
  const archive = rows('archive').map(a => {
    const integrity = /^[a-f0-9]{64}$/.test(a.sha256) && a.sha256 === a.computed_sha256 &&
      Number.isInteger(a.byte_length) && a.byte_length === a.computed_bytes
    if (!integrity) issues.add('artifact_integrity_failed')
    if (!a.receipts.some(r => r.scope === 'artifact')) issues.add('artifact_receipt_missing')
    const collision = (a.card_id && !ids.has(a.card_id) && state !== 'retrieval_unavailable') ||
      (a.ticker && a.ticker.trim().toUpperCase() !== ticker)
    if (collision) issues.add('artifact_identity_conflict')
    const association = collision ? 'conflict' : !integrity ? 'unverified'
      : a.card_id && ids.has(a.card_id) ? 'direct_card_reference' : 'candidate'
    return { ...a, integrity, association }
  })
  const unavailable = Object.keys(routes).filter(k => routes[k].status === 'retrieval_unavailable')
  return { ticker, state, issues: [...issues].sort(), unavailable,
    routes: { ...routes, cards: { ...routes.cards, rows: cards }, archive: { ...routes.archive, rows: archive } } }
}

async function confirmProject(read, expected) {
  const list = await observe(async () => decode(await read.supabase_list_projects({})).projects)
  if (list.status === 'retrieval_unavailable') throw new Error('retrieval_unavailable (project inventory)')
  const canonical = list.rows.filter(p => p.name === 'nexus_supabase_canonical')
  if (canonical.length !== 1 || canonical[0].id !== expected || !/^[a-z0-9]{20}$/.test(expected)) {
    throw new Error('Canonical project identity unresolved')
  }
}

// Start from the card itself. Symbol views and identity rows can only annotate it.
// Return one row per card, including duplicate and missing ticker cases.
const coverageQuery = `SELECT c.equity_research_card_id AS card_id, upper(btrim(c.ticker)) AS ticker,
       c.created_at, c.review_status, c.evidence_status,
       (SELECT count(*) FROM nexus.equity_research_evidence_items e
         WHERE e.research_card_id = c.equity_research_card_id) AS evidence_count,
       (SELECT count(*) FROM nexus.v_research_use_cases u
         WHERE upper(btrim(u.ticker)) = upper(btrim(c.ticker))) AS ticker_use_cases,
       (SELECT count(*) FROM nexus.research_identity_links l
         WHERE l.source_record_type = 'EQUITY_RESEARCH_CARD'
           AND l.source_record_id = c.equity_research_card_id) AS link_count,
       (SELECT count(*) FROM nexus.research_identity_links l
         JOIN nexus.instruments i ON i.instrument_id = l.instrument_id
         JOIN nexus.companies co ON co.company_id = l.company_id AND co.company_id = i.issuer_company_id
         WHERE l.source_record_type = 'EQUITY_RESEARCH_CARD'
           AND l.source_record_id = c.equity_research_card_id
           AND upper(btrim(i.ticker)) = upper(btrim(c.ticker))
           AND upper(btrim(i.exchange)) = upper(btrim(c.exchange_code))) AS consistent_links
FROM nexus.equity_research_cards c
ORDER BY ticker, card_id`

async function auditCards(read, projectId) {
  await confirmProject(read, projectId)
  return observe(async () => {
    const rows = await queryRows(read, projectId, coverageQuery)
    const counts = new Map()
    for (const row of rows) {
      if (!row.card_id || ![row.evidence_count, row.ticker_use_cases, row.link_count, row.consistent_links]
        .every(n => Number.isSafeInteger(n) && n >= 0)) throw new Error('Incomplete coverage row')
      counts.set(row.ticker, (counts.get(row.ticker) ?? 0) + 1)
    }
    return rows.map(row => {
      const issues = []
      if (!row.ticker) issues.push('missing_symbol')
      else if (counts.get(row.ticker) > 1) issues.push('multiple_cards_for_symbol')
      if (!row.ticker_use_cases) issues.push('outside_use_case_view')
      if (!row.link_count) issues.push('missing_identity_link')
      if (row.link_count > 1) issues.push('multiple_identity_links')
      if (row.link_count !== row.consistent_links) issues.push('check_identity')
      if (!row.evidence_count) issues.push('no_card_evidence')
      return { ...row, issues }
    })
  })
}

async function inventory(read, projectId) {
  await confirmProject(read, projectId)
  return observe(() => queryRows(read, projectId, catalog))
}

async function lookup(read, { projectId, spreadsheetId, symbols }) {
  const tickers = [...new Set(symbols.map(symbol => symbol.trim().toUpperCase()))]
  if (!tickers.length) throw new Error('Ticker required')
  const plan = tickers.map(ticker => stockQueries(ticker, projectId))
  await confirmProject(read, projectId)
  const sheets = await observe(async () => {
    if (!spreadsheetId || !/^[a-zA-Z0-9_-]+$/.test(spreadsheetId)) throw new Error('Missing Tracker ID')
    const metadata = decode(await read.google_drive_get_spreadsheet_metadata({
      spreadsheet_id: spreadsheetId,
    }))
    if (metadata.spreadsheetId !== spreadsheetId ||
        metadata.properties.title !== 'LB Access & Retrieval Tracker') throw new Error('Tracker mismatch')
    return metadata.sheets
  })
  const results = []
  for (const [i, ticker] of tickers.entries()) {
    const sources = Object.fromEntries(Object.entries(plan[i]).map(([name, sql]) =>
      [name, () => queryRows(read, projectId, sql)]))
    sources.clarifo = async () => {
      const { result } = decode(await read.clarifo_resolve_entities({ companies: [ticker] }))
      return result.resolved.filter(r => r.input === ticker && r.ticker === ticker)
    }
    sources.dot = () => dotReferences(read, ticker)
    sources.gmail = async () => {
      const mail = decode(await read.gmail_search_emails({
        query: `"${ticker}" {Nexus "Dot mission" backtest}`, max_results: 10,
      }))
      return mail.emails.map(e => ({
        id: e.id, url: e.display_url, date: e.email_ts, more: !!mail.next_page_token,
      }))
    }
    sources.tracker = () => trackerReferences(read, spreadsheetId, sheets.rows, 'Dot Mission Ledger', ticker)
    sources.missions = () => trackerReferences(read, spreadsheetId, sheets.rows, 'Research Missions', ticker)
    sources.transactions = () => trackerReferences(read, spreadsheetId, sheets.rows, 'Capital Transactions', ticker)
    sources.exceptions = () => trackerReferences(read, spreadsheetId, sheets.rows, 'Capital Exceptions', ticker)
    sources.discovery = () => read.discovery(ticker)
    sources.chats = () => read.chats(ticker)
    const entries = await Promise.all(Object.entries(sources).map(async ([name, operation]) =>
      [name, await observe(operation)]))
    results.push(reconcile(ticker, Object.fromEntries(entries)))
  }
  return { projectId, retrievedAt: new Date().toISOString(), results }
}

// Expose only the named methods used by the fixed read queries above.
function managedReader(tools) {
  const methods = [
    'supabase_list_projects', 'supabase_execute_sql', 'clarifo_resolve_entities',
    'google_drive_get_spreadsheet_metadata', 'google_drive_search_spreadsheet_rows',
    'slack_slack_search_public_and_private', 'gmail_search_emails',
  ]
  return Object.fromEntries(methods.map(name => [name, args => tools['mcp__codex_apps__' + name](args)]))
}

module.exports = { auditCards, inventory, lookup, managedReader, reconcile, stockQueries }
