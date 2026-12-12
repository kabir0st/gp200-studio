import { renderToStaticMarkup } from 'react-dom/server';
import { Landing } from '@/components/Landing';
import { StartScreen } from '@/components/start/StartScreen';
import { EditorShell } from './EditorShell';
import { Gp1x0Shell } from '@/components/gp1x0/Gp1x0Shell';
import { GuideHub } from '@/guide/GuideHub';
import { GuideSectionPage } from '@/guide/GuideSection';
import { NotFound } from '@/guide/NotFound';
import { headFor } from '@/seo/head';
import { ROUTES, SITEMAP_ROUTES, type Route } from '@/seo/routes';
import { abs } from '@/seo/site';
import { STUB_MIDI_DEVICE } from './stubMidiDevice';

/**
 * The only module Node imports from the app.
 *
 * Its import closure must stay SSR-clean: no module-scope window, document,
 * AudioContext, ResizeObserver or gsap. In practice that means it must never
 * import App.tsx, which pulls in PedalBoard → useFlipReorder (which calls
 * gsap.registerPlugin at module scope) and useAudioMeter (which reads
 * AudioContext.prototype). `StartScreen`, `Landing` and the guide tree are
 * all clean, and
 * tests/unit/prerenderSafety.test.ts runs this file under a node environment
 * so a future import that breaks the rule fails a test rather than the build.
 *
 * renderToStaticMarkup rather than renderToString: the guide pages are never
 * hydrated (no React ships to them at all), and `/` and `/home` are mounted
 * with createRoot, not hydrateRoot — so React's hydration markers would be dead
 * weight in every byte of every page.
 */

export interface RenderedPage {
  head: string;
  body: string;
  shell: Route['shell'];
}

/** A front page (StartScreen at `/`, Landing at `/home`), rendered exactly as
 *  the app renders it, from a disconnected stub. Using the real component (not
 *  a hand-written copy) is what stops the static and live pages drifting
 *  apart. */
// This module is a Node build entry and is never part of a browser bundle, so
// fast refresh does not apply to it. Mixing a component with render() and
// sitemapXml() is the whole point of the file.
// eslint-disable-next-line react/only-export-components
function FrontPage({ component: Page }: { component: typeof StartScreen | typeof Landing }) {
  return (
    <Page
      midiDevice={STUB_MIDI_DEVICE}
      onOpenBlank={() => {}}
      onOpenCurrent={() => {}}
      loadError={null}
      onDismissError={() => {}}
    />
  );
}

function bodyFor(route: Route): string {
  if (route.path === '/') return renderToStaticMarkup(<FrontPage component={StartScreen} />);
  if (route.path === '/home') return renderToStaticMarkup(<FrontPage component={Landing} />);
  if (route.path === '/editor') return renderToStaticMarkup(<EditorShell />);
  if (route.path === '/gp150-gp180') return renderToStaticMarkup(<Gp1x0Shell />);
  if (route.path === '/404') return renderToStaticMarkup(<NotFound />);
  if (route.path === '/guide') return renderToStaticMarkup(<GuideHub />);
  const slug = route.path.replace('/guide/', '');
  return renderToStaticMarkup(<GuideSectionPage slug={slug} />);
}

export function render(path: string): RenderedPage {
  const route = ROUTES.find((candidate) => candidate.path === path);
  if (!route) throw new Error(`No route registered for ${path}`);
  return { head: headFor(route.meta), body: bodyFor(route), shell: route.shell };
}

/** Paths to emit, in build order. */
export const ROUTE_PATHS: string[] = ROUTES.map((route) => route.path);

export function sitemapXml(): string {
  const urls = SITEMAP_ROUTES.map((route) => {
    // abs(), not a literal: the origin has exactly one definition (seo/site.ts)
    // and every URL the build emits — canonical, og:url, sitemap loc, the
    // robots.txt line below — has to agree with it or a domain move breaks a
    // subset of them silently.
    const loc = abs(route.path);
    return [
      '  <url>',
      `    <loc>${loc}</loc>`,
      `    <lastmod>${route.sitemap!.lastmod}</lastmod>`,
      '    <changefreq>monthly</changefreq>',
      `    <priority>${route.sitemap!.priority}</priority>`,
      '  </url>',
    ].join('\n');
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls,
    '</urlset>',
    '',
  ].join('\n');
}

/**
 * robots.txt, generated rather than shipped as a static public/ file so the
 * Sitemap line cannot drift from ORIGIN. It was a hardcoded literal, which made
 * the origin a two-place edit on a domain move with nothing to catch the half
 * that got missed.
 */
export function robotsTxt(): string {
  return ['User-agent: *', 'Allow: /', '', `Sitemap: ${abs('/sitemap.xml')}`, ''].join('\n');
}
