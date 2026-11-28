---
title: "Passing data through a system that can't read it back"
description: "Some services only need to read personal data once, on its way from one party to another. Why it pays to make the service unable to read it afterwards, where that pattern fits, and how one identity-verification system does it with sealed boxes."
pubDate: "2026-11-28"
heroImage: "/blog/hero-sealed.svg"
heroImageAlt: "Diagram: the business client sends its public key, the mobile app sends card data, the core checks it with the provider, seals each personal field to the client's key and stores only ciphertext; the client opens the result with its private key."
---

Let me start with a situation, because the design makes a lot more sense once you've pictured it.

Imagine you run a service that sits between two other parties. A bank wants to know that a new customer is who they say they are. The customer has an ID card. Your service is the one in the middle: it checks the card and tells the bank the answer. So for a few seconds, your servers are holding a stranger's name, their date of birth and their home address.

Now jump forward six months. Maybe a backup of your database ends up somewhere it shouldn't. Maybe an engineer with console access gets curious one afternoon. Maybe a letter arrives asking you to hand over everything you hold on one particular person. Three very different situations, and in every one of them the outcome was decided long before, by one design question: can your system still read what passed through it?

The best answer I know is no. The system reads the data once, does its job, and then locks the result with a key that belongs to somebody else. So the leaked backup is ciphertext. The curious engineer sees ciphertext. And the honest reply to the letter is "we can't help you, we can't read it."

I call this "sealed after verification", and it's the idea this whole post is about.

## Where this fits

Nothing about this is special to identity checks. It fits anywhere a service handles data on its way from one party to another and has no reason to keep reading it afterwards. A few examples:

- **An identity check.** The platform verifies a document and passes the result to the business that asked.
- **A form hosted for someone else.** One company collects bank or onboarding details on behalf of another, and never needs to look at them again.
- **A referral or booking platform.** It carries test results from a lab to a clinic.
- **A relay between two companies.** A webhook forwarder or a queue moves a payload that only the receiver cares about.

It doesn't fit everywhere, though. If the service in the middle needs the data later, to search it, to answer support questions about it, or to process it a second time, this pattern will fight you.

## The system I'm describing

The system I worked on is the first case on that list. In [the gRPC post](/blog/grpc-one-core-two-contracts/) I mentioned that its core "owns the state, the cryptography and the call to the external provider", and then I kept going as if "the cryptography" didn't need explaining. So this is me explaining it.

Quick reminder of how it works. A business asks for a one-time identity check, a person taps their government ID card on their phone, and the platform verifies the card with an external provider. I've changed the names in the code snippets, but the shapes are real.

The platform runs more than one kind of check, and I'm going to stay with one of them here: the check built on the card's signing certificate. For that check the short version is simple. Every personal detail it reads from the card, the name, the birth date, the gender and the address, it stores sealed, and it has no way to decrypt any of them.

Not every document gets that treatment, and I don't want to pretend otherwise. Checks built on other documents, a driving licence for example, or a passport, don't all work this way, and in some of those flows the data can pass through the system in plain text. They deserve their own look, so for now I'm keeping to the case where the sealing holds all the way through. Nothing about those documents stops them from working the same way, though. The client sends a public key, the core seals each field once the provider says yes, and the rest of this post applies to them too.

## First, somebody has to read it

Start with the part that's easy to skip over: you can't verify a document you can't read.

The mobile app reads the card and sends us two things from its chip: the card's signing certificate and a signature made with the card, protected in transit by TLS. That certificate is signed, not encrypted, and the person's name, date of birth, gender and address are fields inside it. So to do its job the core decodes the certificate and reads those fields, while it checks the card with the provider. The external provider sees the card data too, since checking it is its job.

That's exactly why I don't call this end-to-end encryption, even though it would sound nicer. End-to-end means only the two ends can ever read the content. Here, there's a party in the middle that reads it once, on purpose, because reading it is the whole service.

Once the check is done, the platform only needs two things: to remember whether it succeeded, and to pass the result to the business that asked. It doesn't need the name anymore. So it gives up the ability to read it.

## The key arrives with the request

Here's how that works. Before anything starts, the business client creates an [X25519](https://www.rfc-editor.org/rfc/rfc7748) key pair. It keeps the private half to itself, and it sends us the public half in the same call that creates the verification.

That public key is 32 bytes, base64-encoded, and the REST edge rejects anything that doesn't decode to exactly 32. The core stores it right next to the request. So the key is already in place before the person even taps their card, and the result is sealed the moment it exists. The record never holds a readable copy of those fields, not even for a second.

The platform, on the other hand, has no key pair of its own for this data. There's no private key on our side at all, so there's nothing for us to rotate, nothing for us to leak, and nothing for anyone to ask us for.

## What the card signs

There's one more input I skipped, and it's the one that ties the whole check to a single request: the digest.

When the business creates a verification, it also sends us the data it wants the person to sign. It can send the raw bytes, up to 4 MB, and the REST edge hashes them with SHA-256. Or it can hash the data itself and send only the 32-byte digest. Either way, what the platform keeps is the digest.

The mobile app picks up that digest when it loads the request, and hands it to the card together with the person's signing PIN. The card signs it, and the signing key stays on the card's chip the whole time. So what comes back to us is the card's certificate and a signature over that one digest. When the core asks the provider to check the card, it sends the certificate, the signature and the digest together. So the provider checks two things: that the card is valid, and that this card signed this request's data.

That fits the rest of the design. If the client sends only the digest, its document never reaches us at all; all we ever hold is a hash of it. And the digest goes back to the client with the result, so it can match the answer to the data it asked to have signed.

## Sealing it, one field at a time

Once the provider confirms the document, the core takes each personal field, encrypts it to the client's public key, and stores only the encrypted result. In Go it's one call per field:

```go
sealed, err := box.SealAnonymous(nil, []byte(value), &clientKey, rand.Reader)
```

What that call produces is called a [sealed box](https://doc.libsodium.org/public-key_cryptography/sealed_boxes). We use it through [Go's `nacl/box` package](https://pkg.go.dev/golang.org/x/crypto/nacl/box), which is interoperable with libsodium.

The trick is in how it's built. For every message, the library creates a throwaway key pair, uses it together with the recipient's public key to encrypt, and then erases the throwaway secret. So the moment the call returns, even the sender can't open what it just wrote, and only whoever holds the recipient's private key can.

The core does this for thirteen fields: the parts of the name, the gender, the three parts of the date of birth, and the parts of the address. Things like the status of the check and the time it finished stay readable, and they have to, because the platform still needs to be able to tell you whether a check went through.

## Getting the result back out

On the other side, the client polls for the result using its own OAuth credentials. While the check is still pending, the only thing it gets back is a status. Once that status turns to `verified`, the sealed fields come back along with it, and the client opens each one with its private key.

There's one subtle point here that took me a while to get comfortable with. A sealed box lets the recipient check that the content wasn't tampered with, but it tells them nothing about who sealed it. So how does the client know these fields came from us? The answer is the channel: they arrived over TLS, as the response to a call the client made with its own token.

## An id that only works for one client

There's a second, smaller piece of the same thinking, and it's about the request id.

The id a client holds for a verification is our internal id, encrypted. The core uses [XChaCha20-Poly1305](https://pkg.go.dev/golang.org/x/crypto/chacha20poly1305) with a random 24-byte nonce, and it passes the service name and the client's own id in as additional data:

```go
ciphertext := aead.Seal(nonce, nonce, []byte(id), []byte(service+"\x00"+clientID))
```

[Additional data is authenticated but not encrypted](https://www.rfc-editor.org/rfc/rfc5116). In practice, if one client copies an id and another client tries to use it, the additional data won't match, the authentication check fails, and the request is rejected before the core even looks anything up, so an id is only good for the client it was issued to.

## What we get for it

Go back to the three situations from the start. Someone copies the table: they get ciphertext for those thirteen fields. An operator opens the console: same thing. Someone asks the platform to hand over stored names: there's nothing readable to hand over.

On top of that, the record itself doesn't stick around. Each one has a time-to-live, and DynamoDB deletes expired items [within a few days of their expiry](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/TTL.html), not the moment they expire, so the core checks the expiry time itself on every read and refuses any record that's past it. Copies are a different matter. The table streams every change to an export, and it keeps point-in-time backups, so copies of a record can outlive the row. For this check that's fine, because every copy holds the same ciphertext.

## What it costs

Quite a lot. Support can't look anyone up by name. If a result expires before the client fetches it, it's gone, and we can't send it again. If a client loses its private key, the data is lost with it. And nothing on the server can search, count or report on the sealed fields.

It also turns logging into part of the design. All it takes is one debug line that prints a field before it's sealed, and now the plain value is sitting in a log that will outlive the record.

And that leads to a question you hit the first time something breaks: how do you debug a system that can't read its own data, and isn't allowed to log it? You need some other way to follow a request from one end to the other. In this system every call carries a trace context. The mobile app sends it in the gRPC metadata, the edge and the core pass it along, and the call to the provider shows up as a span in the same trace. So when a check fails, one trace id ties the whole path together, from the tap on the phone to the provider's answer, and nobody has to look at a name to find out where it went wrong. How that tracing works end to end is a post of its own, and I'll probably write it next.

## What I'd take with me

If you remember two rules from this, make it these. The server encrypts to a key it was handed, never to one it owns. And an id should only work for the client that created it.

And one more thing, about words. I call this design "sealed after verification", and that's how I'd describe it in every document. Call it "end-to-end" and you're promising something it doesn't deliver, and the people reading your design docs will notice.
