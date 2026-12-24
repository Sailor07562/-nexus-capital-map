# Nexus Cloud Startup

For Nexus work, use the authenticated managed Supabase connector. Identify the
intended canonical project from the user's Project instructions and the
connected project inventory. Do not guess if the identity is unclear.

Retrieve the canonical bootstrap and cloud intake contract. Recompute their
UTF-8 SHA-256 hashes and compare them with trusted expected values when
available. A match to a stored hash verifies the bytes; it does not by itself
verify the source or its conclusions.

Query the live Project registry, relationships, relevant research artifacts,
and receipts. For stock work, also consult the LB Access & Retrieval Tracker,
the stock discovery packet, and available relevant chats. Preserve source dates,
links, review status, conflicts, and unresolved identity questions.

For stock discovery, follow [the read-only card lookup](reviews/stock/LOOKUP.md).
Check `nexus.equity_research_cards` directly, even when use cases, instrument
links or Command Tower activity are empty. Reuse the returned card IDs and
distinguish unresolved references from a failed read.

If a required source or chat route is unavailable, report
`retrieval_unavailable` for that route. If a trusted expected hash is unavailable,
report that limitation. Use existing work before proposing new research.

Human review is required for investment conclusions. Research intake is
read-only and does not change trading configuration or grant trade authority.
Do not label stocks research-only as a consequence of intake.

Do not change production data, permissions, workflows, schedules, or financial
settings, or send messages, without the required user authorization. Do not
put credentials, private account information, or production dumps in this
repository.
