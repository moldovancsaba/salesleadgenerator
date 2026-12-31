import type { Db } from 'mongodb';
import type { BrandRecord } from '@/app/lib/brand-constants';
import { LANDING_THEME_PRESETS } from '@/lib/theme/landing-page-presets';
import type { LandingPageRecord } from '@/lib/landing-page-schema';
import { ensureLandingPagesIndexes, LANDING_PAGES_COLLECTION } from '@/lib/landing-page-store';

export const CSAKEGYMENET_SLUG = 'csakegymenet';
export const CSAKEGYMENET_LABEL = 'Csak egy menet';
export const CSAKEGYMENET_OWNER_EMAIL = 'moldovancsaba@gmail.com';
export const CSAKEGYMENET_CLIENT_EMAIL = 'dechertaron@gmail.com';

export function buildCsakegymenetBrandRecord(now: string): BrandRecord {
  return {
    slug: CSAKEGYMENET_SLUG,
    label: CSAKEGYMENET_LABEL,
    dbCollection: 'csakegymenet_leads',
    apiPrefix: '/api/leads',
    currency: 'EUR',
    aliases: ['csakegymenet', 'dechertaron'],
    ownNameTerms: ['csakegymenet', 'csak egy menet', 'dechertaron', 'dechert áron'],
    forecastModel: 'dealSizeBand',
    fromEmail: 'csakegymenet@haho.ai',
    needsLeadGeneration: false,
    needsEnrichment: false,
    createdAt: now,
    createdBy: CSAKEGYMENET_OWNER_EMAIL,
    updatedAt: now,
  };
}

export function buildCsakegymenetLandingPages(
  now: string
): Array<Omit<LandingPageRecord, 'id' | '_id' | 'viewsCount' | 'submissionsCount' | 'createdAt'>> {
  return [
    {
      brand: CSAKEGYMENET_SLUG,
      tenantId: 'default',
      slug: 'feliratkozas',
      title: 'Csak egy menet — Feliratkozás az új írásokra',
      description: 'Dechert Áron személyes és szakmai oldala — kérj értesítést az új írásokról.',
      published: true,
      blocks: {
        showHeroBanner: false,
        showHeroCopy: true,
        showBullets: true,
        showDigitalPasses: false,
        showCalendarInvite: false,
        showTermsModal: false,
        showFooterDisclaimer: true,
      },
      heroHeadline: 'Értesítést kérek az új írásokról',
      heroSubheadline:
        'Csak egy menet — Dechert Áron személyes és szakmai történetei életről, változásról, közösségekről és lehetőségekről.',
      bodyBullets: [
        'Új személyes és szakmai írások közvetlenül az e-mail fiókodba',
        'Nincs reklám és nincs felesleges zaj — csak akkor írok, ha valódi mondanivalóm van',
        'Egyetlen kattintással bármikor leiratkozhatsz',
      ],
      ctaButtonText: 'Feliratkozom',
      fields: [
        {
          id: 'first_name',
          leadProperty: 'contact_first_name',
          label: 'Neved / Megszólítás',
          placeholder: 'Pl. Anna',
          type: 'text',
          required: true,
        },
        {
          id: 'email',
          leadProperty: 'contact_email',
          label: 'E-mail címed',
          placeholder: 'pelda@email.hu',
          type: 'email',
          required: true,
        },
        {
          id: 'newsletter_consent',
          leadProperty: 'custom_consent_checkbox',
          label:
            'Kérek e-mail értesítést az új írásokról és közösségi kezdeményezésekről (hírlevél feliratkozás — bármikor egy kattintással leiratkozhatok).',
          type: 'checkbox',
          required: true,
          defaultValue: true,
        },
      ],
      design: LANDING_THEME_PRESETS.dark_emerald,
      footerDisclaimer:
        'Adataidat kizárólag a Csak egy menet értesítéseinek elküldésére használjuk, harmadik félnek nem adjuk át, és minden levél alján egyetlen kattintással leiratkozhatsz.',
      successTitle: 'Köszönöm, hogy feliratkoztál!',
      successMessage:
        'Küldtem egy visszaigazoló e-mailt a megadott címre. Hamarosan jelentkezem a következő írással.',
      confirmationEmail: {
        enabled: true,
        subject: 'Köszönöm, hogy feliratkoztál — Csak egy menet',
        greetingPrefix: 'Szia',
        bodyBeforeCta:
          'Köszönöm, hogy feliratkoztál a Csak egy menet értesítéseire!\n\nAmikor új személyes történetet vagy szakmai gondolatot teszek közzé a csakegymenet.hu oldalon, itt fogok szólni neked.\n\nAddig is a legutóbbi két írásomat bármikor elolvashatod az oldalon:\n• II. Csak egy menet — Batmannek kell lennem? (https://csakegymenet.hu/articles/csak-egy-menet-2-batmannek-kell-lennem.html)\n• Előjáték – 1. rész (https://csakegymenet.hu/articles/csak-egy-menet-elojatek-1.html)\n\nBarátsággal,\nDechert Áron',
      },
      updatedAt: now,
    },
    {
      brand: CSAKEGYMENET_SLUG,
      tenantId: 'default',
      slug: 'kapcsolodas',
      title: 'Csak egy menet — Kapcsolódj be',
      description:
        'Szakmai együttműködés, tudásmegosztás, partnerség vagy személyes üzenet Dechert Áronnak.',
      published: true,
      blocks: {
        showHeroBanner: false,
        showHeroCopy: true,
        showBullets: true,
        showDigitalPasses: false,
        showCalendarInvite: false,
        showTermsModal: false,
        showFooterDisclaimer: true,
      },
      heroHeadline: 'Legyél részese a válasznak',
      heroSubheadline:
        'Ha hozzátennéd a tudásodat, tapasztalatodat, kapcsolataidat vagy gondolataidat a közös ügyekhez — vagy egyszerűen írnál az olvasottak kapcsán —, itt közvetlenül elérsz.',
      bodyBullets: [
        'Hátrányos helyzetű gyermekek és fiatalok innovatív humánfejlesztése',
        'Megváltozott munkaképességű emberek foglalkoztatási és rehabilitációs rendszere',
        'Hétköznapi működésből kiinduló egészségügyi prevenció és egészségfejlesztés',
      ],
      ctaButtonText: 'Üzenet küldése',
      fields: [
        {
          id: 'first_name',
          leadProperty: 'contact_first_name',
          label: 'Neved',
          placeholder: 'Teljes neved',
          type: 'text',
          required: true,
        },
        {
          id: 'email',
          leadProperty: 'contact_email',
          label: 'E-mail címed',
          placeholder: 'pelda@email.hu',
          type: 'email',
          required: true,
        },
        {
          id: 'org_or_role',
          leadProperty: 'contact_title',
          label: 'Szervezet vagy szerepkör (nem kötelező)',
          placeholder: 'Pl. szakember, intézmény, vállalati partner, olvasó',
          type: 'text',
          required: false,
        },
        {
          id: 'topic',
          leadProperty: 'sport_or_sector',
          label: 'Melyik témához kapcsolódnál?',
          type: 'select',
          required: true,
          options: [
            'Hátrányos helyzetű gyermekek és fiatalok humánfejlesztése',
            'Megváltozott munkaképességű emberek rehabilitációja és foglalkoztatása',
            'Egészségügyi prevenció és hétköznapi egészségfejlesztés',
            'Személyes visszajelzés / gondolat az írásokhoz',
          ],
        },
        {
          id: 'message',
          leadProperty: 'message',
          label: 'Üzeneted, ötleted vagy felajánlásod',
          placeholder:
            'Írd le röviden, miben és hogyan tudnánk együtt gondolkodni vagy dolgozni…',
          type: 'textarea',
          required: true,
        },
        {
          id: 'newsletter_consent',
          leadProperty: 'custom_consent_checkbox',
          label: 'Az új írásokról is kérek e-mail értesítést (hírlevél feliratkozás).',
          type: 'checkbox',
          required: false,
          defaultValue: false,
        },
      ],
      design: LANDING_THEME_PRESETS.dark_emerald,
      footerDisclaimer:
        'Üzeneted közvetlenül a Csak egy menet felületére érkezik. Adataidat bizalmasan, kizárólag a kapcsolatfelvételhez és — ha bejelölted — az új írásokról szóló értesítésekhez kezeljük.',
      successTitle: 'Köszönöm az üzenetedet!',
      successMessage:
        'Megkaptam a megkeresésedet, és küldtem róla egy visszaigazolást e-mailben.',
      confirmationEmail: {
        enabled: true,
        subject: 'Köszönöm, hogy írtál — Csak egy menet',
        greetingPrefix: 'Szia',
        bodyBeforeCta:
          'Köszönöm, hogy írtál és bekapcsolódtál a közös gondolkodásba!\n\nAz üzeneted megérkezett hozzám — amint tudom, elolvasom és jelentkezem.\n\nBarátsággal,\nDechert Áron\nhttps://csakegymenet.hu',
      },
      updatedAt: now,
    },
  ];
}

export interface OnboardCsakegymenetResult {
  slug: string;
  label: string;
  landingPages: string[];
  adminUsersMatched: number;
  overwriteLandingCopy: boolean;
}

export async function onboardCsakegymenetWorkspace(
  db: Db,
  options?: { overwriteLandingCopy?: boolean; now?: string }
): Promise<OnboardCsakegymenetResult> {
  const now = options?.now || new Date().toISOString();
  const overwriteLandingCopy = options?.overwriteLandingCopy === true;
  const record = buildCsakegymenetBrandRecord(now);
  const { createdAt, createdBy, ...mutableBrand } = record;

  await db.collection('brands').updateOne(
    { slug: CSAKEGYMENET_SLUG },
    {
      $set: mutableBrand,
      $setOnInsert: { createdAt, createdBy },
    },
    { upsert: true }
  );

  await db.collection('company_settings').updateOne(
    { brand: CSAKEGYMENET_SLUG, tenantId: 'default' },
    {
      $set: {
        brand: CSAKEGYMENET_SLUG,
        tenantId: 'default',
        companyName: 'Csak egy menet — Dechert Áron',
        contactPerson: 'Dechert Áron',
        website: 'https://csakegymenet.hu',
        mainIndustry: 'Community & Social Development Platform',
        currency: 'EUR',
        inboundFormSlug: CSAKEGYMENET_SLUG,
        defaultDealOwnerEmail: CSAKEGYMENET_OWNER_EMAIL,
        inboxSettings: {
          includeAssignedLeadThreads: true,
          includeCcThreads: true,
          onlyLeadCorrespondence: true,
        },
        updatedAt: now,
      },
      $setOnInsert: {
        customerTypes: [],
        customerTypesOther: '',
        products: [],
        competitors: [],
        createdAt: now,
      },
    },
    { upsert: true }
  );

  const ssoRes = await db.collection('sso_user_access').updateMany(
    {
      $or: [
        { email: { $in: [CSAKEGYMENET_OWNER_EMAIL, CSAKEGYMENET_CLIENT_EMAIL] } },
        { aliases: { $in: [CSAKEGYMENET_OWNER_EMAIL, CSAKEGYMENET_CLIENT_EMAIL] } },
      ],
    },
    {
      $set: {
        [`orgAccess.${CSAKEGYMENET_SLUG}`]: 'admin',
        updatedAt: now,
      },
    }
  );

  await ensureLandingPagesIndexes(db);
  const pages = buildCsakegymenetLandingPages(now);
  for (const page of pages) {
    if (overwriteLandingCopy) {
      await db.collection(LANDING_PAGES_COLLECTION).updateOne(
        { brand: CSAKEGYMENET_SLUG, slug: page.slug, tenantId: 'default' },
        {
          $set: page,
          $setOnInsert: { viewsCount: 0, submissionsCount: 0, createdAt: now },
        },
        { upsert: true }
      );
    } else {
      await db.collection(LANDING_PAGES_COLLECTION).updateOne(
        { brand: CSAKEGYMENET_SLUG, slug: page.slug, tenantId: 'default' },
        {
          $setOnInsert: {
            ...page,
            viewsCount: 0,
            submissionsCount: 0,
            createdAt: now,
          },
        },
        { upsert: true }
      );
    }
  }

  return {
    slug: CSAKEGYMENET_SLUG,
    label: CSAKEGYMENET_LABEL,
    landingPages: pages.map((p) => `/landing/${CSAKEGYMENET_SLUG}/${p.slug}`),
    adminUsersMatched: ssoRes.matchedCount,
    overwriteLandingCopy,
  };
}
