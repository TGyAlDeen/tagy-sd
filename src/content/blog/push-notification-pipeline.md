---
title: "The push pipeline that didn't get blocked"
description: "Notification campaigns as scheduled batch jobs: eligibility and dedup pushed into the audience query, a send log that doubles as the resume checkpoint, throttling against platform quotas, and the two gates I'd add today."
searchDescription: "How we send notification campaigns as scheduled batch jobs: who gets a message, how a send log lets a failed job resume, and how we stay under quotas."
pubDate: "2026-08-28"
heroImage: "/blog/hero-push.svg"
thumbnail: "/blog/thumb/push.jpg"
tags: [batch, operations]
---

Send the same push twice, or send it to someone who's already opted out, and nothing breaks. There's no error, no page, no crash. The only thing that happens is quiet: the user taps "block", and the channel to that person closes for good.

That's the shape of the risk with a system like this. An outage gets noticed, fixed and apologized for. This kind of mistake doesn't get noticed: it just costs you a customer, with no warning at all. On this product, messaging was the product surface, so the push pipeline was the only route we had to every customer. We built it with that in mind.

## Campaigns as scheduled batch jobs

Here's the shape of it. Every outbound campaign ran as a scheduled batch job on ECS, each with its own cadence: tour reminders every half hour, a satisfaction-survey push daily in the evening, new-listing recommendation pushes weekly, and a second kind of recommendation push twice a week. A nightly master-data and scoring pass fed all of them. Application code never sent a message directly; product code just raised state, and the jobs decided who'd hear about it.

Two parts of the design held across every campaign, no matter which one.

The first: a single send gateway. Every push from every job went through the same send function, which also carried an environment-level allowlist, so non-production environments couldn't message real users. One way to send means nobody gets to skip the safety rules.

The second: the database did double duty as both the audience and the ledger. Each campaign's targets came from a SQL query. Each send got recorded in a notification status table. Most of what follows depends on that one choice.

## What were the four checks?

So when do you actually check eligibility? At send time, not before. The audience query ran when the job ran, so opt-outs, completed reservations and stale profiles dropped out on their own. Evaluate criteria when you enqueue instead, and they go stale by the time you send. Evaluate at the moment of sending, and you never message someone about a thing that's already stopped being true.

Dedup lived in the same query. "Already sent" was a `NOT EXISTS` clause against the table of prior sends, so a user who'd already gotten a campaign never even entered the batch. The duplicate got filtered out before any work touched it.

The send log did double duty again, as the resume checkpoint. Jobs recorded a status for each notification and only ever picked up rows that weren't done yet. So a campaign that died halfway through? Run it again, and it won't send a second time to the first half of the audience. Batch jobs do fail. Here, restarting safely came from the query itself, not from some separate recovery procedure.

The heavy campaign got throttled against the platform's quota, with headroom to spare. It ran on a bounded worker pool and paused, on purpose, after every thousand pushes, well inside the messaging platform's documented rate limit. Hit that limit instead, and you get errors in the middle of a batch.

Templates got handled the way they were everywhere else on this platform: composed on the server, versioned like code. Once a campaign message goes out with a broken deep link, you can't patch it afterward.

## Two gates I'd add today

Two protections were missing, though.

One: a frequency cap per user, across all campaigns. Each job had sensible windows and exclusions of its own, sure, but nothing represented a user's whole inbox. Four campaigns, each reasonable on its own, can still add up to an unreasonable week. So where does that cap belong? Above every campaign, in the shared gateway, because no single campaign's owner is in a position to enforce it.

The other: a kill switch per campaign. The environment allowlist could stop everything, but there was no way to stop just one misbehaving campaign while transactional messages kept flowing. A brake that stops one campaign gets pulled during an incident. A brake that stops everything gets debated while the damage keeps piling up. Small feature, big payoff in incident response, and the shared gateway is the natural place to put it.

Neither gap ever actually hurt us: the cadences were conservative, and the audiences were cut carefully. Both are still controls you want in place before the incident that proves you needed them.

## Two ceilings

A messaging platform gives you a quota. That's the hard ceiling. Your users have a lower one, and they enforce it themselves, with the block button. Every check above, and both of the missing ones, exist for one reason: to keep sending under the users' ceiling, not just the platform's.

If you're building a pipeline like this: centralize sending so the rules can't be bypassed. Make the send log the backbone, because dedup, resume and accounting all want to live in the same table. Evaluate eligibility late, and push exclusions into the audience query itself. Build the cross-campaign cap and the kill switch on day one, while they're still cheap.
