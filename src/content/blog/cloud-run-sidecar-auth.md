---
title: "Service-to-service auth without a service mesh"
description: "A sidecar proxy pattern on Cloud Run: ingress authentication, egress through a central internal API hub, and an internal load balancer doing the routing. The benefits of a mesh that we needed, without its weight."
pubDate: "2026-07-12"
heroImage: "/blog/hero-sidecar.svg"
thumbnail: "/blog/thumb/sidecar.jpg"
---

This post describes how about a dozen Go microservices on Cloud Run authenticated calls to each other without a service mesh. I'll go through the pieces we used, why outbound calls went through a central hub, what a mesh would have added, and what we learned from running the setup.

We needed three things on this platform: services shouldn't accept traffic from just anyone, outbound calls should leave through one controlled path, and none of that logic should live in application code. A service mesh does all three, and it does a great deal more that we had no use for. We got the three from a sidecar proxy pattern and one plain routing layer.

## The pieces

The front door for service-to-service calls was an internal load balancer with path-based routing. There was one stable internal hostname, with `/orders/*` routed to the order service, `/payments/*` to the payment gateway, and so on. Cloud Armor sat in front of anything that faced outside.

Each Cloud Run service had a sidecar container that handled trust in both directions. On the way in, it authenticated the caller before the request reached the application container: it verified the identity token, checked that the caller was on this service's allowlist, and rejected everything else. On the way out, calls left through the sidecar toward a central internal API hub. The hub was the one place that knew how to reach every internal service, and the handful of external APIs we depended on.

All of it was in Terraform: the load balancer, the routes, the Cloud Armor policies and the service configs. If you can't diff a routing layer, you can't trust it.

The application containers spoke plain HTTP to `localhost`. A service's business code minted no tokens, verified no peers and retried nothing on auth failures. It made a request to its sidecar, and the platform did the rest.

## Why a hub and not direct calls

Letting every service call every other service directly is the default. It works until you need to answer "what calls what?" in the middle of an incident. Sending egress through a central hub gave us three things.

The hub's config was the inventory of dependencies: the service-dependency graph itself, reviewable in a pull request and searchable with grep at 2 a.m.

Cross-cutting policy had one home. Timeouts, retry budgets and outbound allowlists lived in the hub, where otherwise there would have been twelve `http.Client` configurations drifting apart.

External APIs were reached from there and nowhere else. Third-party endpoints, their credentials and their rate limits were the hub's concern, so a service asked for a capability and never for a URL.

The cost is that the hub is a single point of routing, scaled and replicated but still one thing conceptually, and it adds a hop of latency. For interactive traffic whose business logic took milliseconds, that hop didn't register. And for the failures that paged us, the hub was where the evidence was.

## What a mesh would have added

A mesh is worth its complexity when you need mTLS everywhere, traffic splitting or cross-cluster policy, or when you run hundreds of services owned by many teams. We had a dozen services, one team's worth of ownership, and a managed platform that already handled TLS termination and identity tokens. The sidecar pattern gave us the parts of a mesh we would have used (authenticated ingress, controlled egress, uniform policy) from primitives the platform already had.

The rule I took from it is to count the mesh features you'd turn on in the first six months. If the list is "auth between services, and knowing what talks to what", you can build that with sidecars and a load balancer you already understand, and you can debug it with `curl`.

## Running it

Put the allowlist check in the sidecar and keep it out of the app. Once authorization logic gets into application code it starts to differ from service to service, and you're back to auditing twelve implementations.

Path-based routing aged well. Adding a service meant a Terraform route and an allowlist entry, with no DNS work and no client redeployments.

Treat the sidecar as a deploy-time contract. Version it and roll it out the way you would a library upgrade: deliberately, one service at a time, with the old version still accepted during the transition.

Write down the trust model. Ours fit on half a page: external traffic terminates at the edge, internal callers are authenticated by identity token at ingress, and egress goes through the hub.

None of this is new. It's the idea of a mesh at a tenth of the scale, built from the three features we needed and from parts we could keep in our heads.
