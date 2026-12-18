import type { Db } from 'mongodb';
import { resolveBrand } from '@/app/lib/brand';
import type { BrandSalesVocabulary } from '@/app/lib/brand-constants';
import { createApiKey, listApiKeys, revokeApiKey } from '@/app/lib/api-key-store';

// Aligns live client BrandRecord OpenClaw flags with the owner's explicit
// workspace coverage policy (issue 374) and optionally mints brand-scoped
// read-write `slg_...` keys for OpenClaw worker `.env.<client>` files.
// Never callable via `x-api-key` (guarded strictly by CRON_SECRET Bearer or
// requireSuperAdminSession at the route boundary, preserving issue 210's rule
// that an API key cannot mint other API keys).

export interface OpenClawBrandPolicy {
  needsLeadGeneration: boolean;
  needsEnrichment: boolean;
  connectedManagementService?: string;
  salesVocabulary?: BrandSalesVocabulary;
}

export const DEFAULT_OPENCLAW_BRAND_POLICIES: Record<string, OpenClawBrandPolicy> = {
  'sport-listing': { needsLeadGeneration: true, needsEnrichment: true },
  seyu: { needsLeadGeneration: true, needsEnrichment: true },
  dvsc: { needsLeadGeneration: true, needsEnrichment: true },
  bozsik: {
    needsLeadGeneration: true,
    needsEnrichment: true,
    salesVocabulary: {
      customerTypes: [
        'sports_clubs',
        'federations',
        'schools',
        'academies',
        'event_organisers',
      ],
      buyerRoles: ['federation', 'club'],
    },
  },
  'racket-land': {
    needsLeadGeneration: false,
    needsEnrichment: true,
    connectedManagementService: 'racket-land',
  },
  vegas: { needsLeadGeneration: false, needsEnrichment: false },
  egm: { needsLeadGeneration: false, needsEnrichment: false },
};

export interface ClientSettingsReadiness {
  brand: string;
  companyName: string;
  website: string;
  mainIndustry: string;
  customerTypes: string[];
  productCount: number;
  firstProductName: string;
  notesPreview: string;
  readyForDiscovery: boolean;
}

export interface AlignOpenClawResult {
  updatedBrands: string[];
  mintedKeys: Record<string, { rawKey: string; keyPrefix: string }>;
  readiness: Record<string, ClientSettingsReadiness>;
}

const OPENCLAW_KEY_NAME = 'openclaw-agent';

export async function alignOpenClawWorkspaces(
  db: Db,
  options: {
    mintKeysFor?: string[];
    actorEmail?: string;
    tenantId?: string;
    nowIso?: string;
  } = {}
): Promise<AlignOpenClawResult> {
  const nowIso = options.nowIso || new Date().toISOString();
  const actorEmail = options.actorEmail || 'system-openclaw-align';
  const tenantId = options.tenantId || 'default';

  const brandsColl = db.collection('brands');
  const existingBrands = await brandsColl.find({}).toArray();
  const updatedBrands: string[] = [];

  for (const doc of existingBrands) {
    const slug = String(doc.slug || '').trim();
    const policy = DEFAULT_OPENCLAW_BRAND_POLICIES[slug];
    if (!policy) continue;

    const setFields: Record<string, unknown> = {
      needsLeadGeneration: policy.connectedManagementService ? false : policy.needsLeadGeneration,
      needsEnrichment: policy.needsEnrichment,
      updatedAt: nowIso,
    };
    if (policy.salesVocabulary) {
      setFields.salesVocabulary = policy.salesVocabulary;
    }
    const updateDoc: Record<string, unknown> = { $set: setFields };
    if (policy.connectedManagementService) {
      setFields.connectedManagementService = policy.connectedManagementService;
    } else if (doc.connectedManagementService) {
      updateDoc.$unset = { connectedManagementService: '' };
    }

    await brandsColl.updateOne({ slug }, updateDoc);
    updatedBrands.push(slug);
  }

  const mintedKeys: Record<string, { rawKey: string; keyPrefix: string }> = {};
  const requestedMints = Array.isArray(options.mintKeysFor) ? options.mintKeysFor : [];

  for (const rawSlug of requestedMints) {
    const trimmed = typeof rawSlug === 'string' ? rawSlug.trim() : '';
    if (!trimmed) continue;
    const canonicalBrand = await resolveBrand(trimmed);
    if (!canonicalBrand) {
      throw new Error(`Invalid brand "${trimmed}" in mintKeysFor`);
    }

    // Revoke any older active `openclaw-agent` key on this brand so re-runs
    // rotate cleanly instead of accumulating duplicate keys.
    const existingKeys = await listApiKeys(db, canonicalBrand);
    for (const k of existingKeys) {
      if (k.name === OPENCLAW_KEY_NAME && !k.revokedAt) {
        await revokeApiKey(db, k.id, canonicalBrand);
      }
    }

    const { record, rawKey } = await createApiKey(
      db,
      {
        name: OPENCLAW_KEY_NAME,
        brand: canonicalBrand,
        scopes: ['read-write'],
      },
      actorEmail
    );
    mintedKeys[canonicalBrand] = {
      rawKey,
      keyPrefix: record.keyPrefix,
    };
  }

  const readiness: Record<string, ClientSettingsReadiness> = {};
  const activeSlugs = ['sport-listing', 'seyu', 'dvsc', 'bozsik', 'racket-land'];
  for (const slug of activeSlugs) {
    const settingsDoc = await db
      .collection('company_settings')
      .findOne({ brand: slug, tenantId });
    const mainIndustry = typeof settingsDoc?.mainIndustry === 'string' ? settingsDoc.mainIndustry.trim() : '';
    const customerTypes = Array.isArray(settingsDoc?.customerTypes)
      ? settingsDoc.customerTypes.filter((c: unknown): c is string => typeof c === 'string')
      : [];
    const products = Array.isArray(settingsDoc?.products) ? settingsDoc.products : [];
    const firstProductName =
      typeof products[0]?.name === 'string' ? products[0].name.trim() : '';
    const notesRaw = typeof settingsDoc?.notes === 'string' ? settingsDoc.notes.trim() : '';

    readiness[slug] = {
      brand: slug,
      companyName: typeof settingsDoc?.companyName === 'string' ? settingsDoc.companyName : '',
      website: typeof settingsDoc?.website === 'string' ? settingsDoc.website : '',
      mainIndustry,
      customerTypes,
      productCount: products.length,
      firstProductName,
      notesPreview: notesRaw.slice(0, 300),
      readyForDiscovery: Boolean(mainIndustry && customerTypes.length > 0),
    };
  }

  return {
    updatedBrands,
    mintedKeys,
    readiness,
  };
}
