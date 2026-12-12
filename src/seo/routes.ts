import { GUIDE_SECTIONS } from '@/guide/manifest';
import type { PageMeta } from './head';
import { guideHubGraph, guideSectionGraph, homeGraph, homeTourGraph } from './schema';

/**
 * Every URL the build emits, with the metadata that describes it. Consumed by
 * src/prerender/entry-server.tsx, scripts/prerender.mjs and the sitemap
 * generator, so adding a page here is all it takes to get it prerendered,
 * indexed and listed.
 */

export type RouteKind = 'app' | 'guide' | 'error';

export interface Route {
  path: string;
  /** Which built HTML shell this page is spliced into. */
  shell: 'main' | 'guide';
  kind: RouteKind;
  meta: PageMeta;
  /** Sitemap fields. Omitted for pages that must not be listed. */
  sitemap?: { priority: string; lastmod: string };
}

/**
 * 53 characters. No literal '&': escapeHtml turns it into '&amp;', which spends
 * four of the ~60 a SERP shows on a single character.
 */
const HOME_TITLE = 'Valeton GP-200 Editor and Loop Station — GP200 Studio';

/** 147 characters — inside Google's ~150-160 truncation point. */
const HOME_DESCRIPTION =
  'Free, open-source browser editor and loop station for the Valeton GP-200. Edit presets, push changes live over USB-MIDI, and stack unlimited loops.';

/**
 * 111 characters — inside the ~125 social crawlers show. Benefit-first, since a
 * card is scanned rather than searched.
 */
const HOME_OG_DESCRIPTION =
  'Edit presets, push them live over USB-MIDI, and stack unlimited loops. Free, open-source, runs in your browser.';

/** 57 characters, and the same no-'&' rule as HOME_TITLE. */
const TOUR_TITLE = 'What GP200 Studio Does — Valeton GP-200 Editor and Looper';

/** 150 characters. */
const TOUR_DESCRIPTION =
  'A visual pedalboard editor, a multi-layer loop station, a drum machine and a patch manager for the Valeton GP-200. Free, open source, in your browser.';

const GUIDE_DESCRIPTION =
  'The complete GP200 Studio guide: the pedalboard editor, the multi-layer loop station, footswitch and expression assignment, patch management and .prst files.';

/** Newest section lastmod, so the home page's sitemap entry tracks real edits. */
const NEWEST = GUIDE_SECTIONS.reduce(
  (latest, section) => (section.lastmod > latest ? section.lastmod : latest),
  GUIDE_SECTIONS[0].lastmod,
);

export const ROUTES: readonly Route[] = [
  {
    path: '/',
    shell: 'main',
    kind: 'app',
    sitemap: { priority: '1.0', lastmod: NEWEST },
    meta: {
      path: '/',
      title: HOME_TITLE,
      description: HOME_DESCRIPTION,
      ogDescription: HOME_OG_DESCRIPTION,
      ogType: 'website',
      jsonLd: homeGraph(),
    },
  },
  {
    // The long-form tour: what the app does, screenshots, FAQ, write-ups.
    // '/' is the app's front door (connect, or open a blank preset) and links
    // here for anyone who arrived without knowing what they were looking at.
    path: '/home',
    shell: 'main',
    kind: 'app',
    sitemap: { priority: '0.9', lastmod: NEWEST },
    meta: {
      path: '/home',
      title: TOUR_TITLE,
      description: TOUR_DESCRIPTION,
      ogDescription: HOME_OG_DESCRIPTION,
      ogType: 'website',
      jsonLd: homeTourGraph(),
    },
  },
  {
    // The editor's own URL, so a session can be bookmarked, shared and told
    // apart in analytics. Deliberately absent from SITEMAP_ROUTES and marked
    // noindex: what ships here is an app shell, and the prose that earns the
    // search traffic is on '/home' and under '/guide'. Its prerendered body
    // (src/prerender/EditorShell.tsx) exists for the visitor who arrives with
    // JavaScript off, not for a crawler.
    path: '/editor',
    shell: 'main',
    kind: 'app',
    meta: {
      path: '/editor',
      title: 'Editor — GP200 Studio',
      description:
        'The GP200 Studio editor: build a Valeton GP-200 patch on a visual pedalboard, push it live over USB-MIDI, and stack loops over your playing.',
      ogType: 'website',
      robots: 'noindex, follow',
      jsonLd: [],
    },
  },
  {
    // A separate page for the GP-150 and GP-180, so the GP-200 editor stays as it is. Its static body
    // (src/components/gp1x0/Gp1x0Shell.tsx) is what a visitor with JavaScript off sees.
    path: '/gp150-gp180',
    shell: 'main',
    kind: 'app',
    sitemap: { priority: '0.6', lastmod: NEWEST },
    meta: {
      path: '/gp150-gp180',
      title: 'GP-150 and GP-180 Editor (Untested) — GP200 Studio',
      description:
        'A free browser editor for the Valeton GP-150 and GP-180: open, edit and back up patches. New, and not yet tested on a real GP-150 or GP-180.',
      ogType: 'website',
      jsonLd: [],
    },
  },
  {
    path: '/guide',
    shell: 'guide',
    kind: 'guide',
    sitemap: { priority: '0.9', lastmod: NEWEST },
    meta: {
      path: '/guide',
      title: 'GP200 Studio Guide: Valeton GP-200, End to End',
      description: GUIDE_DESCRIPTION,
      ogType: 'article',
      jsonLd: guideHubGraph(),
    },
  },
  ...GUIDE_SECTIONS.map<Route>((section) => ({
    path: `/guide/${section.slug}`,
    shell: 'guide',
    kind: 'guide',
    sitemap: { priority: '0.7', lastmod: section.lastmod },
    meta: {
      path: `/guide/${section.slug}`,
      title: section.metaTitle,
      description: section.metaDescription,
      ogType: 'article',
      jsonLd: guideSectionGraph(section),
    },
  })),
  {
    // Served with a real 404 status by Workers Assets, and kept out of both
    // the sitemap and the index.
    path: '/404',
    shell: 'guide',
    kind: 'error',
    meta: {
      path: '/404',
      title: 'Page not found — GP200 Studio',
      description: 'That page does not exist. Head back to the GP200 Studio editor or the guide.',
      ogType: 'website',
      robots: 'noindex, follow',
      jsonLd: [],
    },
  },
];

export const SITEMAP_ROUTES = ROUTES.filter((route) => route.sitemap);
