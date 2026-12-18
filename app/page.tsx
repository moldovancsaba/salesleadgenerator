'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import {
  IconArrowRight,
  IconArrowsExchange,
  IconCalendar,
  IconCheck,
  IconChevronDown,
  IconChevronUp,
  IconCompass,
  IconFileCheck,
  IconLayoutKanban,
  IconMenu2,
  IconSend,
  IconX,
} from '@tabler/icons-react';
import { useAuth } from './components/AuthProvider';
import { BrandLogo } from './components/BrandLogo';
import { Heat } from './components/Heat';
import { LANDING_CONTENT, type HeroPreviewDeal } from '@/content/landing';
import styles from './page.module.css';

function renderProductIcon(iconName: string) {
  const iconProps = { size: 28, stroke: 1.75, 'aria-hidden': true as const };
  switch (iconName) {
    case 'IconCompass':
      return <IconCompass {...iconProps} />;
    case 'IconSend':
      return <IconSend {...iconProps} />;
    case 'IconLayoutKanban':
      return <IconLayoutKanban {...iconProps} />;
    case 'IconFileCheck':
      return <IconFileCheck {...iconProps} />;
    case 'IconCalendar':
      return <IconCalendar {...iconProps} />;
    case 'IconArrowsExchange':
    default:
      return <IconArrowsExchange {...iconProps} />;
  }
}

function getTagClassName(tag: HeroPreviewDeal['tag']): string {
  if (tag === 'Hot') return styles.tagHot;
  if (tag === 'Signed') return styles.tagSigned;
  return styles.tagNew;
}

export default function LandingPage() {
  const { user, loading, login, preferredStartScreen } = useAuth();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [openFaqIndex, setOpenFaqIndex] = useState<number | null>(0);
  const c = LANDING_CONTENT;
  const startHref = preferredStartScreen ? `/${preferredStartScreen}` : '/today';

  return (
    <div className={styles.landingRoot}>
      <div className="page-waves" aria-hidden="true" />

      <div className={styles.contentLayer}>
        {/* 1. Sticky Header */}
        <header className={styles.navbar}>
          <div className={styles.container}>
            <div className={styles.navInner}>
              <Link href="/" className={styles.brandLink}>
                <BrandLogo size={32} />
                <span className={styles.brandTitle}>{c.navigation.brandName}</span>
              </Link>

              <nav className={styles.navLinks} aria-label="Primary">
                {c.navigation.links.map((link) => (
                  <a key={link.href} href={link.href} className={styles.navLink}>
                    {link.label}
                  </a>
                ))}
              </nav>

              <div className={styles.navActions}>
                {!loading && user ? (
                  <Link href={startHref} className={styles.btnPrimary}>
                    <span>{c.navigation.dashboardLabel}</span>
                    <IconArrowRight size={16} stroke={2} aria-hidden="true" />
                  </Link>
                ) : (
                  <>
                    <button
                      type="button"
                      className={styles.btnSecondary}
                      onClick={() => login()}
                    >
                      {c.navigation.signInLabel}
                    </button>
                    <a href={c.navigation.ctaHref} className={styles.btnPrimary}>
                      {c.navigation.ctaLabel}
                    </a>
                  </>
                )}
              </div>

              <button
                type="button"
                className={styles.mobileMenuBtn}
                aria-expanded={mobileMenuOpen}
                aria-controls="landing-mobile-menu"
                onClick={() => setMobileMenuOpen((prev) => !prev)}
              >
                {mobileMenuOpen ? (
                  <IconX size={18} stroke={2} aria-hidden="true" />
                ) : (
                  <IconMenu2 size={18} stroke={2} aria-hidden="true" />
                )}
                <span>Menu</span>
              </button>
            </div>
          </div>

          {mobileMenuOpen && (
            <div id="landing-mobile-menu" className={styles.mobileDrawer}>
              {c.navigation.links.map((link) => (
                <a
                  key={link.href}
                  href={link.href}
                  className={styles.mobileNavLink}
                  onClick={() => setMobileMenuOpen(false)}
                >
                  {link.label}
                </a>
              ))}
              <div className={styles.mobileNavButtons}>
                {!loading && user ? (
                  <Link href={startHref} className={styles.btnPrimary}>
                    {c.navigation.dashboardLabel}
                  </Link>
                ) : (
                  <>
                    <button
                      type="button"
                      className={styles.btnSecondary}
                      onClick={() => {
                        setMobileMenuOpen(false);
                        login();
                      }}
                    >
                      {c.navigation.signInLabel}
                    </button>
                    <a
                      href={c.navigation.ctaHref}
                      className={styles.btnPrimary}
                      onClick={() => setMobileMenuOpen(false)}
                    >
                      {c.navigation.ctaLabel}
                    </a>
                  </>
                )}
              </div>
            </div>
          )}
        </header>

        <main>
          {/* 2. Hero Section (Heat Place 1: soft glow behind Pipeline preview) */}
          <section className={styles.hero}>
            <div className={styles.container}>
              <div className={styles.heroGrid}>
                <div className={styles.heroCopy}>
                  <h1 className={styles.heroTitle}>{c.hero.title}</h1>
                  <p className={styles.heroSubtitle}>{c.hero.subtitle}</p>

                  <div className={styles.heroCtas}>
                    {!loading && user ? (
                      <Link href={startHref} className={styles.btnPrimary}>
                        <span>{c.hero.dashboardCta.label}</span>
                        <IconArrowRight size={16} stroke={2} aria-hidden="true" />
                      </Link>
                    ) : (
                      <>
                        <a href={c.hero.primaryCta.href} className={styles.btnPrimary}>
                          <span>{c.hero.primaryCta.label}</span>
                          <IconArrowRight size={16} stroke={2} aria-hidden="true" />
                        </a>
                        <a href={c.hero.secondaryCta.href} className={styles.btnSecondary}>
                          {c.hero.secondaryCta.label}
                        </a>
                      </>
                    )}
                  </div>

                  <p className={styles.worksWith}>{c.hero.worksWithNote}</p>
                </div>

                <div className={styles.heroPreviewCol}>
                  <Heat variant="soft">
                    <div className={styles.previewShell} aria-label="Pipeline board preview">
                      <div className={styles.previewHeader}>
                        <span className={styles.previewTitle}>{c.hero.preview.boardTitle}</span>
                        <span className={styles.previewMeta}>{c.hero.preview.forecastLabel}</span>
                      </div>

                      <div className={styles.previewColumns}>
                        {c.hero.preview.columns.map((col) => (
                          <div key={col.title} className={styles.previewColumn}>
                            <div className={styles.previewColHeader}>
                              <span>{col.title}</span>
                              <span>{col.count}</span>
                            </div>
                            {col.deals.map((deal) => (
                              <div key={`${col.title}-${deal.org}`} className={styles.previewDealCard}>
                                <div className={styles.previewDealOrg}>{deal.org}</div>
                                <div className={styles.previewDealSub}>{deal.packageLabel}</div>
                                <div className={styles.previewDealFooter}>
                                  <span className={getTagClassName(deal.tag)}>{deal.tag}</span>
                                  <span className={styles.ownerInitials}>{deal.ownerInitials}</span>
                                </div>
                              </div>
                            ))}
                          </div>
                        ))}
                      </div>
                    </div>
                  </Heat>
                </div>
              </div>
            </div>
          </section>

          {/* 3. Stats Row */}
          <section className={styles.statsBand} aria-label="Key figures">
            <div className={styles.container}>
              <div className={styles.metricsGrid}>
                {c.metrics.map((metric) => (
                  <div key={metric.label} className={styles.metricCell}>
                    <span className={styles.metricValue}>{metric.value}</span>
                    <span className={styles.metricLabel}>{metric.label}</span>
                  </div>
                ))}
              </div>
            </div>
          </section>

          {/* 4. How It Works Steps */}
          <section id="how-it-works" className={styles.section}>
            <div className={styles.container}>
              <div className={styles.sectionHeader}>
                <span className={styles.sectionLabel}>{c.workflow.sectionLabel}</span>
                <h2 className={styles.sectionTitle}>{c.workflow.sectionTitle}</h2>
                <p className={styles.sectionSubtitle}>{c.workflow.sectionSubtitle}</p>
              </div>

              <div className={styles.workflowGrid}>
                {c.workflow.steps.map((st) => (
                  <div key={st.step} className="step">
                    <span className={styles.stepNumber}>Step {st.step}</span>
                    <h3 className={styles.cardTitle}>{st.title}</h3>
                    <p className={styles.cardBody}>{st.description}</p>
                  </div>
                ))}
              </div>
            </div>
          </section>

          {/* 5. Product Cards */}
          <section id="product" className={styles.sectionAlt}>
            <div className={styles.container}>
              <div className={styles.sectionHeader}>
                <span className={styles.sectionLabel}>{c.features.sectionLabel}</span>
                <h2 className={styles.sectionTitle}>{c.features.sectionTitle}</h2>
                <p className={styles.sectionSubtitle}>{c.features.sectionSubtitle}</p>
              </div>

              <div className={styles.featuresGrid}>
                {c.features.items.map((feat) => (
                  <article key={feat.id} className={styles.featureCard}>
                    <div className={styles.plainIcon}>{renderProductIcon(feat.iconName)}</div>
                    <h3 className={styles.cardTitle}>{feat.title}</h3>
                    <p className={styles.cardBody}>{feat.description}</p>
                  </article>
                ))}
              </div>
            </div>
          </section>

          {/* 6. Privacy Heat Band (Heat Place 2: "Your inbox stays yours") */}
          <Heat variant="band" className={styles.privacyBand}>
            <div className={styles.container}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <span className={styles.bandLabel}>{c.valuePillars.sectionLabel}</span>
                <h2 className={styles.bandTitle}>{c.valuePillars.sectionTitle}</h2>
                <p className={styles.bandSubtitle}>{c.valuePillars.sectionSubtitle}</p>
              </div>

              <div className={styles.pillarsGrid}>
                {c.valuePillars.pillars.map((pillar) => (
                  <div key={pillar.title}>
                    <h3 className={styles.pillarTitle}>{pillar.title}</h3>
                    <p className={styles.pillarLead}>{pillar.lead}</p>
                    <p className={styles.pillarBody}>{pillar.body}</p>
                  </div>
                ))}
              </div>
            </div>
          </Heat>

          {/* 7. Pricing Cards */}
          <section id="pricing" className={styles.section}>
            <div className={styles.container}>
              <div className={styles.sectionHeader}>
                <span className={styles.sectionLabel}>{c.pricing.sectionLabel}</span>
                <h2 className={styles.sectionTitle}>{c.pricing.sectionTitle}</h2>
                <p className={styles.sectionSubtitle}>{c.pricing.sectionSubtitle}</p>
              </div>

              <div className={styles.pricingGrid}>
                {c.pricing.tiers.map((tier) => (
                  <div
                    key={tier.id}
                    className={tier.highlighted ? styles.pricingCardHighlighted : styles.pricingCard}
                  >
                    <div className={styles.pricingTopRow}>
                      <h3 className={styles.cardTitle} style={{ marginBottom: 0 }}>
                        {tier.name}
                      </h3>
                      {tier.highlighted && (
                        <span className={styles.mostPopularTag}>{c.pricing.mostPopularTag}</span>
                      )}
                    </div>
                    <p className={styles.cardBody}>{tier.tagline}</p>

                    <div className={styles.priceRow}>
                      <span className={styles.priceValue}>{tier.price}</span>
                      <span className={styles.priceCadence}>{tier.cadence}</span>
                    </div>

                    <ul className={styles.featureList}>
                      {tier.features.map((feat) => (
                        <li key={feat} className={styles.featureListItem}>
                          <IconCheck
                            size={18}
                            stroke={2}
                            className={styles.checkGlyph}
                            aria-hidden="true"
                          />
                          <span>{feat}</span>
                        </li>
                      ))}
                    </ul>

                    <div className={styles.pricingCtaWrap}>
                      <a
                        href={tier.ctaHref}
                        className={`${tier.highlighted ? styles.btnPrimary : styles.btnSecondary} ${styles.btnFull}`}
                      >
                        {tier.ctaLabel}
                      </a>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </section>

          {/* 8. Accessible FAQ Accordion */}
          <section id="faq" className={styles.sectionAlt}>
            <div className={styles.container}>
              <div className={styles.sectionHeader}>
                <span className={styles.sectionLabel}>{c.faq.sectionLabel}</span>
                <h2 className={styles.sectionTitle}>{c.faq.sectionTitle}</h2>
                <p className={styles.sectionSubtitle}>{c.faq.sectionSubtitle}</p>
              </div>

              <div className={styles.faqContainer}>
                {c.faq.items.map((item, idx) => {
                  const isOpen = openFaqIndex === idx;
                  const panelId = `faq-panel-${idx}`;
                  const buttonId = `faq-btn-${idx}`;
                  return (
                    <div key={item.question} className={styles.faqItem}>
                      <button
                        id={buttonId}
                        type="button"
                        className={styles.faqButton}
                        aria-expanded={isOpen}
                        aria-controls={panelId}
                        onClick={() => setOpenFaqIndex(isOpen ? null : idx)}
                      >
                        <span>{item.question}</span>
                        {isOpen ? (
                          <IconChevronUp size={20} stroke={2} className={styles.faqChevron} aria-hidden="true" />
                        ) : (
                          <IconChevronDown size={20} stroke={2} className={styles.faqChevron} aria-hidden="true" />
                        )}
                      </button>
                      {isOpen && (
                        <div
                          id={panelId}
                          role="region"
                          aria-labelledby={buttonId}
                          className={styles.faqPanel}
                        >
                          <p className={styles.faqAnswer}>{item.answer}</p>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </section>

          {/* 9. Final CTA Heat Band (Heat Place 3: "Book a demo") */}
          <Heat variant="band" className={styles.ctaBand}>
            <div className={styles.container}>
              <div className={styles.ctaBandInner}>
                <h2 className={styles.ctaBandTitle}>{c.ctaBanner.title}</h2>
                <p className={styles.bandSubtitle}>{c.ctaBanner.subtitle}</p>
                <a href={c.ctaBanner.primaryCta.href} className={styles.btnWhite}>
                  <span>{c.ctaBanner.primaryCta.label}</span>
                  <IconArrowRight size={16} stroke={2} aria-hidden="true" />
                </a>
                <p className={styles.ctaBandMeta}>
                  Direct enquiries: {c.ctaBanner.contactEmailPlaceholder}
                </p>
              </div>
            </div>
          </Heat>
        </main>

        {/* 10. Footer */}
        <footer className={styles.footer}>
          <div className={styles.container}>
            <div className={styles.footerInner}>
              <p className={styles.footerCopy}>{c.footer.copyright}</p>

              <nav className={styles.footerLinks} aria-label="Footer">
                {c.footer.links.map((link) =>
                  link.href.startsWith('/') ? (
                    <Link key={link.label} href={link.href} className={styles.footerLink}>
                      {link.label}
                    </Link>
                  ) : (
                    <a key={link.label} href={link.href} className={styles.footerLink}>
                      {link.label}
                    </a>
                  )
                )}
              </nav>
            </div>
          </div>
        </footer>
      </div>
    </div>
  );
}
