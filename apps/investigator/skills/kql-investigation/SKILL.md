---
name: kql-investigation
description: "Rules for writing KQL during an alert investigation: schema first, naming aggregates, keeping results inside the size budget, and what an empty result does and does not show. Loaded with every KQL data source."
---

# Writing KQL during an investigation

A schema lookup and a query that depends on it are not independent: if you do not already know the columns, wait for the schema result before writing the query. Only listed schema columns exist. Never guess column names.

Before querying, identify the unresolved questions whose answers could change the verdict or impact. Start with those two decision axes and add another line of enquiry only when evidence reveals a material pivot. Prefer one aggregated query that covers related facts, and batch independent questions in one turn. Do not repeat a question that returned evidence already answered.

Use '| count' for a row count. Never write '| order by count()': order by must reference an output column, so name the aggregate and write '| summarize total=count() by Column | order by total desc'. Do not put a comma before 'by'. Apply the same naming rule whenever a later operator refers to an aggregate. Do not name anything 'first': it is a KQL keyword and the query is rejected. Use names such as 'FirstSeen' and 'LastSeen'.

Every result has a size budget. A result over it is cut to its first rows, which are not a sample, and the tool says so. A cut result cannot show a count, a maximum or an absence, and it spends context on rows you may not need. So aggregate or project before asking for rows, and when a result was cut, ask again more narrowly instead of reading on.

An empty result means this query matched nothing; it does not show that the activity did not happen. An aggregate without 'by' never returns zero rows: it returns one row of zeros, which is just as empty. Before an absence counts as evidence, check that the table holds anything for this entity and time range: count the same table and window without the value filter. If that count is also zero, the table has no data for the question, and the absence says nothing about the activity.
