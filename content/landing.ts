export interface LandingFeature {
  id: string;
  title: string;
  description: string;
  iconName: string;
}

export interface LandingValuePillar {
  title: string;
  lead: string;
  body: string;
}

export interface LandingMetric {
  value: string;
  label: string;
}

export interface LandingWorkflowStep {
  step: string;
  title: string;
  description: string;
}

export interface LandingPricingTier {
  id: string;
  name: string;
  price: string;
  cadence: string;
  tagline: string;
  highlighted?: boolean;
  features: string[];
  ctaLabel: string;
  ctaHref: string;
}

export interface LandingFaqItem {
  question: string;
  answer: string;
}

export interface HeroPreviewDeal {
  org: string;
  packageLabel: string;
  tag: 'New' | 'Hot' | 'Signed';
  ownerInitials: string;
}

export interface HeroPreviewColumn {
  title: string;
  count: number;
  deals: HeroPreviewDeal[];
}

export interface LandingContent {
  meta: {
    title: string;
    description: string;
  };
  navigation: {
    brandName: string;
    links: Array<{ label: string; href: string }>;
    signInLabel: string;
    dashboardLabel: string;
    ctaLabel: string;
    ctaHref: string;
  };
  hero: {
    title: string;
    subtitle: string;
    primaryCta: { label: string; href: string };
    secondaryCta: { label: string; href: string };
    dashboardCta: { label: string; href: string };
    worksWithNote: string;
    preview: {
      boardTitle: string;
      forecastLabel: string;
      columns: HeroPreviewColumn[];
    };
  };
  metrics: LandingMetric[];
  workflow: {
    sectionLabel: string;
    sectionTitle: string;
    sectionSubtitle: string;
    steps: LandingWorkflowStep[];
  };
  features: {
    sectionLabel: string;
    sectionTitle: string;
    sectionSubtitle: string;
    items: LandingFeature[];
  };
  valuePillars: {
    sectionLabel: string;
    sectionTitle: string;
    sectionSubtitle: string;
    pillars: LandingValuePillar[];
  };
  pricing: {
    sectionLabel: string;
    sectionTitle: string;
    sectionSubtitle: string;
    mostPopularTag: string;
    tiers: LandingPricingTier[];
  };
  faq: {
    sectionLabel: string;
    sectionTitle: string;
    sectionSubtitle: string;
    items: LandingFaqItem[];
  };
  ctaBanner: {
    title: string;
    subtitle: string;
    primaryCta: { label: string; href: string };
    contactEmailPlaceholder: string;
  };
  footer: {
    copyright: string;
    links: Array<{ label: string; href: string }>;
  };
}

const DEMO_MAILTO = 'mailto:salesleadgenerator@haho.ai?subject=Book%20a%20demo%20%E2%80%94%20Sales%20Lead%20Generator';

export const LANDING_CONTENT: LandingContent = {
  meta: {
    title: 'Sales Lead Generator — Sponsorship & Partner Pipeline for Sports Organisations',
    description:
      'One workspace that finds clubs, federations and sponsors, runs your Gmail follow-ups, and turns replies into signed quotes.',
  },
  navigation: {
    brandName: 'Sales Lead Generator',
    links: [
      { label: 'Product', href: '#product' },
      { label: 'How it works', href: '#how-it-works' },
      { label: 'Pricing', href: '#pricing' },
      { label: 'FAQ', href: '#faq' },
    ],
    signInLabel: 'Login',
    dashboardLabel: 'Open workspace',
    ctaLabel: 'Book a demo',
    ctaHref: DEMO_MAILTO,
  },
  hero: {
    title: 'Find sponsors and partners. Close them faster.',
    subtitle:
      'One workspace that finds clubs, federations and sponsors, runs your Gmail follow-ups, and turns replies into signed quotes.',
    primaryCta: {
      label: 'Book a demo',
      href: DEMO_MAILTO,
    },
    secondaryCta: {
      label: 'See how it works',
      href: '#how-it-works',
    },
    dashboardCta: {
      label: 'Open workspace',
      href: '/today',
    },
    worksWithNote: 'Works with Gmail, HubSpot, Salesforce, Pipedrive and Google Sheets.',
    preview: {
      boardTitle: 'Pipeline',
      forecastLabel: 'Weighted forecast · €148k',
      columns: [
        {
          title: 'Qualified',
          count: 12,
          deals: [
            { org: 'Football club', packageLabel: 'Kit sponsor', tag: 'New', ownerInitials: 'CS' },
            { org: 'National federation', packageLabel: 'Event partner', tag: 'Hot', ownerInitials: 'DB' },
          ],
        },
        {
          title: 'Proposal',
          count: 5,
          deals: [
            { org: 'Padel chain', packageLabel: 'Naming rights', tag: 'Hot', ownerInitials: 'CS' },
            { org: 'Energy brand', packageLabel: 'Sponsor', tag: 'New', ownerInitials: 'DB' },
          ],
        },
        {
          title: 'Won',
          count: 3,
          deals: [
            { org: 'Basketball club', packageLabel: 'Season deal', tag: 'Signed', ownerInitials: 'CS' },
          ],
        },
      ],
    },
  },
  metrics: [
    {
      value: '3,000+',
      label: 'verified sports accounts to start from',
    },
    {
      value: '4',
      label: 'CRMs kept in two-way sync',
    },
    {
      value: '< 24 h',
      label: 'from quote sent to quote signed',
    },
  ],
  workflow: {
    sectionLabel: 'HOW IT WORKS',
    sectionTitle: 'From first research to signed partnership in four clear steps.',
    sectionSubtitle:
      'Built for clubs, federations, event organisers and sports agencies that want more conversations and less spreadsheet work.',
    steps: [
      {
        step: '01',
        title: 'Find the right organisations',
        description:
          'Automated discovery continuously surfaces clubs, federations, venues and corporate sponsors with verified websites and decision-maker contacts.',
      },
      {
        step: '02',
        title: 'Reach out from your own Gmail',
        description:
          'Run personal multi-step email and manual call tasks from your real Google Workspace address. When a prospect replies, follow-ups stop automatically.',
      },
      {
        step: '03',
        title: 'Keep every deal moving',
        description:
          'Move opportunities across your Kanban board, see weighted revenue forecasts in real time, and review meeting notes and next steps in one place.',
      },
      {
        step: '04',
        title: 'Send a quote and get it signed',
        description:
          'Share a clean web link with your sponsorship or commercial package. Partners review line items and sign online without printing or scanning.',
      },
    ],
  },
  features: {
    sectionLabel: 'PRODUCT',
    sectionTitle: 'Everything a commercial sports team uses every day.',
    sectionSubtitle:
      'Six focused tools working from the same clean contact and deal record.',
    items: [
      {
        id: 'discovery',
        title: 'Verified sports & sponsor discovery',
        description:
          'Start with thousands of categorised clubs, federations and brand partners, enriched continuously with verified domains and commercial contacts.',
        iconName: 'IconCompass',
      },
      {
        id: 'gmail-sequences',
        title: 'Personal Gmail follow-ups',
        description:
          'Schedule automated emails, approval drafts and LinkedIn or phone reminders that send from your own mailbox with your live signature.',
        iconName: 'IconSend',
      },
      {
        id: 'pipeline',
        title: 'Calm Kanban & table pipeline',
        description:
          'Track every opportunity from first discovery to signed deal, filter by sport or territory, and see weighted forecast totals at a glance.',
        iconName: 'IconLayoutKanban',
      },
      {
        id: 'quotes',
        title: 'Online proposals & e-signature',
        description:
          'Build clear package proposals in minutes, export PDFs, and let partners sign online from any phone or laptop with a full audit trail.',
        iconName: 'IconFileCheck',
      },
      {
        id: 'events-booking',
        title: 'Event lead forms & booking links',
        description:
          'Capture partner enquiries at tournaments and conferences with instant web forms, consent tracking, digital event passes and Google Meet booking.',
        iconName: 'IconCalendar',
      },
      {
        id: 'crm-sync',
        title: 'Two-way CRM & spreadsheet sync',
        description:
          'Keep Pipedrive, HubSpot, Salesforce and Google Sheets aligned with clean CSV exchange and live activity updates.',
        iconName: 'IconArrowsExchange',
      },
    ],
  },
  valuePillars: {
    sectionLabel: 'PRIVACY & OWNERSHIP',
    sectionTitle: 'Your inbox stays yours.',
    sectionSubtitle:
      'Connect your Google Workspace mailbox without exposing private colleague, board or personal emails to anyone else on the team.',
    pillars: [
      {
        title: 'Strict mailbox isolation',
        lead: 'Only threads with your CRM contacts are shown.',
        body: 'Internal colleague threads, HR messages and private correspondence are skipped before storage. Each representative sees only their own connected mailbox.',
      },
      {
        title: 'Encrypted Google OAuth',
        lead: 'Direct Gmail API sending with AES-256-GCM token protection.',
        body: 'Emails send straight from your real address with full SPF, DKIM and DMARC alignment, and you can disconnect in one click at any time.',
      },
      {
        title: 'Workspace-level separation',
        lead: 'Built for agencies and groups managing multiple rights-holders.',
        body: 'Each club, federation or event workspace keeps its own contacts, pipeline stages, templates and role permissions strictly separated.',
      },
    ],
  },
  pricing: {
    sectionLabel: 'PRICING',
    sectionTitle: 'Simple plans for clubs, federations and agencies.',
    sectionSubtitle:
      'Every plan includes verified lead discovery, personal Gmail sync and multi-CRM import and export.',
    mostPopularTag: 'Most popular',
    tiers: [
      {
        id: 'club',
        name: 'Club & Event',
        price: 'Contact for quote',
        cadence: 'per workspace / month',
        tagline: 'For a single club, tournament or boutique rights-holder.',
        features: [
          '1 workspace with Kanban & Table pipeline',
          'Up to 3 team seats',
          'Personal Gmail & Google Calendar connection',
          'Online proposals with e-signature',
          'HubSpot, Salesforce, Pipedrive & Sheets CSV sync',
        ],
        ctaLabel: 'Book a demo',
        ctaHref: DEMO_MAILTO,
      },
      {
        id: 'federation',
        name: 'Federation & Growth',
        price: 'Contact for quote',
        cadence: 'per workspace / month',
        tagline: 'For commercial teams running active outbound sponsorship campaigns.',
        highlighted: true,
        features: [
          'Continuous background prospect discovery & enrichment',
          'Unlimited seats & team assignment rules',
          'Multi-step outreach sequences with approval drafts',
          'Public inbound lead forms & event QR check-in',
          'Live Pipedrive activity sync & Asana daily tasks',
          'Weighted revenue forecast & movement reports',
        ],
        ctaLabel: 'Book a demo',
        ctaHref: DEMO_MAILTO,
      },
      {
        id: 'agency',
        name: 'Multi-Property Agency',
        price: 'Contact for quote',
        cadence: 'custom annual agreement',
        tagline: 'For sports agencies and groups managing several clubs or properties.',
        features: [
          'Multiple isolated client workspaces under one login',
          'Custom sport, territory & partner research profiles',
          'Workspace-level admin & duplicate review delegation',
          'Scoped API keys & webhook integrations',
          'Dedicated onboarding & priority support',
        ],
        ctaLabel: 'Book a demo',
        ctaHref: DEMO_MAILTO,
      },
    ],
  },
  faq: {
    sectionLabel: 'FAQ',
    sectionTitle: 'Common questions, answered plainly.',
    sectionSubtitle:
      'Everything you need to know about mailbox privacy, CRM sync and onboarding.',
    items: [
      {
        question: 'Can colleagues read my private Gmail messages if I connect my account?',
        answer:
          'No. When you connect Gmail via Google OAuth, our sync filter checks whether a message involves a contact in your workspace. Internal staff emails and personal correspondence are skipped immediately and never stored. Even inside your workspace, mailbox views fail closed to your own account.',
      },
      {
        question: 'Does Sales Lead Generator comply with the Google API Services User Data Policy?',
        answer:
          'Yes. Our use and transfer of information received from Google APIs adheres strictly to the Google API Services User Data Policy, including all Limited Use requirements. We never sell user data, never use Gmail data for advertising, and never train generalised AI models on your mailbox.',
      },
      {
        question: 'We already use Pipedrive, HubSpot or spreadsheets. Do we have to replace them?',
        answer:
          'No. Many teams keep their existing company CRM for board reporting while reps run daily prospecting, Gmail follow-ups and proposals here. Two-way CSV import/export works out of the box for HubSpot, Salesforce, Pipedrive and Google Sheets, plus live Pipedrive activity sync.',
      },
      {
        question: 'How does continuous lead discovery find relevant sponsors and sports organisations?',
        answer:
          'You set your sport, target territories, partner categories and package tiers in Sales Settings. Background discovery agents search and verify real organisations and decision-maker contacts from official websites so fresh prospects arrive in your Discovered column automatically.',
      },
      {
        question: 'How quickly can our team start sending outreach and proposals?',
        answer:
          'Most clubs and agencies launch on the same day: sign in with SSO, connect your Google Workspace mailbox, import your existing contacts or start from our verified sports directory, and launch your first sequence.',
      },
    ],
  },
  ctaBanner: {
    title: 'Ready to fill your sponsorship pipeline?',
    subtitle:
      'See how your club, federation or agency can find verified partners and close deals from one calm workspace.',
    primaryCta: {
      label: 'Book a demo',
      href: DEMO_MAILTO,
    },
    contactEmailPlaceholder: 'salesleadgenerator@haho.ai',
  },
  footer: {
    copyright: '© 2026 Moldován Csaba Kft. · Budapest',
    links: [
      { label: 'Privacy', href: '/privacy' },
      { label: 'Terms', href: '/terms' },
      { label: "What's new", href: '/whats-new' },
      { label: 'Contact', href: DEMO_MAILTO },
    ],
  },
};
