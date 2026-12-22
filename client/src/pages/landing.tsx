import { useEffect, useMemo, useRef, useState } from "react";
import logoUrl from "@assets/logo-light@2x_1768752514901.webp";
import { formatStripeUnitAmount } from '@/lib/stripe-amount';
import { useCheckoutPlans } from "@/lib/checkout-readiness";
import {
  DOCS_URL,
  FOOTER_LINKS,
  HERO,
  HERO_INTERVAL_MS,
  PLAN_TIERS,
  POINTS,
  SHOWCASE,
  SHOWCASE_HEADING,
  type PlanTier,
  type ShowcaseItem,
} from "./landing-content";

import {
  priceForTier,
  productForTier,
  type StripeProduct,
} from "@/lib/plan-checkout";

export interface PlanCard {
  tier: PlanTier;
  name: string;
  highlighted: boolean;
  /** Formatted monthly price, or null when Stripe has no usable monthly price. */
  price: string | null;
  description: string | null;
}

/**
 * Map Stripe products to the three plan cards by `metadata.tier`. A tier with
 * no active product, or no sellable monthly price (see priceForTier), gets `price: null` so the
 * card reads "Price unavailable" rather than showing a made-up figure.
 */
export function plansFromProducts(products: StripeProduct[]): PlanCard[] {
  return PLAN_TIERS.map(({ tier, name, highlighted }) => {
    const product = productForTier(products, tier);
    // Only a price checkout can sell: flat monthly, with the tier as lookup key.
    const monthly = priceForTier(products, tier);
    const price = monthly ? formatStripeUnitAmount(monthly.unit_amount, monthly.currency) : null;
    return { tier, name, highlighted, price, description: product?.description ?? null };
  });
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;
}

function HeroStage({ items }: { items: ShowcaseItem[] }) {
  const [shot, setShot] = useState(0);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (items.length < 2 || prefersReducedMotion()) return;
    timer.current = setInterval(() => setShot((s) => (s + 1) % items.length), HERO_INTERVAL_MS);
    return () => {
      if (timer.current) clearInterval(timer.current);
    };
  }, [items.length]);

  const pick = (i: number) => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
    setShot(i);
  };
  const current = items[shot];

  return (
    <div
      className="relative overflow-hidden rounded-lg border border-white/10 bg-card"
      style={{ aspectRatio: "21 / 9" }}
      data-testid="landing-hero-stage"
    >
      {items.map((item, i) => (
        <img
          key={item.src}
          src={item.src}
          alt={item.alt}
          loading={i === 0 ? "eager" : "lazy"}
          aria-hidden={i === shot ? undefined : true}
          className="absolute inset-0 h-full w-full object-cover transition-opacity duration-1000 motion-reduce:transition-none"
          style={{ opacity: i === shot ? 1 : 0 }}
        />
      ))}
      <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-b from-transparent from-55% to-background/85" />
      <div className="absolute inset-x-4 bottom-3.5 flex items-end justify-between gap-4 sm:inset-x-7 sm:bottom-6">
        <div className="min-w-0">
          <div className="text-[11px] uppercase tracking-[0.08em] text-primary">{current.kind}</div>
          <div className="mt-1 truncate text-sm font-medium sm:text-lg">{current.title}</div>
        </div>
        {/* Each 8 px dot sits in a 24 px hit area (WCAG 2.5.8), so a thumb can pick it (#155). */}
        <div role="group" aria-label="Choose image" className="flex flex-none">
          {items.map((item, i) => (
            <button
              key={item.src}
              type="button"
              aria-label={`Show ${item.title}`}
              aria-pressed={i === shot}
              onClick={() => pick(i)}
              className="flex h-6 min-w-6 items-center justify-center rounded border-0 bg-transparent px-[3px] py-0"
            >
              <span
                aria-hidden="true"
                className="block h-2 rounded transition-all duration-300 motion-reduce:transition-none"
                style={{ width: i === shot ? 22 : 8, background: i === shot ? "hsl(var(--primary))" : "rgba(255,255,255,.35)" }}
              />
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function WorkGrid({ items }: { items: ShowcaseItem[] }) {
  return (
    <section id="work" aria-labelledby="work-h" className="mx-auto flex max-w-[1360px] flex-col gap-7 px-4 py-12 sm:px-10 sm:py-24">
      <h2 id="work-h" className="m-0 text-[clamp(22px,2.4vw,32px)] font-semibold tracking-tight">
        {SHOWCASE_HEADING}
      </h2>
      <div className="grid auto-rows-[minmax(220px,auto)] grid-cols-2 gap-3 min-[861px]:grid-cols-3">
        {items.map((w, i) => (
          <figure
            key={w.src}
            className={`relative m-0 min-h-[220px] overflow-hidden rounded-lg border border-white/[.08] bg-card transition-colors hover:border-primary/50 ${
              i === 0 ? "min-[861px]:col-span-2 min-[861px]:row-span-2" : ""
            }`}
          >
            <img src={w.src} alt={w.alt} loading="lazy" className="absolute inset-0 h-full w-full object-cover" />
            <figcaption className="absolute inset-x-0 bottom-0 flex items-baseline justify-between gap-2.5 bg-gradient-to-b from-transparent to-background/90 px-3.5 pb-3 pt-7">
              <span className="truncate text-[13px] font-medium">{w.title}</span>
              <span className="flex-none text-[11px] text-primary">{w.kind.split(" · ")[1] ?? w.kind}</span>
            </figcaption>
          </figure>
        ))}
      </div>
    </section>
  );
}

function Plans({ freeHref }: { freeHref: string }) {
  const { data, loading: isLoading, message: notice } = useCheckoutPlans();
  const cards = useMemo(() => plansFromProducts(data ?? []), [data]);

  return (
    <section
      id="plans"
      aria-labelledby="plans-h"
      aria-busy={isLoading}
      className="mx-auto flex max-w-[1360px] flex-col gap-7 border-t border-white/[.08] px-4 py-12 sm:px-10 sm:py-24"
    >
      <h2 id="plans-h" className="m-0 text-[clamp(22px,2.4vw,32px)] font-semibold tracking-tight">
        Choose your creative tier
      </h2>
      {notice && (
        <p className="m-0 text-[12.5px] text-muted-foreground" role="status">{notice}</p>
      )}
      <div className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(260px,1fr))]">
        {cards.map((plan) =>
          isLoading && plan.tier !== "concept" ? (
            <div
              key={plan.tier}
              data-testid={`plan-skeleton-${plan.tier}`}
              className="flex min-h-[188px] animate-pulse flex-col gap-3.5 rounded-lg border border-white/[.08] bg-card p-[22px] motion-reduce:animate-none"
            >
              <div className="h-3 w-20 rounded bg-white/10" />
              <div className="h-8 w-24 rounded bg-white/10" />
              <div className="h-3 w-full rounded bg-white/[.06]" />
            </div>
          ) : (
            <div
              key={plan.tier}
              data-testid={`plan-${plan.tier}`}
              className={`flex flex-col gap-3.5 rounded-lg border p-[22px] ${
                plan.highlighted ? "border-primary/50 bg-primary/[.04]" : "border-white/[.08] bg-card"
              }`}
            >
              <div className={`text-[11px] uppercase tracking-[0.08em] ${plan.highlighted ? "text-primary" : "text-muted-foreground"}`}>
                {plan.name}
              </div>
              {plan.price ? (
                <div className="text-[34px] font-semibold leading-none tracking-tight">
                  {plan.price}
                  <span className="text-xs font-normal text-muted-foreground"> / month</span>
                </div>
              ) : (
                <div className="text-[13px] text-muted-foreground">{plan.tier === "concept" ? "Free" : "Price unavailable"}</div>
              )}
              {plan.description && <p className="m-0 text-[13px] leading-relaxed text-muted-foreground">{plan.description}</p>}
              {plan.tier === "concept" || plan.price ? (
                <a
                  href={plan.tier === "concept" ? freeHref : `/login?next=checkout&tier=${plan.tier}`}
                  className={`mt-auto self-start rounded px-3.5 py-2 text-[12.5px] font-medium ${focusRing} ${
                    plan.highlighted
                      ? "border border-primary bg-primary text-primary-foreground hover:shadow-[0_0_0_4px_hsl(var(--primary)/.2)]"
                      : "border border-white/[.16] text-foreground hover:border-primary hover:text-primary"
                  }`}
                >
                  {plan.tier === "concept" ? "Continue for free" : plan.highlighted ? `Start ${plan.name} →` : `Choose ${plan.name}`}
                </a>
              ) : (
                <button type="button" disabled aria-label={`${plan.name} checkout unavailable`}
                  className="mt-auto self-start rounded border border-white/[.16] px-3.5 py-2 text-[12.5px] text-muted-foreground">
                  Checkout unavailable
                </button>
              )}
            </div>
          ),
        )}
      </div>
    </section>
  );
}

const focusRing =
  "focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-[3px] focus-visible:outline-primary";

export default function LandingPage({ signedIn = false }: { signedIn?: boolean }) {
  const showcase = SHOWCASE.filter((s): s is ShowcaseItem & { src: string } => Boolean(s.src));
  const studioHref = signedIn ? "/studio" : "/login";

  return (
    <div className="dark min-h-screen overflow-x-clip bg-background font-mono text-sm text-foreground antialiased">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-3 focus:z-50 focus:rounded focus:bg-primary focus:px-3 focus:py-2 focus:text-primary-foreground"
      >
        Skip to content
      </a>
      <header className="sticky top-0 z-20 flex h-[52px] items-center gap-2 sm:gap-4 whitespace-nowrap border-b border-white/[.06] bg-background/80 px-4 backdrop-blur-[10px] sm:px-10">
        <a href="#top" className={`flex items-center gap-2.5 text-foreground ${focusRing}`}>
          <img src={logoUrl} alt="" className="h-[22px] w-[22px]" />
          <span className="font-semibold text-xs min-[360px]:text-sm">scenographist</span>
        </a>
        <nav aria-label="Primary" className="ml-8 hidden gap-7 text-[12.5px] min-[861px]:flex">
          {showcase.length > 0 && (
            <a href="#work" className={`text-muted-foreground hover:text-primary ${focusRing}`}>
              Concepts
            </a>
          )}
          <a href="#plans" className={`text-muted-foreground hover:text-primary ${focusRing}`}>
            Plans
          </a>
          <a href={DOCS_URL} target="_blank" rel="noopener noreferrer" className={`text-muted-foreground hover:text-primary ${focusRing}`}>
            Docs
          </a>
        </nav>
        <div className="ml-auto flex items-center gap-2.5 text-[12.5px]">
          {!signedIn && (
            <a href="/login" className={`px-2.5 py-2 text-foreground/80 hover:text-primary ${focusRing}`}>
              Log in
            </a>
          )}
          <a
            href={studioHref}
            className={`rounded border border-primary bg-primary px-3.5 py-2 font-medium text-primary-foreground hover:shadow-[0_0_0_4px_hsl(var(--primary)/.2)] ${focusRing}`}
          >
            Open studio
          </a>
        </div>
      </header>

      <main id="main">
        <section
          id="top"
          aria-label="Introduction"
          className="mx-auto flex max-w-[1360px] flex-col gap-8 px-4 pb-10 pt-14 sm:gap-14 sm:px-10 sm:pb-16 sm:pt-[120px]"
        >
          <div className="flex flex-col items-center gap-[22px] text-center">
            <h1 className="m-0 max-w-[960px] text-balance text-[clamp(32px,5vw,68px)] font-semibold leading-[1.04] tracking-[-0.02em]">
              {HERO.headline}{" "}
              <em className="font-serif font-normal tracking-normal text-primary">{HERO.headlineAccent}</em>
            </h1>
            <p className="m-0 max-w-[560px] text-pretty text-[clamp(14px,1.2vw,16px)] leading-[1.7] text-muted-foreground">{HERO.subline}</p>
            <div className="flex flex-wrap justify-center gap-2.5">
              <a
                href={studioHref}
                className={`rounded border border-primary bg-primary px-5 py-[13px] font-medium text-primary-foreground hover:shadow-[0_0_0_4px_hsl(var(--primary)/.2),0_0_40px_hsl(var(--primary)/.35)] ${focusRing}`}
              >
                Start designing →
              </a>
              <a
                href={showcase.length > 0 ? "#work" : "#plans"}
                className={`rounded border border-white/[.16] px-5 py-[13px] text-foreground hover:border-primary hover:text-primary ${focusRing}`}
              >
                {showcase.length > 0 ? "See the concepts" : "See the plans"}
              </a>
            </div>
          </div>
          {showcase.length > 0 && <HeroStage items={showcase} />}
        </section>

        {showcase.length > 0 && <WorkGrid items={showcase} />}

        <section aria-label="What you get" className="mx-auto max-w-[1360px] px-4 pb-12 pt-6 sm:px-10 sm:pb-24 sm:pt-12">
          <div className="grid gap-6 border-t border-white/[.08] pt-8 sm:gap-12 [grid-template-columns:repeat(auto-fit,minmax(240px,1fr))]">
            {POINTS.map((p) => (
              <div key={p.k} className="flex flex-col gap-2.5">
                <div className="text-[11px] uppercase tracking-[0.08em] text-primary">{p.k}</div>
                <h3 className="m-0 text-[17px] font-semibold tracking-tight">{p.t}</h3>
                <p className="m-0 text-pretty text-[13.5px] leading-[1.7] text-muted-foreground">{p.d}</p>
              </div>
            ))}
          </div>
        </section>

        <Plans freeHref={studioHref} />
      </main>

      <footer className="border-t border-white/[.08]">
        <div className="mx-auto flex max-w-[1360px] flex-wrap items-center justify-between gap-x-8 gap-y-3.5 px-4 py-7 text-xs text-muted-foreground sm:px-10">
          <div className="flex items-center gap-2.5 text-foreground">
            <img src={logoUrl} alt="Scenographist" className="h-[18px] w-[18px]" />
            <span className="font-semibold">scenographist</span>
          </div>
          <nav aria-label="Footer" className="flex flex-wrap gap-x-[22px] gap-y-2">
            {FOOTER_LINKS.map((l) => (
              <a key={l.label} href={l.href} target="_blank" rel="noopener noreferrer" className={`text-muted-foreground hover:text-primary ${focusRing}`}>
                {l.label}
              </a>
            ))}
          </nav>
        </div>
      </footer>
    </div>
  );
}
