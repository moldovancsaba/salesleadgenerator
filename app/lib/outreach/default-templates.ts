export type OutreachTemplate = {
  id: string;
  name: string;
  channel: 'email' | 'linkedin';
  industry: string;
  subject?: string;
  body: string;
  variables: string[];
  // Required merge fields that must be populated before send (issue #241).
  requiredFields?: string[];
  required_fields?: string[];
  // Free-form, multi-valued classification beyond `industry` — persona, deal
  // stage, competitor mention, etc. Same shape as Lead.tags (issue #64).
  tags?: string[];
  // Document library attachment references (issue #243).
  documentIds?: string[];
  // Brand partitioning (issue #249) — prevents cross-brand template bleed.
  brand?: string;
};

export const DEFAULT_OUTREACH_TEMPLATES: OutreachTemplate[] = [
  // --- Sport Listing Templates (formerly cogmap, issue 373) ---
  {
    id: 'academy-email-intro',
    name: 'Academy — Sport Listing & Performance Intro',
    brand: 'sport-listing',
    channel: 'email',
    industry: 'Academy',
    subject: 'Directory visibility & performance insights for {entity_name}',
    body: `Hi {contact_name},

I wanted to reach out because we are already helping academies like yours grow visibility and measure the skills that separate good players from elite performers.

For {entity_name}, I see real potential in showcasing your academy on Sport Listing alongside actionable performance insights for coaches and players during training and matches.

Would you be open to a short call to see how this could fit your academy program?

Best,`,
    variables: ['entity_name', 'contact_name', 'value_proposition'],
    tags: ['academy', 'sport_listing', 'directory', 'performance'],
  },
  {
    id: 'academy-linkedin-connect',
    name: 'Academy — LinkedIn Connection',
    brand: 'sport-listing',
    channel: 'linkedin',
    industry: 'Academy',
    body: `Hi {contact_name}, I came across {entity_name} and was impressed by your work. Through Sport Listing, we help academies showcase their programs and connect coaches and athletes with modern performance tools. Would love to connect and share how it could apply to your program.`,
    variables: ['entity_name', 'contact_name', 'value_proposition'],
    tags: ['academy', 'sport_listing', 'directory'],
  },
  {
    id: 'federation-email-intro',
    name: 'Federation — Program & Directory Overview',
    brand: 'sport-listing',
    channel: 'email',
    industry: 'Federation',
    subject: 'Scaling Sport Listing visibility across {entity_name}',
    body: `Hi {contact_name},

Federations like {entity_name} have a unique challenge: connecting member clubs, venues, and age-group programs under one discoverable ecosystem.

Sport Listing provides a centralized directory and performance layer that scales from grassroots academies to national programs.

If that sounds useful for {entity_name}, I’d love to walk you through it.

Best,`,
    variables: ['entity_name', 'contact_name', 'value_proposition'],
    tags: ['federation', 'sport_listing', 'directory'],
  },
  {
    id: 'club-email-intro',
    name: 'Club — Sport Listing Partnership',
    brand: 'sport-listing',
    channel: 'email',
    industry: 'Club',
    subject: 'Featuring {entity_name} on Sport Listing',
    body: `Hi {contact_name},

We help sports clubs like {entity_name} showcase their facilities, programs, and athlete development offerings to players, families, and partners through Sport Listing.

I’d love to show you how this could integrate with what you’re already doing this season.

Best,`,
    variables: ['entity_name', 'contact_name', 'value_proposition'],
    tags: ['club', 'sport_listing', 'performance'],
  },
  {
    id: 'club-linkedin-connect',
    name: 'Club — LinkedIn Connection',
    brand: 'sport-listing',
    channel: 'linkedin',
    industry: 'Club',
    body: `Hi {contact_name}, I came across {entity_name} and was impressed by your club. We help sports organizations showcase their clubs and programs on Sport Listing while equipping coaches with modern performance insights. Would love to connect.`,
    variables: ['entity_name', 'contact_name', 'value_proposition'],
    tags: ['club', 'sport_listing', 'performance'],
  },

  // --- Seyu Fan Engagement & Stadium Activation Templates ---
  {
    id: 'seyu-club-fan-engagement',
    name: 'Club — Matchday Fan Engagement',
    brand: 'seyu',
    channel: 'email',
    industry: 'Club',
    subject: 'Boosting fan engagement & partner revenue at {entity_name}',
    body: `Hi {contact_name},

I wanted to reach out because we help sports clubs and arenas amplify matchday excitement by putting real-time fan selfies on stadium big screens and digital LED boards.

For {entity_name}, our fan engagement platform turns every match into an interactive branded experience that generates high-value inventory for sponsors while capturing authenticated fan data.

Would you be open to a quick call to explore how this could drive fan engagement and sponsorship value for {entity_name}?

Best,`,
    variables: ['entity_name', 'contact_name', 'value_proposition'],
    tags: ['fan_engagement', 'stadium', 'sponsorship', 'club'],
  },
  {
    id: 'seyu-arena-sponsorship-activation',
    name: 'Arena & Club — Sponsored Fan Moments',
    brand: 'seyu',
    channel: 'email',
    industry: 'Arena',
    subject: 'New commercial inventory for {entity_name} partners',
    body: `Hi {contact_name},

Leading venues and clubs use Seyu to monetize fan moments by connecting in-venue LED boards and live broadcasts with branded fan celebrations.

For {entity_name}, this delivers a measurable, premium sponsorship activation channel that partners love — driving engagement both in the arena and across social channels.

Could we schedule a 15-minute intro to share a few case studies from similar partner activations?

Best,`,
    variables: ['entity_name', 'contact_name', 'value_proposition'],
    tags: ['sponsorship', 'commercial', 'arena', 'activation'],
  },
  {
    id: 'seyu-linkedin-connect',
    name: 'Club & Federation — LinkedIn Connect',
    brand: 'seyu',
    channel: 'linkedin',
    industry: 'Club',
    body: `Hi {contact_name}, I noticed your commercial and fan experience work at {entity_name}. We help clubs and venues monetize matchday fan engagement through branded stadium LED activations and social fan campaigns. Would love to connect and share some results.`,
    variables: ['entity_name', 'contact_name', 'value_proposition'],
    tags: ['fan_engagement', 'commercial', 'club'],
  },
  {
    id: 'seyu-sponsor-brand-activation',
    name: 'Sponsor & Brand — Sponsorship 2.0 & 1st-Party Fan Data',
    brand: 'seyu',
    channel: 'email',
    industry: 'Sponsor',
    subject: 'Turning sports sponsorships into measurable 1st-party leads for {entity_name}',
    body: `Hi {contact_name},

Traditional stadium LED boards and broadcast logos struggle with banner blindness and offer limited direct attribution for consumer brands.

With Seyu ("Together for Victory!"), brands like {entity_name} sponsor real-time, moderated fan selfie and digital cheer moments across stadium giant screens, live broadcasts, and social channels — capturing ~93% GDPR-compliant 1st-party marketing opt-ins and direct promo redemptions without requiring a multi-year rights commitment.

Would you be open to a 15-minute call to see case studies from comparable brand activations across European football, basketball, and live tournaments?

Best,`,
    variables: ['entity_name', 'contact_name', 'value_proposition'],
    tags: ['sponsorship', 'brand_activation', 'first_party_data', 'sponsor'],
  },
  {
    id: 'seyu-federation-event-activation',
    name: 'Federation & Event — Multi-Venue Live Screen & Fan Data',
    brand: 'seyu',
    channel: 'email',
    industry: 'Federation',
    subject: 'Connecting in-arena & remote fans across {entity_name} events',
    body: `Hi {contact_name},

International federations and tournament organisers use Seyu to unite in-venue crowds and remote viewers on arena giant screens, pitch-side LEDs, and OTT streams via a zero-download QR / Smart URL journey backed by real-time AI and human moderation.

For {entity_name}, Seyu deploys across existing venue AV infrastructure with zero hardware capex — unlocking co-branded sponsor inventory and consented 1st-party supporter data across every matchday or full-day festival.

Could we schedule a brief intro to walk through how we execute multi-venue championships and national team fixtures?

Best,`,
    variables: ['entity_name', 'contact_name', 'value_proposition'],
    tags: ['federation', 'event_organiser', 'fan_engagement', 'first_party_data'],
  },

  // --- DVSC Commercial Sponsorship & Hospitality Templates ---
  {
    id: 'dvsc-partner-sponsorship',
    name: 'Sponsorship — Commercial Partnership Intro',
    brand: 'dvsc',
    channel: 'email',
    industry: 'Corporate',
    subject: 'Partnership opportunity with DVSC for {entity_name}',
    body: `Hi {contact_name},

I’m reaching out on behalf of DVSC to explore commercial partnership opportunities tailored to {entity_name}.

As one of the region’s premier football clubs, DVSC offers high-visibility brand exposure across matchday stadium LED, digital broadcast, VIP hospitality, and regional fan community activations.

Would you be available for a short conversation this week to discuss how a partnership could support {entity_name}’s regional and national business objectives?

Best,`,
    variables: ['entity_name', 'contact_name', 'value_proposition'],
    tags: ['sponsorship', 'commercial', 'corporate', 'partner'],
  },
  {
    id: 'dvsc-hospitality-vip',
    name: 'Hospitality — VIP Matchday Experience',
    brand: 'dvsc',
    channel: 'email',
    industry: 'Corporate',
    subject: 'VIP Matchday Hospitality for {entity_name}',
    body: `Hi {contact_name},

We are pleased to introduce DVSC’s premium VIP hospitality packages for the upcoming season, designed specifically for corporate networking and client entertainment.

Nagyerdei Stadium provides private skyboxes and VIP club lounges tailored for hosting key clients and team events during major league matches.

Could we set up a brief chat to review hospitality options that fit {entity_name}’s schedule?

Best,`,
    variables: ['entity_name', 'contact_name', 'value_proposition'],
    tags: ['hospitality', 'vip', 'corporate', 'networking'],
  },
  {
    id: 'dvsc-linkedin-connect',
    name: 'Corporate — LinkedIn Connect',
    brand: 'dvsc',
    channel: 'linkedin',
    industry: 'Corporate',
    body: `Hi {contact_name}, I saw your work with {entity_name} and wanted to connect regarding DVSC commercial partnerships and regional corporate collaboration opportunities.`,
    variables: ['entity_name', 'contact_name', 'value_proposition'],
    tags: ['sponsorship', 'corporate'],
  },
  // --- Racket.land Digital Services & Venue Directory Outreach Templates ---
  {
    id: 'racket-land-directory-showcase',
    name: 'Racket Venue — Directory Listing & Digital Showcase',
    brand: 'racket-land',
    channel: 'email',
    industry: 'Racket Sports Venue',
    subject: 'Showcasing {entity_name} on Racket.land directory',
    body: `Hi {contact_name},

I’m reaching out from Racket.land (https://racket.land), the premier global directory and digital platform for racket sports venues (tennis, padel, pickleball, and squash).

We’ve featured {entity_name} in our venue index to help local players discover your courts, leagues, and coaching programs. Our digital showcase provides online verification, player reviews, and direct booking links.

Would you be open to a quick call to ensure your venue profile, court details, and booking links are fully up to date?

Best regards,
Racket.land Team`,
    variables: ['entity_name', 'contact_name', 'country', 'region'],
    tags: ['racket', 'directory', 'listing', 'digital-services'],
  },
  {
    id: 'racket-land-saas-booking',
    name: 'Racket Club — Digital Court Booking & Venue Operations SaaS',
    brand: 'racket-land',
    channel: 'email',
    industry: 'Racket Sports Venue',
    subject: 'Streamlining online court reservations & player retention at {entity_name}',
    body: `Hi {contact_name},

I’m reaching out from Racket.land (https://racket.land). We provide dedicated digital infrastructure and online court management software for tennis, padel, and pickleball clubs.

For {entity_name}, our digital platform automates player court bookings, processes online payments, manages memberships, and boosts off-peak court occupancy without transaction friction.

Would you be open to a 10-minute demo to see how modern racket venues are growing member engagement with our digital tools?

Best regards,
Racket.land Partnerships Team`,
    variables: ['entity_name', 'contact_name', 'country'],
    tags: ['racket', 'saas', 'booking', 'digital-services', 'tennis', 'padel', 'pickleball'],
  },
  {
    id: 'racket-land-federation-tournaments',
    name: 'Federation & Organizer — Digital Tournament & Rating Infrastructure',
    brand: 'racket-land',
    channel: 'email',
    industry: 'Federation & Association',
    subject: 'Digital tournament & player rating platform for {entity_name}',
    body: `Hi {contact_name},

Racket.land provides modern digital infrastructure for racket sports federations, leagues, and tournament organizers across tennis, padel, and pickleball.

Our digital platform powers automated tournament brackets, live scoring, sanctioned player rankings, and venue scheduling across affiliated clubs.

I’d love to share how we can support {entity_name} in digitizing your competitive circuits and member services.

Best regards,
Racket.land Federation Services`,
    variables: ['entity_name', 'contact_name'],
    tags: ['federation', 'tournaments', 'digital-infrastructure', 'ratings'],
  },
  {
    id: 'racket-land-quick-connect',
    name: 'Racket Venue — Quick Digital Connect',
    brand: 'racket-land',
    channel: 'linkedin',
    industry: 'Racket Sports Facility',
    body: `Hi {contact_name}, noticed your courts at {entity_name}. At Racket.land (https://racket.land), we help tennis, padel, and pickleball venues boost court bookings and player discovery with modern digital tools. Would love to connect!`,
    variables: ['entity_name', 'contact_name'],
    tags: ['racket', 'quick-connect', 'digital-services'],
  },
  // Backward compatibility templates for padel-africa slug
  {
    id: 'padel-africa-saas-booking',
    name: 'Racket.land — Court Booking & Digital Services',
    brand: 'padel-africa',
    channel: 'email',
    industry: 'Sports Facility',
    subject: 'Automating court bookings & player retention at {entity_name}',
    body: `Hi {contact_name},

I’m reaching out from Racket.land (https://racket.land). We work with racket sports venues and padel clubs to provide online court reservations, digital venue showcase, and club management software.

For {entity_name}, our platform eliminates double-bookings, processes online payments, and fills off-peak court hours automatically.

Would you be open to a 10-minute demo to see how clubs in your region are growing court utilization with Racket.land?

Best regards,
Racket.land Team`,
    variables: ['entity_name', 'contact_name', 'country', 'region'],
    tags: ['racket', 'saas', 'booking', 'digital'],
  },
  {
    id: 'padel-africa-court-expansion',
    name: 'Racket.land — Venue Digital Directory & Listing Showcase',
    brand: 'padel-africa',
    channel: 'email',
    industry: 'Sports Facility',
    subject: 'Featuring {entity_name} on Racket.land directory',
    body: `Hi {contact_name},

We feature premier racket sports venues on Racket.land (https://racket.land) to connect clubs like {entity_name} with active tennis, padel, and pickleball players.

Our digital listing showcase provides player discovery, direct booking integration, and tournament promotion.

Could we schedule a quick call this week to review your venue listing?

Best regards,
Racket.land Team`,
    variables: ['entity_name', 'contact_name', 'country'],
    tags: ['racket', 'directory', 'digital-services'],
  },
  {
    id: 'padel-africa-whatsapp-quick',
    name: 'Racket.land — Quick Outreach',
    brand: 'padel-africa',
    channel: 'linkedin',
    industry: 'Sports Facility',
    body: `Hi {contact_name}, noticed your courts at {entity_name}. At Racket.land (https://racket.land), we help racket venues boost court occupancy and player discovery with modern digital services. Would love to connect!`,
    variables: ['entity_name', 'contact_name'],
    tags: ['racket', 'quick-connect'],
  },
  // --- EGM Studio Outreach Templates ---
  {
    id: 'egm-interactive-production',
    name: 'EGM Studio — Interactive Creative Production & Spatial Installations',
    brand: 'egm',
    channel: 'email',
    subject: 'Interactive Experience Production & Creative Engineering for {entity_name}',
    industry: 'Interactive & Experiential',
    body: `Hi {contact_name},

I’m reaching out from EGM Studio. We collaborate with leading creative agencies and global brands to engineer high-impact interactive installations, digital-physical activations, and real-time media experiences.

Seeing your recent campaigns at {entity_name}, I wanted to share a few rapid prototypes and custom creative technology setups we’ve delivered for brand experiences.

Would you be open for a brief 10-minute introduction call this week?

Best regards,
EGM Studio Commercial Team`,
    variables: ['entity_name', 'contact_name'],
    tags: ['egm', 'interactive', 'production', 'creative-tech', 'experiential'],
  },
  {
    id: 'egm-quick-connect',
    name: 'EGM Studio — Quick Connect Outreach',
    brand: 'egm',
    channel: 'linkedin',
    industry: 'Creative Technology',
    body: `Hi {contact_name}, loved your creative work at {entity_name}. At EGM Studio, we build custom interactive media, real-time spatial installations, and experiential prototypes for innovative brand campaigns. Would love to connect and share some of our latest project reels!`,
    variables: ['entity_name', 'contact_name'],
    tags: ['egm', 'quick-connect', 'creative-tech'],
  },
];

export function getDefaultOutreachTemplates(brand?: string): OutreachTemplate[] {
  if (!brand) return DEFAULT_OUTREACH_TEMPLATES;
  const normalized = brand.trim().toLowerCase() === 'cogmap' ? 'sport-listing' : brand.trim().toLowerCase();
  return DEFAULT_OUTREACH_TEMPLATES.filter((t) => !t.brand || t.brand === normalized);
}

export function interpolate(template: string, lead: Record<string, any>): string {
  if (!template) return '';
  // Support both direct lead fields and canonical/alias tokens (issue #241).
  const context: Record<string, string> = {};
  for (const [k, v] of Object.entries(lead)) {
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      context[k.toLowerCase()] = String(v);
      context[k] = String(v);
    }
  }

  // Populate standard contact/company tokens if available
  if (lead.contacts && Array.isArray(lead.contacts)) {
    const dm = lead.contacts.find((c: any) => c && c.isDecisionMaker === true) || lead.contacts[0];
    if (dm) {
      if (!context.contact_name && dm.name) context.contact_name = dm.name;
      if (!context.first_name && dm.firstName) context.first_name = dm.firstName;
      if (!context.last_name && dm.lastName) context.last_name = dm.lastName;
      if (!context.email && dm.email) context.email = dm.email;
      if (!context.job_title && (dm.title || dm.role)) context.job_title = dm.title || dm.role;
    }
  }

  // Derive first/last name from contact_name if still missing
  if (context.contact_name && (!context.first_name || !context.last_name)) {
    const parts = context.contact_name.trim().split(/\s+/);
    if (!context.first_name && parts[0]) context.first_name = parts[0];
    if (!context.last_name && parts.length > 1) context.last_name = parts.slice(1).join(' ');
  }

  if (lead.entity_name && !context.company_name) context.company_name = lead.entity_name;
  if (lead.company && !context.company_name) context.company_name = lead.company;

  // First pass: replace {token}, {{token}}, {{.token}} using canonical rules
  const tokenRegex = /(?:\{\{\.([a-zA-Z0-9_.-]+)\}\}|\{\{([a-zA-Z0-9_.-]+)\}\}|\{([a-zA-Z0-9_.-]+)\})/g;
  let text = template.replace(tokenRegex, (match, goToken, dblToken, sglToken) => {
    const rawToken = goToken || dblToken || sglToken;
    if (!rawToken) return match;
    const lower = rawToken.trim().toLowerCase();
    if (context[lower] !== undefined && context[lower] !== '') return context[lower];
    if (context[rawToken] !== undefined && context[rawToken] !== '') return context[rawToken];
    return match;
  });

  // Second pass: fallback for any remaining exact {key} matches in lead
  for (const [key, value] of Object.entries(lead)) {
    const safeValue = typeof value === 'string' ? value : String(value ?? '');
    text = text.replace(new RegExp(`\\{${key}\\}`, 'g'), safeValue);
  }

  return text;
}

