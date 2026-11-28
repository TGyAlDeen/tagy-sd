---
title: "Binding an identity check to one request"
description: "A valid card and a valid signature prove the card is real. They don't prove the person agreed to this request. How a digest ties the card's signature to one specific check, what the client sends, what the provider verifies, and the limit you have to be honest about."
pubDate: "2026-11-29"
heroImage: "/blog/hero-binding.svg"
heroImageAlt: "Diagram: the business client sends data, the REST edge hashes it into a digest that the platform stores, the mobile app hands the digest to the card, the card signs it, and the core sends certificate, signature and the stored digest to the provider, which checks both the card and the signature; the digest goes back to the client with the result."
---

Here's a question that sounds pedantic until you think about it for a minute. Someone taps a valid government ID card, the card produces a valid signature, and the provider confirms the card is real. What exactly has been proven?

That the card is real, and that whoever held it knew the PIN. It hasn't yet proven that this person agreed to *this* request. A signature by itself is just bytes. If it isn't tied to something specific, nothing stops a signature made for one check from being presented again for another.

In [the sealing post](/blog/sealed-after-verification/) I walked through how the identity-verification system I worked on keeps personal data unreadable once it's verified. I skipped one input there, because it deserves its own space: the digest. It's the piece that binds the card's signature to one specific request. A **digest** is a fixed-size fingerprint of some data; here, a 32-byte SHA-256 hash.

## What it looks like from each side

Before any of the engineering, picture it from the two people involved.

Start with the person. Say they're opening a bank account, or signing a rental contract, on their phone. At the point where they'd normally sign on paper or upload a photo of their ID, the app asks them to confirm with their ID card instead. They see which company is asking and why, they enter their card's signing PIN, and they hold the card to the phone. From their side that's the whole thing: one screen, one PIN, one tap.

Now the business. A bank opening an account needs to know two things. First, that this is a real person holding a real ID. Second, that this person agreed to open this account, on these terms, today. A lender or a landlord needs the same two things for a contract. The first is identity. The second is consent to something specific, and consent to something specific is what a signature is for.

## Signing a document means signing its hash

A signature is what connects the two sides. When a document is signed digitally, the card doesn't sign the whole document. [Digital signature schemes](https://www.rfc-editor.org/rfc/rfc8017#section-8.2) sign a hash of it instead. The document goes through a hash function such as SHA-256, which turns it into a short, fixed-size fingerprint, and the card signs that fingerprint.

That's enough, because finding a different document with the same fingerprint is practically impossible. If even one character of the contract changes, its fingerprint no longer matches the signed one. So whoever has the document and the signature can hash the document again, check the signature against the card's certificate, once that certificate is confirmed to be valid, and know two things: this card signed it, and the document hasn't changed since.

In this system the provider runs that check, and the business gets the answer back together with the fingerprint, so it can match the result against its own copy of the document.

## What the client sends

When a business creates a verification, it sends us the data it wants the person to sign. It has two ways to do that.

It can send the raw bytes, up to 4 MB, and the REST edge hashes them with [SHA-256](https://csrc.nist.gov/pubs/fips/180-4/upd1/final). Or it can hash the data itself and send only the digest.

If it sends a digest, the edge accepts two shapes of it. One is the plain 32-byte SHA-256 hash. The other is 51 bytes: a fixed 19-byte prefix followed by the same 32-byte hash. That prefix is the DigestInfo encoding that [PKCS #1 v1.5 signatures](https://www.rfc-editor.org/rfc/rfc8017#section-9.2) wrap around a hash to name the algorithm, so a client whose signing library already produces it can send it as is. The edge checks that the prefix is exactly the SHA-256 one, strips it, and from there on everything works with the 32-byte digest.

Either way, the platform stores the digest alongside the request, and that's the version it trusts from then on.

## How it reaches the card

When the mobile app loads the request, the digest comes with it, along with the company and reason the app shows the person. Once the person enters their PIN and taps the card, the app hands the digest and the PIN to the card, and the card signs the digest. The signing key lives on the card's chip and never leaves it, so what comes back is the card's certificate and a signature over that one digest.

## What the provider checks

Now the core has three things to send to the provider: the certificate, the signature, and the digest.

The detail I like most is where that digest comes from. The core uses the digest it stored with the request when the business created it, not one the app sends back. The app can only deliver a signature, and that signature has to match the digest the platform already holds.

So the provider checks two things in one call. The card is valid, and this card signed this request's digest. A signature made for some other request was made over some other digest, so it fails.

## Why a hash and not the document

This is where it connects back to the sealing post.

If the business sends only the digest, its document never reaches us. A contract, a consent form, a set of terms: the platform never sees any of it. All we hold is 32 bytes that identify it. A hash doesn't contain the document; the most anyone can do with it is check a document they already have against it.

It's the same idea as sealing, applied one step earlier. The platform handles what it needs in order to do the check, and nothing more.

## Closing the loop

When the check finishes, the digest goes back to the business along with the result. That gives the business a way to tie the answer to its own records: it hashes the data it asked to have signed, compares that with the digest it got back, and knows exactly which data this person signed.

## Where this is useful

Because the business chooses what gets signed, the same mechanism covers a few different needs:

- **Signing a document.** The business hashes a contract or an application form, and the person's card signs that exact version.
- **Recording consent.** The signed data can be the text of the terms, so the record shows exactly which wording the signature covers.
- **A one-off check.** If all the business wants is proof of identity right now, it can send fresh random bytes, and the signature then can't be useful for any other request.

## The part to be honest about

There's one limit, and I'd rather name it than hide it. The person is signing a hash. You can't read 32 bytes of SHA-256 and know what they mean.

So the person is trusting that the app shows them the right request before they enter their PIN: the right company, the right reason. The digest makes the signature cryptographically bound to one request. Whether the person understood that request is a question for the app's screens, not for the cryptography.

## What I'd take with me

When you build a check on top of a signature, decide what the signature is over, and store that yourself. Don't let the party carrying the signature also tell you what it signed.

And if you can, work with the hash and leave the document with whoever owns it. The check gets just as strong, and you have less to protect.
