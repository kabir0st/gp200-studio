import { Shot } from '../Shot';
import { H2, List, Note } from '../prose';
import { SHOT_H, SHOT_W, type GuideShot } from '../manifest';

const GRAPH: GuideShot = {
  src: '/guide/13-global-eq.png',
  width: SHOT_W,
  height: SHOT_H,
  alt: 'The Global EQ graph with six coloured points, the curve of the whole EQ and the dials of band 3',
  caption: 'The Global EQ: band 3 was just dragged up. The dashed line is the EQ before that change.',
};

export function GlobalEqBody() {
  return (
    <>
      <p>
        The GP-200 has an equaliser of its own that sits after everything else:
        the pedal's <strong>Global EQ</strong> menu (GLOBAL SETTINGS, then
        Global EQ). This page is that menu with real controls. On a computer,
        press <strong>GLOBAL EQ</strong> in the top bar. On a phone, open the{' '}
        <strong>DEVICE</strong> tab and look for the <strong>Global EQ</strong>{' '}
        panel. It needs a connected GP-200.
      </p>
      <p>
        The panel says &quot;Applies to every patch. Not saved in a patch.&quot;
        That is exactly how it works: the Global EQ belongs to the whole pedal,
        not to the patch you have open. Loading, saving or changing a patch never
        changes it, and it is not in a <code>.prst</code> file.
      </p>

      <H2>The graph</H2>
      <p>
        The graph runs from 20 Hz on the left to 20 kHz on the right. Up is
        louder, down is quieter. Each of the six sections has its own colour and
        its own point:
      </p>
      <List>
        <li>
          <strong>L</strong>, the <strong>Low Cut</strong>: a frequency from 20 Hz
          to 20 kHz, or <strong>Off</strong>.
        </li>
        <li>
          <strong>1</strong> to <strong>4</strong>, the four bands: each has a{' '}
          <strong>frequency</strong> (20 Hz to 20 kHz), a <strong>gain</strong>{' '}
          (−20 dB to +20 dB) and a <strong>Q</strong> (0.1 to 10.0, how narrow the
          band is).
        </li>
        <li>
          <strong>H</strong>, the <strong>High Cut</strong>: a frequency from 20 Hz
          to 20 kHz, or <strong>Off</strong>.
        </li>
      </List>
      <p>
        The white line is all of them together. After you change something, a
        dashed line shows the EQ as it was before, so you can compare.
      </p>
      <Shot shot={GRAPH} priority />

      <H2>Shaping the sound</H2>
      <List>
        <li>
          <strong>Drag a point</strong> sideways for frequency and up or down for
          gain. Hold Shift to move ten times slower.
        </li>
        <li>
          <strong>Turn the mouse wheel over a band&apos;s point</strong> to make it
          narrower or wider (Q), or drag one of the two small grips beside the
          selected band. On a phone, use the grips or the Q dial.
        </li>
        <li>
          <strong>Double-click a band&apos;s point</strong> (double tap on a phone) to put
          it back to 0 dB.
        </li>
        <li>
          <strong>Drag L or H past the edge of the graph</strong> to switch that
          cut Off. Drag it back in to use it again.
        </li>
        <li>
          <strong>±6, ±12 and ±24 dB</strong> zoom the graph. It zooms out by
          itself when a band needs the room.
        </li>
      </List>
      <p>
        Under the graph, each section shows its values and has an on/off button.
        Press one to bring up its dials. Turn a dial by dragging up or down, or
        type the exact value in the box under it: 314, 1.5k and, for a cut, off
        all work. Typing is only sent when you press Enter or leave the box. A
        section that is switched off has a dashed outline, but you can still move
        it, so you can set it up first and switch it on afterwards.
      </p>
      <p>
        The button at the top switches the whole Global EQ on or off, and{' '}
        <strong>Level</strong> (0 to 100) is the dial at the bottom right.
      </p>
      <p>
        With the keyboard, Tab moves between the points and the dials. On a point,
        left and right change the frequency, up and down the gain, and Page Up and
        Page Down the Q. Hold Shift for smaller steps.
      </p>

      <H2>What happens when you change something</H2>
      <p>
        Each change is sent to the pedal as you move the control. After you stop,
        the app reads the Global EQ back from the pedal and compares it with
        what you asked for. The line under the dials shows the result, and it
        says <strong>Confirmed on the pedal</strong> only when the pedal's own
        answer matched. If the pedal did not keep something, the panel says
        which value it holds instead, and shows what the pedal reported, not
        what the app hoped for. <strong>Read again</strong> reads the pedal
        fresh at any time, for example after you changed something on the pedal
        itself.
      </p>

      <H2>Putting the old values back</H2>
      <p>
        <strong>Put back the values from before</strong> writes back the values
        the pedal had before this app changed anything this time (since you
        connected), then reads them back to confirm. It is greyed out until
        there is something to put back.
      </p>

      <Note title="Good to know">
        <p>
          The Global EQ is hard on the ears if you boost it a lot. Take care
          with big boosts and protect your hearing: lower your monitors or
          headphones first, and move gain up in small steps.
        </p>
        <p>
          According to the Valeton manual, the Global EQ does not affect the USB
          audio output.
        </p>
        <p>
          The curve is worked out from the values, not measured on the pedal.
          Valeton does not publish the exact shape of its filters. The cuts are
          drawn as 12 dB per octave filters.
        </p>
        <p>
          The editor software from the maker lists two more filters in the
          Global EQ, a low shelf and a high shelf. The pedal's own menu does not
          show them, so this app does not draw them and does not touch them. If
          one of them is switched on, the panel tells you.
        </p>
      </Note>
    </>
  );
}
