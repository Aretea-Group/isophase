---
name: sentinel-query
description: "Facts about querying Microsoft Sentinel with KQL: result limits and time columns. Loaded on the first Sentinel query or schema lookup."
---

# Querying Sentinel

Query results return at most 500 rows and have a fixed response-size limit. Prefer aggregation (summarize, count, dcount) over dumping rows when looking at volume, and project only the columns you need from wide tables.

Some tables have no datetime column. Check the schema before filtering on time.
