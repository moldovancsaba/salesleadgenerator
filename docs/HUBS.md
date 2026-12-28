# Industry hubs

A hub joins clients of one industry so they work from one common resource for leads and contacts.
The first hub is **Sport**: home client `sport-listing`, members `seyu`, `racket-land` and `bozsik`.
Owner decisions, 2026-12-28: the member clients share data under a data-sharing agreement; `dvsc` is
not a member; a client never sees another member's stages, notes, messages or deals.

## What a hub shares

| Shared with every member | Private to each client |
|---|---|
| Do-not-contact entries: bounce, complaint, unsubscribe, WhatsApp STOP, manual (live, issue #408) | Stage, notes, messages, deal value, lead owner |
| Industry words (`sharedTerms`) free for every member's lead text (live, issue #408) | The client's own scores and outreach |
| One organisation id per organisation across members (issue #409) | Consent answers given to that client's forms |
| Organisation facts and people with their sources, confirmations (later issues) | |

## Settings, not code

Hubs are edited at `/admin/hubs` (super admin): home client, members, three switches per member
(sends leads, receives leads, shares people) and the shared industry words. Stored in the `hubs`
collection (`lib/hubs.ts`, `GET/PUT /api/admin/hubs`), with `updatedAt` and `updatedBy` on every save.
While the collection is empty the built-in Sport hub (`DEFAULT_HUBS`) is used; the first save
persists it. If the collection cannot be read, the built-in hubs are used so blocking still holds.

## Protections (owner-only rules)

- No personal data reaches a public site (racket.land or any other); only organisation facts cross.
- A do-not-contact entry of one member is honoured by every member at send time.
- Every person keeps the page it came from, so each client can give the GDPR Article 14 notice.
- Pipeline state is never shared.

## How the shared do-not-contact list works

Entries are still written per client (`suppressRecipient`). `isRecipientSuppressed` and
`isPhoneSuppressed` check the client's own entries first, then, in a second query, the entries of every
hub peer, including peer aliases such as `padel-africa` for `racket-land` (`hubPeerBrandValues`). A
match from a peer returns `sharedFrom: <peer brand value>`. A client outside every hub sees exactly the
behaviour it had before. Every send path already calls these two functions
(`lib/outreach-send.ts`, `app/api/admin/cadence-tick/route.ts`, `lib/whatsapp-automation.ts`).

## How shared industry words work

`getForbiddenTermsFor(brand)` (`app/lib/brand.ts`) still forbids every other client's `ownNameTerms`,
then removes the hub's `sharedTerms` when `brand` is in that hub. Brand names (`racket.land`,
`padel africa`, …) stay forbidden; generic words (`tennis`, `padel`, `squash`, …) are free for members.

## One organisation id per hub (issue #409)

`hub_organisations` holds one record per organisation per hub: `hubOrgId`, `hub`, `keys`, `names`,
`countries`, `members[{brand, leadId}]`, `possibleSame`. A lead carries its id as `hubOrgIds.<hub slug>`
(a client may be in several hubs). Keys, strongest first: `listing:<source>:<id>` from
`externalSource.listingId`; `domain:<host>` without `www.`; a shared host or a chain's branch page gives
`page:<host><path>` instead. A lead with no key gets its own record (`lead:<brand>:<id>`): a name alone
never matches. When keys point at two records, the lead joins the oldest and the others are listed in
`possibleSame` for review; nothing is merged. The hourly `hub-link-tick` (`:50`) links up to 300 unlinked
leads per hub client per run. Registration numbers will join the keys when leads carry them.

## Plan

The full plan (two-way Racket Land sync, hub up and down, access grants, upkeep, legal points and the
standards behind it) is tracked in issues #408 and #409 and the issues that follow them.

## Rollback

Revert the change. The `hubs` collection can be dropped; no suppression entry is changed by hubs, only
how entries are read.
