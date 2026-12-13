import { Shot } from '../Shot';
import { A, H2, List, Note } from '../prose';
import { SHOT_H, SHOT_W, type GuideShot } from '../manifest';

const PLAN: GuideShot = {
  src: '/guide/23-match-loudness.png',
  width: SHOT_W,
  height: SHOT_H,
  alt: 'The plan for five patches with the measured loudness, the volume now, the new volume and the change',
  caption: 'The plan: how loud each patch is, and the new volume that would bring it to the target.',
};

export function LoudnessBody() {
  return (
    <>
      <p>
        <strong>Match loudness</strong> makes a group of patches about equally
        loud. You play the same thing on each patch, the app listens through the
        pedal&apos;s USB audio and measures how loud each one is, then it works
        out a new <strong>patch volume</strong> for each. Nothing is changed
        until you press <strong>APPLY</strong>, and the only thing it ever
        changes is the patch volume setting. It needs a connected GP-200.
      </p>

      <H2>What it measures</H2>
      <p>
        It measures <strong>your playing</strong>, recorded from the
        pedal&apos;s USB audio return. A browser cannot play a test sound into
        the pedal&apos;s re-amp inputs, so a standard test signal is not
        possible. That is why you play: pick a chord strum and a few notes, and
        play the same thing on every patch.
      </p>

      <H2>How to use it</H2>
      <List>
        <li>
          Open <strong>PATCHES</strong> in the top bar (see{' '}
          <A href="/guide/managing-patches">Managing patches</A>) and select the
          patches you want to match. If you select nothing, the bank you are
          looking at is used. You need at least 2 patches, and at most 64 in one
          run.
        </li>
        <li>
          Press <strong>MATCH LOUDNESS</strong>.
        </li>
        <li>
          Press <strong>CONNECT AUDIO</strong> and allow the microphone when the
          browser asks. The app only uses the GP-200&apos;s own audio input. If
          it cannot find one, it stops and tells you; it never records from
          another device. Play a few notes: the level bar should move.
        </li>
        <li>
          Choose how long to listen to each patch, then start. For each patch the
          app switches the pedal to it, waits a moment, gives you a short{' '}
          <em>Get ready</em>, and then says <em>Play now</em>. Play the same
          thing every time, for the whole recording.
        </li>
        <li>
          If one go went wrong, press <strong>REDO</strong> for that patch, or{' '}
          <strong>SKIP</strong> to leave it out. <strong>CANCEL</strong> stops
          the run and puts the pedal back on the patch it was on.
        </li>
        <li>
          Check the plan. You choose what to match: the middle value of all the
          patches (the default), one patch you pick, or a number you type. The
          table shows each patch&apos;s loudness, its volume now, the new volume
          and the change.
        </li>
        <li>
          Leave <strong>download a backup first</strong> ticked, then press{' '}
          <strong>APPLY</strong>. A backup ZIP of the patches is saved before
          anything is written.
        </li>
        <li>
          Press <strong>CHECK THE RESULT</strong> to measure the changed patches
          again. It shows each patch next to the target, so you can see that the
          change worked.
        </li>
      </List>
      <p>
        Do not touch the pedal&apos;s volume knob while this runs, and keep
        everything else the same from the first patch to the last.
      </p>
      <Shot shot={PLAN} priority />

      <H2>What the warnings mean</H2>
      <List>
        <li>
          <strong>Nothing was heard</strong> (silent): no sound was picked up.
          Check that the pedal is the audio input, that you played, and that the
          patch is not muted. This patch is not changed.
        </li>
        <li>
          <strong>Too quiet</strong>: the sound was so faint that the number
          cannot be trusted. Play louder or check the input. Not changed.
        </li>
        <li>
          <strong>Short recording</strong> (too short): too little of what you
          played was loud enough to measure. Play for the whole recording, or
          use a longer listening time. Not changed, unless you choose to include
          it.
        </li>
        <li>
          <strong>Clipped</strong>: the recording got as loud as it can go, so
          it is not accurate. Not changed. Lower the volume of that patch a bit
          and measure it again.
        </li>
        <li>
          <strong>Volume 0</strong>: a patch whose volume is 0 is silent, and 0
          cannot be scaled. It is not changed.
        </li>
        <li>
          <strong>Volume limit</strong>: patch volume goes from 1 to 100, so a
          patch may not be able to reach the target. The note says how far it
          can go. It is set as close as possible.
        </li>
      </List>

      <H2>Facts worth knowing</H2>
      <List>
        <li>
          The USB level follows the patch volume exactly. Volume 100 is only
          about 6 dB louder than 50, and volume 1 is about 34 dB quieter than 50.
          That is the most a patch can be moved.
        </li>
        <li>
          The numbers are <strong>LUFS</strong>, a standard loudness measure
          (BS.1770, with a filter that follows how we hear, and quiet gaps left
          out). A higher number, closer to 0, is louder. They are the loudness of
          the USB return, not of the pedal&apos;s analog outputs.
        </li>
        <li>
          The result depends on what you play. Play the same part on every
          patch, and expect small differences between runs.
        </li>
        <li>
          The pedal&apos;s <strong>USB Rec Level</strong> and the global EQ and
          volume settings are not measured and not changed. The manual says the
          global EQ does not affect the USB audio, so a loudness difference that
          comes from the global EQ is not seen here.
        </li>
        <li>
          The only thing written is the patch volume, one patch at a time, and
          each patch is read back to check it. Before writing, the app checks the
          patch is still the one you measured, and skips it if its name or
          volume has changed.
        </li>
      </List>
      <Note title="Check it by ear">
        <p>
          Loudness is a number, and what sounds equal depends on the sound. After
          you apply, play through the patches on the pedal and nudge any that
          still feel off.
        </p>
      </Note>
    </>
  );
}
