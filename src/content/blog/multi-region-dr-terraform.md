---
title: "Multi-region DR you actually rehearse"
description: "Tokyo primary, Osaka standby, one Terraform module set: what to replicate, what to rehearse, and why an untested failover plan is a diagram, not a capability."
pubDate: "2026-08-12"
heroImage: "/blog/hero-dr.svg"
thumbnail: "/blog/thumb/dr.jpg"
---

This post is about the disaster recovery setup of an enterprise serverless platform I led: Tokyo as the primary region and Osaka as the standby. I'll cover how one set of Terraform modules served both regions, what we replicated and what we chose to rebuild, the failover runbook and what rehearsing it showed us, and the supporting infrastructure that DR reviews tend to skip.

The platform was AWS Lambda and SQS pipelines over Aurora PostgreSQL, with strict recovery objectives written into the contract. The decisions about replication, code and rehearsal are what made the standby usable.

## One module set, two regions

Osaka was a second variables file and never a second project. Everything else follows from that.

All the infrastructure lived in Terraform modules, about two dozen of them across roughly ten environments, and both regions applied the same modules with different inputs. That is standard practice, and the discipline it forces is where the DR value comes from.

The standby can't drift. There is no standby-specific code for it to drift in, so a security group change lands in the module and both regions get it on the next apply.

The DR region can always be built. The worst position to be in is a standby that someone assembled by hand two years ago. Ours could be torn down and applied again, which told us the recipe was complete and that nothing existed only in someone's console history.

Cost stays visible. Region-level inputs let the standby run lean, with smaller instances and fewer replicas, while keeping the same structure. The trade-off is explicit in a variables file, where it would otherwise be buried in sizing decisions that people forget.

## What replicates, and how fast

Different kinds of state got different treatment. We sorted it into three tiers:

| Tier | What | Mechanism | Loss tolerance |
|---|---|---|---|
| 1 | Relational data (orders of record) | Aurora cross-region replication | Seconds of lag |
| 2 | Objects (uploaded files, generated artifacts) | S3 cross-region replication | Minutes, asynchronous |
| 3 | Derivable state (caches, queue backlogs) | Not replicated, rebuilt | Rebuild time |

Tier 3 is the one people argue about. Replicating queue contents across regions is complicated and rarely worth it. An SQS backlog is work in flight, and our pipeline stages were already idempotent, because [at-least-once delivery demands it](/blog/production-serverless-aws-architecture/). After a failover, upstream systems deliver again or operators re-trigger, and idempotency absorbs the duplicates. We wrote that down as policy so that nobody would spend a quarter building queue replication we didn't need.

Compute comes almost free with serverless. Lambda functions and API definitions are code and configuration, and the shared modules put them in both regions. There's no warm fleet to keep patched.

## The runbook

The failover runbook was a numbered document, and the order of its steps mattered:

1. Declare. A named role decides that failover has begun. Ambiguity at this step costs more than any technical step does.
2. Freeze intake. Stop accepting new work on the primary path so that state stops moving.
3. Promote. The Aurora standby becomes writable in Osaka.
4. Repoint. DNS and routing shift traffic to the Osaka stack.
5. Drain and reconcile. Re-trigger the pipeline work that was interrupted, and let idempotency handle the overlap.
6. Verify, with a scripted smoke sequence.

Rehearsing it taught us two things.

A rehearsal turns documentation into something you can do. Our first walkthrough found steps that assumed access nobody would have in an emergency, and a promotion step that took longer than anyone expected. You don't see either of those on a diagram. You see them when you time the steps.

The rehearsal also has to be measured against the objectives. RTO and RPO were contractual numbers. Either the rehearsal fits inside them or the architecture goes back for revision, and that feedback is why you have the numbers.

## The supporting infrastructure

DR reviews concentrate on databases and skip the plain dependencies that make a region usable. The four-tier VPC layout, the network firewall rules, IAM, KMS keys, monitoring and alarms all had to exist in Osaka before the bad day. Several of those are scoped to a region in ways that surprise people, and each one was in the modules for that reason. The same goes for the audit stack: if the primary region is down, the evidence trail (CloudTrail, VPC Flow Logs, and the Athena tables over them) still has to be there.

If you're starting on this, treat DR as a product feature with an owner, a budget and a test cadence. The technology is well understood: Aurora replication, S3 cross-region replication, and the same Terraform in both regions. A plan becomes a capability when someone has rehearsed it, timed it and fixed what the timing showed.
