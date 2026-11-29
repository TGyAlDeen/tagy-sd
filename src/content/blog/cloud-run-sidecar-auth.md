---
title: "Service-to-service auth without a service mesh"
description: "A sidecar proxy pattern on Cloud Run: ingress authentication, egress through a central internal API hub, and an internal load balancer doing the routing. The benefits of a mesh that we needed, without its weight."
searchDescription: "How a dozen Go services on Cloud Run authenticate calls to each other without a service mesh, using a sidecar proxy and an internal load balancer."
pubDate: "2026-07-12"
heroImage: "/blog/hero-sidecar.svg"
thumbnail: "/blog/thumb/sidecar.jpg"
tags: [gcp, security, architecture]
---

We had a dozen Go microservices on Cloud Run, all calling each other, and we had to authenticate those calls without a service mesh.

We needed three things from this platform: services shouldn't accept traffic from just anyone, outbound calls should leave through one controlled path, and none of that logic should live in application code. A service mesh gives you all three, and a great deal more that we had no use for. We got the three we actually needed from a sidecar proxy pattern and one plain routing layer, and here's how the pieces fit.

## The pieces

The front door for every service-to-service call was an internal load balancer doing path-based routing: one stable internal hostname, with `/orders/*` routed to the order service, `/payments/*` to the payment gateway, and so on. Cloud Armor sat in front of anything that faced outside.

Each Cloud Run service carried a sidecar container that handled trust in both directions. On the way in, it authenticated the caller before the request ever reached the application container: it verified the identity token, checked that the caller was on this service's allowlist, and rejected everything else. On the way out, calls left through the sidecar toward a central internal API hub, the one place that knew how to reach every internal service, and the handful of external APIs we depended on.

All of it lived in Terraform: the load balancer, the routes, the Cloud Armor policies, the service configs. If you can't diff a routing layer, you can't trust it.

So the application containers themselves just spoke plain HTTP to `localhost`. A service's business code minted no tokens, verified no peers, and retried nothing on auth failures. It made a request to its sidecar, and the platform did the rest.

## Why a hub, and not direct calls?

Letting every service call every other service directly is the default, and it works right up until you need to answer "what calls what?" in the middle of an incident. Sending egress through a central hub gave us three things instead.

The hub's config became the inventory of dependencies: the service-dependency graph itself, reviewable in a pull request and searchable with grep at 2 a.m.

Cross-cutting policy got one home. Timeouts, retry budgets and outbound allowlists lived in the hub, where otherwise there would have been twelve `http.Client` configurations drifting apart.

And external APIs were reached from there and nowhere else. Third-party endpoints, their credentials and their rate limits were the hub's concern, so a service asked for a capability and never for a URL.

The cost is that the hub is a single point of routing. Scaled and replicated, but still one thing conceptually, and it adds a hop of latency. For interactive traffic whose business logic took milliseconds, that hop never registered. And for the failures that paged us, the hub was exactly where the evidence was.

## What would a mesh have added?

A mesh earns its complexity when you need mTLS everywhere, traffic splitting or cross-cluster policy, or when you're running hundreds of services owned by many teams. We had a dozen services, one team's worth of ownership, and a managed platform that already handled TLS termination and identity tokens. The sidecar pattern gave us the parts of a mesh we'd actually have used, authenticated ingress, controlled egress, uniform policy, built from primitives the platform already had.

The rule I took from it: count the mesh features you'd actually turn on in the first six months. If the list comes down to "auth between services, and knowing what talks to what," you can build that with sidecars and a load balancer you already understand, and you can debug it with `curl`.

## Running it

Put the allowlist check in the sidecar and keep it out of the app. Once authorization logic gets into application code it starts to differ from service to service, and you're back to auditing twelve implementations.

Path-based routing aged well. Adding a service meant a Terraform route and an allowlist entry, nothing more: no DNS work, no client redeployments.

Treat the sidecar as a deploy-time contract. Version it and roll it out the way you would a library upgrade: deliberately, one service at a time, with the old version still accepted during the transition.

And write down the trust model. Ours fit on half a page: external traffic terminates at the edge, internal callers are authenticated by identity token at ingress, and egress goes through the hub.

None of this is new. It's the idea of a mesh at a tenth of the scale, built from the three features we needed and from parts we could keep in our heads.
