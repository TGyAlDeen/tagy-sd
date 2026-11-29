---
title: "Serverless in production: lessons from an enterprise AWS platform"
description: "Fifty-plus Lambda functions, hexagonal architecture, SQS-driven batch pipelines, and multi-region DR on AWS: the structure, queue design, and operational decisions behind an enterprise serverless platform."
searchDescription: "What running more than fifty Lambda functions in production taught us about code structure, queue design, and recovering in a second AWS region."
pubDate: "2026-07-26"
heroImage: "/blog/hero-serverless.svg"
thumbnail: "/blog/thumb/serverless.jpg"
tags: [serverless, aws, architecture]
---

I led the technical delivery of a B2B data-intake platform, built entirely serverless on AWS. The requirement sounds small when someone first describes it to you.

Corporate customers upload CSV files. Those files then have to be validated against master data, registered into external backend systems over SFTP, and reported back in real time. The platform also has to survive a regional outage with an RTO measured in hours, and satisfy an auditor who wants to read your VPC Flow Logs.

## The shape of the system

Here's what that requirement turned into:

- 50+ Lambda functions (TypeScript, Node.js 22), split between a synchronous API tier and asynchronous batch processing, built and deployed with AWS SAM
- Aurora PostgreSQL through Prisma, fronted by RDS Proxy
- SQS queues driving the multi-stage validation and registration pipeline
- SFTP integration with external legacy systems for final registration
- A WebSocket API pushing processing status to the browser in real time
- A React 19 SPA in a 10-package monorepo (Vite, TanStack Router/Query), authenticated through Cognito with OAuth2 and SAML federation
- Terraform across about 24 modules and 10 environments, deployed to two regions (Tokyo and Osaka) for disaster recovery

## Hexagonal architecture inside Lambdas

Fifty functions sharing one codebase rot fast without some structure holding them together. So every function followed the same hexagonal layout:

```
src/
  core/domains/<domain>/   # domain, application (use cases), ports
  adapters/
    primary/               # http handlers, schemas, presenters
    secondary/             # persistence (Prisma), storage, queues
  containers/              # use-case factories: wiring, one place
```

The rule that made it stick: handlers are ten lines. Parse the event, invoke the use case, map the result. All the business logic lives in use cases that take ports, interfaces, so unit tests run against in-memory fakes with no AWS emulation anywhere in sight. Local test suites stayed in the hundreds of milliseconds, and the same use case could sit behind an API Gateway handler one day and an SQS handler the next.

Where this helped most was the batch pipeline. The same validation use case ran in three different contexts: synchronous single-record checks from the API, asynchronous bulk validation from SQS, and a re-validation pass during registration.

## The async pipeline

File processing ran as a chain of stages, each one a queue plus a consumer Lambda:

```
upload → parse/normalize → validate (master-data checks) → register (SFTP) → notify
```

Four design choices mattered here.

Each stage got its own queue. That lets every stage scale, throttle and fail independently of the others. Registration is limited by an external system's business hours, and validation isn't, so with separate queues registration could back up overnight without blocking validation behind it.

Every consumer had a dead-letter queue and an alarm on its depth, and redrive was a step written into the runbook. A poison message stops its own record. The pipeline keeps going.

![Animated diagram: records flow through parse, validate, and register stages; a poison message drops from the validate stage into a DLQ, an alarm fires, and healthy records keep flowing](/blog/inline-dlq.svg)

Validation ran against cached master data. Existence checks for things like branch codes and address masters hit the same lookups again and again, so we put caching in front of Postgres. That included caching negative results too: in a validation workload, "this code does not exist" gets asked about as often as "it does", and it can be cached the same way. That one change removed a whole class of database load spikes during bulk uploads.

And progress went out over WebSocket. Leave long-running batch work behind a silent UI and you'll generate support tickets. Each stage publishes progress, a small Lambda broadcasts it over the WebSocket API, and the SPA shows live status. It was cheap to build. It made a large difference to how the product felt to use.

## Aurora and Lambda: the connection problem

Lambda's scaling model and Postgres's connection model work against each other. A burst of concurrent executions can use up every connection at once, all at the same moment. RDS Proxy sits between the two and pools connections across invocations. With Prisma, the practical rules were simple: keep the client instantiated outside the handler, keep the pool size per instance minimal, and let the proxy handle the multiplexing. During bulk-upload bursts, the proxy flattened connection spikes that would otherwise have taken the database down.

## Multi-region DR

The platform deployed to Tokyo as primary and Osaka as standby. Terraform applied both regions from the same modules, Aurora replicated across regions, and the S3 buckets replicated asynchronously. Two lessons came out of that.

DR is a product feature, not a diagram you draw once. The failover runbook, covering DNS, database promotion and the order in which queues drain, was written down and rehearsed, because an untested DR plan is only a diagram.

Terraform modules pay off the day you add the second region. Standing up Osaka took a variables file. If Tokyo had been built by hand instead, the DR region would have drifted from day one.

The network layout mattered in the same quiet way: a four-tier VPC (firewall, public, protected and private subnets), Network Firewall for egress control, and the full audit stack of CloudTrail, GuardDuty, Security Hub and Config. Athena queries over VPC Flow Logs were how we could actually prove what talked to what.

## Observability

X-Ray traced requests from API Gateway through Lambda and SQS to Lambda and Aurora. With that in place, "the upload is slow" could be answered from a flame graph. CloudWatch alarms watched the plain signals that predict incidents: DLQ depth, queue age, Lambda error rates and throttles, and RDS Proxy connection saturation. A bilingual log-query manual documented the team's Logs Insights recipes, so that knowing how to count yesterday's failures didn't depend on one person remembering how.

## Trade-offs

Serverless was the right call here, given spiky batch workloads, enterprise security requirements and a small team. It still cost us something.

Cold starts were manageable for batch work and noticeable on the API tier. We used provisioned concurrency on the handful of latency-sensitive functions to deal with that.

Local development needs real investment. Hexagonal architecture rescued unit testing, but end-to-end flows still needed a deployed environment. That's why there were ten Terraform-managed environments: every engineer and every stage needed one of its own.

Fifty small functions are also heavier to operate than five services would be. In return, each function has one job, one queue and one alarm, so when something breaks you can see right away how far the damage reaches.

None of this is exotic. At the center there is still a Lambda behind an API Gateway. Running it in production just meant building everything around that: structure inside the functions, queues between them, a proxy in front of the database, a second region, and rehearsing the parts you hope never run.

This is the first post in a short series about the same platform. The others are [Hexagonal architecture inside Lambda, with code](/blog/hexagonal-architecture-lambda/), [Multi-region DR you actually rehearse](/blog/multi-region-dr-terraform/), and [Design your logs like an API](/blog/design-logs-like-an-api/).
