---
title: "Design your logs like an API"
description: "Business questions answered from CloudWatch Logs Insights: log-line contracts, why enriching an existing line beats adding a new one, JSON-escaping gotchas, and the retention trap."
searchDescription: "You can answer business questions from application logs if the log lines are designed for it. Here is what that takes, using CloudWatch Logs Insights."
pubDate: "2026-08-26"
heroImage: "/blog/hero-logs.svg"
thumbnail: "/blog/thumb/logs.jpg"
tags: [operations, aws, serverless]
---

Application logs can answer business questions, if the lines were written to allow it. This is a story about finding out exactly how much that requires.

It started with a stakeholder's question: how many uploads failed yesterday, and how many of those were the customers' own mistakes? No dashboard had the answer. No table had it either, because processed records were purged on a schedule by design. Whether logs can answer a question like that depends on choices someone made months earlier, usually without much thought, while typing a log statement.

A log line that queries read is an API. It has consumers, a schema and compatibility obligations, and nobody treats it that way, not until the first hard question arrives.

## What made the questions answerable

The platform was a serverless batch pipeline, Lambda functions with SQS stages, and each step logged structured JSON with stable message codes. Here's what the lines that turned out to matter had in common: three properties.

Each event type carried a stable code you could search for. `filter message like /MSG_RESULT_SUMMARY/` keeps working when the wording changes. `filter message like /finished processing/` stops working the first time someone improves the sentence.

The payload that mattered was in the line itself. The summary line for each processed batch carried the outcome of every record, like `[{"id":519,"status":"REGISTER_ERROR"}, …]`, so counting was a single query, no join across systems needed.

And the line was logged at a boundary, before anything else had a chance to fail. The summary was emitted when the message was received, before validation could reject anything. A log line sitting inside a conditional branch inherits every bug in that branch.

With those three things in place, Logs Insights gave us daily error and success totals in one query. Then came the follow-up question: which failures belonged to which audience. That's where the limits showed up.

## Add a field, not a line

The outcome payload didn't distinguish audiences. In our case that meant whether a failure notification went to an end customer or to an internal operator. The dispatch code knew which it was. The logs didn't.

So our first attempt was to emit a new log line right at the decision point. It worked. It was still the wrong choice. Review pushed back, for good reasons. A new line means every existing query, and every future consumer, now has to correlate two lines per record. Worse, the new line can fire at a different rate than the old one, because of retries and partial failures, so the counts slowly drift apart. And the old line stays incomplete forever.

The better fix was one field. We stamped `"type":"user"` or `"type":"admin"` onto each entry in the payload the summary line already logged. Every existing query kept working, and the new question became a filter. Widening an existing contract beats adding a parallel one, for the same reasons it does in API design.

Backward compatibility was the usual problem too. Messages already in flight had been produced by the old code and had no such field, so validation had to treat it as optional. It's still schema evolution, even when the transport is a log stream.

## Three things that cost us hours

First, serializer escaping breaks naive matching. Our logger emitted JSON, and the payload was an array embedded inside the message string, so its quotes arrived backslash-escaped in the raw line. The obvious query, `filter message like /"status":"REGISTER_ERROR"/`, matched nothing. Counting bare tokens worked instead, with substring-length arithmetic for the per-line counts. Test your queries against real stored lines. The stored line doesn't always look like what the code appears to print.

Second, log timestamps are in UTC, and your stakeholders aren't. Every "daily" count needs the timezone offset applied on purpose, once, in the query itself. Skip that and someone rediscovers the problem during each incident.

Third, and this one can't be undone: retention. The database was no fallback here, because operational tables were hard-deleted on a short schedule, and log retention had its own window. Anything missing from a line when it's written stays missing for the whole period before the fix. We could derive one audience cleanly from the historical data, its address pattern was distinctive enough, but not the other. That gap is permanent, and a missing field is what caused it.

## A shared manual

Eventually the queries became a maintained, bilingual manual kept right alongside the project. Each recipe lists the question it answers, the message code it depends on, and its known limits.

That had two effects worth naming. The knowledge stopped living in one person's head, so the person who wrote a query stopped being a dependency. And the manual doubles as a registry of consumers: before anyone edits a log line, one grep shows which questions would break.

So here's the checklist, for any log line that might one day get counted: a stable code, a self-contained payload, emitted at a boundary, evolved by widening rather than duplicating, verified against what's actually stored, and documented along with its consumers. That's about fifteen minutes of care per line. The alternative is finding out later that you can't answer a question anymore.
