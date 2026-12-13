import { Shot } from '../Shot';
import { A, H2, List, Note } from '../prose';
import { SHOT_H, SHOT_W, type GuideShot } from '../manifest';

const LOADER: GuideShot = {
  src: '/guide/21-load-ir.png',
  width: SHOT_W,
  height: SHOT_H,
  alt: 'The Load IR from WAV window with a file chosen, its options, two small graphs and the Hear it button',
  caption: 'A WAV file ready to load: the options, what the pedal will keep, and the two graphs.',
};

export function IrLoaderBody() {
  return (
    <>
      <p>
        The GP-200 has 20 <strong>User IR</strong> slots. An IR (impulse
        response) is the recorded sound of a speaker cabinet, and the pedal uses
        it in its cab block. <strong>Load IR from WAV</strong> takes a{' '}
        <code>.wav</code> file from your computer, shapes it into what the pedal
        keeps, and writes it into the slot you choose. It needs a connected
        GP-200.
      </p>
      <p>
        Open the <strong>PATCHES</strong> button in the top bar (see{' '}
        <A href="/guide/managing-patches">Managing patches</A>), find the{' '}
        <strong>USER IRS &amp; SNAPTONES</strong> row, and press{' '}
        <strong>Load IR from WAV…</strong>. The list under it shows the names of
        the 20 slots, read from the pedal, and lets you rename a filled one.
      </p>
      <Shot shot={LOADER} priority />

      <H2>Which files work</H2>
      <List>
        <li>
          <strong>WAV files</strong>, mono or stereo, at any sample rate, with 8,
          16, 24 or 32-bit samples (whole numbers or floating point).
        </li>
        <li>
          Not MP3, not FLAC, and not a compressed WAV. A compressed WAV is
          refused with a message, and so is a file that is not a WAV at all. Save
          or export the IR as a plain WAV and try again.
        </li>
        <li>A file that is completely silent cannot be loaded.</li>
      </List>
      <p>
        Choose the file with the file button, or drop it onto the window.
      </p>

      <H2>What the pedal keeps</H2>
      <p>
        The pedal stores exactly 1024 samples at 44.1 kHz. That is about 23
        milliseconds, which is short, so what happens to your file depends on its
        length and rate:
      </p>
      <List>
        <li>
          <strong>Longer than that</strong>: the end is cut off. By default a
          short soft fade-out is put on the cut so it does not click.
        </li>
        <li>
          <strong>Another sample rate</strong> (48 kHz or 96 kHz, say): it is
          converted to 44.1 kHz for you.
        </li>
        <li>
          <strong>Shorter than that</strong>: the rest is filled with silence.
        </li>
      </List>
      <p>
        A box under the options tells you in plain words what will happen to this
        file, and warns you if the file is silent or if the sound is so loud that
        it will be clipped.
      </p>

      <H2>The options</H2>
      <List>
        <li>
          <strong>Name</strong>: up to 15 characters, plain letters, numbers and
          symbols. The pedal shows this name.
        </li>
        <li>
          <strong>Channel</strong>: only shown for stereo files, because the pedal
          takes one channel. Choose Left, Right or a Mix of both.
        </li>
        <li>
          <strong>Cut silence at the start</strong>: removes the quiet gap before
          the sound begins, so more of the 23 milliseconds is the IR itself.
        </li>
        <li>
          <strong>Soft fade-out when the end is cut off</strong>: on by default.
          Only matters when the file is longer than the pedal keeps.
        </li>
        <li>
          <strong>Make it louder</strong>: off by default, so nothing changes
          unless you choose it. It raises the whole IR by the number of dB shown
          next to it, just enough that its highest peak fits without clipping. It
          only ever raises an IR, and the shape of the sound stays the same. When
          a file is clearly quiet, a note above the option points this out.
        </li>
      </List>

      <H2>Loaded IRs can sound quieter than the built-in cabs</H2>
      <p>
        The pedal plays a User IR about 17.5 dB below the level of the file.
        In our measurements on the pedal, a full-scale IR was about 6 dB quieter
        than the built-in UK G12 cab with both cabs at the same Volume. Turning
        the cab Volume from 50 up to 100 adds about 6 dB, which brings the IR
        level with the G12 at Volume 50. A quiet IR is quieter still.{' '}
        <strong>Make it louder</strong> helps with that, and the cab&apos;s own
        Volume knob can do the rest. In our measurement, making a quiet IR 20 dB
        louder raised the pedal&apos;s output by 20 dB.
        &quot;Hear it&quot; always plays at a fixed comfortable level, so it does
        not show this difference.
      </p>

      <H2>The graphs and Hear it</H2>
      <p>
        Two small graphs show what will be written. The <strong>waveform</strong>{' '}
        shows how loud the IR is across its 23 milliseconds, and the{' '}
        <strong>frequency response</strong> shows how loud each pitch range is,
        low on the left to high on the right. They update when you change an
        option.
      </p>
      <p>
        <strong>Hear it</strong> plays a short test chord through the IR. This
        happens only in your browser, using your computer&apos;s speakers or
        headphones. Nothing is sent to the pedal, and it is only a rough idea of
        the sound.
      </p>

      <H2>Choosing the slot</H2>
      <p>
        Pick one of the 20 slots. Empty slots are marked <em>empty</em>. If you
        pick a slot that already has an IR, a red warning says it will be
        replaced, and you must tick the box that says you understand before the
        button works.
      </p>
      <Note title="Save the old one first">
        <p>
          The pedal cannot give an IR back, so this app cannot read the old one
          or restore it. Once it is replaced it is gone for good. If you want to
          keep it, make sure you still have its original file before you load.
        </p>
      </Note>

      <H2>Loading, and Cancel</H2>
      <p>
        Press the button (it reads &quot;Load into slot 5&quot; or &quot;Replace
        &quot;Name&quot; in slot 5&quot;). A progress bar shows the upload.
        While it runs, the options are locked and the window cannot be closed.
        You can press <strong>Cancel</strong> to stop. After a cancel the pedal
        ignores messages for a second or two, so wait a moment before doing
        anything else. The slot keeps its old IR when you cancel in time, and the
        result says what the slot reads now. Once the last part has been sent,
        Cancel is switched off.
      </p>

      <H2>The result</H2>
      <p>
        When it ends you get one of four messages, and the app checks the pedal
        itself before saying so:
      </p>
      <List>
        <li>
          <strong>Loaded</strong>: the pedal confirmed the IR and shows the new
          name.
        </li>
        <li>
          <strong>Loaded, not double-checked</strong>: the IR is probably there,
          but the pedal did not send every confirmation, or its name could not be
          read back. The message says which. Look at the slot&apos;s name in the
          list to be sure.
        </li>
        <li>
          <strong>Not loaded</strong>: it did not work, and the slot may be
          unchanged or half-written.
        </li>
        <li>
          <strong>Cancelled</strong>: you stopped it.
        </li>
      </List>
      <p>
        If it was not loaded, reconnect the pedal and try again. A shorter or
        nearer USB cable, or a USB port directly on the computer instead of a
        hub, often helps. Also check that nothing else (an editor app, another
        browser tab) is talking to the pedal. <strong>Load another</strong> goes
        back to the file step.
      </p>
      <p>
        On success the name you gave appears on the pedal and in the User IR
        list.
      </p>

      <H2>Limits</H2>
      <List>
        <li>
          The pedal cannot give an IR back, so the app cannot show you, export or
          restore what is in a slot. Only the names can be read.
        </li>
        <li>
          This app cannot hear the IR through the pedal. Use the cab block on the
          pedal to listen to the real result.
        </li>
        <li>
          Only the 20 User IR slots can be loaded. The pedal&apos;s other IR
          names are shown for reference and are read-only.
        </li>
        <li>It has been tested on a GP-200 only.</li>
      </List>
    </>
  );
}
