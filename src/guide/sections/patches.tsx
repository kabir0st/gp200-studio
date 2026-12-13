import { Shot } from '../Shot';
import { A, H2, List } from '../prose';
import { SHOT_H, SHOT_W, type GuideShot } from '../manifest';

const MANAGER: GuideShot = {
  src: '/guide/10-patch-manager.png',
  width: SHOT_W,
  height: SHOT_H,
  alt: 'The patch manager side sheet listing device slots with the FILE row',
  caption:
    'The patch manager: all 256 slots with search, the FILE row for single .prst files, and the buttons for the selected patch at the bottom.',
};

const SLOTS: GuideShot = {
  src: '/guide/18-irs-and-snaptones.png',
  width: SHOT_W,
  height: SHOT_H,
  alt: 'The patch manager with the User IRs and SnapTones list open, each filled slot with a Rename button',
  caption: 'USER IRS & SNAPTONES: what is in the 20 User IR and 10 SnapTone slots, read from the pedal.',
};

const REARRANGE: GuideShot = {
  src: '/guide/15-rearrange.png',
  width: SHOT_W,
  height: SHOT_H,
  alt: 'The patch list with two patches moved up, the changed slots marked MOVED, and an APPLY button',
  caption: 'A preview of the new order: two patches moved up, five slots marked MOVED. Nothing is written until APPLY.',
};

const RESTORE: GuideShot = {
  src: '/guide/16-restore-backup.png',
  width: SHOT_W,
  height: SHOT_H,
  alt: 'The restore question, listing which patch goes into which slot and what is there now',
  caption: 'RESTORE ZIP: each slot with the patch that would go in and the one that is there now, before anything is written.',
};

export function PatchesBody() {
  return (
    <>
      <p>
        The <strong>PATCHES</strong> button in the top bar opens the patch
        manager, a side sheet listing all 256 device slots (64 banks × A–D) with
        names and search. It also hosts the <strong>FILE</strong> row for
        importing/exporting <code>.prst</code> files, which works without a
        device. With a GP-200 connected, per slot you can:
      </p>
      <List>
        <li>
          <strong>Activate</strong>: switch the unit to that slot.
        </li>
        <li>
          <strong>Open</strong>: pull the slot into the editor.
        </li>
        <li>
          <strong>Export</strong>: download the slot as a <code>.prst</code>{' '}
          file.
        </li>
        <li>
          <strong>Import</strong>: write a <code>.prst</code> into the slot (with
          an overwrite prompt). Pick several files at once and they fill the
          slots from there on, in name order.
        </li>
        <li>
          <strong>Rename</strong>: rename the slot (16 characters).
        </li>
      </List>
      <p>
        You can also export several patches at once to a single{' '}
        <code>.zip</code>: shift-click a second slot for a range, or ctrl-click
        (cmd-click on a Mac) to pick slots one at a time, then press{' '}
        <strong>EXPORT SELECTED</strong>. <strong>EXPORT BANK</strong> takes the
        selected bank, and <strong>EXPORT ALL</strong> takes all 256: a full
        backup of your pedal in one file. The top bar's{' '}
        <strong>LOAD</strong> and <strong>SAVE AS</strong> use a slot picker to
        pull a patch into the editor or write the current patch to a chosen slot.
      </p>
      <Shot shot={MANAGER} />

      <H2>Set lists, favourites and filters</H2>
      <p>
        The patch manager also has a <strong>SET LISTS</strong> tab, a star on
        every patch for favourites, and live filters above the list. They are
        explained on the <A href="/guide/set-lists">Set lists</A> page. The
        search box also finds patches by the amp or effect they use, and every
        pedal on the board has a button that shows all patches with the same
        model.
      </p>

      <H2>User IRs and SnapTones</H2>
      <p>
        Above the patch list, the <strong>USER IRS &amp; SNAPTONES</strong>{' '}
        button opens two lists read fresh from the pedal: the 20{' '}
        <strong>User IRs</strong> (the cabinet impulse responses you can load
        yourself) and the 10 <strong>SnapTones</strong>, split into AMP 1-5 and
        DST 1-5. A slot that was never filled is marked <em>empty</em>. Press{' '}
        <strong>Refresh</strong> to read the lists again. Press{' '}
        <strong>Load IR from WAV…</strong> to put a WAV file into one of the 20
        User IR slots; the{' '}
        <A href="/guide/load-ir-from-wav">Load IR from WAV</A> page explains it
        step by step.
      </p>
      <p>
        To rename one, press <strong>Rename</strong> on its row, type the new
        name and press Enter or <strong>Save</strong> (Esc or{' '}
        <strong>Cancel</strong> keeps the old name). Names are plain letters,
        numbers and basic symbols, up to 15 characters; anything else is left
        out. Only the name is sent: nothing else about the slot is
        touched, and patches that use the slot keep working. Empty slots cannot be renamed,
        and there is no way to delete a slot here.
      </p>
      <p>
        After saving, the app asks the pedal for the name again and tells you
        what it found. &quot;Read back from the pedal&quot; means the pedal
        reports the new name. &quot;Could not be confirmed&quot; means the name was sent
        but the pedal did not answer when asked, so look at the pedal or press{' '}
        <strong>Refresh</strong> to see whether it took. The new name then shows
        in the CAB, AMP and DST effect lists, on the pedals in your chain and in
        the patch filters.
      </p>
      <Shot shot={SLOTS} />

      <H2>Match loudness</H2>
      <p>
        <strong>MATCH LOUDNESS</strong> sets the volumes of the selected patches
        so they sound about equally loud. The{' '}
        <A href="/guide/match-loudness">Match loudness</A> page explains it step
        by step.
      </p>

      <H2>Copy, paste and swap</H2>
      <p>
        <strong>COPY</strong> reads the selected patch into the app's own
        clipboard, and <strong>PASTE</strong> writes it over the selected slot
        (the old patch there is gone, so copy it first if you want it).{' '}
        <strong>SWAP</strong> exchanges two selected patches straight away. Each
        of these writes to the pedal as soon as you press it.
      </p>

      <H2>Rearranging patches</H2>
      <p>
        To put patches in a new order, drag them in the list. Nothing is written
        to the pedal while you do: the list shows a <em>preview</em> of the new
        order, and the slots that changed are marked. Pick one patch, or several
        (shift-click a range, ctrl-click one at a time) and drag any of the
        picked rows: they move together, in the same order. On a phone or
        tablet, drag by the grip (⠿) at the start of a row, as dragging the row
        itself scrolls the list. Press <strong>Esc</strong> during a drag to drop
        nothing.
      </p>
      <List>
        <li>
          <strong>Keyboard</strong>: select a row and press Alt+Up or Alt+Down to
          move it, and Ctrl+Z (cmd+Z on a Mac) to undo, Ctrl+Shift+Z or Ctrl+Y
          to redo. <strong>▲ UP</strong> and <strong>▼ DOWN</strong> move the
          selected patches one place in the preview, and{' '}
          <strong>UNDO</strong>, <strong>REDO</strong> and <strong>RESET</strong>{' '}
          step back through your changes.
        </li>
        <li>
          The <strong>NOW</strong> mark follows the patch you are playing. When
          you apply, the pedal ends up on that same patch, wherever it went.
        </li>
        <li>
          While there is a preview, the buttons that work on a slot number
          (activate, open, rename, copy and so on) are switched off, because the
          numbers no longer match the pedal. Apply or reset first.
        </li>
        <li>
          Closing the manager with a preview asks whether to discard it.
        </li>
      </List>
      <p>
        Press <strong>APPLY</strong> to write it all in one go. You see what goes
        where, and <strong>Download a backup</strong> is ticked: the patches
        about to be replaced are saved to a ZIP first. Writing takes about two
        seconds per patch, and each is read back to check it. Patches are written
        in small groups that swap among themselves, so at any moment at most one
        patch of a group is held only in the app. <strong>Cancel</strong> stops
        after the current group, never in the middle of one. If a write fails,
        the app stops, and puts the patch that was in flight on the clipboard so
        you can <strong>PASTE</strong> it back. The backup has everything too.
      </p>
      <Shot shot={REARRANGE} />

      <H2>Restoring and erasing</H2>
      <p>
        <strong>RESTORE ZIP</strong> puts the patches of an exported ZIP back
        into their slots. The slot comes from the start of each file name (
        <code>7B Name.prst</code>), so keep that part if you rename files.
        Patches that are already the same on the pedal are skipped.{' '}
        <strong>ERASE</strong> replaces the selected patches with a blank one
        called INIT, as the pedal has no empty slots.
      </p>
      <Shot shot={RESTORE} />
      <p>
        Restoring, importing several files and erasing all show you a list of
        what goes where first. Leave <strong>Download a backup</strong> ticked
        and the patches about to be replaced are saved to a ZIP, which you can
        restore to undo it. <A href="/guide/bulk-apply">Bulk Apply</A> has the
        same option. Writing takes about two seconds per patch, and each one is
        read back to check it. <strong>Cancel</strong> stops after the current
        patch.
      </p>
      <p>
        ZIPs exported by older versions of this app don't include the Quick
        Access knobs or the FX loop's send and return levels. Restoring one sets
        those to their defaults, so export a fresh backup.
      </p>
    </>
  );
}
