import 'server-only';
import type { Db } from 'mongodb';
import { FALLBACK_BRAND_CONFIG, type BrandConfig, type BrandRecord, type CurrencyCode } from '@/app/lib/brand-constants';
import { emptySalesSettings } from '@/app/lib/sales-settings';
import {
  buildSeyuSalesSettings,
  SEYU_DISCOVERY_PROMPT,
  SEYU_ENRICHMENT_PROMPT,
} from '@/lib/seyu-sales-profile';

const BRANDS_COLLECTION = 'brands';
const COMPANY_SETTINGS_COLLECTION = 'company_settings';
const SSO_USER_ACCESS_COLLECTION = 'sso_user_access';
const PROMPTS_COLLECTION = 'prompts';

export interface ClientBootstrapInput {
  slug: string;
  label: string;
  currency: CurrencyCode;
  creatorEmail?: string;
  now?: string;
}

export function buildStarterDiscoveryPrompt(label: string, slug: string): string {
  return [
    `# Discovery Prompt — ${label} (${slug})`,
    '',
    `Discover high-fit B2B organizations and decision-makers for ${label}.`,
    '- Verify the official organization website and headquarters country/region.',
    '- Identify at least one named commercial or executive decision-maker with role and verified contact details.',
    '- Summarize grounded pros (`pro_for_organization`) and potential risks (`con_for_organization`).',
  ].join('\n');
}

export function buildStarterEnrichmentPrompt(label: string, slug: string): string {
  return [
    `# Enrichment Prompt — ${label} (${slug})`,
    '',
    `Enrich existing lead records for ${label} without duplicating existing contacts.`,
    '- Verify organization URL, industry/taxonomy fields, and estimated deal sizing signals.',
    '- Enrich missing decision-maker title, work email, LinkedIn URL, and phone where publicly verifiable.',
  ].join('\n');
}

// Idempotently provisions companion workspace documents (`company_settings`,
// creator `sso_user_access` admin role, and starter `discovery`/`enrichment`
// prompts) whenever a new client is created (issue 368). Uses `$setOnInsert`
// for settings/prompts so existing customized workspace records are never overwritten.
export async function bootstrapNewClientWorkspace(
  db: Db,
  input: ClientBootstrapInput
): Promise<void> {
  const now = input.now || new Date().toISOString();
  const { slug, label, currency } = input;
  const creatorEmail = (input.creatorEmail || '').trim().toLowerCase();

  const defaults =
    slug === 'seyu'
      ? buildSeyuSalesSettings(null, 'default')
      : {
          ...emptySalesSettings(slug, 'default', currency),
          companyName: label,
          inboxSettings: {
            includeAssignedLeadThreads: true,
            includeCcThreads: true,
          },
        };
  await db.collection(COMPANY_SETTINGS_COLLECTION).updateOne(
    { brand: slug, tenantId: 'default' },
    {
      $setOnInsert: {
        ...defaults,
        updatedAt: now,
      },
    },
    { upsert: true }
  );

  if (creatorEmail && creatorEmail !== 'unknown') {
    await db.collection(SSO_USER_ACCESS_COLLECTION).updateMany(
      {
        $or: [
          { email: creatorEmail },
          { aliases: creatorEmail },
        ],
      },
      {
        $set: {
          [`orgAccess.${slug}`]: 'admin',
          updatedAt: now,
        },
      }
    );
  }

  const discoveryContent =
    slug === 'seyu' ? SEYU_DISCOVERY_PROMPT : buildStarterDiscoveryPrompt(label, slug);
  const enrichmentContent =
    slug === 'seyu' ? SEYU_ENRICHMENT_PROMPT : buildStarterEnrichmentPrompt(label, slug);

  await db.collection(PROMPTS_COLLECTION).updateOne(
    { brand: slug, tenantId: slug, type: 'discovery' },
    {
      $setOnInsert: {
        brand: slug,
        tenantId: slug,
        type: 'discovery',
        content: discoveryContent,
        source: 'mongodb',
        updatedAt: now,
      },
    },
    { upsert: true }
  );

  await db.collection(PROMPTS_COLLECTION).updateOne(
    { brand: slug, tenantId: slug, type: 'enrichment' },
    {
      $setOnInsert: {
        brand: slug,
        tenantId: slug,
        type: 'enrichment',
        content: enrichmentContent,
        source: 'mongodb',
        updatedAt: now,
      },
    },
    { upsert: true }
  );
}

export interface SyncBuiltinClientsResult {
  seededSlugs: string[];
  skippedSlugs: string[];
  backfilledTimestamps: number;
}

export async function syncBuiltinClientsToRegistry(
  db: Db,
  actorEmail: string,
  now: string = new Date().toISOString()
): Promise<SyncBuiltinClientsResult> {
  const brandsColl = db.collection<BrandRecord>(BRANDS_COLLECTION);
  try {
    await brandsColl.createIndex({ slug: 1 }, { unique: true });
    await brandsColl.createIndex({ aliases: 1 }, { unique: true });
  } catch {
    // Best-effort index creation
  }

  const existingDocs = await brandsColl.find({}).toArray();
  let backfilledTimestamps = 0;

  for (const doc of existingDocs) {
    const hasValidCreated =
      typeof doc.createdAt === 'string' &&
      doc.createdAt.length > 0 &&
      !Number.isNaN(new Date(doc.createdAt).getTime());
    if (!hasValidCreated) {
      const fallbackDate =
        typeof doc.updatedAt === 'string' && !Number.isNaN(new Date(doc.updatedAt).getTime())
          ? doc.updatedAt
          : now;
      await brandsColl.updateOne(
        { slug: doc.slug },
        {
          $set: {
            createdAt: fallbackDate,
            createdBy: doc.createdBy || actorEmail || 'system',
            updatedAt: doc.updatedAt || fallbackDate,
          },
        }
      );
      backfilledTimestamps++;
    }
  }

  const existingSlugs = new Set(existingDocs.map((d) => d.slug));
  const existingAliases = new Set<string>();
  for (const doc of existingDocs) {
    existingAliases.add(doc.slug);
    for (const a of doc.aliases || []) existingAliases.add(a);
  }

  const seededSlugs: string[] = [];
  const skippedSlugs: string[] = [];

  for (const [slug, config] of Object.entries(FALLBACK_BRAND_CONFIG) as [string, BrandConfig][]) {
    if (existingSlugs.has(slug)) {
      skippedSlugs.push(slug);
      continue;
    }
    const nonCollidingAliases = Array.from(
      new Set([slug, ...(config.aliases || []).filter((a) => !existingAliases.has(a))])
    );
    if (existingAliases.has(slug)) {
      skippedSlugs.push(slug);
      continue;
    }

    const record: BrandRecord = {
      slug,
      ...config,
      aliases: nonCollidingAliases,
      createdAt: now,
      createdBy: actorEmail || 'system',
      updatedAt: now,
    };

    await brandsColl.insertOne(record);
    existingSlugs.add(slug);
    for (const a of nonCollidingAliases) existingAliases.add(a);
    seededSlugs.push(slug);

    await bootstrapNewClientWorkspace(db, {
      slug,
      label: config.label,
      currency: config.currency,
      creatorEmail: actorEmail,
      now,
    });
  }

  return { seededSlugs, skippedSlugs, backfilledTimestamps };
}
