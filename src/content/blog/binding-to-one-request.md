---
title: "Binding an identity check to one request"
description: "A valid card and a valid signature prove the card is real. They don't prove the person agreed to this request. How a digest ties the card's signature to one specific check, what the client sends, what the provider verifies, and the limit you have to be honest about."
pubDate: "2026-11-29"
heroImage: "/blog/hero-binding.svg"
thumbnail: "/blog/thumb/binding.jpg"
heroImageAlt: "Diagram: the business client sends data, the REST edge hashes it into a digest that the platform stores, the mobile app hands the digest to the card, the card signs it, and the core sends certificate, signature and the stored digest to the provider, which checks both the card and the signature; the digest goes back to the client with the result."
---

This is the third post I've written about an identity-verification system I worked on. The [first one](/blog/grpc-one-core-two-contracts/) was about how the mobile app and the business clients talk to it. The [second](/blog/sealed-after-verification/) was about how it stores personal data in a form it can't read back. That second post had a section about something called the digest, and it wasn't clear there. It needed more explanation than that post had room for, so I took it out and gave it this one.

If you haven't read the other two, you don't need to. The whole system fits in three sentences. A business, say a bank, wants to confirm who a person is. The person holds their government ID card against their phone and types a PIN. The platform checks the card with an external provider and tells the bank what it found.

What I want to explain here is one small question inside that flow: when the card signs something during that tap, what is it signing? The answer is what makes the difference between "this is a real card" and "this person agreed to this exact thing". I'll go through it the way I'd explain it to a colleague, starting with the people involved, then signatures in general, and only then the engineering.

## Start with a paper signature

Think about signing a contract on paper. Your signature goes on the page itself, right under the text. Nobody has to ask which document you signed, because the ink is on it.

A digital signature doesn't work like that. It's a separate little blob of bytes that a card or a key produces. On its own it isn't attached to anything. So the first thing any digital signing system has to settle is: attached to what?

That question matters a lot to the two sides of an identity check.

For the person it's simple. They're opening a bank account or signing a rental contract on their phone, and at the point where they would have signed on paper, the app asks them to confirm with their ID card. They see which company is asking and why, they type the card's signing PIN, they hold the card to the phone, and they're done.

The bank needs more than "a real card was tapped", though. It needs to know that this person agreed to open this account, on these terms. A landlord or a lender needs the same thing about a contract. If the signature only proves that a valid card was present, then in principle a signature captured during one check could be shown again for a different one, and nothing in the signature itself would give that away.

## The fingerprint

The way digital signatures solve this is older than this system and not specific to it. The card signs a fingerprint of the document instead of the document itself.

You run the document through a hash function such as [SHA-256](https://csrc.nist.gov/pubs/fips/180-4/upd1/final), and what comes out is 32 bytes. Change one character in the document and you get a completely different 32 bytes, and finding a second document with the same fingerprint is practically impossible. That fingerprint is called a **digest**, and [signature schemes sign the digest](https://www.rfc-editor.org/rfc/rfc8017#section-8.2), not the document.

So now the signature is attached to something. Anyone who has the document can hash it again, and if the result matches the digest that was signed, and the card's certificate is valid, they know this card signed this document and the document hasn't changed since.

## What the business sends

When the bank creates a verification, it sends us the thing it wants signed, and it can do that in two ways. It can send the data itself, up to 4 MB, and our REST edge hashes it. Or it can hash the data on its own side and send us only the digest.

A digest can arrive in two shapes. One is the bare 32 bytes. The other is 51 bytes, which is the same 32 bytes with a fixed 19-byte prefix in front. That prefix is the DigestInfo encoding, which is how the [PKCS #1 v1.5 signature format](https://www.rfc-editor.org/rfc/rfc8017#section-9.2) labels a hash as SHA-256, and some signing libraries hand you the digest already wrapped that way. So the edge accepts both. It checks the prefix byte by byte, removes it, and after that everything deals with the plain 32 bytes.

Whichever way it came in, we store the digest with the request, and that stored copy is the one the check uses later.

## From the phone to the card

When the app opens the request, it receives the digest along with the company name and the reason that it shows on screen. After the person types the PIN and taps, the app passes the digest and the PIN to the card, and the card signs the digest. The signing key is inside the card's chip and can't be copied out of it, so the only things that come back are the card's certificate and the signature.

## What the provider checks

Now the core asks the provider to verify, and it sends three things: the certificate, the signature and the digest.

The digest it sends is the one it saved when the bank created the request. The app doesn't send one back; its request has fields for the certificate and the signature and nothing else. So the app can only bring a signature, and that signature has to fit a digest we already hold.

That's why replaying an old signature gets you nowhere. It was made over a different digest, the provider checks it against this one, and it fails. The provider answers two questions in one call: is this card valid, and did it sign this request's digest?

## What we never see

There's a side effect of this that ties straight back to the sealing post. If the bank sends only the digest, the contract itself never reaches us. We can't store it or leak it, because we never had it. All we hold is 32 bytes, and you can't turn those back into a document. The most you can do with a digest is check a document you already have against it. It's the same idea as sealing, applied one step earlier: the platform handles what it needs for the check and nothing more.

When the check is done, the digest goes back to the bank together with the result. The bank hashes its own copy of the data, compares, and knows exactly what this person signed.

## What people use it for

Since the business decides what gets signed, the same mechanism ends up doing a few different jobs. It can be a contract or an application form, where the card signs one exact version, or the text of some terms, so there's a record of exactly which wording the signature covers. And if the business only wants to know "is this person who they say they are, right now", it can send fresh random bytes, which makes the signature useless for anything else.

## Where it stops

This has a limit. The person is signing 32 bytes they can't read. They have no way to look at a hash and know what it stands for. What they go on is what the app shows them: this company, this reason. The digest guarantees that the signature belongs to one request. Whether the person understood the request depends on what the screens showed them.

## Keep your own copy of what was signed

If you're building a check on top of a signature, be clear about what the signature covers, and keep your own copy of that. The one bringing you the signature shouldn't also be the one telling you what was signed.

And where you can, work with the fingerprint and let the document stay with its owner. You lose nothing in the strength of the check, and you have one less sensitive thing sitting in your system.
