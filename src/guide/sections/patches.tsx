import { Shot } from '../Shot';
import { A, H2, List } from '../prose';
import { SHOT_H, SHOT_W, type GuideShot } from '../manifest';

const MANAGER: GuideShot = {
  src: '/guide/10-patch-manager.png',
  width: SHOT_W,
  height: SHOT_H,
  alt: 'The patch manager side sheet listing device slots with the FILE row',
  caption:
    'The patch manager: all 256 slots with search, plus the FILE row for .prst import and export.',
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

      <H2>Restoring and erasing</H2>
      <p>
        <strong>RESTORE ZIP</strong> puts the patches of an exported ZIP back
        into their slots. The slot comes from the start of each file name (
        <code>7B Name.prst</code>), so keep that part if you rename files.
        Patches that are already the same on the pedal are skipped.{' '}
        <strong>ERASE</strong> replaces the selected patches with a blank one
        called INIT, as the pedal has no empty slots.
      </p>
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
