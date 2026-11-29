---
title: "The push pipeline that didn't get blocked"
description: "Notification campaigns as scheduled batch jobs: eligibility and dedup pushed into the audience query, a send log that doubles as the resume checkpoint, throttling against platform quotas, and the two gates I'd add today."
pubDate: "2026-08-28"
heroImage: "/blog/hero-push.svg"
thumbnail: "/blog/thumb/push.jpg"
---

This post is about the push notification pipeline of a product that lived inside a chat platform. I'll describe how the campaigns ran, the four checks that kept us from over-messaging people, and two protections the pipeline didn't have that I would build today.

The risk with a system like this is a quiet one. An outage gets noticed, fixed and apologized for. Sending a little too much, a little too often, produces no complaint at all: the user taps "block", and the channel to that person is closed for good. On this product, messaging was the product surface, so the push pipeline was the only route we had to every customer. We built it with that in mind.

## Campaigns as scheduled batch jobs

Every outbound campaign ran as a scheduled batch job on ECS, each with its own cadence. Tour reminders went out every half hour. A satisfaction-survey push ran daily in the evening. New-listing recommendation pushes ran weekly, and a second kind of recommendation push ran twice a week. A nightly master-data and scoring pass fed all of them. Application code never sent a message directly. Product code raised state, and the jobs decided who would hear about it.

Two parts of the design applied to every campaign.

The first was a single send gateway. Every push from every job went through the same send function. That function also carried an environment-level allowlist, so non-production environments were unable to message real users. With only one way to send, nobody could skip the safety rules.

The second was using the database as both the audience and the ledger. Each campaign's targets came from a SQL query, and each send was recorded in a notification status table. Most of what follows depends on that choice.

## The four checks

Eligibility was evaluated at send time. The audience query ran when the job ran, so opt-outs, completed reservations and stale profiles dropped out by themselves. If you evaluate criteria when you enqueue, they go stale. Evaluating at the moment of sending means you don't message someone about a thing that has stopped being true.

Dedup lived in the audience query. "Already sent" was a `NOT EXISTS` clause against the table of prior sends, so a user who had already received a campaign never entered the batch. The duplicate was filtered out before any work was done on it.

The send log doubled as the resume checkpoint. Jobs recorded a status for each notification and only ever selected rows that weren't done yet. A campaign that died halfway could be run again without sending a second time to the first half of the audience. Batch jobs do fail, and here restarting safely came from the query, with no separate recovery procedure.

The heavy campaign was throttled against the platform's quota, with headroom. It ran on a bounded worker pool and paused on purpose after every thousand pushes, which kept it well inside the messaging platform's documented rate limit. Hitting the limit would have meant errors in the middle of a batch.

Templates were handled the way they were everywhere else on this platform: composed on the server and versioned like code. A campaign message that has gone out with a broken deep link can't be patched afterwards.

## Two gates I'd add today

The pipeline lacked two protections.

One is a frequency cap per user across all campaigns. Each job had sensible windows and exclusions of its own, but nothing represented a user's whole inbox. Four campaigns that are each reasonable can still add up to an unreasonable week. That cap belongs above every campaign, in the shared gateway, because no single campaign's owner is in a position to enforce it.

The other is a kill switch per campaign. The environment allowlist could stop everything, but there was no way to stop one misbehaving campaign while transactional messages kept flowing. A brake that stops one campaign gets pulled during an incident, where a brake that stops everything gets debated while the damage continues. It's a small feature that pays off heavily in incident response, and the shared gateway is the natural place for it.

Neither gap ever hurt us, because the cadences were conservative and the audiences were cut carefully. Both are still controls you want in place before the incident that shows you needed them.

## Two ceilings

A messaging platform gives you a quota, and that's the hard ceiling. Your users have a lower one, and they enforce it with the block button. Every check above, and both of the missing ones, is there to keep sending under the users' ceiling.

If you're building a pipeline like this, centralize sending so the rules can't be bypassed. Make the send log the backbone, since dedup, resume and accounting all want to be the same table. Evaluate eligibility late, and push exclusions into the audience query. Build the cross-campaign cap and the kill switch on the first day, while they're cheap.
