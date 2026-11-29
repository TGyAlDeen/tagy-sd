---
title: "Multi-region DR you actually rehearse"
description: "Tokyo primary, Osaka standby, one Terraform module set: what to replicate, what to rehearse, and why an untested failover plan is a diagram, not a capability."
searchDescription: "Tokyo is primary and Osaka is standby, built from one set of Terraform modules. What to replicate, what to rehearse, and why a failover needs testing."
pubDate: "2026-08-12"
heroImage: "/blog/hero-dr.svg"
thumbnail: "/blog/thumb/dr.jpg"
tags: [aws, operations]
---

Say Tokyo goes dark for a few hours, for whatever reason. You have a standby region sitting in Osaka. The real question isn't whether the architecture diagram shows a second region. It's whether anyone has actually failed over to it.

This is about the disaster recovery setup I led for an enterprise serverless platform, Tokyo as the primary region and Osaka as the standby. The platform ran AWS Lambda and SQS pipelines over Aurora PostgreSQL, with strict recovery objectives written into the contract. The decisions about replication, code and rehearsal were what actually made that standby usable, and rehearsing it is where most of what follows came from.

## One module set, two regions

Osaka was a second variables file. Never a second project, and everything else follows from that one decision.

All the infrastructure lived in Terraform modules, about two dozen of them across roughly ten environments, and both regions applied the same modules with different inputs. That's standard practice on its own, but the discipline it forces is where the actual DR value comes from.

Here's what you get from it. The standby can't drift, because there's no standby-specific code for it to drift in: a security group change lands in the module, and both regions pick it up on the next apply.

The DR region can always be built from scratch. The worst position to be in is a standby that someone assembled by hand two years ago and nobody has touched since. Ours could be torn down and applied again, which told us the recipe was complete, and that nothing existed only in someone's console history.

And cost stays visible. Region-level inputs let the standby run lean, smaller instances, fewer replicas, while keeping the same structure. The trade-off sits right there in a variables file, instead of being buried in sizing decisions that people forget they made.

## What replicates, and how fast

Different kinds of state got different treatment, and we sorted it into three tiers:

| Tier | What | Mechanism | Loss tolerance |
|---|---|---|---|
| 1 | Relational data (orders of record) | Aurora cross-region replication | Seconds of lag |
| 2 | Objects (uploaded files, generated artifacts) | S3 cross-region replication | Minutes, asynchronous |
| 3 | Derivable state (caches, queue backlogs) | Not replicated, rebuilt | Rebuild time |

Tier 3 is the one people argue about. Replicating queue contents across regions is complicated, and it's rarely worth it: an SQS backlog is just work in flight, and our pipeline stages were already idempotent, because [at-least-once delivery demands it](/blog/production-serverless-aws-architecture/). So after a failover, upstream systems deliver again or operators re-trigger, and idempotency absorbs the duplicates. We wrote that down as policy, so nobody would spend a quarter building queue replication we didn't actually need.

Compute, meanwhile, comes almost free with serverless. Lambda functions and API definitions are just code and configuration, and the shared modules put them in both regions already. There's no warm fleet sitting around that someone has to keep patched.

## The runbook

The failover runbook was a numbered document, and the order of its steps mattered:

1. Declare. A named role decides that failover has begun. Ambiguity at this step costs more than any technical step does.
2. Freeze intake. Stop accepting new work on the primary path so that state stops moving.
3. Promote. The Aurora standby becomes writable in Osaka.
4. Repoint. DNS and routing shift traffic to the Osaka stack.
5. Drain and reconcile. Re-trigger the pipeline work that was interrupted, and let idempotency handle the overlap.
6. Verify, with a scripted smoke sequence.

Rehearsing it taught us two things, and neither of them showed up on the diagram.

First, a rehearsal turns documentation into something you can actually do. Our first walkthrough found steps that assumed access nobody would have in an emergency, and a promotion step that took longer than anyone expected. You don't see either of those on paper. You see them when you time the steps.

Second, the rehearsal has to be measured against the objectives, not just run for its own sake. RTO and RPO were contractual numbers. Either the rehearsal fits inside them, or the architecture goes back for revision, and that feedback loop is the whole reason you have the numbers in the first place.

## The supporting infrastructure

DR reviews tend to concentrate on the database and skip the plain dependencies that actually make a region usable. The four-tier VPC layout, the network firewall rules, IAM, KMS keys, monitoring and alarms, all of it had to already exist in Osaka before the bad day arrived. Several of those pieces are scoped to a region in ways that catch people out, and that's exactly why each one lived in the modules. The same goes for the audit stack: if the primary region is down, the evidence trail (CloudTrail, VPC Flow Logs, and the Athena tables over them) still has to be there.

So if you're starting on this, treat DR as a product feature, with an owner, a budget and a test cadence, not a document you write once. The technology itself is well understood: Aurora replication, S3 cross-region replication, and the same Terraform in both regions. What turns a plan into a capability is someone actually rehearsing it, timing it, and fixing what the timing showed.
