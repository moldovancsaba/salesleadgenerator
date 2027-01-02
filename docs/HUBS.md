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
| People of the same organisation, their confirmation dates and public sources, from clients that give people to clients that get people (live, issue #413, #416) | Who confirmed a value; buying role, CRM status, contact owner, custom fields |
| Organisation facts: a member's organisation becomes a lead of the home client, and of members that chose its sport (issue #428) | The client's sales text, tags and scores |

## Settings, not code

Hubs are edited at `/admin/hubs` (super admin). Each hub has one **sharing table** (issue #416): the clients
down the side, the home client first, and what they share across the top.

| Column | Member row | Home client row | Stored as |
|---|---|---|---|
| Gives leads | switch: its organisations become leads of the home client | Always | `giveLeads` (absent = on) |
| Gets leads for | list of sports: the hub's organisations of these sports become its leads; empty = none | All sports, from every client | `getLeadSports` (absent = racket sports for Racket Land, none for others) |
| Gives people | switch: its contacts go to the hub | Always | `sharePeople` |
| Gets people | switch: it receives the hub's contacts for the same clubs | Always | `getPeople` (older saved hubs have none and follow `sharePeople`) |
| New venues for racket.land (shown when Racket Land is in the hub) | switch: offers its clubs; on Racket Land's row: takes them | Always offers its clubs | `sendLeads`; `receiveLeads` on Racket Land's row only |
| Do-not-contact list | Always shared | Always shared | not switchable: a person who said stop to one client stays stopped across the hub |

The hub's industry words sit below the table. A feature paused in code (`HUB_PAUSES` in `lib/hubs.ts`, read by
the hourly jobs and by the page) shows "(paused)" in its column heading and the reason above the table, so a
switch never suggests something that does not run; the switches are still saved. Stored in the `hubs`
collection (`lib/hubs.ts`, `GET/PUT /api/admin/hubs`), with `updatedAt` and `updatedBy` on every save.
While the collection is empty the built-in Sport hub (`DEFAULT_HUBS`) is used; the first save
persists it. If the collection cannot be read, the built-in hubs are used so blocking still holds.

## Protections (owner-only rules)

- A client whose own setting excludes it from hubs (`hubExcluded` in its client configuration, issue #432) can
  never be a hub's home or member: the admin API rejects it, the admin page does not offer it, and the hub copy
  ticks (leads, people, organisation linking, venue offers) skip it in both directions — even if a saved hub
  document predates the exclusion. The flag is set on the `zmb` client; its leads and people never mix with
  another client's through a hub. Two edges are covered as well: if the exclusion settings cannot be read,
  every copy path stops for that run instead of sharing on a guess; and people collected into a hub list
  before the exclusion was set carry their source client (`collectedFrom` on the stored person), so a person
  whose every source is excluded is quarantined at distribution time and is not delivered either.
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
`page:<host><path>` instead. A host on which one client has two or more leads names many organisations (an
EU programme page, a register, a map), so it is treated like a shared host (`sharedHostsOfHub`, read at the start
of each run; issue #414). A page on which one client has two or more leads is no key at all. Search engines,
search tools and placeholder hosts (Google, Bing, DuckDuckGo, Exa, example.com) are never keys. Page keys keep
the query without tracking parameters. A lead with no key gets its own record (`lead:<brand>:<id>`): a name alone never
matches. One client has at most one lead per organisation: a record that already holds another lead of the same
client is never joined, only listed in `possibleSame`, and a record made for that reason takes no key another
record holds (issue #414). When keys point at two records the lead may join, it joins the oldest and the others
are listed in `possibleSame` for review; nothing is merged. The hourly `hub-link-tick` (`:50`) links up to 2,000 unlinked
leads per hub client per run, in batches of 200 (one read of the matching records and one bulk write per batch,
issue #412), and stops between batches after 200 s so the run always ends inside the 300 s platform limit; the
next run continues. Registration numbers will join the keys when leads carry them.

## Connected sites (issue #415)

The same page has a **Connected sites** card. **Connect racket.land** sends the super admin to Racket Land's
Allow page on the central admin (`https://management.doneisbetter.com/console/connect`, management issue 617).
It lists what the app may do. **Allow** sends the browser back to `/api/admin/site-connections/callback` with a
one-time code. The app trades the code at `https://racket.land/api/machine/connect/token` with its PKCE verifier
(OAuth 2.0 authorization code, RFC 6749 §4.1 and RFC 7636) and keeps the key it gets in `site_connections`,
encrypted with `lib/integration-crypto.ts` (`INTEGRATION_CREDENTIALS_ENCRYPTION_KEY`). Nobody copies a key into
Vercel.

- `lib/site-connections.ts` holds the site list (addresses, scopes, what it is used for), the 10-minute one-use
  state with the PKCE verifier (`site_connection_states`) and the stored connection. The return address
  `https://sales.haho.ai/api/admin/site-connections/callback` must equal the one on the site's list.
- The jobs prove who is calling with `racketLandAuth(db)`: the connected key as `Authorization: Bearer`, and the
  old `RACKET_LAND_API_KEY` only while nothing is connected. Each run records whether racket.land accepted the
  key; a refusal shows the site as **Not working** with the reason.
- **Disconnect** hands the key back (`/api/machine/connect/revoke`, RFC 7009) and forgets it here, even when the
  site cannot be reached. A new Connect replaces the old key on both sides.
- Who may: a super admin of this app, and on the site a staff member with settings admin rights on Racket Land.
  The same admin must click Connect and Allow.

## Racket Land sync: website → leads (issue #410)

Every hour at :40, `racket-land-sync-tick` (`lib/racket-land-change-feed.ts`) reads racket.land's change feed,
`GET /api/machine/catalog?view=changes&after=<cursor>` (management `docs/operations.md`), and stores the cursor in
`integration_cursors` (`_id: racket-land-listing-changes`). Up to 50 pages of 200 per run, two database round trips per page (one read, one bulk write); the pull stops
between pages at 150 s and the candidate offer at 240 s, and the next run continues from the cursor (#412).

- A new visible listing becomes a Racket Land lead (`padel_africa_leads`, stage DISCOVERED), like the old sync.
- A changed listing updates only the listing's own fields (name, website, address, country, region, phone when
  the listing has one) and `externalSource.listingVisible`, `listingChangedAt`, `ownerManaged`. Stage, notes,
  owner, contacts added by sales, scores and the pitch text are never touched; a listing with no phone never
  erases a phone sales added.
- A hidden listing (quarantined, retired, out of region) only sets `externalSource.listingVisible: false` on its
  lead; it never creates one, and the feed never sends its content.
- The feed carries public fields only: no email, no owner or staff fields.
- Key (before issue #415; now only the fallback while nothing is connected): SLG sends `RACKET_LAND_API_KEY` as `x-api-key`; racket.land (management `src/lib/requireIngestKey.ts`)
  compares it with its own `INGEST_API_KEY` (Vercel project `racket.land`). The two must hold the same value.
  `racket.land answered 401: unauthorized` in the job's `lastError` means they differ; `503 ingest disabled`
  means racket.land has no key. Since 2026-12-28 13:40 UTC the job fails with 401: the key added to SLG at
  12:00 UTC does not match racket.land's, which has not changed since October. Only someone with Vercel access
  can copy the value across; it is never read or printed by a session.
- The cursor moves only after a whole page is stored, so a failed run repeats a page and never skips one.

This replaces the old direct read of management's database (`PADEL_AFRICA_MONGODB_URI`, removed with
`scripts/sync-padel-listings.ts`); `POST /api/integrations/padel-africa/sync` and the `slg_pull_management_listings`
tool now run the same pull. **Setup:** `RACKET_LAND_API_KEY` (a racket.land machine key with catalog read) must be set
in the sales app's production settings; until then every run answers `configured: false` with "RACKET_LAND_API_KEY
is not set", reads nothing and raises no alert. Once the key is set, a feed or write failure fails the run.

## Racket Land sync: sales finds → website (issue #411)

The same hourly job then offers racket-sport organisations that hub members found to racket.land
(`lib/racket-land-candidates.ts`). A lead qualifies when its client may send leads (the home client, or a member
with "sends leads" on), Racket Land's "receives leads" is on, its sport is tennis, padel, squash, badminton,
pickleball or table tennis (`sportCode` or a `#sport:` tag), it has a website of its own (not a social or directory
page), its recorded kind is a place to play or is not recorded, and its hub organisation has no racket.land listing
and was never offered before. Up to 50 per run. The kinds that are a place to play are club, academy, training centre,
performance centre, sports school, facility operator, stadium, arena, venue and sports complex (`orgTypeCode`, else a
`#type:` tag); a federation, association, league, tour, event, brand, school or any other recorded kind is not
offered (since 2.4.468). A lead with no kind is offered, and racket.land's own gates decide. The run logs how many leads
were left out for their kind (`notVenues`).

It is sent as a new card through racket.land's `POST /api/ingest`: id `slg-<hubOrgId>`, `sourceUrl` = the website,
`sourceText` = name, website, address, country and sport. **Nothing else leaves:** no person, email, phone, notes,
stage or sales state (`tests/lib/racket-land-candidates.test.ts` checks it). The website's own pipeline decides
whether the card becomes a listing. The organisation records `racketLand: { cardId, sentAt, fromBrand }`; a 409 for
an id the website already holds is recorded as `alreadyKnown`. A refused key, a fenced write path
(`SCOPED_OPERATION_REQUIRED`) or no answer stops the run. Racket Land's own leads are not sent: they came from the site.

## Racket Land sync: facts a venue confirmed → its listing (issue #411)

A Racket Land lead that came from a listing (`externalSource.listingId`) has **Confirmed by the venue** in its Lead
Details form. A signed-in person ticks Website, Phone or both and picks phone call or email; the save puts the fact
in `venueConfirmation` (`lib/venue-confirmation.ts`) and the lead says what happened to it: waiting, on racket.land, or
refused and why.

- **Who:** only a signed-in person. A save with an API key answers 403, because a job had no conversation.
- **What is accepted:** a website of the venue's own (not its racket.land page) and a phone written with its country
  code. Changing the value again before it is sent, without a new tick, takes the confirmation back.
- **What leaves:** the listing's id, the website or phone, "phone" or "email", and when. No person, email, note, stage
  or the name of who confirmed it (`tests/integration/venue-corrections.integration.test.ts` checks it).
- **When:** first in the hourly `racket-land-sync-tick`, before the pull (`lib/racket-land-corrections.ts`), at most 50
  leads per run and until 45 s. The pull does not put the listing's old website back while a new one waits.
- **Permission:** its own scope, `management:listing.correct`, with its own line on the Allow page. A connection made
  before 2.4.483 does not have it: Admin → Hubs says so, facts wait, and everything else keeps working. **Connect
  again**, then **Allow**, adds it.
- **The site decides** (management `POST /api/machine/listing-corrections`, `docs/api-reference.md` there): it changes a
  public listing at once and keeps the value against later jobs, but never replaces what the venue's owner or the
  site's staff set, or a detail that was erased.
- **A wrong confirmation** is put right by confirming the right value, or by staff in the site's listing editor.
- A refused key, a fenced site or no answer keeps the facts waiting and fails the run, so the health alert names it.

## Leads up and down (issue #428)

Every hour at :58, `hub-leads-tick` (`lib/hub-leads.ts`) copies organisations as leads.

- **Up:** the home client gets one lead for every hub organisation it does not have, from members with **Gives leads** on.
- **Down:** a member gets the hub's organisations of the sports in **Gets leads for**.
- **What a copy carries:** name, website, address, country, region, public phone, company LinkedIn, industry, sport, level,
  organisation type and classification tags. Never stage, notes, deals, scores, sales text, tags, owner or consents, and
  no client is named. It starts in Discovered with no score, so it stands below the client's own scored leads.
- **People** follow with the next people pass, under its rules (do-not-contact, "Shared by a hub member").
- **A copy starts nothing by itself.** While it stands in Discovered it is left out of `GET /api/leads` for a caller with
  an API key (`hubCopies=include` returns it, and so does `ids=`), of the weekly deal-size job and of stale-lead rules
  (`WITHOUT_UNTOUCHED_COPIES`, `lib/hub-lead-copy.ts`). Moving it to another stage makes it a normal lead for all of them.
- **Deleted stays deleted.** The organisation keeps `leadCopies.<client>` (the copy, and the lead it came from), so a
  copy a client removed is never made again. A copy is never copied on. A hidden racket.land listing is not copied.
- **Changed facts** reach a copy every 6 hours, only while nobody edited its facts: the database compares marks
  (`hubCopy.mark`) and returns only the differences.
- **A listing takes over its copy.** When racket.land publishes a venue Racket Land already has as a copy (same website
  of its own), that lead becomes the listing's lead and is no copy any more.
- **Pace:** at most 500 new leads per client and run, until 200 s. No copying while the database holds more than 400 MB
  (the free size is 512 MB); the run then reports `storageFull: true`.
- **Log line:** `[hub-leads-tick] {...}` with counts only.
- **Undo:** turn Gives leads off and empty Gets leads for. Copies nobody has worked on are the leads with `hubCopy` in Discovered.

## People sharing (issue #413)

> **Paused since 2026-12-28 (issue #414).** The first run copied people between unrelated organisations that
> had been joined through a shared website host. Linking, people sharing and Racket Land candidate offers are
> off until the repair lands; `hub-link-tick` logs a count-only report of the largest organisations and runs the
> repair below. Since 2.4.462 the repair runs for real; once it reports `done`, linking runs again under the
> fixed rules, while people sharing and Racket Land candidate offers stay off until the new organisations are
> checked.

### Repair after issue #414

`lib/hub-repair-414.ts`, run by `hub-link-tick` (count-only while `REPAIR_APPLY` is false in the route):

| What it finds on a lead | What it does |
|---|---|
| A contact made only of data the lead received (values, sources and date all from received people, no consents, buying role, CRM status, owner or custom fields) | Removes it |
| A field with sources of the client's own plus a "Shared by a hub member" confirmation | Removes the hub's confirmation |
| A field with only hub sources, its value equal to a received person's, no person confirmed it | Clears the value (the hub filled a blank) |
| A field with only hub sources where a person confirmed the shared value | Keeps it, still marked shared (it may be the client's own value re-confirmed) |
| A field whose only sources are public evidence | Never changed; counted as `possiblePublicFills` (upper bound) |

Then it clears `hubOrgIds.<hub>` and `hubPeopleHash.<hub>` on every hub client's leads, deletes the hub's
organisations and the people-sharing cursors. Before any write it copies `hub_organisations` to
`hub_organisations_before_repair_414`. Every changed lead gets a row in `hub_repair_414_log` (removed contacts by
email or name, cleared fields with their values). Progress is kept in `integration_cursors` `hub-repair-414`.

Known limits: a value the hub replaced after a person's confirmation cannot be put back, and a raised confirmation
date stays raised. A client's own contact that is identical to a copy, sources and dates included, would be
removed; the log and the backup keep what is needed to restore it.

Automatic emails: `cadence-tick` picks the recipient with `automaticRecipientContact` (`lib/contacts.ts`): own
contacts only, never a contact with a "Shared by a hub member" source.

**Result (2026-12-28 14:50 UTC run):** repair done; 148,927 copied entries removed from 2,217 leads, 275 fields and
5,138 links cleared, the same numbers as the count-only run. The first linking run under the fixed rules made 4,587
organisations; none has more than 5 members (the largest has 3). People sharing is on again since 2.4.466 (owner,
2026-12-28). First sharing run (15:50 UTC): 346 people added, 1,442 leads updated, 6,984 organisations, none
over 5 members. Venue offers to racket.land are on again since 2.4.467 (owner, 2026-12-28). racket.land was connected the same day (issue #415):
the 15:40 UTC sync used the connected key and read all 8,586 listings.

Under the clients' data-sharing agreement (owner, 2026-12-28), people move between the clients of a hub.
The home client always gives and gets. A member gives with **Gives people** (`sharePeople`) and gets with
**Gets people** (`getPeople`, issue #416).

- **One list per organisation.** `hub_organisations.people[]` is the golden record. It holds name, first and
  last name, title, role, email, secondary email, phone, LinkedIn, country, `lastVerifiedAt` and per-field
  sources, plus `addedAt` and `sentTo` (`<brand>:<leadId>` of every lead that has had the person).
- **Every hour, after linking** (`lib/hub-people.ts`, inside `hub-link-tick`):
  1. *Collect:* reads linked leads that have contacts, client by client, from a cursor
     (`integration_cursors` `hub-people:<hub>:<brand>`). It skips a lead whose people fingerprint
     (`hubPeopleHash.<hub>`) is unchanged and merges changed people into the organisation's list. It stops at 190 s.
  2. *Distribute:* merges each changed list (`peoplePending`) into the linked lead of every client that gets
     people, and stops at 250 s. The next run continues both. Linking stops at 110 s while sharing runs, at
     240 s while it is paused.
- **Which value wins.** A value a client already has stays. The hub fills blanks and adds missing people. A
  different value replaces the client's only when a person confirmed it (phone call, email exchange, edit
  by a signed-in rep, admin) later than the client's own date for that field. The confirmation date spreads
  only when the values agree.
- **What the receiving lead shows.** Public evidence (organisation's website, social account, public page,
  register) keeps its source and link. Anything else shows as **Shared by a hub member** (method `hub`)
  with the original date. It never names the other client or the person who confirmed it.
- **Never shared:** consents (given to one client), buying role, decision-maker flag, CRM status, contact
  owner, custom fields, department override, notes, stages, deals.
- **Not shared:** a person whose email, email domain or phone is on any hub member's do-not-contact list.
- **Deleted stays deleted.** A person a client removed from its lead is not added back to that lead.
- **Rep edits count as confirmations.** Saving a contact while signed in records each changed email, phone,
  LinkedIn, title or role as set by a user (`user`). Machine writes with the API key record none.
- **Reading a run.** Each hourly run writes one count-only log line, `[hub-link-tick] {...}` (and
  `[racket-land-sync-tick] {...}` for the Racket Land job), with no names or contact data.
- **Limit of this version.** A collect cycle re-reads the linked leads that have contacts, so on a large
  client a change can take a few hours to reach the others.

## Plan

The full plan (two-way Racket Land sync, hub up and down, access grants, upkeep, legal points and the
standards behind it) is tracked in issues #408 and #409 and the issues that follow them.

## Rollback

Revert the change. The `hubs` collection can be dropped; no suppression entry is changed by hubs, only
how entries are read. To stop people sharing without a release, turn Shares people off for every member;
people already shared stay on the leads and carry the `hub` source.
