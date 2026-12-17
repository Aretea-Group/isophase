---
name: defender-query
description: "Facts about Microsoft Defender XDR advanced hunting: 30-day retention, the Timestamp column, the alert tables, result limits, scoping, and what its error messages mean. Loaded on the first Defender query or schema lookup."
---

# Querying Microsoft Defender advanced hunting

Data goes back 30 days. That is a hard boundary, not a default: a longer lookback returns nothing extra rather than an error. All data is UTC regardless of any timezone setting, so write time filters in UTC.

The time column is 'Timestamp' in every table. There is no 'TimeGenerated' here — that is Sentinel's name for it.

Alerts live in two tables joined on 'AlertId': 'AlertInfo' is one row per alert (Timestamp, AlertId, Title, Category, Severity, ServiceSource, DetectionSource, AttackTechniques) and 'AlertEvidence' is one row per entity involved in that alert. Neither carries an incident column, so the alerts of an incident cannot be gathered by query.

Query results return at most {{maxRows}} rows and have a fixed response-size limit. Prefer aggregation (summarize, count, dcount) over dumping rows when looking at volume, and project only the columns you need — rows in these tables are wide, and a single unprojected table dump can exceed the response budget on its own.

'search' and 'union' work but must be scoped to named tables — 'search in (EmailEvents, IdentityInfo) "value"', not a bare 'search'. Unscoped forms span every table and fail on query size.

A rejected query comes back with the engine's own message. Read it: "Failed to resolve scalar expression named 'X'" is a column that does not exist, and "Failed to resolve table or column expression named 'X'" for a table name means this tenant does not hold that table at all — it is not licensed for that workload, so no spelling of it will work. Ask for the schema instead of retrying.
