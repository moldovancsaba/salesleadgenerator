import type { Db } from 'mongodb';
import type { BrandSalesVocabulary } from '@/app/lib/brand-constants';
import { getForbiddenTermsFor } from '@/app/lib/brand';
import {
  sanitizeSalesSettings,
  type ProductLine,
  type SalesSettings,
} from '@/app/lib/sales-settings';
import {
  validateBattlecardPayload,
  normalizeProofPoints,
  normalizeObjections,
} from '@/app/lib/battlecards/validate-battlecard';
import { normalizeTags } from '@/app/lib/search/tagged-content-filter';
import { syncSalesSettingsProductsToCatalog } from '@/lib/product-catalog-sync';
import { PRODUCTS_COLLECTION } from '@/app/lib/products';

// Researched commercial profile for Seyu Solutions Ltd (seyuselfies.com —
// "Together for Victory!", issue 375). Designed specifically so local
// autonomous lead-generation agents reading GET /api/sales-settings/seyu
// generate buyer-domain search queries ("Fan Engagement Sponsorship Activation"
// across professional sports clubs, federations, live event organisers,
// sponsors, and consumer brands) rather than dead-end vendor tokens
// ("SelfieCAM") or out-of-ICP school/youth-academy targets.

export const SEYU_SALES_VOCABULARY: BrandSalesVocabulary = {
  customerTypes: ['sports_clubs', 'federations', 'event_organisers'],
  buyerRoles: [],
};

export const SEYU_PRODUCT_LINES: ProductLine[] = [
  {
    id: 'seyu-fan-engagement-activation',
    // Product 1 name feeds local discovery search queries directly via
    // discover.slg_queries(): keep buyer-facing commercial keywords here and
    // avoid proprietary tokens prospects never write on their own websites.
    name: 'Fan Engagement & Sponsorship Activation',
    description:
      'Real-time, AI and human moderated fan selfie and digital cheer platform ("Together for Victory!" / SelfieCAM) connecting in-stadium and remote fans via QR or Smart URL to arena giant screens, pitch-side LED perimeter boards, TV/OTT broadcasts, and branded social share frames with zero app download or hardware install.',
    whyTheyBuy:
      '1. Creates monetizable Sponsorship 2.0 digital inventory that clubs and federations sell to commercial partners beyond static LED logos.\n2. Captures high-conversion GDPR-compliant 1st-party fan data (~93% marketing opt-in benchmark) for club and sponsor CRM growth.\n3. Unites remote global supporters with live matchday atmosphere while driving organic user-generated social reach.',
    typicalBuyer: ['commercial', 'marketing', 'ceo', 'brand', 'other'],
    typicalBuyerOther: 'Head of Partnerships, Sponsorship Director, Head of Fan Engagement',
    customerSize: ['medium', 'large', 'enterprise'],
    pricingModels: ['per_event', 'campaign_based', 'custom_quotation'],
    pricing: {
      perEventPrice: 1100,
      campaignPrice: 15000,
      campaignDurationMonths: 9,
      customQuotationTypicalValue: 15000,
    },
    revenuePredictability: 'predictable',
  },
  {
    id: 'seyu-sponsorship-2-brand-campaigns',
    name: 'Sponsorship 2.0 Brand & Agency Campaigns',
    description:
      'Turnkey, flight-based interactive sponsor activation campaigns deployed across single or multiple sports clubs, national federations, and live events — enabling consumer brands and sports marketing agencies to activate passionate sports audiences without rigid multi-year sponsorship commitments.',
    whyTheyBuy:
      '1. Overcomes stadium and broadcast banner blindness by making the brand the enabler of the supporter\'s 15 seconds of fame on the big screen.\n2. Delivers quantifiable ROI: verified consented B2C leads, voucher/promo code redemptions, CRM enrichment, and attributed social shares.\n3. Brand-safe live broadcast execution guaranteed by hybrid AI + human real-time moderation.',
    typicalBuyer: ['brand', 'marketing', 'commercial', 'other'],
    typicalBuyerOther: 'Sports Marketing Agency, Brand Activation Manager, Chief Marketing Officer',
    customerSize: ['medium', 'large', 'enterprise'],
    pricingModels: ['campaign_based', 'custom_quotation'],
    pricing: {
      campaignPrice: 25000,
      campaignDurationMonths: 3,
      customQuotationTypicalValue: 25000,
    },
    revenuePredictability: 'medium',
  },
  {
    id: 'seyu-whitelabel-platform-integration',
    name: 'Whitelabel Setup & Custom Platform Integration',
    description:
      'Complete visual whitelabeling (€3,100 branding fee) and custom AV/broadcast workflow programming (€3,100 programming fee) tailoring mobile web journeys, custom photo frames, stadium LED/jumbotron outputs, and OTT stream overlays to club and sponsor brand guidelines.',
    whyTheyBuy:
      '1. Delivers a 100% native club, tournament, and sponsor look-and-feel across mobile web, stadium screens, and broadcast feeds.\n2. Integrates seamlessly with existing stadium screen controllers and broadcast production systems with zero hardware capex.',
    typicalBuyer: ['marketing', 'commercial', 'ceo'],
    typicalBuyerOther: '',
    customerSize: ['medium', 'large', 'enterprise'],
    pricingModels: ['one_time'],
    pricing: {
      oneTimePrice: 6200,
    },
    revenuePredictability: 'very_predictable',
  },
  {
    id: 'seyu-saas-smart-url',
    name: 'Seyu SaaS Self-Service & Smart URL Platform',
    description:
      'Recurring SaaS subscription (€550/month) providing continuous digital fan photo journeys, dynamic Smart URL / QR campaign routing, branded social sharing, and consented 1st-party CRM data collection across home matches, watch parties, and off-matchday campaigns.',
    whyTheyBuy:
      '1. Always-on supporter engagement and consented data capture across the full season at a predictable monthly operating cost.\n2. Dynamic Smart URL system lets commercial teams repoint printed/LED QR codes per match, sponsor, or campaign flight without reprinting.',
    typicalBuyer: ['marketing', 'commercial', 'brand'],
    typicalBuyerOther: '',
    customerSize: ['small', 'medium', 'large'],
    pricingModels: ['monthly_subscription', 'annual_subscription'],
    pricing: {
      monthlyPrice: 550,
      annualPrice: 6600,
    },
    revenuePredictability: 'very_predictable',
  },
  {
    id: 'seyu-fan-games-full-day-events',
    name: 'Interactive Fan Games, AI Filters & Full-Day Tournament Activations',
    description:
      'Full-day multi-match tournament/festival live screen activation (€3,300/day) and gamified AI fan experiences — including AI Jersey Magic virtual kit filters, interactive arena fan games, halftime fan walls, and instant e-commerce or partner voucher rewards.',
    whyTheyBuy:
      '1. Built for multi-session championships, finals, fan zones, and international tournaments (proven at FIBA 3x3, Champions Hockey League, European Aquatics).\n2. Drives high Gen-Y and Gen-Z participation and converts live crowd attention directly into e-commerce or sponsor offer redemptions.',
    typicalBuyer: ['marketing', 'commercial', 'brand', 'other'],
    typicalBuyerOther: 'Tournament Director, Live Event Producer, Fan Experience Manager',
    customerSize: ['medium', 'large', 'enterprise'],
    pricingModels: ['per_event', 'campaign_based'],
    pricing: {
      perEventPrice: 3300,
      campaignPrice: 10000,
      campaignDurationMonths: 1,
    },
    revenuePredictability: 'medium',
  },
];

export const SEYU_DISCOVERY_PROMPT = [
  '# Discovery Prompt — Seyu (seyu)',
  '',
  'Discover high-fit B2B organizations and commercial/marketing decision-makers for **Seyu Solutions Ltd** (`https://seyuselfies.com/en/` — *"Together for Victory!"*).',
  '',
  '## What Seyu Sells',
  '- Browser-based (QR / Smart URL, zero app download, hardware-agnostic) real-time fan selfie, digital cheer, and interactive fan game activations displayed live on stadium jumbotrons, pitch-side LED perimeter boards, TV/OTT broadcasts, and branded social share cards.',
  '- Backed by hybrid AI + human real-time content moderation for broadcast/stadium brand safety and a consented 1st-party fan data engine (~93% GDPR-compliant marketing opt-in benchmark).',
  '',
  '## High-Fit Target Segments (ICP)',
  '1. **Professional Sports Clubs & Leagues (`sports_clubs`):** Top-tier and second-tier professional football, basketball, ice hockey, handball, rugby, motorsport, baseball, and volleyball clubs/leagues operating stadiums or arenas with LED perimeter boards, giant screens, broadcast/streaming feeds, and commercial sponsor rosters.',
  '2. **National & International Sports Federations (`federations`):** Governing bodies and league operators hosting national team fixtures, cup finals, and multi-venue championships.',
  '3. **Major Live Sports & Entertainment Event Organisers (`event_organisers`):** Tournament organisers, championship promoters, arena/stadium operators, and fan-festival producers.',
  '4. **Active Sports Sponsor Brands & Sports Marketing Agencies (`sponsors`, `brands`):** Consumer-facing B2C brands actively sponsoring sports properties (telecom, banking/fintech, regulated gaming/betting, beverages, automotive, airlines, retail, insurance, FMCG) and sponsorship activation agencies seeking measurable 1st-party data and ROI.',
  '',
  '## Strict Disqualifiers (Do NOT Target)',
  '- Elementary/high schools, youth grassroots academies, recreational amateur clubs, or small local gyms without stadium/arena LED screens, broadcast streams, or commercial sponsorship inventory.',
  '- Directories, news blogs, or vendor software listings.',
  '',
  '## Target Decision-Makers',
  '- Chief Commercial Officer (CCO), Commercial Director, Head of Partnerships, Sponsorship Director',
  '- Chief Marketing Officer (CMO), Marketing Director, Head of Fan Engagement / Digital Experience',
  '- Brand Sponsorship Manager, Head of Brand Activation, CEO / Managing Director',
  '',
  '## Required Output Quality',
  '- Verify official organization website (`url`), 2-letter ISO `country`, and concrete commercial/venue signals.',
  '- Extract only named contacts actually evidenced on official pages.',
  '- Write a factual, plain-language `value_proposition` and grounded `pro_for_organization` / `con_for_organization` arrays.',
  '- **Language rule (mandatory):** Write ALL descriptive fields (`value_proposition`, `pro_for_organization`, `con_for_organization`, `notes`, `sport_or_sector`, `industry`, `level_league`, `contacts[].title`, `contacts[].role`) strictly in English. If a source page is in another language (e.g. Bosnian, Slovak, Hungarian, German), translate the meaning into English and keep only proper nouns (organization, person, and city names) in their original form.',
].join('\n');

export const SEYU_ENRICHMENT_PROMPT = [
  '# Enrichment Prompt — Seyu (seyu)',
  '',
  'Enrich existing lead records for **Seyu Solutions Ltd** (`https://seyuselfies.com/en/`) without duplicating existing contacts.',
  '',
  '## Enrichment Priorities',
  '1. **Commercial & Venue Fit Evidence:** Identify evidence of stadium/arena giant screens or LED boards, active shirt/title/official commercial sponsors, OTT/broadcast streams, fan zones, or consumer brand sponsorship activations.',
  '2. **Decision-Maker Contacts:** Enrich missing Commercial Director, Head of Partnerships, Sponsorship Manager, CMO, Marketing Director, or Head of Fan Engagement contact details (verified work email, title, department, LinkedIn URL, phone) strictly from official sources.',
  '3. **Grounded Value Proposition & Pros/Cons:**',
  '   - `value_proposition`: One plain, factual sentence describing the organization and its commercial/sponsorship or live-event profile (no hype words).',
  '   - `pro_for_organization`: Array of concrete commercial fit signals (e.g., active corporate sponsor portfolio, modern LED stadium bowl, multi-venue tournament calendar, B2C fan acquisition focus).',
  '   - `con_for_organization`: Array of concrete commercial risks (e.g., small venue capacity without LED screens, locked multi-year exclusive agency structure, seasonal off-peak window).',
  '4. **Language Rule (Mandatory):** Always write ALL descriptive fields (`value_proposition`, `pro_for_organization`, `con_for_organization`, `notes`, `sport_or_sector`, `industry`, `level_league`, `contacts[].title`, `contacts[].role`) strictly in English. Translate non-English source content (e.g. Bosnian, Slovak, Hungarian, German) into plain English; keep only proper nouns unchanged.',
].join('\n');

export interface SeyuBattlecardSeed {
  competitorName: string;
  positioningSummary: string;
  proofPoints: string[];
  objections: { objection: string; response: string }[];
  tags: string[];
}

export const SEYU_STARTER_BATTLECARDS: SeyuBattlecardSeed[] = [
  {
    competitorName: 'Static Stadium LED Boards & Traditional Passive Sponsorship',
    positioningSummary:
      'Passive perimeter logos suffer from fan banner blindness and deliver zero first-party customer data. Seyu turns existing stadium LED boards and giant screens into interactive Sponsorship 2.0 inventory where the sponsor enables the supporter\'s live selfie moment and captures consented B2C leads.',
    proofPoints: [
      'Benchmarked ~93% GDPR-compliant marketing opt-in rate from participating supporters across club and tournament campaigns',
      'Deploys over existing stadium LED controllers and giant screens with zero hardware capex',
      'Reference 8-match Serie A club activation (AS Roma) and brand activations with PAOK FC x Stoiximan and Villarreal CF',
    ],
    objections: [
      {
        objection: 'Our LED perimeter inventory is already sold out to season sponsors.',
        response:
          'Seyu upgrades those exact existing sponsor packages rather than competing for new board minutes: clubs sell co-branded fan selfie slots as a high-margin digital activation add-on that gives sponsors verified first-party fan opt-ins.',
      },
      {
        objection: 'Our sponsors only ask for TV and stadium logo impressions.',
        response:
          'Sponsors renew faster when you pair broadcast visibility with attributable CRM leads and promo redemptions — a single 30-second fan wall slot turns passive impressions into measurable opt-in contacts.',
      },
    ],
    tags: ['sponsorship', 'led-activation', 'first-party-data', 'roi'],
  },
  {
    competitorName: 'Custom Native Club Mobile App Builds & Venue Hardware Upgrades',
    positioningSummary:
      'Native mobile apps require months of development and struggle to convince casual matchday or remote fans to download an app for a 30-second activation. Seyu launches instantly in any mobile browser via QR code or Smart URL across both in-arena and at-home supporters.',
    proofPoints: [
      'Zero app download friction: fans scan a venue/broadcast QR code or tap a Smart URL and submit in seconds',
      'Hardware-agnostic cloud workflow proven across multi-venue federations (MLSZ, PZPN, Swiss Ice Hockey, FIBA 3x3, Champions Hockey League)',
      'Predictable commercial entry points: €1,100 single match, €3,300 full tournament day, or €550/month SaaS after €6,200 setup/whitelabeling',
    ],
    objections: [
      {
        objection: 'We already have an official club mobile app.',
        response:
          'Seyu embeds directly inside your club app WebView or Smart URL without engineering overhead, while also capturing the 70%+ of matchday visitors and global remote fans who have not installed the app.',
      },
      {
        objection: 'Our arena AV team does not have budget for new hardware this season.',
        response:
          'Zero hardware is installed — Seyu outputs a standard browser/broadcast feed that plugs directly into your existing scoreboard and LED control room.',
      },
    ],
    tags: ['no-app-download', 'smart-url', 'technical-fit', 'clubs'],
  },
  {
    competitorName: 'Unmoderated Social Media Hashtag Walls & Generic Poll Widgets',
    positioningSummary:
      'Public social hashtag feeds expose live stadium screens and broadcasts to ambush marketing, inappropriate imagery, and off-brand clutter while leaving audience data trapped inside third-party social platforms. Seyu guarantees broadcast-grade safety via hybrid AI + human real-time moderation and owns first-party consent.',
    proofPoints: [
      'Every selfie and cheer passes hybrid AI + human real-time moderation before reaching stadium giant screens or live broadcasts',
      '100% whitelabeled club and sponsor frames prevent competitor ambush marketing',
      'Captures direct GDPR-consented email and demographic opt-ins instead of anonymous social handles',
    ],
    objections: [
      {
        objection: 'We cannot risk inappropriate fan photos appearing live on the stadium jumbotron or TV feed.',
        response:
          'Brand safety is core to Seyu: nothing reaches a public screen without clearing automated AI safety filters plus live human moderation trained for broadcast sports.',
      },
      {
        objection: 'We already ask fans to post with a matchday hashtag on social media.',
        response:
          'Hashtags give zero first-party CRM ownership; Seyu gives supporters a branded stadium-screen payoff first, then lets them share their sponsor-framed photo back to social channels after opting in.',
      },
    ],
    tags: ['brand-safety', 'moderation', 'first-party-data', 'social-ugc'],
  },
];

function hasConfiguredDealSize(dealSize?: SalesSettings['dealSize'] | null): boolean {
  if (!dealSize) return false;
  return Boolean(
    dealSize.small || dealSize.medium || dealSize.large || dealSize.enterprise || dealSize.largestWon
  );
}

export function buildSeyuSalesSettings(
  existing?: Partial<SalesSettings> | null,
  tenantId = 'default'
): SalesSettings {
  const preservedDealSize = hasConfiguredDealSize(existing?.dealSize)
    ? existing!.dealSize!
    : {
        small: 5000,
        medium: 25000,
        large: 65000,
        enterprise: 150000,
        largestWon: 100000,
      };

  const preservedRegionMultipliers =
    existing?.regionMultipliers && Object.keys(existing.regionMultipliers).length > 0
      ? existing.regionMultipliers
      : {
          BRAZIL: 4,
          'UNITED KINGDOM': 3,
          SPAIN: 3,
        };

  const preservedRevenueTarget =
    existing?.revenueTarget && typeof existing.revenueTarget.amount === 'number' && existing.revenueTarget.amount > 0
      ? existing.revenueTarget
      : {
          amount: 750000,
          currency: 'EUR' as const,
          period: 'annual' as const,
        };

  const rawProfile: Partial<SalesSettings> = {
    companyName: existing?.companyName?.trim() || 'Seyu Solutions Ltd',
    contactPerson: existing?.contactPerson ?? '',
    assignedUserIds: Array.isArray(existing?.assignedUserIds) ? existing!.assignedUserIds : [],
    defaultDealOwnerEmail: existing?.defaultDealOwnerEmail ?? '',
    website: existing?.website?.trim() || 'https://seyuselfies.com/en/',
    mainIndustry: 'Professional Sports & Live Events',
    customerTypes: ['sports_clubs', 'federations', 'event_organisers', 'sponsors', 'brands'],
    customerTypesOther:
      'Professional sports leagues, stadium & arena operators, sports marketing & sponsorship activation agencies, broadcasters',
    products: SEYU_PRODUCT_LINES,
    dealSize: preservedDealSize,
    regionMultipliers: preservedRegionMultipliers,
    purchaseFrequency: ['per_season', 'per_event', 'yearly', 'monthly'],
    purchaseFrequencyComments:
      'Clubs and leagues typically contract per season (e.g. 8–20 home fixtures or full-season framework); federations and tournament organisers book per championship or full-day event; corporate sponsors and agencies run 1–3 month flighted activation campaigns; continuous digital engagement runs on monthly/annual SaaS.',
    upsell: {
      commonAdditionalProducts:
        'Dynamic Smart URL & QR routing system, AI Jersey Magic & custom AI fan filters, interactive halftime fan games, instant sponsor promo/voucher redemptions, full-day multi-match tournament packages, and live CRM first-party data integrations.',
      typicalValue: existing?.upsell?.typicalValue ?? 10000,
    },
    salesCycle: existing?.salesCycle || '3_6_months',
    approver:
      'CEO, Chief Commercial Officer (CCO), Commercial / Partnerships Director, Chief Marketing Officer (CMO), Sponsorship Director, Head of Fan Engagement',
    exampleCustomer: {
      // Keep exampleCustomer.name concise ("AS Roma") because OpenClaw's
      // discover.slg_queries() interpolates `${exampleCustomer.name} ${mainIndustry} clubs list`.
      name: 'AS Roma',
      productsPurchased:
        'Live stadium LED/jumbotron & remote fan selfie activation across 8 Serie A matches including custom programming (€3,100) and whitelabel branding (€3,100) + per-match activation (€1,100/match = €15,000). Additional verified activations: Villarreal CF (LaLiga), PAOK FC x Stoiximan, Ferencvaros, MLSZ, PZPN, FIBA 3x3, Champions Hockey League, Swiss Ice Hockey, European Aquatics.',
      totalContractValue: 15000,
      contractLength: '1 season (8 selected matches)',
    },
    seasonality: {
      quarters: ['Q1', 'Q2', 'Q3', 'Q4'],
      specificMonths:
        'Peak pre-season club and sponsor budget planning in May–August (Q2–Q3) ahead of European football, basketball, and hockey seasons; major international championships, playoffs, and festive brand activations peak in Q1 and Q4.',
    },
    notes: [
      'VERIFIED EUR COMMERCIAL RATE CARD:',
      '- €3,100 custom programming / AV integration fee (one-time)',
      '- €3,100 whitelabel club/sponsor branding fee (one-time)',
      '- €1,100 per single live match / event activation',
      '- €3,300 per full-day multi-match tournament / festival activation',
      '- €550 / month recurring SaaS & Smart URL self-service license',
      '',
      'CORE VALUE PROPOSITIONS & PROOF POINTS ("Together for Victory!"):',
      '- Sponsorship 2.0 Monetization: Converts passive stadium giant screens, LED perimeter boards, and OTT streams into high-margin co-branded sponsor activations.',
      '- First-Party Fan Data Engine: ~93% GDPR-compliant marketing opt-in rate capturing verified supporter emails, demographics, and voucher redemptions.',
      '- Zero Friction & Brand Safety: Mobile browser QR / Smart URL flow (no app download, no new venue hardware) protected by hybrid AI + live human moderation.',
      '',
      'IDEAL LEAD GENERATION ICP & DISQUALIFIERS:',
      '- TARGET: Top/second-division sports clubs with LED/jumbotron stadiums, national/international federations, major tournament/arena event organisers, and B2C sports sponsor brands (telecom, banking, regulated gaming, beverages, automotive, retail, FMCG) + sports marketing agencies.',
      '- EXCLUDE: Primary/secondary schools, grassroots youth academies, and small recreational clubs without venue screens or commercial sponsors.',
    ].join('\n'),
    revenueTarget: preservedRevenueTarget,
    inboundFormSlug: existing?.inboundFormSlug ?? '',
    inboxSettings: existing?.inboxSettings ?? {
      includeAssignedLeadThreads: true,
      includeCcThreads: true,
    },
  };

  return sanitizeSalesSettings(rawProfile, 'seyu', tenantId, 'EUR', SEYU_SALES_VOCABULARY);
}

export interface ApplySeyuSalesProfileResult {
  brandUpdated: boolean;
  settingsUpdated: boolean;
  preservedAssignedUsersCount: number;
  preservedContactPerson: boolean;
  catalogSync: { created: number; updated: number; deactivatedLegacy: number };
  promptsUpdated: number;
  battlecardsSeeded: number;
}

export async function applySeyuSalesProfile(
  db: Db,
  tenantId = 'default',
  nowIso = new Date().toISOString()
): Promise<ApplySeyuSalesProfileResult> {
  // 1. Update `brands` registry record for `seyu` if persisted in MongoDB
  const existingBrand = await db.collection('brands').findOne({ slug: 'seyu' });
  let brandUpdated = false;
  if (existingBrand) {
    const brandUpdate: Record<string, unknown> = {
      salesVocabulary: SEYU_SALES_VOCABULARY,
      ownNameTerms: Array.from(
        new Set([
          ...(Array.isArray(existingBrand.ownNameTerms) ? existingBrand.ownNameTerms : []),
          'seyu',
          'seyuselfies',
          'fan selfie',
          'led screen',
          'jumbotron',
          'sponsor activation',
          'revenue-share',
          'revenue share',
          'second screen',
          'second-screen',
        ])
      ),
      updatedAt: nowIso,
    };
    if (typeof existingBrand.needsLeadGeneration !== 'boolean') {
      brandUpdate.needsLeadGeneration = true;
    }
    if (typeof existingBrand.needsEnrichment !== 'boolean') {
      brandUpdate.needsEnrichment = true;
    }
    await db.collection('brands').updateOne({ slug: 'seyu' }, { $set: brandUpdate });
    brandUpdated = true;
  }

  // 2. Merge & upsert `company_settings` for Seyu while preserving operator assignments
  const existingSettings = (await db
    .collection('company_settings')
    .findOne({ brand: 'seyu', tenantId })) as Partial<SalesSettings> | null;

  const nextSettings = buildSeyuSalesSettings(existingSettings, tenantId);
  await db.collection('company_settings').updateOne(
    { brand: 'seyu', tenantId },
    { $set: { ...nextSettings, updatedAt: nowIso } },
    { upsert: true }
  );

  // 3. Sync 5 structured product lines into `products` catalog and retire obsolete single row
  const syncRes = await syncSalesSettingsProductsToCatalog(
    db,
    'seyu',
    tenantId,
    nextSettings.products,
    'EUR'
  );
  const retireRes = await db.collection(PRODUCTS_COLLECTION).updateMany(
    {
      brand: 'seyu',
      tenantId,
      name: 'SelfieCAM and digital fan engagement tools',
      active: { $ne: false },
    },
    { $set: { active: false, updatedAt: nowIso } }
  );

  // 4. Upsert Seyu discovery & enrichment prompts for both `seyu` and `default` tenantIds
  let promptsUpdated = 0;
  for (const promptTenant of Array.from(new Set(['seyu', tenantId]))) {
    await db.collection('prompts').updateOne(
      { brand: 'seyu', tenantId: promptTenant, type: 'discovery' },
      {
        $set: {
          brand: 'seyu',
          tenantId: promptTenant,
          type: 'discovery',
          content: SEYU_DISCOVERY_PROMPT,
          source: 'mongodb',
          updatedAt: nowIso,
        },
      },
      { upsert: true }
    );
    promptsUpdated++;

    await db.collection('prompts').updateOne(
      { brand: 'seyu', tenantId: promptTenant, type: 'enrichment' },
      {
        $set: {
          brand: 'seyu',
          tenantId: promptTenant,
          type: 'enrichment',
          content: SEYU_ENRICHMENT_PROMPT,
          source: 'mongodb',
          updatedAt: nowIso,
        },
      },
      { upsert: true }
    );
    promptsUpdated++;
  }

  // 5. Non-destructively seed Seyu battlecards ($setOnInsert by competitorName)
  const forbiddenTerms = await getForbiddenTermsFor('seyu');
  let battlecardsSeeded = 0;
  const nowDate = new Date(nowIso);
  for (const seed of SEYU_STARTER_BATTLECARDS) {
    const errors = validateBattlecardPayload(seed, 'seyu', forbiddenTerms);
    if (errors.length > 0) {
      throw new Error(`Invalid Seyu battlecard "${seed.competitorName}": ${errors.join('; ')}`);
    }
    const res = await db.collection('battlecards').updateOne(
      { brand: 'seyu', tenantId, competitorName: seed.competitorName },
      {
        $setOnInsert: {
          tenantId,
          brand: 'seyu',
          competitorName: seed.competitorName.trim(),
          positioningSummary: seed.positioningSummary.trim(),
          proofPoints: normalizeProofPoints(seed.proofPoints),
          objections: normalizeObjections(seed.objections),
          tags: normalizeTags(seed.tags),
          createdAt: nowDate,
          updatedAt: nowDate,
        },
      },
      { upsert: true }
    );
    if (res.upsertedCount > 0) {
      battlecardsSeeded++;
    }
  }

  return {
    brandUpdated,
    settingsUpdated: true,
    preservedAssignedUsersCount: nextSettings.assignedUserIds?.length ?? 0,
    preservedContactPerson: Boolean(nextSettings.contactPerson),
    catalogSync: {
      created: syncRes.created,
      updated: syncRes.updated,
      deactivatedLegacy: retireRes.modifiedCount || 0,
    },
    promptsUpdated,
    battlecardsSeeded,
  };
}
