---
title: "The lock contention that wasn't in the query plan"
description: "Up to a thousand concurrent Go workers, each upserting its own user's rows in MySQL, and InnoDB kept detecting deadlocks between them. The gap-lock mechanics, the fix menu ranked, and the deliberately boring choice."
searchDescription: "Each Go worker only wrote its own user's rows in MySQL, and InnoDB still found deadlocks between them. Here is why gap locks cause that and what we chose."
pubDate: "2026-08-30"
heroImage: "/blog/hero-locks.svg"
thumbnail: "/blog/thumb/locks.jpg"
tags: [database, concurrency, go]
---

Every worker touched only its own user's rows, and InnoDB kept detecting deadlocks between them anyway. That's the problem this post is about, and it comes from a nightly Go batch job that writes to MySQL.

The job sent recommendation notifications. It fanned out across as many as a thousand concurrent goroutines, and each one wrote its own user's rows to an InnoDB table in a short transaction: an upsert of that user's schedule row, plus a few log inserts. Different workers, different users, different rows, with no overlap by construction. Under load the job still kept colliding with itself. InnoDB detected deadlocks, picked transactions as victims and rolled them back, and workers waited on locks for rows no other worker was touching.

That looks impossible if you think InnoDB locks rows. It doesn't quite, and that gap is what this post works through.

## The symptom

Each worker ran a modest transaction: an `INSERT ... ON DUPLICATE KEY UPDATE` on the schedule table, keyed by its own user ID, followed by log inserts.

At low concurrency none of this showed up. As the fan-out grew, deadlock errors started appearing, InnoDB detecting a cycle and rolling one transaction back, mixed in with plain lock waits.

Retrying the victims looked like it worked, and that was the trap. Each retry walks straight back into the same contention, so the job limped through anyway, spending its concurrency on doing the work, getting rolled back, and doing it again.

The usual suspects all checked out clean: long transactions, missing commits, application-level locks. The collisions were real, and they were happening inside InnoDB itself.

## So what was actually locking?

The diagnosis starts with reading the engine's own account of what happened. `SHOW ENGINE INNODB STATUS` prints the full story of the latest detected deadlock: which lock each transaction held, and which one it was waiting for.

Here's the part that matters. InnoDB doesn't lock rows. It locks index entries and the gaps between them. Picture the unique index on `user_id` as a number line, with the existing entries sitting on it:

```
... [517] ---gap--- [519] ---gap--- [524] ---gap--- [530] ...
```

Three kinds of lock live on that line.

A record lock covers one index entry. This is what people mean when they say "row lock".

A gap lock covers the empty space between entries. Its job is to stop phantoms: at the default `REPEATABLE READ` isolation, once a transaction has examined a range, nobody else can insert into that range until the transaction ends. A next-key lock is a record lock plus the gap before it, and that's what a statement actually takes at this isolation level.

Then there's an insert-intention lock: a transaction's signal that it's about to insert into a gap. Insert intentions are compatible with each other, but they wait behind any gap lock covering the same spot.

Now look at what the upsert is doing. `INSERT ... ON DUPLICATE KEY UPDATE` is not a point write. It has to check whether the unique key exists, insert or update, and then defend that answer for the rest of the transaction. It defends it with next-key and gap locks around the key's position. Run hundreds of those at once against neighboring keys and you get this cycle:

```
worker A (user 519):  holds a gap lock covering (517, 524)
worker B (user 524):  holds a gap lock covering (519, 530)

A: wants insert-intention inside B's range  → waits on B
B: wants insert-intention inside A's range  → waits on A   → cycle
```

Each worker is holding exactly what the other one needs. InnoDB's deadlock detector finds the cycle within milliseconds, picks a victim, and rolls it back with error 1213. "Different rows" was true at the logical level. It didn't matter at the index level. The workers were never competing for rows. They were competing for overlapping ranges of the same compact unique index, and a thousand workers landing on a compact range of `user_id` values are certain to overlap.

## Five fixes, ranked

A deadlock needs two transactions holding conflicting locks at the same time, and every real fix removes one of those ingredients. Here's the order I'd reach for them in today.

1. Serialize the conflicting writes in-process. One writer at a time goes through the critical section, behind a `sync.Mutex`. It's three lines, and a deadlock within the process becomes impossible.
2. Use a producer/consumer split with N workers and one DB writer. Keep the parallel fan-out for the expensive work, but send the results down a channel to a single writer goroutine that flushes in batches ("every 500 rows or 2 seconds"). It has the same single-writer property as the mutex, expressed in the architecture where you can see it, and the batching makes it faster as well as safer.
3. Split the job into phases with bulk writes. Do all the parallel work first. Then one multi-row `INSERT ... ON DUPLICATE KEY UPDATE` writes everything, chunked and sorted by key, because two bulk upserts that hit rows in different orders are a classic deadlock themselves. One statement per chunk means fewer round trips and no conflict between workers at all, and it stays correct even if the job later runs as several containers.
4. Split the insert from the update. The gap locks pile up because the upsert doesn't know whether the key exists. If the rows are created once, in a single bulk insert when the job starts, every worker's write becomes a plain `UPDATE ... WHERE user_id = ?`. That takes a record lock on one entry and no gap lock, and keeps full parallelism. It's subtle, though. It is only safe because of the pre-create, and the next refactor that "simplifies" it back to an upsert brings the bug back without any warning.
5. Drop to `READ COMMITTED` for the job's transactions, which disables most gap locking. It's one line. It's also a change in semantics, since phantom protection is gone inside the transaction, and it's easy to misapply per connection.

| Option | Deadlock-proof | Throughput | Complexity | Survives multiple instances |
|---|---|---|---|---|
| 1 · mutex | in-process only | fine | ~3 lines | no |
| 2 · single-writer channel | in-process only | better (batching) | small | no |
| 3 · phase-split bulk | structurally | best | moderate rework | yes |
| 4 · pre-create + UPDATE | yes, subtly | best parallel | small but fragile | yes |
| 5 · isolation drop | mostly | fine | 1 line, hidden cost | partly |

## The choice we made

We chose option 1. We capped the fan-out and serialized the DB writes behind a process-wide mutex. We also moved the push-message send outside the critical section, so the lock guarded milliseconds of SQL and no network call to the messaging platform. The expensive part of each iteration, composing and sending messages, stayed fully parallel. The cheap part, two SQL statements, went through one at a time.

Why that one, and not one of the fancier ones? The reasons were practical. This was a nightly batch whose deadline was "before morning", and it wasn't a latency-critical path. The parallelism we would have been protecting was already costing more than it gave: the workers spent their concurrency waiting on each other's gap locks and re-running rolled-back transactions, so single-file SQL was faster in practice. And options 3 to 5 each meant a riskier change to a working job, for performance nobody needed.

The mutex has a known ceiling, and it's written into the design. It only serializes within one process, so it stops working on the day the job runs as several parallel containers. For a single scheduled task that was acceptable. The phase-split bulk write, option 3, is on record as the planned successor, with option 2 as the lighter middle step if the batch only grows within one process.

## Row locks are index locks

"Row-level locking" is index-level locking. The useful question about a statement is which index it walks and what ranges that walk locks, more than which rows it changes. Upserts and inserts are range operations.

The engine will tell you what it locked. `SHOW ENGINE INNODB STATUS` names the indexes, the lock modes and the exact waits in a detected deadlock, and `performance_schema.data_locks` shows the live picture. Twenty minutes there saves a day of theorizing.

Gap locks are a feature working as designed. `REPEATABLE READ` is protecting consistency you may not know you rely on, so turning it off is a real decision.

Match the fix to what the job needs. A mutex and a concurrency cap met the batch's deadline with a handful of lines that are easy to review, and the ranked list above stayed in the design notes for the day the requirements change.
