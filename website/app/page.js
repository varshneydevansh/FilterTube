import Link from "next/link";
import {
  ArrowRight,
  ArrowUpRight,
  DeviceMobile,
  Play,
} from "@phosphor-icons/react/ssr";

import { BrowserLogoRail } from "@/components/browser-logo-rail";
import { CommunityTools } from "@/components/community-tools";
import { DeviceStrip } from "@/components/device-strip";
import { HeroShowcase } from "@/components/hero-showcase";
import { HeroVideo } from "@/components/hero-video";
import { HowItWorks } from "@/components/how-it-works";
import { MeetMascots } from "@/components/meet-mascots";
import { ActionLink, Panel, SectionHeading } from "@/components/marketing-ui";
import { Clothesline } from "@/components/refresh/clothesline";
import { BigScreen, FourWays, FriendsSection, NotesSection, SangeetSection } from "@/components/refresh/home-sections";
import { SyncKites } from "@/components/refresh/sync-kites";
import { Reveal } from "@/components/reveal";
import { P2PSyncExplainer } from "@/components/p2p-sync-video";
import {
  appDemoVideoHref,
  androidPlayStoreHref,
  demoVideoHref,
  browserLinks,
  detailPages,
  docsHref,
  githubHref,
  heroVideoUrl,
  homeCapabilityCards,
  homeAppCards,
  homeQuickSteps,
  homeStoryNotes,
  homeTechnicalFeatures,
  homeUserVoices,
} from "@/components/route-content";
import { release } from "@/data/site-facts";
import { JsonLd, softwareApplicationsJsonLd, webSiteJsonLd } from "@/lib/structured-data";

export const metadata = {
  alternates: {
    canonical: "https://filtertube.in",
    types: { "text/markdown": "https://filtertube.in/index.md" },
  },
};

function BrowserRow() {
  return (
    <nav aria-label="Get FilterTube" className="browsers wrap">
      {browserLinks.map((item) => (
        <a href={item.href} key={item.name} {...(item.internal ? {} : { rel: "noreferrer", target: "_blank" })}>
          <img alt="" height="26" src={item.logo} width="26" />{item.name}
        </a>
      ))}
    </nav>
  );
}

function AppReleaseStatusSection() {

  return (
    <section className="px-4 py-10 md:px-6 md:py-14">
      <div className="mx-auto max-w-[1400px]">
        <Reveal>
          <div className="grid gap-5 lg:grid-cols-2 xl:grid-cols-3">
            {homeAppCards.map((card) => {
              return (
                <article
                  className="ft-app-release-card ft-platform-theme ft-platform-surface relative isolate min-h-[22rem] overflow-hidden rounded-[2rem] border p-6 shadow-[var(--shadow-diffuse)] md:p-7"
                  data-tone={detailPages[card.platform].tone}
                  key={card.title}
                >
                  <div className="relative z-10 flex h-full flex-col sm:max-w-[62%]">
                    <h2 className="text-balance font-display text-3xl tracking-[-0.055em] text-[var(--color-ink)] md:text-4xl">
                      {card.title}
                    </h2>
                    <p className="mb-6 mt-4 text-sm leading-7 text-[var(--color-muted)]">
                      {card.body}
                    </p>
                    <Link
                      className="ft-platform-action mt-auto inline-flex min-h-11 w-fit items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold transition hover:-translate-y-0.5"
                      href={card.href}
                    >
                      {card.action}
                      <ArrowUpRight aria-hidden="true" size={16} weight="light" />
                    </Link>
                  </div>
                  <img
                    alt={card.imageAlt}
                    className={`ft-app-release-art absolute hidden sm:block -bottom-2 -right-8 h-[62%] w-[54%] object-contain object-bottom drop-shadow-[0_24px_30px_rgba(39,48,48,0.22)] sm:-right-5 sm:h-[72%] ${card.imageClass || ""}`}
                    src={card.image}
                    width={768}
                    height={512}
                    loading="lazy"
                  />
                </article>
              );
            })}
          </div>
        </Reveal>
      </div>
    </section>
  );
}

function EverythingItDoes() {
  return (
    <section className="nx ft-band" id="capabilities">
      <div className="wrap">
        <h2>Start small, add more when you need it</h2>
        <ol className="steps3" id="system">
          {homeQuickSteps.map(([number, title, body]) => <li key={number}><b>{title}</b><span>{body}</span></li>)}
        </ol>
        <div className="fold">
          <details>
            <summary>Blocking, profiles and family controls</summary>
            <div className="grid">
              {homeCapabilityCards.map((card) => (
                <div key={card.title}><b>{card.title}</b><p>{card.description}</p><ul>{card.points.map((point) => <li key={point}>{point}</li>)}</ul></div>
              ))}
            </div>
          </details>
          <details>
            <summary>The full feature guide</summary>
            <div className="grid">
              {homeTechnicalFeatures.map((feature) => (
                <div key={feature.title}><b>{feature.title}{feature.status ? ` (${feature.status})` : ""}</b><p>{feature.description}{feature.detail ? ` ${feature.detail}` : ""}</p></div>
              ))}
            </div>
          </details>
          <details>
            <summary>If filtering misses something</summary>
            <p>
              Platforms change their layouts and players. Check the active profile and rule first, then tell us what
              happened, with the page type, a screenshot and a small example of the word or channel. Email{" "}
              <a href="mailto:hello@filtertube.in">hello@filtertube.in</a>, open a{" "}
              <a href={`${githubHref}/issues`}>GitHub issue</a>, or reply where you found FilterTube. Share private
              family rules only if you choose to.
            </p>
          </details>
        </div>
      </div>
    </section>
  );
}

function DeviceSyncSection() {
  return (
    <section className="ft-band" id="device-sync">
      <div className="nx">
      <div className="wrap">
        <h2>One rule, every device</h2>
        <p className="lead">
          Change a rule on your phone and your child&apos;s phone, tablet, TV or browser follows within seconds.
          What passes between your devices is locked, so only they can open it. No FilterTube sign-up, and only
          approved parents can change a child&apos;s protected settings.
        </p>
      </div>
      <SyncKites />
      </div>
      <div className="mx-auto mt-14 max-w-[1040px] px-4 md:px-6">
        <P2PSyncExplainer />
        <div className="nx mt-6">
          <details>
            <summary>How it stays private, and what happens offline</summary>
            <div className="space-y-3 pb-6">
              <p><b>Pair and verify.</b> Use a short code or the QR, then check that both screens show the same safety phrase. Nearby devices are never trusted automatically.</p>
              <p><b>You choose.</b> Pick the profile and what to share. The other device reviews it first.</p>
              <p><b>Straight between your devices.</b> A small relay can help them find each other across networks. It only passes locked data it can’t open. We don’t run a server that reads your family’s settings. We couldn’t afford one, and we don’t want one.</p>
              <p><b>Auto-sync is off until you turn it on.</b> Verified devices can then keep each other up to date. Changes wait on the device while you’re offline.</p>
              <p><b>Pickup.</b> Optional Home Pickup and Internet Pickup deliver approved parent updates separately. Queued, received and applied are different states, and background delivery is not guaranteed.</p>
            </div>
          </details>
        </div>
      </div>
    </section>
  );
}

export default function HomePage() {
  return (
    <>
      <JsonLd data={webSiteJsonLd()} />
      <JsonLd data={softwareApplicationsJsonLd()} />
      <section className="relative min-h-[100dvh] overflow-hidden px-4 pt-28 md:px-6 md:pt-36">
        <HeroVideo showControls src={heroVideoUrl} />
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_top,rgba(255,255,255,0.18),transparent_28%),linear-gradient(180deg,rgba(255,255,255,0.08),rgba(255,255,255,0.02)_30%,rgba(18,16,20,0.12)_100%)]" />
        <div className="absolute inset-x-0 bottom-0 h-28 bg-[linear-gradient(180deg,transparent,rgba(11,14,18,0.08))]" />

        <div className="relative z-10 mx-auto max-w-[1400px]">
          <Reveal className="mx-auto flex min-h-[calc(100dvh-9rem)] w-full flex-col justify-between pb-4 pt-4 md:pb-6 md:pt-8">
            <div className="grid flex-1 items-center gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.04fr)] lg:gap-10 xl:gap-16">
              <div className="flex flex-col items-center text-center lg:items-start lg:text-left">
                <div className="inline-flex min-h-11 items-center gap-3 rounded-full border border-white/30 bg-[rgba(13,18,27,0.2)] px-4 py-2 text-sm font-medium text-[#fffaf4] shadow-[inset_0_1px_0_rgba(255,255,255,0.18)] backdrop-blur-xl">
                  <span className="text-pretty">
                    Now on iPhone, iPad, Android, Android TV and in your
                    browser. Version {release.current}.
                  </span>
                </div>

                <div className="mt-9">
                  {/* One h1 for both lines, so the page heading says what FilterTube is for. */}
                  <h1>
                    <span className="block text-balance font-display text-[clamp(2.7rem,6.8vw,5.8rem)] font-medium tracking-[-0.09em] text-[#fffdf8] drop-shadow-[0_16px_36px_rgba(0,0,0,0.3)] lg:text-[clamp(3rem,4.3vw,4.4rem)]">
                      Calmer, <span className="whitespace-nowrap">ad-free</span> viewing
                    </span>{" "}
                    <span className="mt-3 block text-balance font-editorial text-[clamp(4.2rem,11vw,9.1rem)] leading-[0.88] text-[#fffdf8] drop-shadow-[0_18px_40px_rgba(0,0,0,0.3)] lg:text-[clamp(5rem,7.4vw,7.6rem)]">
                      Your feed, your rules
                    </span>
                  </h1>
                </div>

                <p className="ft-hero-support-copy relative mt-7 max-w-[760px] text-pretty rounded-[1.6rem] px-6 py-4 text-[16px] font-medium leading-7 md:px-8 md:text-[18px] md:leading-8 lg:max-w-[36rem] lg:px-6">
                  <span className="font-semibold text-white">
                    FilterTube is a free YouTube ad blocker and content blocker
                  </span>{" "}
                  for YouTube, YouTube Kids and YouTube Music, on iPhone, iPad,
                  Android phones, tablets and TVs, and in Chrome, Firefox, Edge
                  and Opera.{" "}
                  <span className="ft-hero-support-emphasis">
                    Block ads, keywords, channels and Shorts,
                  </span>{" "}
                  or allow only the channels you trust.
                </p>

                <div className="mt-9 flex flex-col items-center gap-4 sm:flex-row sm:flex-wrap sm:justify-center lg:justify-start">
                  <a
                    className="inline-flex min-h-[3.25rem] items-center whitespace-nowrap rounded-full bg-[#a93e31] px-7 py-3 text-sm font-semibold text-white shadow-[0_20px_40px_-24px_rgba(14,16,24,0.6)] transition duration-300 hover:bg-[#8d3025] active:scale-[0.98]"
                    href="#download"
                  >
                    Get FilterTube
                  </a>
                  <a
                    className="group inline-flex min-h-11 items-center gap-3 overflow-visible whitespace-nowrap rounded-full bg-white px-6 py-3 text-sm font-semibold text-[#20242f] shadow-[0_20px_40px_-30px_rgba(14,16,24,0.45)] transition duration-700 ease-[cubic-bezier(0.32,0.72,0,1)] hover:-translate-y-0.5 active:translate-y-px active:scale-[0.98]"
                    href={demoVideoHref}
                    rel="noreferrer"
                    target="_blank"
                  >
                    <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[#20242f] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]">
                      <Play aria-hidden="true" size={14} weight="fill" />
                    </span>
                    <span className="pr-0.5 leading-[1.05]">
                      Watch the quick demo
                    </span>
                  </a>
                  <a
                    className="group inline-flex min-h-11 items-center gap-3 overflow-visible whitespace-nowrap rounded-full border border-white/40 bg-[rgba(14,20,30,0.38)] px-6 py-3 text-sm font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.26),0_18px_44px_-26px_rgba(4,8,14,0.72)] backdrop-blur-2xl transition duration-700 ease-[cubic-bezier(0.32,0.72,0,1)] hover:-translate-y-0.5 hover:border-white/55 hover:bg-[rgba(14,20,30,0.52)] active:translate-y-px active:scale-[0.98]"
                    href={appDemoVideoHref}
                    rel="noreferrer"
                    target="_blank"
                  >
                    <span className="flex h-8 w-8 items-center justify-center rounded-full bg-white/16 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]">
                      <DeviceMobile aria-hidden="true" size={15} weight="light" />
                    </span>
                    Watch app demo
                  </a>
                </div>
              </div>

              <div className="mx-auto w-full max-w-[42rem] lg:max-w-none">
                <HeroShowcase />
                <p className="ft-hero-status mx-auto mt-8 max-w-[34rem] rounded-2xl px-5 py-3 text-center text-sm font-medium leading-6 text-white md:px-6">
                  Parent updates reach a child&apos;s device within seconds,
                  through verified, encrypted peer-to-peer sharing.
                </p>
              </div>
            </div>

          </Reveal>
        </div>
        <div className="nx relative z-10 -mx-4 md:-mx-6"><Clothesline /></div>
      </section>

      <div className="nx">
        <BrowserRow />
        <FourWays />
      </div>

      <HowItWorks />

      <div id="platforms">
        <DeviceStrip />
        <AppReleaseStatusSection />
      </div>

      <DeviceSyncSection />

      <div className="nx">
        <BigScreen />
        <NotesSection />
        <SangeetSection />
        <FriendsSection />
      </div>

      <CommunityTools />

      <EverythingItDoes />

      <MeetMascots />

      <section id="story" className="px-4 py-16 md:px-6 md:py-24">
        <div className="mx-auto max-w-[1400px]">
          <Reveal>
            <SectionHeading
              title="A calmer place for what you choose to watch."
              description="FilterTube is a YouTube content filter for parents, students, and everyday users who need clear controls: add words, block channels, hide Shorts, set stricter profiles, and keep the setup local."
            />
            <div className="mt-10 grid gap-4 md:grid-cols-2">
              {homeStoryNotes.map((note) => (
                <div
                  className="ft-shell flex gap-3 rounded-[1.5rem] border border-[color:var(--color-line)] px-5 py-4 text-base leading-7 text-[var(--color-muted)]"
                  key={note}
                >
                  <span className="mt-2.5 h-2.5 w-2.5 shrink-0 rounded-full bg-[var(--color-accent)]" />
                  <span>{note}</span>
                </div>
              ))}
            </div>
            <a
              className="mt-6 inline-flex min-h-11 items-center gap-2 text-base font-semibold text-[var(--color-ink)] underline underline-offset-4"
              href="https://support.google.com/youtubekids/thread/54509605/how-to-block-videos-by-keyword-or-tag?hl=en"
              rel="noreferrer"
              target="_blank"
            >
              View the parent request that shaped it
              <ArrowUpRight aria-hidden="true" size={16} weight="light" />
            </a>
          </Reveal>
        </div>
      </section>

      <section className="px-4 py-20 md:px-6 md:py-28">
        <div className="mx-auto max-w-[1400px]">
          <Reveal>
            <SectionHeading
              title="Shaped by parents and caregivers."
              description="The strongest feedback has been simple: make the product easier to understand, stronger for family setups, and clearer about what works today."
            />
          </Reveal>

          <div className="mt-12 grid auto-rows-fr gap-5 lg:grid-cols-3">
            {homeUserVoices.map((item, index) => (
              <Reveal className="h-full" delay={index * 80} key={item.title}>
                <a
                  className="group ft-shell block h-full rounded-[2rem] p-2 ring-1 ring-[color:var(--color-line)] shadow-[var(--shadow-diffuse)] transition duration-700 ease-[cubic-bezier(0.32,0.72,0,1)] hover:-translate-y-0.5"
                  href={item.href}
                  rel="noreferrer"
                  target="_blank"
                >
                  <div className="ft-inset flex h-full flex-col rounded-[calc(2rem-0.5rem)] bg-[var(--color-surface)] p-6 md:p-7">
                    <p className="text-[0.72rem] uppercase tracking-[0.22em] text-[var(--color-muted)]">
                      {item.source}
                    </p>
                    <h3 className="mt-4 max-w-[18ch] font-display text-3xl tracking-[-0.05em] text-[var(--color-ink)]">
                      {item.title}
                    </h3>
                    <p className="mt-4 text-sm leading-7 text-[var(--color-muted)]">
                      {item.body}
                    </p>
                    <span className="mt-auto inline-flex items-center gap-2 pt-8 text-sm font-semibold text-[var(--color-accent)]">
                      Read source
                      <ArrowUpRight
                        aria-hidden="true"
                        className="transition duration-500 ease-[cubic-bezier(0.32,0.72,0,1)] group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
                        size={15}
                        weight="light"
                      />
                    </span>
                  </div>
                </a>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      <section className="nx ft-band" id="questions">
        <div className="wrap ask">
          <h2>Questions?</h2>
          <p className="lead">Short answers on starting out, children&apos;s rules, privacy, iPhone and more.</p>
          <Link className="btn" href="/faq">Read the answers</Link>
        </div>
      </section>

      <section id="download" className="px-4 pb-20 pt-4 md:px-6 md:pb-28">
        <div className="ft-shell mx-auto max-w-[1400px] rounded-[2.2rem] p-2 ring-1 ring-[color:var(--color-line)] shadow-[var(--shadow-diffuse)]">
          <div className="ft-inset ft-shell-strong relative overflow-hidden rounded-[calc(2.2rem-0.5rem)] px-6 py-8 md:px-8 md:py-10 lg:px-10 lg:py-12">
            <div className="ft-download-glow absolute inset-0" />
            <div className="relative z-10 grid gap-10 xl:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] xl:items-center">
              <Reveal>
                <div>
                  <h2 className="max-w-[14ch] font-display text-4xl tracking-[-0.06em] text-[var(--color-ink)] md:text-6xl md:leading-[0.98]">
                    Start on Android, iPhone or in your browser.
                  </h2>
                  <p className="mt-5 max-w-[58ch] text-base leading-8 text-[var(--color-muted)]">
                    Choose where you want to watch, then add a channel or
                    keyword. Android phone and tablet
                    installs are public, the iPhone app installs directly, and
                    there is no FilterTube sign-up.
                  </p>
                  <div className="mt-8 flex flex-col flex-wrap gap-3 sm:flex-row">
                    <ActionLink external href={androidPlayStoreHref}>
                      Get Android app
                    </ActionLink>
                    <ActionLink href="/ios#install" variant="secondary">
                      Install on iPhone
                    </ActionLink>
                    <ActionLink href="/downloads" variant="secondary">
                      Get extension
                    </ActionLink>
                  </div>
                  <p className="mt-5 max-w-[58ch] rounded-[1.2rem] border border-[color:var(--color-line)] bg-[color:var(--color-soft-panel)] px-4 py-3 text-sm leading-7 text-[var(--color-muted)]">
                    <span className="font-semibold text-[var(--color-ink)]">iPhone and iPad: </span>
                    trouble on Apple&apos;s side is delaying the App Store version. Until then, install
                    FilterTube with SideStore (recommended) or AltStore. The{" "}
                    <Link className="underline underline-offset-4" href="/ios#install">
                      iPhone guide
                    </Link>{" "}
                    walks you through it.
                  </p>
                  <div className="mt-4 flex flex-wrap gap-3">
                    <a
                      className="inline-flex min-h-11 items-center text-sm underline underline-offset-4"
                      href={docsHref}
                    >
                      Read the docs
                    </a>
                  </div>
                </div>
              </Reveal>

              <Reveal delay={120}>
                <div className="ft-download-rail rounded-[1.8rem] border border-[color:var(--color-line)] p-3 shadow-[0_24px_55px_-36px_rgba(43,34,25,0.22)]">
                  <BrowserLogoRail panel />
                </div>
              </Reveal>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
