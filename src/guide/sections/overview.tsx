import { Shot } from '../Shot';
import { A, H2, List, Note } from '../prose';
import { SHOT_H, SHOT_W, type GuideShot } from '../manifest';

const LANDING: GuideShot = {
  src: '/guide/01-landing.png',
  width: SHOT_W,
  height: SHOT_H,
  alt: 'GP200 Studio landing screen with the connect button and the open-without-connecting link',
  caption:
    "The landing screen: plug in your GP-200 and click the big button, or open without connecting to try the editor on a blank preset.",
};

export function OverviewBody() {
  return (
    <>
      <p>
        GP200 Studio is a browser-based editor and loop station for the Valeton
        GP-200 multi-effects floor unit. Load, build, and edit presets entirely
        in your browser, then push changes live to a connected GP-200 over
        USB-MIDI. It's free and open source (GPL-3.0); the code lives on{' '}
        <A href="https://github.com/kabir0st/gp200-studio">GitHub</A>.
      </p>
      <Note title="Note">
        <p>
          Device features (live sync, patch management, saving to the unit) need
          a GP-200 connected over USB in <strong>Chrome or Edge</strong>. Web
          MIDI isn't available in Firefox or Safari. Offline, you can still edit
          patches and import/export files.
        </p>
      </Note>
      <Shot shot={LANDING} priority />

      <H2>What you can do with it</H2>
      <List>
        <li>
          <strong>Edit a patch</strong> on{' '}
          <A href="/guide/pedalboard-editor">a pedalboard</A>: turn knobs, swap
          and move <A href="/guide/changing-effects">the pedals</A>, and set the
          patch volume, pan and tempo on{' '}
          <A href="/guide/control-deck">the deck</A>.
        </li>
        <li>
          <strong>Set up your feet</strong>:{' '}
          <A href="/guide/patch-settings">CTRL switches, expression pedals and the FX loop</A>{' '}
          in a patch, <A href="/guide/footswitch-actions">what every footswitch does</A>{' '}
          on the pedal, and <A href="/guide/bulk-apply">one layout copied to many patches</A>.
        </li>
        <li>
          <strong>Manage all 256 patches</strong>:{' '}
          <A href="/guide/managing-patches">rename, rearrange, back up and restore</A>{' '}
          them, find them by the amp they use, and put them in{' '}
          <A href="/guide/set-lists">set lists</A> for a gig.
        </li>
        <li>
          <strong>Shape the whole pedal</strong> with{' '}
          <A href="/guide/global-eq">the Global EQ</A> on a graph, and{' '}
          <A href="/guide/match-loudness">match the loudness</A> of your patches.
        </li>
        <li>
          <strong>Load your own sounds</strong>:{' '}
          <A href="/guide/load-ir-from-wav">cabinet IRs from WAV files</A> and{' '}
          <A href="/guide/import-nam-model">NAM amp models</A>, turned into
          SnapTones.
        </li>
        <li>
          <strong>Practise</strong> with{' '}
          <A href="/guide/loop-station">the loop station</A> and{' '}
          <A href="/guide/drum-machine">the drum machine</A>.
        </li>
      </List>
      <p>
        There is also a separate, newer page for{' '}
        <A href="/guide/gp-150-gp-180">the GP-150 and GP-180</A>. It has not been
        tried on a real one yet.
      </p>
    </>
  );
}
