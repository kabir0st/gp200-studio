import { Shot } from '../Shot';
import { A, H2, List, Note } from '../prose';
import { SHOT_H, SHOT_W, type GuideShot } from '../manifest';

const LISTEN: GuideShot = {
  src: '/guide/22-import-nam.png',
  width: SHOT_W,
  height: SHOT_H,
  alt: 'The Import a NAM model window with three buttons to compare the NAM, the SnapTone and the dry guitar',
  caption: 'Switch between the original NAM, what the pedal will get and the dry guitar while it plays.',
};

export function NamImportBody() {
  return (
    <>
      <p>
        <strong>Import NAM</strong> takes an amp or pedal model made for Neural
        Amp Modeler (a <code>.nam</code> file), turns it into a{' '}
        <strong>SnapTone</strong>, lets you listen to the result in your
        browser, and writes it into one of the GP-200&apos;s 10 SnapTone slots.
        Turning the file into a SnapTone and listening work without a pedal.
        Sending needs a connected GP-200. We checked it on a real GP-200 with six
        NAM files: clean and crunchy amps come out close, high-gain ones do not.
      </p>
      <p>
        Open the <strong>PATCHES</strong> button in the top bar (see{' '}
        <A href="/guide/managing-patches">Managing patches</A>), find the{' '}
        <strong>USER IRS &amp; SNAPTONES</strong> row and press{' '}
        <strong>Import NAM…</strong>.
      </p>

      <Note title="It is an approximation">
        <p>
          The pedal does not run NAM files. A NAM file is a large neural network.
          The pedal runs a much simpler thing, a SnapTone. The app works out the
          SnapTone that behaves most like your NAM, so what you get is a
          copy that is close in some ways and different in others. It will not
          sound exactly like the NAM.
        </p>
      </Note>

      <H2>Which files work</H2>
      <List>
        <li>
          <strong>WaveNet models</strong>, the kind the NAM trainer makes by
          default (the older <em>A1</em> and the newer <em>A2</em> kinds, in the
          usual sizes).
        </li>
        <li>
          <strong>Other kinds of NAM model</strong>, such as LSTM models, cannot
          be used. The dialog says so in plain words and nothing can be sent.
        </li>
        <li>A file that is not a NAM file, or is damaged, is refused with a message.</li>
      </List>
      <p>
        After you choose a file the dialog shows its name, its type, its sample
        rate and whether it can be used.
      </p>

      <H2>Preparing</H2>
      <p>
        A usable file is prepared straight away. A progress bar shows the steps
        (reading, rendering the NAM, fitting, checking). It can take a little
        while, it runs in the background so the page stays usable, and you can
        press <strong>Cancel preparing</strong>.
      </p>

      <H2>Listening</H2>
      <p>
        The same short piece of guitar is played three ways, and you switch
        between them while it plays:
      </p>
      <List>
        <li>
          <strong>Original NAM</strong>: the guitar through your NAM file.
        </li>
        <li>
          <strong>What the pedal will get</strong>: the guitar through the
          SnapTone that will be sent. This is worked out by this app, not by the
          pedal, so it is our best idea of the result and not a recording of the
          pedal.
        </li>
        <li>
          <strong>Dry guitar</strong>: the guitar before any amp.
        </li>
      </List>
      <p>
        <strong>Match the loudness</strong> is on by default, so one version does
        not seem better just because it is louder. The volume starts at a safe
        level; turn your speakers down first anyway. A built-in guitar sample is
        used, or press <strong>Use my own audio file</strong> to try your own
        playing (up to 30 seconds). Nothing is sent to the pedal while you
        listen.
      </p>
      <Shot shot={LISTEN} priority />
      <p>
        Under the buttons a sentence and a small table say how close the
        SnapTone is to the NAM at three input levels: clean, crunch and loud.
        The numbers describe our model of the SnapTone. We checked on a real
        GP-200 that it plays like that model, but only with a few NAM files. If
        the app thinks the match is poor, it says that too, and any warnings are
        listed below it.
      </p>

      <H2>Choosing the slot</H2>
      <p>
        The pedal has 10 SnapTone slots: the first five are in the AMP bank, the
        last five in the DST bank. Each is shown with its name and whether it is{' '}
        <em>empty</em> or <em>in use</em>. A slot marked empty is a hint from the
        pedal that nothing was loaded there, and the app picks one for you if it
        can. Give the SnapTone a name (up to 15 plain characters; it starts from
        the file name).
      </p>
      <Note title="Replacing a SnapTone cannot be undone">
        <p>
          A SnapTone cannot be read back from the pedal, so the app cannot show
          you what a slot holds or restore it. If you pick a slot that is in use,
          a red warning names the slot and its current name, and you must tick
          the box before <strong>Send to pedal</strong> works. The old SnapTone
          is lost for good. If you want to keep it, make sure you still have
          the source it was made from.
        </p>
      </Note>

      <H2>Sending, and Cancel</H2>
      <p>
        <strong>Send to pedal</strong> shows a progress bar. While it runs the
        window cannot be closed. <strong>Cancel</strong> stops it until the last
        part has been sent; after that it is switched off. The app then checks
        the pedal and says what the slot reads. After a cancel the pedal ignores
        messages for a second or two.
      </p>
      <p>
        When it ends you get <strong>Sent</strong>,{' '}
        <strong>Sent, not double-checked</strong> (probably there, but the pedal
        did not confirm everything, so look at the slot&apos;s name),{' '}
        <strong>Not sent</strong> (the slot may be unchanged) or{' '}
        <strong>Cancelled</strong>. The slot list is read again afterwards.
      </p>

      <H2>What can go wrong</H2>
      <List>
        <li>
          <strong>The pedal does not answer.</strong> Reconnect it, use a
          shorter cable or a port directly on the computer, and check no other
          editor or browser tab is talking to it.
        </li>
        <li>
          <strong>The result sounds different on the pedal.</strong> Possible:
          the listening here is our model of the SnapTone. On a real pedal it
          matched for six test NAM files, but high-gain captures are only a
          rough match even in the model. Please try the result on the pedal
          before relying on it.
        </li>
        <li>
          <strong>Preparing fails.</strong> The message says why; usually the
          file is not a supported kind of model. Try another file.
        </li>
        <li>
          <strong>No sound when you press a listening button.</strong> Your
          browser may block sound until you have clicked in the page, or the
          volume is down.
        </li>
      </List>

      <H2>Limits</H2>
      <List>
        <li>Only WaveNet models, and only as an approximation.</li>
        <li>
          The app cannot hear the SnapTone through the pedal. Listen on the
          pedal itself to judge the real result.
        </li>
        <li>It has been tried on one real GP-200 with six NAM files; every file is different.</li>
      </List>
    </>
  );
}
