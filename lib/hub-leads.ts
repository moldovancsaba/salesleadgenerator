// Leads up and down inside an industry hub (issue #428, docs/HUBS.md "Leads up and down").
//
// Up: the home client gets one lead for every hub organisation it does not have, from members that give leads.
// Down: a member gets the hub's organisations of the sports it chose on the Hubs page.
//
// A copy carries organisation facts only. Stage, notes, deals, scores, sales text, tags, owner and consents stay
// with the client that made them; people arrive through people sharing (lib/hub-people.ts), which checks the
// do-not-contact list. The organisation record remembers every copy (`leadCopies.<client>`), so a copy a client
// deleted never comes back, a copy is never copied on, and no lead names the client it came from.

import { ObjectId, type Db, type Document, type Filter } from 'mongodb';
import { buildFingerprint } from './fingerprint';
import { HUB_ORGS_COLLECTION, orgKeysForLead } from './hub-organisations';
import { hubBrands, loadHubExcludedBrands, loadHubs, pruneHubExcluded, type Hub } from './hubs';

/** The facts a copy carries, and nothing else. */
export const COPIED_FACTS = [
  'entity_name', 'url', 'address', 'country', 'region', 'contact_phone', 'companyPhone', 'companyLinkedin', 'industry',
  'sport_or_sector', 'sportCode', 'level_league', 'orgTypeCode', 'classificationTags',
] as const;

/** The free database holds 512 MB; copying stops well before that and the run says so. */
export const COPY_STORAGE_LIMIT_BYTES = 400 * 1024 * 1024;

export type HubLeadsSummary = {
  copied: Record<string, number>;
  refreshed: number;
  storageMb: number;
  storageFull: boolean;
  stoppedEarly: boolean;
};

type Target = { brand: string; sports: string[] | null };

/** Who gets leads: the home client everything, a member the sports it chose. */
export function leadTargets(hub: Hub): Target[] {
  return [
    { brand: hub.homeBrand, sports: null },
    ...hub.members.filter((m) => m.getLeadSports.length > 0).map((m) => ({ brand: m.brand, sports: m.getLeadSports })),
  ];
}

/** Whose own leads are copied: the home client and members that give leads. */
export function leadGivers(hub: Hub): string[] {
  return hubBrands(hub).filter((b) => b === hub.homeBrand || hub.members.some((m) => m.brand === b && m.giveLeads));
}

/** A mark of the facts of the lead at `path`, computed by the database; a fact that is absent leaves no trace in it. */
const factsMark = (path: string) => ({
  $toHashedIndexKey: Object.fromEntries(COPIED_FACTS.map((f) => [f, `${path}${f}`])),
});

const asId = (path: string) => ({ $convert: { input: path, to: 'objectId', onError: path, onNull: null } });

function factsOf(source: Document): Record<string, unknown> {
  return Object.fromEntries(COPIED_FACTS.filter((f) => source[f] !== undefined).map((f) => [f, source[f]]));
}

function fingerprintOf(facts: Record<string, unknown>): string {
  return buildFingerprint(String(facts.entity_name || ''), String(facts.url || ''), String(facts.region || 'US'));
}

/** Organisations `target` does not have and never had as a copy, with the giver's own lead that describes them. */
async function missingOrganisations(db: Db, hub: Hub, target: Target, giver: string, giverLeads: string, limit: number) {
  const qualifies: Filter<Document> = { 'source.externalSource.listingVisible': { $ne: false }, 'source.entity_name': { $type: 'string', $ne: '' } };
  if (target.sports) {
    qualifies.$or = [
      { 'source.sportCode': { $in: target.sports } },
      { 'source.classificationTags': { $in: target.sports.map((s) => `#sport:${s}`) } },
    ];
  }
  return db.collection(HUB_ORGS_COLLECTION).aggregate([
    { $match: {
      hub: hub.slug,
      [`leadCopies.${target.brand}`]: { $exists: false },
      [`leadCopies.${giver}`]: { $exists: false },
      $and: [{ 'members.brand': giver }, { 'members.brand': { $ne: target.brand } }],
    } },
    { $project: {
      hubOrgId: 1,
      hasPeople: { $gt: [{ $size: { $ifNull: ['$people', []] } }, 0] },
      member: { $first: { $filter: { input: '$members', as: 'm', cond: { $eq: ['$$m.brand', giver] } } } },
    } },
    { $set: { sourceId: asId('$member.leadId') } },
    { $lookup: {
      from: giverLeads, localField: 'sourceId', foreignField: '_id', as: 'source',
      pipeline: [{ $project: { 'externalSource.listingVisible': 1, ...Object.fromEntries(COPIED_FACTS.map((f) => [f, 1])) } }],
    } },
    { $unwind: '$source' },
    { $match: qualifies },
    { $limit: limit },
  ]).toArray();
}

/** Writes the copies, then records them on their organisations. A run stopped in between is completed by the next one. */
async function copyLeads(db: Db, hub: Hub, target: Target, giver: string, targetLeads: string, rows: Document[], now: Date): Promise<number> {
  const leads = db.collection(targetLeads);
  const orgs = db.collection(HUB_ORGS_COLLECTION);
  const orgPath = `hubOrgIds.${hub.slug}`;
  const nowIso = now.toISOString();
  const present = await leads.find({ [orgPath]: { $in: rows.map((r) => r.hubOrgId) } }, { projection: { hubOrgIds: 1 } }).toArray();
  const leadOf = new Map<string, any>(present.map((l) => [String(l.hubOrgIds[hub.slug]), l._id]));

  const fresh = rows.filter((r) => !leadOf.has(String(r.hubOrgId)));
  const docs = fresh.map((row, i) => {
    const facts = factsOf(row.source);
    const domain = orgKeysForLead(facts).find((k) => k.startsWith('domain:'));
    const doc = {
      _id: new ObjectId(),
      ...facts,
      id: now.getTime() + i,
      tenantId: 'default',
      kanbanColumn: 'DISCOVERED',
      sortOrder: 0,
      status: 'new',
      source: 'hub',
      contacts: [], contactEmails: [], tags: [], deals: [], checklist: [],
      fingerprint: fingerprintOf(facts),
      hubOrgIds: { [hub.slug]: row.hubOrgId },
      hubCopy: { hub: hub.slug, name: hub.name, copiedAt: nowIso, ...(domain ? { key: domain } : {}) },
      createdAt: now,
      updatedAt: now,
    };
    leadOf.set(String(row.hubOrgId), doc._id);
    return doc;
  });
  if (docs.length > 0) {
    await leads.insertMany(docs as any[], { ordered: false });
    await leads.updateMany({ _id: { $in: docs.map((d) => d._id) } }, [{ $set: { 'hubCopy.mark': factsMark('$') } }]);
  }
  await orgs.bulkWrite(rows.map((row) => {
    const leadId = leadOf.get(String(row.hubOrgId));
    return { updateOne: { filter: { hubOrgId: row.hubOrgId }, update: {
      $addToSet: { members: { brand: target.brand, leadId: String(leadId) } },
      $set: {
        [`leadCopies.${target.brand}`]: { leadId, fromBrand: giver, fromLeadId: row.source._id, at: nowIso },
        updatedAt: nowIso,
        // The next people pass brings the organisation's people to the new lead.
        ...(row.hasPeople ? { peoplePending: true, peopleChangedAt: nowIso } : {}),
      },
    } } };
  }), { ordered: false });
  return docs.length;
}

/** Brings changed facts to copies whose facts nobody edited. The database compares; only differences are read. */
async function refreshCopies(db: Db, hub: Hub, target: string, giver: string, targetLeads: string, giverLeads: string, limit: number): Promise<number> {
  const link = `leadCopies.${target}`;
  const lookup = (from: string, id: string, as: string, project: Document) => [
    { $lookup: { from, localField: id, foreignField: '_id', as, pipeline: [{ $project: project }] } },
    { $unwind: `$${as}` },
  ];
  const rows = await db.collection(HUB_ORGS_COLLECTION).aggregate([
    { $match: { hub: hub.slug, [`${link}.fromBrand`]: giver } },
    { $project: { link: `$${link}` } },
    ...lookup(targetLeads, 'link.leadId', 'copy', { now: factsMark('$'), mark: '$hubCopy.mark' }),
    { $match: { $expr: { $eq: ['$copy.now', '$copy.mark'] } } },
    ...lookup(giverLeads, 'link.fromLeadId', 'source', { mark: factsMark('$'), ...Object.fromEntries(COPIED_FACTS.map((f) => [f, 1])) }),
    { $match: { $expr: { $ne: ['$source.mark', '$copy.mark'] } } },
    { $limit: limit },
  ]).toArray();
  if (rows.length === 0) return 0;
  const leads = db.collection(targetLeads);
  await leads.bulkWrite(rows.map((row) => {
    const facts = factsOf(row.source);
    const gone = COPIED_FACTS.filter((f) => facts[f] === undefined);
    return { updateOne: { filter: { _id: row.copy._id }, update: {
      $set: { ...facts, fingerprint: fingerprintOf(facts), updatedAt: new Date() },
      ...(gone.length > 0 ? { $unset: Object.fromEntries(gone.map((f) => [f, ''])) } : {}),
    } } };
  }), { ordered: false });
  await leads.updateMany({ _id: { $in: rows.map((r) => r.copy._id) } }, [{ $set: { 'hubCopy.mark': factsMark('$') } }]);
  return rows.length;
}

/** One hourly pass: missing copies first, then changed facts. */
export async function runHubLeadsTick(
  db: Db,
  collectionFor: (brand: string) => Promise<string | null>,
  options: { until: number; perClient?: number; refresh?: boolean; storageLimitBytes?: number }
): Promise<HubLeadsSummary> {
  const perClient = options.perClient ?? 500;
  const stats = await db.command({ dbStats: 1 });
  const stored = Number(stats.dataSize || 0) + Number(stats.indexSize || 0);
  const summary: HubLeadsSummary = {
    copied: {}, refreshed: 0, storageMb: Math.round(stored / 1024 / 1024),
    storageFull: stored > (options.storageLimitBytes ?? COPY_STORAGE_LIMIT_BYTES), stoppedEarly: false,
  };
  const late = () => Date.now() > options.until && (summary.stoppedEarly = true);
  // Issue #432 — hub-excluded brands take no part in copying, either way.
  // Unreadable exclusion settings fail closed: no copying this run.
  const { hubs } = await loadHubs(db);
  const excluded = await loadHubExcludedBrands(db);
  if (excluded === null) {
    summary.stoppedEarly = true;
    return summary;
  }
  const activeHubs = pruneHubExcluded(hubs, excluded);
  for (const hub of activeHubs) {
    const givers = leadGivers(hub);
    for (const target of leadTargets(hub)) {
      const targetLeads = await collectionFor(target.brand);
      if (!targetLeads) continue;
      let left = summary.storageFull ? 0 : perClient;
      for (const giver of givers) {
        if (giver === target.brand) continue;
        const giverLeads = await collectionFor(giver);
        if (!giverLeads) continue;
        while (left > 0) {
          if (late()) return summary;
          const size = Math.min(100, left);
          const rows = await missingOrganisations(db, hub, target, giver, giverLeads, size);
          if (rows.length === 0) break;
          summary.copied[target.brand] = (summary.copied[target.brand] || 0) + await copyLeads(db, hub, target, giver, targetLeads, rows, new Date());
          left -= rows.length;
          if (rows.length < size) break;
        }
        if (options.refresh) {
          if (late()) return summary;
          summary.refreshed += await refreshCopies(db, hub, target.brand, giver, targetLeads, giverLeads, 200);
        }
      }
    }
  }
  return summary;
}

/**
 * racket.land published venues this client already has as copies (issue #428): the copy that takes over each new
 * listing, matched on the venue's own website. One copy per listing.
 */
export async function copiesForListings(
  db: Db, leadsCollection: string, listings: { id: string; url: string }[]
): Promise<Map<string, Document>> {
  const keyOf = new Map<string, string>();
  for (const l of listings) {
    const key = orgKeysForLead({ url: l.url }).find((k) => k.startsWith('domain:'));
    if (key && !keyOf.has(key)) keyOf.set(key, l.id);
  }
  const out = new Map<string, Document>();
  if (keyOf.size === 0) return out;
  const copies = await db.collection(leadsCollection).find(
    { 'hubCopy.key': { $in: [...keyOf.keys()] } },
    { projection: { hubCopy: 1, hubOrgIds: 1, ice: 1, value_proposition: 1 } }
  ).toArray();
  for (const copy of copies) {
    const listingId = keyOf.get(copy.hubCopy.key)!;
    if (!out.has(listingId)) out.set(listingId, copy);
  }
  return out;
}

/** The copy is the client's own lead now: its organisation knows the listing and no longer counts it as a copy. */
export async function releaseCopies(db: Db, brand: string, taken: { listingKey: string; copy: Document }[]): Promise<void> {
  if (taken.length === 0) return;
  await db.collection(HUB_ORGS_COLLECTION).bulkWrite(taken.map(({ listingKey, copy }) => ({ updateOne: {
    filter: { hubOrgId: copy.hubOrgIds?.[copy.hubCopy.hub] },
    update: { $addToSet: { keys: listingKey }, $unset: { [`leadCopies.${brand}`]: '' } },
  } })), { ordered: false });
}

