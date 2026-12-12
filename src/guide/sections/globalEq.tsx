import { H2, List, Note } from '../prose';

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
        The panel is headed &quot;Global EQ · whole pedal&quot; and says
        &quot;Applies to every patch. Not saved in a patch.&quot; That is
        exactly how it works: the Global EQ belongs to the whole pedal, not to
        the patch you have open. Loading, saving or changing a patch never
        changes it, and it is not in a <code>.prst</code> file.
      </p>

      <H2>The controls</H2>
      <p>
        There is a <strong>Level</strong> (0 to 100) with an on/off switch for
        the whole Global EQ, and six sections from low to high. Each section has
        its own on/off switch.
      </p>
      <List>
        <li>
          <strong>Low Cut</strong>: a frequency from 20 Hz to 20 kHz, or{' '}
          <strong>Off</strong> at the bottom end of the slider.
        </li>
        <li>
          <strong>Band 1</strong>, <strong>Band 2</strong>, <strong>Band 3</strong>{' '}
          and <strong>Band 4</strong>: each has a <strong>Frequency</strong>{' '}
          (20 Hz to 20 kHz), a <strong>Q</strong> (0.1 to 10.0, how narrow the
          band is) and a <strong>Gain</strong> (−20 dB to +20 dB).
        </li>
        <li>
          <strong>High Cut</strong>: a frequency from 20 Hz to 20 kHz, or{' '}
          <strong>Off</strong> at the top end of the slider.
        </li>
      </List>
      <p>
        Every value is shown in the units the pedal uses (Hz or kHz, dB, or a
        plain number). A section that is switched off shows its controls
        dimmed, but you can still move them, so you can set a band up first and
        switch it on afterwards.
      </p>

      <H2>Moving the controls</H2>
      <p>
        The frequency and Q sliders are not straight lines. They are
        logarithmic, so that the low end and the high end both get room: the
        middle of a frequency slider is a few hundred Hz, not 10 kHz. The gain
        slider is a straight line with a small mark at 0 dB.
      </p>
      <p>
        For an exact value use the <strong>−</strong> and <strong>+</strong>{' '}
        buttons beside each slider for small steps, or type a number in the box
        and press Enter (or leave the box). Typing is only sent when you finish
        it, so half a number is never sent. In a cut's box you can also type{' '}
        <em>off</em>. On a phone the buttons and boxes are large enough for a
        finger.
      </p>
      <p>
        With the keyboard, Tab moves between the controls. On a slider the arrow
        keys move it a little, Page Up and Page Down a lot, and Home and End go
        to the ends, which for a cut filter means Off. The switches work with
        Space or Enter.
      </p>

      <H2>What happens when you change something</H2>
      <p>
        Each change is sent to the pedal as you move the control. After you stop,
        the app reads the Global EQ back from the pedal and compares it with
        what you asked for. The line under the heading shows the result, and it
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
          The editor software from the maker lists two more filters in the
          Global EQ. The pedal's own menu does not show them, so this app does
          not show them and does not touch them.
        </p>
      </Note>
    </>
  );
}
