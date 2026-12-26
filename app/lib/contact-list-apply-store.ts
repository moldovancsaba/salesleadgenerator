// Durable apply and revert engine for staged contact lists (issue 401).
// Writes per-field provenance (method: 'list_import') and stores a durable
// change log in contact_list_changes so imports can be reverted later without
// clobbering fields edited after the import.

import { ObjectId, type Db } from 'mongodb';
import {
  contactKey,
  deriveContactEmails,
  normalizeContact,
} from '../../lib/contacts';
import { normalizeFieldVerifications } from '../../lib/field-verifications';
import {
  matchContactListRows,
  type MatchTargetLead,
} from '../../lib/contact-list-match';
import {
  buildListImportProvenance,
  planContactListApply,
  type ApplyTargetLead,
  type ContactListApplyPlan,
  type ContactListApplyPolicy,
  type FieldChange,
} from '../../lib/contact-list-apply';
import { tenantFilter } from '../../lib/tenant';
import {
  CONTACT_LISTS_COLLECTION,
  getContactList,
  loadAllContactListRows,
} from './contact-list-store';

export const CONTACT_LIST_CHANGES_COLLECTION = 'contact_list_changes';

type ChangeLogDoc = {
  _id?: ObjectId;
  listId: string;
  brand: string;
  tenantId: string;
  leadId: string;
  actionType: 'update_person' | 'add_person_to_org' | 'update_org';
  contactIndex?: number;
  contactKey?: string;
  contactEmail?: string;
  changes?: FieldChange[];
  appliedAt: string;
  appliedBy: string;
  reverted: boolean;
  revertedAt?: string;
  revertedBy?: string;
};

const indexesEnsured = new WeakSet<Db>();

async function ensureChangeLogIndexes(db: Db): Promise<void> {
  if (indexesEnsured.has(db)) return;
  try {
    await db
      .collection(CONTACT_LIST_CHANGES_COLLECTION)
      .createIndex({ listId: 1, brand: 1, tenantId: 1, reverted: 1 });
    indexesEnsured.add(db);
  } catch (error) {
    console.error('[contact-list-apply-store] index creation failed', error);
  }
}

export async function applyContactList(
  db: Db,
  input: {
    listId: string;
    brand: string;
    tenantId: string;
    leadsCollection: string;
    policy?: Partial<ContactListApplyPolicy>;
    dryRun?: boolean;
    appliedBy: string;
  }
): Promise<
  | { ok: true; dryRun: boolean; plan: ContactListApplyPlan; appliedCount: number }
  | { ok: false; code: 'not_found' | 'already_applied'; error: string }
> {
  await ensureChangeLogIndexes(db);
  const dryRun = input.dryRun !== false;
  const tenantId = input.tenantId || 'default';
  const list = await getContactList(db, input.listId, input.brand, tenantId);
  if (!list) {
    return { ok: false, code: 'not_found', error: 'Contact list not found' };
  }
  if (!dryRun && list.status === 'applied') {
    return {
      ok: false,
      code: 'already_applied',
      error: 'This contact list has already been applied. Revert it first before applying again.',
    };
  }

  const rawRows = await loadAllContactListRows(db, list._id, input.brand, tenantId);
  const leadsCol = db.collection(input.leadsCollection);
  const rawLeads = await leadsCol
    .find(tenantFilter(tenantId) as any, {
      projection: {
        entity_name: 1,
        url: 1,
        companyLinkedin: 1,
        companyPhone: 1,
        country: 1,
        kanbanColumn: 1,
        contacts: 1,
        fieldVerifications: 1,
      },
    })
    .toArray();

  const matchTargets: MatchTargetLead[] = rawLeads.map((l: any) => ({
    _id: String(l._id),
    entity_name: String(l.entity_name || ''),
    url: l.url,
    companyLinkedin: l.companyLinkedin,
    companyPhone: l.companyPhone,
    country: l.country,
    kanbanColumn: l.kanbanColumn,
    contacts: Array.isArray(l.contacts) ? l.contacts : [],
  }));

  const leadsById = new Map<string, ApplyTargetLead>();
  for (const l of rawLeads as any[]) {
    leadsById.set(String(l._id), {
      _id: String(l._id),
      entity_name: String(l.entity_name || ''),
      url: l.url,
      companyLinkedin: l.companyLinkedin,
      companyPhone: l.companyPhone,
      country: l.country,
      contacts: Array.isArray(l.contacts) ? l.contacts : [],
      fieldVerifications: Array.isArray(l.fieldVerifications) ? l.fieldVerifications : undefined,
    });
  }

  const { results, summary } = matchContactListRows(rawRows, matchTargets);
  const nowIso = new Date().toISOString();
  const plan = planContactListApply(results, summary, leadsById, {
    policy: input.policy,
    nowIso,
    verifiedBy: input.appliedBy || 'contact-list-import',
  });

  if (dryRun) {
    return { ok: true, dryRun: true, plan, appliedCount: 0 };
  }

  const changeDocs: ChangeLogDoc[] = [];
  let appliedCount = 0;

  for (const action of plan.actions) {
    const leadOid = ObjectId.isValid(action.leadId) ? new ObjectId(action.leadId) : null;
    if (!leadOid) continue;
    const leadDoc = await leadsCol.findOne({ _id: leadOid });
    if (!leadDoc) continue;

    if (action.actionType === 'update_person') {
      const contacts = Array.isArray(leadDoc.contacts) ? [...leadDoc.contacts] : [];
      const target = contacts[action.contactIndex];
      if (!target) continue;
      const updated = { ...target };
      for (const ch of action.changes) {
        updated[ch.field] = ch.after;
      }
      const nextProv = normalizeFieldVerifications([
        ...(Array.isArray(target.fieldVerifications) ? target.fieldVerifications : []),
        ...buildListImportProvenance(
          action.changes.map((c) => c.field),
          nowIso,
          input.appliedBy || 'contact-list-import'
        ),
      ]);
      updated.fieldVerifications = nextProv;
      contacts[action.contactIndex] = updated;
      const normalizedContacts = contacts.map((c) => normalizeContact(c, { verify: false }));
      const contactEmails = deriveContactEmails(normalizedContacts);

      await leadsCol.updateOne(
        { _id: leadOid },
        { $set: { contacts, contactEmails, updatedAt: nowIso } }
      );
      const normTarget = normalizeContact(updated, { verify: false });
      changeDocs.push({
        listId: list._id,
        brand: input.brand,
        tenantId,
        leadId: action.leadId,
        actionType: 'update_person',
        contactIndex: action.contactIndex,
        contactKey: contactKey(normTarget),
        contactEmail: normTarget.email || undefined,
        changes: action.changes,
        appliedAt: nowIso,
        appliedBy: input.appliedBy,
        reverted: false,
      });
      appliedCount += 1;
      continue;
    }

    if (action.actionType === 'add_person_to_org') {
      const contacts = Array.isArray(leadDoc.contacts) ? [...leadDoc.contacts] : [];
      contacts.push(action.contact);
      const normalizedContacts = contacts.map((c) => normalizeContact(c, { verify: false }));
      const contactEmails = deriveContactEmails(normalizedContacts);
      await leadsCol.updateOne(
        { _id: leadOid },
        { $set: { contacts, contactEmails, updatedAt: nowIso } }
      );
      changeDocs.push({
        listId: list._id,
        brand: input.brand,
        tenantId,
        leadId: action.leadId,
        actionType: 'add_person_to_org',
        contactKey: contactKey(action.contact),
        contactEmail: action.contact.email || undefined,
        appliedAt: nowIso,
        appliedBy: input.appliedBy,
        reverted: false,
      });
      appliedCount += 1;
      continue;
    }

    if (action.actionType === 'update_org') {
      const setObj: Record<string, any> = { updatedAt: nowIso };
      for (const ch of action.changes) {
        setObj[ch.field] = ch.after;
      }
      setObj.fieldVerifications = normalizeFieldVerifications([
        ...(Array.isArray(leadDoc.fieldVerifications) ? leadDoc.fieldVerifications : []),
        ...buildListImportProvenance(
          action.changes.map((c) => c.field),
          nowIso,
          input.appliedBy || 'contact-list-import'
        ),
      ]);
      await leadsCol.updateOne({ _id: leadOid }, { $set: setObj });
      changeDocs.push({
        listId: list._id,
        brand: input.brand,
        tenantId,
        leadId: action.leadId,
        actionType: 'update_org',
        changes: action.changes,
        appliedAt: nowIso,
        appliedBy: input.appliedBy,
        reverted: false,
      });
      appliedCount += 1;
    }
  }

  if (changeDocs.length > 0) {
    await db.collection(CONTACT_LIST_CHANGES_COLLECTION).insertMany(changeDocs);
  }

  await db.collection(CONTACT_LISTS_COLLECTION).updateOne(
    { _id: new ObjectId(list._id), brand: input.brand, tenantId },
    {
      $set: {
        status: 'applied',
        appliedAt: nowIso,
        updatedAt: nowIso,
        lastSummary: summary,
      },
    }
  );

  return { ok: true, dryRun: false, plan, appliedCount };
}

export async function revertContactList(
  db: Db,
  input: {
    listId: string;
    brand: string;
    tenantId: string;
    leadsCollection: string;
    revertedBy: string;
  }
): Promise<
  | {
      ok: true;
      revertedFields: number;
      removedContacts: number;
      skippedFields: Array<{ leadId: string; field: string; reason: string }>;
    }
  | { ok: false; code: 'not_found' | 'nothing_to_revert'; error: string }
> {
  await ensureChangeLogIndexes(db);
  const tenantId = input.tenantId || 'default';
  const list = await getContactList(db, input.listId, input.brand, tenantId);
  if (!list) {
    return { ok: false, code: 'not_found', error: 'Contact list not found' };
  }

  const changesCol = db.collection<ChangeLogDoc>(CONTACT_LIST_CHANGES_COLLECTION);
  const entries = await changesCol
    .find({ listId: list._id, brand: input.brand, tenantId, reverted: false })
    .sort({ appliedAt: -1 })
    .toArray();

  if (entries.length === 0) {
    return {
      ok: false,
      code: 'nothing_to_revert',
      error: 'No un-reverted changes found for this contact list',
    };
  }

  const leadsCol = db.collection(input.leadsCollection);
  const nowIso = new Date().toISOString();
  let revertedFields = 0;
  let removedContacts = 0;
  const skippedFields: Array<{ leadId: string; field: string; reason: string }> = [];

  for (const entry of entries) {
    const leadOid = ObjectId.isValid(entry.leadId) ? new ObjectId(entry.leadId) : null;
    if (!leadOid) continue;
    const leadDoc = await leadsCol.findOne({ _id: leadOid });
    if (!leadDoc) continue;

    if (entry.actionType === 'update_person' && Array.isArray(entry.changes)) {
      const contacts = Array.isArray(leadDoc.contacts) ? [...leadDoc.contacts] : [];
      let idx = typeof entry.contactIndex === 'number' ? entry.contactIndex : -1;
      if (idx < 0 || idx >= contacts.length) {
        idx = contacts.findIndex((c: any) => {
          const n = normalizeContact(c, { verify: false });
          return (entry.contactEmail && n.email === entry.contactEmail) ||
            (entry.contactKey && contactKey(n) === entry.contactKey);
        });
      }
      if (idx >= 0 && contacts[idx]) {
        const target = { ...contacts[idx] };
        let changed = false;
        for (const ch of entry.changes) {
          const current = typeof target[ch.field] === 'string' ? target[ch.field].trim() : '';
          if (current !== ch.after) {
            skippedFields.push({
              leadId: entry.leadId,
              field: `contacts.${ch.field}`,
              reason: 'Value was modified after import',
            });
            continue;
          }
          if (ch.before === '') {
            delete target[ch.field];
          } else {
            target[ch.field] = ch.before;
          }
          revertedFields += 1;
          changed = true;
        }
        if (changed) {
          contacts[idx] = target;
          const normalizedContacts = contacts.map((c) => normalizeContact(c, { verify: false }));
          const contactEmails = deriveContactEmails(normalizedContacts);
          await leadsCol.updateOne(
            { _id: leadOid },
            { $set: { contacts, contactEmails, updatedAt: nowIso } }
          );
        }
      }
    } else if (entry.actionType === 'add_person_to_org') {
      const contacts = Array.isArray(leadDoc.contacts) ? [...leadDoc.contacts] : [];
      const removeIdx = contacts.findIndex((c: any) => {
        const n = normalizeContact(c, { verify: false });
        return (
          (entry.contactEmail && n.email === entry.contactEmail) ||
          (entry.contactKey && contactKey(n) === entry.contactKey)
        );
      });
      if (removeIdx >= 0) {
        contacts.splice(removeIdx, 1);
        const normalizedContacts = contacts.map((c) => normalizeContact(c, { verify: false }));
        const contactEmails = deriveContactEmails(normalizedContacts);
        await leadsCol.updateOne(
          { _id: leadOid },
          { $set: { contacts, contactEmails, updatedAt: nowIso } }
        );
        removedContacts += 1;
      } else {
        skippedFields.push({
          leadId: entry.leadId,
          field: 'contacts[]',
          reason: 'Added contact was already removed or modified',
        });
      }
    } else if (entry.actionType === 'update_org' && Array.isArray(entry.changes)) {
      const setObj: Record<string, any> = {};
      const unsetObj: Record<string, any> = {};
      for (const ch of entry.changes) {
        const current = typeof leadDoc[ch.field] === 'string' ? leadDoc[ch.field].trim() : '';
        if (current !== ch.after) {
          skippedFields.push({
            leadId: entry.leadId,
            field: ch.field,
            reason: 'Value was modified after import',
          });
          continue;
        }
        if (ch.before === '') {
          unsetObj[ch.field] = '';
        } else {
          setObj[ch.field] = ch.before;
        }
        revertedFields += 1;
      }
      if (Object.keys(setObj).length > 0 || Object.keys(unsetObj).length > 0) {
        const updateDoc: Record<string, any> = {};
        if (Object.keys(setObj).length > 0) {
          updateDoc.$set = { ...setObj, updatedAt: nowIso };
        }
        if (Object.keys(unsetObj).length > 0) {
          updateDoc.$unset = unsetObj;
        }
        await leadsCol.updateOne({ _id: leadOid }, updateDoc);
      }
    }
  }

  await changesCol.updateMany(
    { listId: list._id, brand: input.brand, tenantId, reverted: false },
    { $set: { reverted: true, revertedAt: nowIso, revertedBy: input.revertedBy } }
  );

  await db.collection(CONTACT_LISTS_COLLECTION).updateOne(
    { _id: new ObjectId(list._id), brand: input.brand, tenantId },
    { $set: { status: 'reverted', revertedAt: nowIso, updatedAt: nowIso } }
  );

  return { ok: true, revertedFields, removedContacts, skippedFields };
}
