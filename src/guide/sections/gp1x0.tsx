import { Shot } from '../Shot';
import { A, H2, List, Note } from '../prose';
import { SHOT_H, SHOT_W, type GuideShot } from '../manifest';

const PAGE: GuideShot = {
  src: '/guide/24-gp150-gp180.png',
  width: SHOT_W,
  height: SHOT_H,
  alt: 'The GP-150 and GP-180 page with a GP-180 patch file open and a notice that it is untested',
  caption: 'The GP-150 and GP-180 page with a patch file open. No pedal is needed for this.',
};

export function Gp1x0Body() {
  return (
    <>
      <p>
        GP200 Studio has a separate page for the Valeton <strong>GP-150</strong>{' '}
        and <strong>GP-180</strong>, at <A href="/gp150-gp180">/gp150-gp180</A>.
        It is a smaller tool than the GP-200 editor, and it is{' '}
        <strong>new and has not been tried on a real GP-150 or GP-180</strong>.
        It was built from published protocol notes and tested against a
        simulated pedal only. If you own one of these pedals, please try the
        read-only parts first and tell us how it went on the{' '}
        <A href="https://github.com/kabir0st/gp200-studio/issues">issue tracker</A>.
      </p>

      <Note title="The GP-200 editor is not touched">
        The two pedals speak different languages over USB. The GP-150/GP-180
        page keeps its own connection and never opens a GP-200, and the GP-200
        editor never opens a GP-150 or GP-180. A GP-200 patch file (it is
        bigger) is refused on the GP-150/GP-180 page, and the other way round.
      </Note>
      <Shot shot={PAGE} priority />

      <H2>Which pedals work where</H2>
      <List>
        <li>
          <strong>GP-200, GP-200R, GP-200X, GP-200JR, GP-200LT</strong>: the
          main editor, everything in this guide.
        </li>
        <li>
          <strong>GP-150 and GP-180</strong>: the GP-150/GP-180 page. 200
          patches, numbered 001 to 200, with twelve blocks (PRE, WAH, DST, NS,
          AMP, NR, CAB, EQ, MOD, DLY, RVB, VOL).
        </li>
      </List>

      <H2>What you can do</H2>
      <List>
        <li>
          <strong>Without a pedal</strong>: open <code>.prst</code> files,
          look at and edit the blocks and knobs, start a blank patch, and
          download the result. Pick GP-150 or GP-180 first: the two files differ
          only in a checksum.
        </li>
        <li>
          <strong>Connect</strong> (Chrome or Edge): the page finds your pedal
          by its USB name. If the name does not say GP-150 or GP-180 the page
          does not guess; you choose the port and the model yourself.
        </li>
        <li>
          <strong>Read</strong>: the 200 patch names, any patch (without
          switching the pedal to it), and the patch the pedal is on.
        </li>
        <li>
          <strong>Back up</strong>: one ZIP with all 200 patches as{' '}
          <code>.prst</code> files. This only reads.
        </li>
        <li>
          <strong>Live edits</strong> (experimental): moving a knob or a block
          switch on the patch the pedal is on is sent to the pedal straight
          away. It is <em>not saved</em>; choosing another patch on the pedal
          undoes it.
        </li>
        <li>
          <strong>Effect names and knob ranges</strong> come from Valeton's
          own list for these pedals. An effect the list does not know shows as
          its number.
        </li>
      </List>

      <H2>Saving a patch to the pedal (experimental)</H2>
      <p>
        This is off until you turn it on, and it can lose a patch. It has not
        been tested on a real GP-150 or GP-180. The safeguards:
      </p>
      <List>
        <li>It works on one slot at a time. There is no ZIP restore, no erase and no moving many patches.</li>
        <li>It only runs when the pedal model is sure (named by the pedal, or chosen by you).</li>
        <li>Before it writes, the page reads the slot and saves the old patch as a file on your computer. If that file is not saved, nothing is written.</li>
        <li>After the write it reads the slot back and compares. If the new patch is not there it puts the old one back and checks again.</li>
        <li>If even that fails it tells you, and turns writing off.</li>
      </List>

      <H2>For owners of a GP-150 or GP-180: a safe first test</H2>
      <List>
        <li>Back up the pedal with Valeton's own software first, if you can.</li>
        <li>Connect, and check the page names the right model and shows your 200 patch names. Nothing is written so far.</li>
        <li>Click a few patches. Check that the blocks and knobs match what the pedal shows, and that the pedal did not change patch.</li>
        <li>Press <strong>Back up all patches</strong> and keep the ZIP. Open one file again with Open .prst.</li>
        <li>Move a knob on the patch the pedal is on and listen. Switch patch on the pedal and check it comes back as it was.</li>
        <li>Only then, if you want to: pick a slot you do not need, turn on saving, write a patch to it, and check on the pedal that it is there and sounds right. The old patch is downloaded first.</li>
        <li>Tell us what happened, including anything odd, with your pedal model.</li>
      </List>

      <H2>Not available for these pedals</H2>
      <p>
        Footswitch and CTRL editing, dragging blocks to reorder the chain, set
        lists, loudness matching, the loop station, loading IRs, NAM and
        SnapTone files, the Global EQ, renaming patches on the pedal on its
        own, and converting GP-200 patches. Custom firmware is not supported.
      </p>

      <H2>Credits</H2>
      <p>
        The protocol and file layout come from USB captures by the
        Valeton-GP180-Rev-Eng project and from VLTN-Tone-Studio (both
        GPL-3.0), checked against files from a real GP-180. GP200 Studio is
        independent and not affiliated with Valeton.
      </p>
    </>
  );
}
