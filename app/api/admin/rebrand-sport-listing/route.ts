import { NextResponse } from 'next/server';
import clientPromise, { isMongoConfigured } from '@/lib/mongodb';
import { requireCronOrApiKey } from '@/lib/api-auth';
import { getAllBrandRecords } from '@/app/lib/brand';
import { FALLBACK_BRAND_CONFIG } from '@/app/lib/brand-constants';
import {
  BRAND_SCOPED_COLLECTIONS,
  validateAndRenameClientSlug,
} from '@/lib/client-slug-rename';

export const dynamic = 'force-dynamic';

const LEGACY_SLUG = 'cogmap';
const TARGET_SLUG = 'sport-listing';
const TARGET_LABEL = 'Sport Listing';

function replaceLegacyBrandName(text: unknown): string | null {
  if (typeof text !== 'string' || !/cog\s*-?\s*map/i.test(text)) return null;
  return text.replace(/cog\s*-?\s*map/gi, TARGET_LABEL);
}

// Idempotent production migration rebranding `cogmap` -> `sport-listing`
// (`Sport Listing`) across MongoDB `brands`, all 38 brand-scoped collections,
// `prompts`, `tenant_operations`, `sso_user_access`, and stored template/prompt
// copy while preserving `dbCollection: 'leads'` and `cogmap` alias resolution (issue 373).
export async function POST(request: Request) {
  const authError = requireCronOrApiKey(request);
  if (authError) return authError;

  if (!isMongoConfigured()) {
    return NextResponse.json({ error: 'MongoDB not configured' }, { status: 503 });
  }

  try {
    const client = await clientPromise;
    const db = client.db();
    const now = new Date().toISOString();
    const allRecords = await getAllBrandRecords();
    const legacyRecord = allRecords.find((r) => r.slug === LEGACY_SLUG);
    const targetConfig = FALLBACK_BRAND_CONFIG[TARGET_SLUG];

    let migratedFromCogmap = false;

    if (legacyRecord) {
      const mergedAliases = Array.from(
        new Set([
          TARGET_SLUG,
          ...(targetConfig?.aliases || []),
          ...(legacyRecord.aliases || []),
          LEGACY_SLUG,
        ])
      );
      const mergedOwnTerms = Array.from(
        new Set([
          TARGET_SLUG,
          ...(targetConfig?.ownNameTerms || []),
          ...(legacyRecord.ownNameTerms || []),
        ])
      );
      const renameRes = await validateAndRenameClientSlug(db, {
        current: legacyRecord,
        allRecords,
        rawNewSlug: TARGET_SLUG,
        rawAliases: mergedAliases,
        update: {
          label: TARGET_LABEL,
          ownNameTerms: mergedOwnTerms,
          fromEmail:
            legacyRecord.fromEmail && !legacyRecord.fromEmail.includes('cogmap')
              ? legacyRecord.fromEmail
              : (targetConfig?.fromEmail || 'sport-listing@haho.ai'),
        },
        now,
      });
      if (!renameRes.ok) {
        return NextResponse.json({ error: renameRes.error }, { status: renameRes.status });
      }
      migratedFromCogmap = true;
    } else {
      const existingTarget = allRecords.find((r) => r.slug === TARGET_SLUG);
      if (existingTarget) {
        const mergedAliases = Array.from(
          new Set([
            TARGET_SLUG,
            ...(targetConfig?.aliases || []),
            ...(existingTarget.aliases || []),
            LEGACY_SLUG,
          ])
        );
        await db.collection('brands').updateOne(
          { slug: TARGET_SLUG },
          {
            $set: {
              label: TARGET_LABEL,
              aliases: mergedAliases,
              updatedAt: now,
            },
          }
        );
      }

      // Idempotently cascade any straggler `{ brand: 'cogmap' }` docs on repeat runs
      for (const collName of BRAND_SCOPED_COLLECTIONS) {
        try {
          await db.collection(collName).updateMany(
            { brand: LEGACY_SLUG },
            { $set: { brand: TARGET_SLUG } }
          );
        } catch {
          // Non-fatal
        }
      }
      for (const tenantColl of ['prompts', 'tenant_operations'] as const) {
        try {
          await db.collection(tenantColl).updateMany(
            { brand: LEGACY_SLUG, tenantId: LEGACY_SLUG },
            { $set: { brand: TARGET_SLUG, tenantId: TARGET_SLUG } }
          );
          await db.collection(tenantColl).updateMany(
            { brand: LEGACY_SLUG },
            { $set: { brand: TARGET_SLUG } }
          );
        } catch {
          // Non-fatal
        }
      }
      try {
        await db.collection('sso_user_access').updateMany(
          { [`orgAccess.${LEGACY_SLUG}`]: { $exists: true } },
          {
            $rename: { [`orgAccess.${LEGACY_SLUG}`]: `orgAccess.${TARGET_SLUG}` },
            $set: { updatedAt: now },
          }
        );
      } catch {
        // Non-fatal
      }
    }

    // Refresh legacy "CogMap" display strings inside `company_settings`, `outreach_templates`, and `prompts`
    let companyNameUpdated = false;
    const settingsDocs = await db
      .collection('company_settings')
      .find({ brand: TARGET_SLUG })
      .toArray();
    for (const doc of settingsDocs) {
      const patch: Record<string, unknown> = {};
      if (typeof doc.companyName === 'string' && /^cog\s*-?\s*map$/i.test(doc.companyName.trim())) {
        patch.companyName = TARGET_LABEL;
      }
      if (doc.inboundFormSlug === LEGACY_SLUG || doc.inboundFormSlug === TARGET_SLUG) {
        patch.inboundFormSlug = '';
      }
      const nextNotes = replaceLegacyBrandName(doc.notes);
      if (nextNotes !== null) patch.notes = nextNotes;
      if (Object.keys(patch).length > 0) {
        patch.updatedAt = now;
        await db.collection('company_settings').updateOne({ _id: doc._id }, { $set: patch });
        companyNameUpdated = true;
      }
    }

    let updatedTemplates = 0;
    const templateDocs = await db
      .collection('outreach_templates')
      .find({ brand: TARGET_SLUG })
      .toArray();
    for (const tpl of templateDocs) {
      const patch: Record<string, unknown> = {};
      const nextName = replaceLegacyBrandName(tpl.name);
      const nextSubject = replaceLegacyBrandName(tpl.subject);
      const nextBody = replaceLegacyBrandName(tpl.body);
      if (nextName !== null) patch.name = nextName;
      if (nextSubject !== null) patch.subject = nextSubject;
      if (nextBody !== null) patch.body = nextBody;
      if (Object.keys(patch).length > 0) {
        patch.updatedAt = now;
        await db.collection('outreach_templates').updateOne({ _id: tpl._id }, { $set: patch });
        updatedTemplates++;
      }
    }

    let updatedPrompts = 0;
    const promptDocs = await db
      .collection('prompts')
      .find({ brand: TARGET_SLUG })
      .toArray();
    for (const pr of promptDocs) {
      const nextContent = replaceLegacyBrandName(pr.content);
      if (nextContent !== null) {
        await db
          .collection('prompts')
          .updateOne({ _id: pr._id }, { $set: { content: nextContent, updatedAt: now } });
        updatedPrompts++;
      }
    }

    const brands = (await getAllBrandRecords()).map((b) => ({
      slug: b.slug,
      label: b.label,
      dbCollection: b.dbCollection,
      aliases: b.aliases,
    }));

    return NextResponse.json({
      ok: true,
      migratedFromCogmap,
      companyNameUpdated,
      updatedTemplates,
      updatedPrompts,
      brands,
    });
  } catch (err: any) {
    console.error('[API:admin/rebrand-sport-listing] POST error:', err);
    return NextResponse.json({ error: err?.message || 'Rebrand migration failed' }, { status: 500 });
  }
}
