import { Shot } from '../Shot';
import { H2, List, Note } from '../prose';
import { SHOT_H, SHOT_W, type GuideShot } from '../manifest';

const TABLE: GuideShot = {
  src: '/guide/14-footswitch-actions.png',
  width: SHOT_W,
  height: SHOT_H,
  alt: 'The Footswitch actions tab with a tap and a hold action for each footswitch in Stomp mode',
  caption: 'The Stomp table: what each footswitch does when you tap it and when you hold it.',
};

export function FootswitchActionsBody() {
  return (
    <>
      <p>
        The GP-200 decides what each of its footswitches does from three
        tables, one for each footswitch mode: <strong>Patch</strong>,{' '}
        <strong>Stomp</strong> and <strong>User</strong>. This tab lets you see
        those tables and change them. Open <strong>Patch Settings</strong> (the
        SETTINGS drawer on a computer, the DEVICE tab on a phone) and choose{' '}
        <strong>Footswitch actions</strong>. It needs a connected GP-200.
      </p>
      <p>
        These settings belong to the whole pedal, not to the patch you have
        open. Changing them does not touch your patches, and loading another
        patch does not change them. That is different from the{' '}
        <strong>Footswitches</strong> tab next to it, which chooses which
        effect blocks each CTRL switch toggles inside one patch.
      </p>

      <H2>The three modes</H2>
      <p>
        Pick <strong>Patch</strong>, <strong>Stomp</strong> or{' '}
        <strong>User</strong> at the top to look at that table. Only one mode is
        in use on the pedal at a time, and the panel says which: &quot;The pedal
        is in Stomp mode now&quot;. Looking at another table does not change
        the pedal. If you want the pedal to use the table you are looking at,
        press <strong>Use Stomp mode on the pedal</strong> (with the name of the
        table you picked). That switch is held back like any other change until
        you press Apply.
      </p>

      <H2>Tap, hold and combos</H2>
      <p>
        Each of the eight footswitches has two actions: what it does when you
        tap it, and what it does when you hold it. Four more rows are
        combinations of two switches pressed together: FS1 + FS5, FS5 + FS6,
        FS6 + FS7 and FS7 + FS8 (the pedal's Dual FS pairs). Each action is picked from a list: None, CTRL 1
        to 8, Looper, Drum, Tuner, Tap, Bank and Patch stepping, Patch A to D,
        Bank, Drum Patch stepping, Exp1 A/B and Midi. Some actions are not
        offered for every row, the same as on the pedal.
      </p>
      <Shot shot={TABLE} priority />

      <H2>Apply and Discard</H2>
      <p>
        Nothing is sent while you change the lists. A changed row is marked and
        says what it was before. The <strong>Apply</strong> button shows how many
        changes are waiting, for example &quot;Apply 3 changes&quot;, and sends
        only those. <strong>Discard</strong> throws your changes away and goes
        back to what the pedal holds. If you close the drawer (Esc, the close
        button, a click outside it) or switch to another tab in Patch Settings
        before pressing Apply, the app asks &quot;Discard your footswitch
        changes?&quot;. <strong>Keep editing</strong> is selected first, so a
        stray Enter does not lose anything. Moving between the Patch, Stomp and
        User tables never asks, because your changes stay.
      </p>
      <p>
        After writing, the app reads the tables back from the pedal and compares
        them with what you asked for. You see &quot;Written to the pedal and read
        back identical&quot; only when they match. What the panel shows afterwards
        is what the pedal reported, not what the app hoped it would be.
      </p>

      <H2>Actions this app does not know</H2>
      <p>
        If the pedal holds an action this app has no name for, the list shows it
        as &quot;Unknown&quot; with its code, for example &quot;Unknown
        (0x16)&quot;. It is kept exactly as it is unless you pick something else
        for that row, and it is never rewritten when you change other rows.
      </p>

      <H2>If a write fails</H2>
      <p>
        If the pedal does not accept a change, a red message names the actions
        that did not land, for example &quot;Stomp FS3 HOLD: wanted Tuner, pedal
        has Looper&quot;, and says whether the pedal was put back as it was. The
        tables are then reloaded from the pedal so you can see what it really
        holds, and your changes are cleared. Press <strong>Try again</strong> to
        send the same changes once more, or fix the cause first: check the USB
        cable, and that nothing else (an editor app, another browser tab) is
        talking to the pedal.
      </p>
      <Note title="Good to know">
        <p>
          Changing the tables rewrites settings stored on the pedal itself. If you
          rely on a particular setup, note it down or take a patch backup first;
          the tables are not part of a <code>.prst</code> file.
        </p>
      </Note>
      <List>
        <li>The tables are read fresh each time you open the tab.</li>
        <li>With no GP-200 connected the tab only asks you to connect.</li>
      </List>
    </>
  );
}
