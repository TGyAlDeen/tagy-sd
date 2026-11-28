---
title: "Design your logs like an API"
description: "Business questions answered from CloudWatch Logs Insights: log-line contracts, why enriching an existing line beats adding a new one, JSON-escaping gotchas, and the retention trap."
pubDate: "2026-08-26"
heroImage: "/blog/hero-logs.svg"
---

This post is about answering business questions from application logs, and what that requires of the log lines themselves. I'll describe what made our logs queryable, a change where we first added a new log line and then replaced it with one extra field, three problems that cost us hours, and how the queries became a shared manual.

It started with a stakeholder's question: how many uploads failed yesterday, and how many of those were the customers' own mistakes? No dashboard had the answer. No table had it either, because processed records were purged on a schedule by design. The logs were the only record that survived. Whether logs can answer a question like that depends on choices someone made months earlier, usually without much thought, while typing a log statement.

A log line that queries read is an API. It has consumers, a schema and compatibility obligations, and nobody treats it that way until the first hard question arrives.

## What made the questions answerable

The platform was a serverless batch pipeline, Lambda functions with SQS stages, and its steps logged structured JSON with stable message codes. The lines that turned out to matter had three properties.

Each event type had a stable code you could search for. `filter message like /MSG_RESULT_SUMMARY/` keeps working when the wording changes. `filter message like /finished processing/` stops working the first time someone improves the sentence.

The payload that mattered was in the line itself. The summary line for each processed batch carried the outcome of every record, like `[{"id":519,"status":"REGISTER_ERROR"}, …]`, so counting was a single query with no join across systems.

The line was logged at a boundary, before anything else could fail. The summary was emitted when the message was received, before validation had a chance to reject anything. A log line inside a conditional branch inherits every bug in that branch.

With those in place, Logs Insights gave us daily error and success totals in one query. The follow-up question, which failures belonged to which audience, showed where the limits were.

## Add a field, not a line

The outcome payload didn't distinguish audiences. In our case that meant whether a failure notification went to an end customer or to an internal operator. The dispatch code knew which it was, but the logs didn't record it.

Our first attempt was to emit a new log line at the decision point. It worked, and it was still the wrong choice. Review pushed back, for good reasons. A new line means every existing query and every future consumer has to correlate two lines per record. The new line can fire at a different rate from the old one, because of retries and partial failures, so the counts slowly drift apart. And the old line stays incomplete forever.

The better fix was one field. We stamped `"type":"user"` or `"type":"admin"` onto each entry in the payload that the summary line already logged. Every existing query kept working, and the new question became a filter. Widening an existing contract is better than adding a parallel one, for the same reasons it is in API design.

Backward compatibility was the usual problem too. Messages already in flight had been produced by the old code and lacked the field, so validation had to treat it as optional. It's still schema evolution when the transport is a log stream.

## Three things that cost us hours

Serializer escaping breaks naive matching. Our logger emitted JSON, and the payload was an array embedded inside the message string, so its quotes arrived backslash-escaped in the raw line. The obvious query, `filter message like /"status":"REGISTER_ERROR"/`, matched nothing. Counting bare tokens worked, with substring-length arithmetic for per-line counts. Test your queries against real stored lines, because the stored line may not look like what the code appears to print.

Log timestamps are in UTC, and your stakeholders aren't. Every "daily" count needs the timezone offset applied on purpose, once, in the query. Otherwise someone rediscovers it during each incident.

Retention can't be undone. The database was no fallback here, because operational tables were hard-deleted on a short schedule, and log retention had its own window. Anything missing from a line when it's written can't be recovered for the whole period before the fix. We could derive one audience cleanly for the historical data, because its address pattern was distinctive, but not the other. That gap is permanent, and a missing field caused it.

## A shared manual

The queries became a maintained, bilingual manual kept with the project. Each recipe lists the question it answers, the message code it depends on and its known limits.

That had two effects. The knowledge stopped living in one person's head, so the person who wrote a query was no longer a dependency. The manual also works as a registry of consumers: before anyone edits a log line, one grep shows which questions would break.

For any log line that might one day be counted, the checklist is short: a stable code, a self-contained payload, emitted at a boundary, evolved by widening, verified against what is stored, and documented along with its consumers. That takes about fifteen minutes of care per line. The alternative is finding out later that you can no longer answer a question.
