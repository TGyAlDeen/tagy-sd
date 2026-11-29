---
title: "When a goroutine is the wrong tool"
description: "A production postmortem on Go context cancellation: a fire-and-forget cache write inherited the request's context and died with it. The diagnosis, the reverted first fix, and the boring final one."
searchDescription: "A cache write started in a goroutine kept getting cancelled, because it used the request's context, which ends when the handler returns. Here is the fix."
pubDate: "2026-07-19"
heroImage: "/blog/hero-context.svg"
thumbnail: "/blog/thumb/context.jpg"
tags: [go, concurrency]
---

A cache that never seemed to warm up. That was the entire symptom.

The bug lived in a gateway service that fronted an outbound API with a caching layer, Go on Cloud Run, part of a larger microservices platform. The read path fetched a list from the upstream API and then saved it to the cache. Someone had an idea that sounded reasonable: the caller shouldn't have to wait on the cache write, so start it in a goroutine and return straight away.

## The symptom

What we saw was intermittent and low-grade. Cache hit rates sat far lower than the traffic pattern justified, and entries that should have been written just weren't there on the next request. The logs showed context-cancellation errors, timestamped after their requests had already completed successfully. Callers never saw a single failure. Every response was correct. The system just kept doing extra, wasted upstream work.

## The mechanism

Here's the bug, reduced to its essence:

```go
func (o *Operation) GetListWithCache(ctx context.Context, key string) (*List, error) {
    list, err := o.upstream.GetList(ctx, key)
    if err != nil {
        return nil, err
    }
    go func() {
        // BUG: ctx belongs to the request and dies when the handler returns
        _ = o.cache.Set(ctx, key, list)
    }()
    return list, nil // handler returns → ctx cancelled → the write above is racing a deadline it usually loses
}
```

Here's what's actually happening. In Go's HTTP stack, the request context gets cancelled the moment the handler returns. The goroutine had inherited that context. So right when the response went out, which was the whole reason for not waiting in the first place, the cache write got cancelled out from under it. Whether the write survived came down to a race between a network round trip and the function's return statement, and the return statement usually won.

Notice why the code was hard to suspect: it looks disciplined about context. It passes `ctx` along the same way all the surrounding code does. The convention that's right on the request path, propagate the caller's context, is exactly wrong for work meant to detach from the request.

## Two wrong ways to detach

This bug has a twin, and here's the annoying part: fixing one tends to create the other.

Inherit the request context, like ours did, and the detached work dies with the request.

Swap in `context.Background()` instead, and now the work outlives the request. Nothing bounds it, nothing owns it, and it carries on performing side effects for callers that have long since timed out, retried, or given up.

Same underlying problem either way: nobody can say what owns the work, or when it ends.

## The fix, after a false start

The first fix we tried kept the asynchronous design. It wrapped the cache write in a managed async-handler group, still started from the request path. We reverted it almost immediately. It was the same kind of bug, just with more machinery wrapped around it.

The commit log for the final fix says it plainly: the context gets cancelled once the API call finishes, and a goroutine isn't suitable for a case like this. So the goroutine went:

```go
func (o *Operation) GetListWithCache(ctx context.Context, key string) (*List, error) {
    list, err := o.upstream.GetList(ctx, key)
    if err != nil {
        return nil, err
    }
    _ = o.cache.Set(ctx, key, list) // synchronous; a cache-write's worth of latency
    return list, nil
}
```

Look at what the goroutine had actually "saved": the latency of one cache write. That's milliseconds, on an endpoint that had just paid for a full upstream round trip. The asynchronous version saved almost nothing, and it cost us the whole cache.

## The review rules

We turned this postmortem into lines on the review checklist.

1. A goroutine needs a stated owner and a stated end. If you can't say what stops it and who waits for it, it's a leak.
2. Detaching work from a request is a decision about context, and it should be made explicitly. Inherit `ctx` and the work dies with the request. Use `context.Background()` and it outlives its owner. If neither is right, the work doesn't belong in a goroutine. It belongs on the request path, or in a real queue with its own lifecycle and timeout.
3. Concurrency has to earn its place. Ask in review what the concurrency actually buys. Here, it bought milliseconds, and the sequential version was correct by construction.
4. Test cancellation, not just results. A test that completes a request and then asserts the side effect happened, or one that cancels mid-call and asserts it didn't, would have caught this. Tests that only check return values never will.

This wasn't a subtle race deep inside clever machinery. It was ordinary code, made concurrent without a reason, holding a context that nobody had thought about. The context package already encodes the discipline here. The mistake was opting out of it casually.
