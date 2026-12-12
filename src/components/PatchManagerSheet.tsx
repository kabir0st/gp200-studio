import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Dialog } from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import { PatchPicker } from './PatchPicker';
import { PatchSetListActions } from './PatchSetListActions';
import { SetListPanel } from './SetListPanel';
import { SheetTabs, type SheetTab } from './SheetTabs';
import { usePickerFilters } from '@/hooks/usePickerFilters';
import type { SetListsApi } from '@/hooks/useSetLists';
import type { PatchGear } from '@/core/patchGear';
import { UserIrDialog } from './UserIrDialog';
import { NamImportDialog } from './NamImportDialog';
import type { ToneSlot } from '@/core/toneSlots';
import type { SnapToneUploadOptions, SnapToneUploadResult } from '@/core/snaptoneDevice';
import { LoudnessDialog } from './LoudnessDialog';
import { useAudioEngine } from './AudioEngineProvider';
import type { AudioMeterApi } from '@/hooks/useAudioMeter';
import { createBrowserCapture } from '@/audio/loudness-capture';
import type { LoudnessCapture, WriteReport } from '@/hooks/useLoudnessMatch';
import type { GP200Preset } from '@/core/types';
import { USER_IR_SLOTS } from '@/core/userIr';
import type { UserIrSlotInfo, UserIrUploadOptions, UserIrUploadResult } from '@/core/userIrDevice';
import { SlotWritePanel } from './SlotWritePanel';
import { SysExCodec } from '@/core/SysExCodec';
import {
  planErase,
  planImport,
  planRestore,
  type PatchFile,
  type SlotWrite,
  type WritePlan,
} from '@/core/patchBackup';
import type { SlotBatchProgress } from '@/core/slotBatch';
import {
  canRedo,
  canUndo,
  identityOrder,
  initialHistory,
  isIdentity,
  movedPositions,
  moveBlock,
  positionOf,
  pushOrder,
  redoOrder,
  shiftBlock,
  undoOrder,
  type OrderHistory,
} from '@/core/slotOrder';
import {
  EMPTY_SELECTION,
  collapseToAnchor,
  selectAll,
  selectSlot,
  selectedSlots as slotsOf,
  type SlotSelection,
} from '@/core/slotSelection';

export interface PatchManagerSheetProps {
  open: boolean;
  /** Show only patches using this model when the sheet opens (see PatchPicker incomingGear). */
  findRequest?: { block: number; model: string; nonce: number } | null;
  onClose: () => void;
  connected: boolean;
  presetNames: (string | null)[];
  /** What each slot's patch is built from, for the gear filters (null = not read yet). */
  slotGear: (PatchGear | null)[];
  /** The set lists and favourites, kept by the app (one instance). */
  setLists: SetListsApi;
  namesLoadProgress: number;
  /** True while the background pass is re-verifying cache-seeded names. */
  namesSyncing?: boolean;
  currentSlot: number | null;
  onActivate: (slot: number) => Promise<void>;
  onOpenInEditor: (slot: number) => Promise<void>;
  onExportSlot: (slot: number) => Promise<void>;
  onExportSlots: (slots: number[]) => Promise<void>;
  bulkProgress: SlotBatchProgress | null;
  onCancelBulk: () => void;
  onImportToSlot: (slot: number, bytes: Uint8Array) => Promise<void>;
  /** Write many slots, downloading what they hold now first if `backup`. */
  onWriteSlots: (writes: SlotWrite[], backup: boolean) => Promise<WriteReport | void>;
  /** Read one stored slot without selecting it for editing (loudness matching). */
  onReadSlot: (slot: number) => Promise<GP200Preset>;
  /** Replaces the real GP-200 audio capture (tests). */
  loudnessCapture?: LoudnessCapture;
  /** Read a slot into the in-app clipboard. */
  onCopySlot: (slot: number) => Promise<void>;
  /** Write the clipboard into a slot. */
  onPasteToSlot: (slot: number) => Promise<void>;
  /** Exchange the contents of two slots. */
  onSwapSlots: (first: number, second: number) => Promise<void>;
  /** Put the patches in `order` (order[i] = the slot whose patch goes to slot i),
   *  downloading what they hold now first if `backup`. Resolves true when the
   *  pedal was changed, false when nothing was written. */
  onMoveSlots: (order: number[], backup: boolean) => Promise<boolean>;
  /** Label of whatever is on the clipboard, or null when it is empty. */
  clipboardLabel: string | null;
  onRenameSlot: (slot: number, name: string) => Promise<void>;
  onRefreshNames: () => void;
  /** Load a .prst into the editor buffer (pushes + saves when connected). */
  onImportFile: (bytes: Uint8Array) => void;
  /** Open the editor's export-preset dialog for the current patch. */
  onExportRequest: () => void;
  /** User-IR slot names enumerated at connect (30 entries; empty offline). */
  userIrNames: string[];
  /** Read the names of the 20 User IR slots from the pedal. */
  onReadUserIrSlots: () => Promise<UserIrSlotInfo[]>;
  /** Load an IR into a User IR slot. */
  onUploadUserIr: (
    slot: number,
    name: string,
    samples: Int32Array,
    options: UserIrUploadOptions,
  ) => Promise<UserIrUploadResult>;
  /** NAM import: read the 10 SnapTone slots and send a SnapTone. The button is hidden when absent. */
  onReadSnapToneSlots?: () => Promise<ToneSlot[]>;
  onUploadSnapTone?: (
    slot: number,
    name: string,
    blob: Uint8Array,
    options: SnapToneUploadOptions,
  ) => Promise<SnapToneUploadResult>;
  /** Why the last patch action failed. Shown in the sheet because the app's own
   *  error banner sits behind this dialog's overlay. */
  errorMessage?: string | null;
  onDismissError?: () => void;
  /** How the last run of writes went, when it went well. */
  noticeMessage?: string | null;
  onDismissNotice?: () => void;
}

function bankSlotsOf(slot: number): number[] {
  const base = Math.floor(slot / 4) * 4;
  return [base, base + 1, base + 2, base + 3];
}

const HOLD_TITLE = 'Apply or reset the new order first';
const MOVE_NOTE = 'Writing takes about two seconds per patch. Cancel stops after the current group of swaps, never in the middle of one.';

/** The app's audio engine, or null where the sheet runs without one (tests). */
function useEngineIfAny(): AudioMeterApi | null {
  try {
    return useAudioEngine();
  } catch {
    return null;
  }
}

/**
 * Right-anchored side sheet listing all 256 device slots (64 banks × A–D)
 * with search, activate, open-in-editor, rename, per-slot .prst export /
 * import, bulk export (bank / all → single .zip), and runs of writes (restore
 * a .zip, import several files, erase). Also hosts the
 * editor-buffer FILE row (import/export the current patch as .prst), which
 * works without a connected device. The pedalboard stays visible so slot
 * browsing is audible/visible in context.
 */
export function PatchManagerSheet({
  open,
  findRequest = null,
  onClose,
  connected,
  presetNames,
  slotGear,
  setLists,
  namesLoadProgress,
  namesSyncing = false,
  currentSlot,
  onActivate,
  onOpenInEditor,
  onExportSlot,
  onExportSlots,
  bulkProgress,
  onCancelBulk,
  onImportToSlot,
  onWriteSlots,
  onReadSlot,
  loudnessCapture,
  onCopySlot,
  onPasteToSlot,
  onSwapSlots,
  onMoveSlots,
  clipboardLabel,
  onRenameSlot,
  onRefreshNames,
  onImportFile,
  onExportRequest,
  userIrNames,
  onReadUserIrSlots,
  onUploadUserIr,
  onReadSnapToneSlots,
  onUploadSnapTone,
  errorMessage = null,
  onDismissError,
  noticeMessage = null,
  onDismissNotice,
}: PatchManagerSheetProps) {
  // Anchor + extras. The anchor is what every single-slot action acts on, so
  // multi-select sits on top of those buttons without changing them.
  const [selection, setSelection] = useState<SlotSelection>(EMPTY_SELECTION);
  const selected = selection.anchor;
  const [tab, setTab] = useState<SheetTab>('patches');
  // Stage view: the set list full screen. Escape leaves it before it closes the sheet.
  const [stage, setStage] = useState(false);
  const [irListOpen, setIrListOpen] = useState(false);
  const [irDialogOpen, setIrDialogOpen] = useState(false);
  const [namDialogOpen, setNamDialogOpen] = useState(false);
  const [loudnessOpen, setLoudnessOpen] = useState(false);
  const [loudnessSlots, setLoudnessSlots] = useState<number[]>([]);
  const audioEngine = useEngineIfAny();
  const engineRef = useRef(audioEngine);
  engineRef.current = audioEngine;
  const defaultCapture = useMemo(() => createBrowserCapture(() => engineRef.current), []);
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [busy, setBusy] = useState(false);
  // Set while an import waits for its overwrite prompt. 'active' is the FILE
  // row's import, which is saved to whichever slot the pedal is on.
  const [pendingImport, setPendingImport] = useState<number | 'active' | null>(null);
  const pendingImportRef = useRef<Uint8Array | null>(null);
  // A restore, import of several files, or erase that waits for a yes.
  const [pendingWrite, setPendingWrite] = useState<{ title: string; plan: WritePlan } | null>(null);
  // Closing the sheet would put the board's knobs back in reach, and turning one
  // mid-write would break the patch being sent.
  const [writing, setWriting] = useState(false);
  // The order being arranged: order[i] is the slot whose patch sits at position
  // i. Nothing reaches the pedal until APPLY.
  const [history, setHistory] = useState<OrderHistory>(initialHistory);
  const order = history.present;
  const pending = !isIdentity(order);
  const [confirmingMove, setConfirmingMove] = useState(false);
  const [askDiscard, setAskDiscard] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const zipInputRef = useRef<HTMLInputElement>(null);
  const editorFileInputRef = useRef<HTMLInputElement>(null);

  const overwriteSlot = pendingImport === 'active' ? currentSlot : pendingImport;
  const namesLoading = namesLoadProgress < 256;
  const bulkRunning = bulkProgress !== null;
  const moveDisabled = !connected || selected === null || busy || bulkRunning;
  const actionsDisabled = moveDisabled || pending;
  const holdOr = (title: string) => (pending ? HOLD_TITLE : title);

  const previewNames = useMemo(
    () => (isIdentity(order) ? presetNames : order.map((from) => presetNames[from] ?? null)),
    [order, presetNames],
  );
  const shownCurrent = currentSlot === null ? null : positionOf(order, currentSlot);
  const movedSet = useMemo(() => new Set(movedPositions(order)), [order]);
  const pickerFilters = usePickerFilters(setLists, slotGear, presetNames, order, pending);
  const shown = (on: boolean) => ({ display: on ? 'contents' : 'none' });

  useEffect(() => {
    if (open && connected) return;
    setHistory((prev) => (
      prev.past.length === 0 && prev.future.length === 0 && isIdentity(prev.present)
        ? prev
        : initialHistory()
    ));
    setConfirmingMove(false);
    setAskDiscard(false);
  }, [open, connected]);

  useEffect(() => {
    if (!open) setStage(false);
  }, [open]);

  // While the loudness dialog works the pedal, nothing else may start.
  useEffect(() => {
    if (!open) setLoudnessOpen(false);
  }, [open]);
  useEffect(() => {
    setBusy(loudnessOpen);
  }, [loudnessOpen]);

  let selectedLabel = '';
  if (selected !== null) selectedLabel = SysExCodec.slotToLabel(selected);
  let currentLabel = '-';
  if (shownCurrent !== null) currentLabel = SysExCodec.slotToLabel(shownCurrent);

  const selectedSlots = slotsOf(selection);
  const matchSlots = selectedSlots.length >= 2
    ? selectedSlots
    : (selected ?? currentSlot) === null ? [] : bankSlotsOf((selected ?? currentSlot) as number);
  let matchTitle = 'Make the selected patches (or this bank) equally loud by setting their volumes';
  if (pending) matchTitle = HOLD_TITLE;
  else if (!connected) matchTitle = 'Connect the pedal first';
  else if (matchSlots.length < 2) matchTitle = 'Select at least 2 patches first';

  function handleSelect(slot: number, modifiers?: { shift: boolean; toggle: boolean }) {
    setRenaming(false);
    setSelection((prev) => selectSlot(prev, slot, modifiers));
  }

  function selectBank() {
    if (selected === null) return;
    setSelection((prev) => selectAll(prev, bankSlotsOf(selected)));
  }

  function clearSelection() {
    setSelection(collapseToAnchor);
  }

  function handleActivateFromPicker(slot: number) {
    if (connected && !pending) void runBusy(() => onActivate(slot));
  }

  async function runBusy(action: () => Promise<void>) {
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  }

  function arrange(result: { order: number[]; positions: number[] }, anchorPosition: number) {
    if (result.order === order) return;
    const anchorPatch = order[anchorPosition];
    const anchor = positionOf(result.order, anchorPatch);
    setRenaming(false);
    setHistory((prev) => pushOrder(prev, result.order));
    setSelection({ anchor, extra: new Set(result.positions.filter((at) => at !== anchor)) });
  }

  function handleDragMove(draggedSlot: number, insertBefore: number) {
    const inSelection = selectedSlots.includes(draggedSlot);
    const positions = inSelection ? selectedSlots : [draggedSlot];
    arrange(
      moveBlock(order, positions, insertBefore),
      inSelection && selected !== null ? selected : draggedSlot,
    );
  }

  function nudge(delta: -1 | 1) {
    if (selected === null) return;
    arrange(shiftBlock(order, selectedSlots, delta), selected);
  }

  function resetOrder() {
    setHistory((prev) => pushOrder(prev, identityOrder()));
  }

  function handleKeyDown(event: React.KeyboardEvent) {
    if (!(event.ctrlKey || event.metaKey) || writing) return;
    const target = event.target as HTMLElement;
    if (target.tagName === 'TEXTAREA' || (target.tagName === 'INPUT'
      && !['checkbox', 'radio', 'button'].includes((target as HTMLInputElement).type))) return;
    const key = event.key.toLowerCase();
    if (key === 'z' && !event.shiftKey) {
      event.preventDefault();
      setHistory(undoOrder);
    } else if ((key === 'z' && event.shiftKey) || (key === 'y' && event.ctrlKey)) {
      event.preventDefault();
      setHistory(redoOrder);
    }
  }

  async function confirmMove(backup: boolean) {
    setConfirmingMove(false);
    setWriting(true);
    try {
      await runBusy(async () => {
        if (await onMoveSlots(order, backup)) setHistory(initialHistory());
      });
    } finally {
      setWriting(false);
    }
  }

  // Dialog moves the focus whenever its onClose changes, so what it gets is a
  // fixed function that calls the latest handler.
  const closeHandler = useRef<() => void>(() => {});
  useEffect(() => {
    closeHandler.current = () => {
      // Esc while the IR loader is open belongs to the loader, not the sheet.
      if (writing || irDialogOpen || loudnessOpen) return;
      if (stage) {
        setStage(false);
      } else if (askDiscard) {
        setAskDiscard(false);
      } else if (pending) {
        setAskDiscard(true);
      } else {
        onClose();
      }
    };
  });
  const handleClose = useCallback(() => closeHandler.current(), []);

  function discardAndClose() {
    setHistory(initialHistory());
    setAskDiscard(false);
    setConfirmingMove(false);
    onClose();
  }

  function startRename() {
    if (selected === null) return;
    setRenameValue(presetNames[selected] ?? '');
    setRenaming(true);
  }

  async function commitRename() {
    if (selected === null || !renameValue.trim()) {
      setRenaming(false);
      return;
    }
    const name = renameValue.trim().slice(0, 16);
    setRenaming(false);
    await runBusy(() => onRenameSlot(selected, name));
  }

  async function handleImportFiles(files: File[], startSlot: number) {
    const read = await Promise.all(files.map(async (file): Promise<PatchFile> => (
      { name: file.name, data: new Uint8Array(await file.arrayBuffer()) }
    )));
    askToWrite({
      title: `Import ${files.length} files, starting at ${SysExCodec.slotToLabel(startSlot)}?`,
      plan: planImport(read, startSlot),
    });
  }

  async function handleZipPick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    let plan: WritePlan;
    try {
      plan = await planRestore(new Uint8Array(await file.arrayBuffer()));
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      plan = { writes: [], rejected: [{ name: file.name, reason }] };
    }
    askToWrite({ title: `Restore ${file.name}?`, plan });
  }

  async function confirmWrite(backup: boolean) {
    if (!pendingWrite) return;
    const { writes } = pendingWrite.plan;
    setPendingWrite(null);
    setWriting(true);
    try {
      await runBusy(async () => { await onWriteSlots(writes, backup); });
    } finally {
      setWriting(false);
    }
  }

  // One question at a time: a newer one replaces the other.
  function askToWrite(write: NonNullable<typeof pendingWrite>) {
    setPendingImport(null);
    setPendingWrite(write);
  }

  function askToImport(target: NonNullable<typeof pendingImport>) {
    setPendingWrite(null);
    setPendingImport(target);
  }

  function handleImportPick(e: React.ChangeEvent<HTMLInputElement>) {
    const files = [...e.target.files ?? []];
    if (files.length === 0 || selected === null) return;
    if (files.length > 1) {
      e.target.value = '';
      void handleImportFiles(files, selected);
      return;
    }
    const file = files[0];
    const targetSlot = selected;
    const reader = new FileReader();
    reader.onload = (ev) => {
      pendingImportRef.current = new Uint8Array(ev.target!.result as ArrayBuffer);
      askToImport(targetSlot);
    };
    reader.readAsArrayBuffer(file);
    e.target.value = '';
  }

  async function confirmImport() {
    const slot = pendingImport;
    const bytes = pendingImportRef.current;
    setPendingImport(null);
    pendingImportRef.current = null;
    if (slot === null || !bytes) return;
    if (slot === 'active') {
      importToEditor(bytes);
      return;
    }
    await runBusy(() => onImportToSlot(slot, bytes));
  }

  function importToEditor(bytes: Uint8Array) {
    onImportFile(bytes);
    onClose();
  }

  function handleEditorFilePick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const bytes = new Uint8Array(ev.target!.result as ArrayBuffer);
      if (!connected || currentSlot === null) {
        importToEditor(bytes);
        return;
      }
      pendingImportRef.current = bytes;
      askToImport('active');
    };
    reader.readAsArrayBuffer(file);
    e.target.value = '';
  }

  function handleEditorExport() {
    // Close before opening ExportPresetDialog: a stacked Dialog would
    // double-bind the document Escape handler and fight this focus trap.
    onClose();
    onExportRequest();
  }

  return (
    <>
    <Dialog
      open={open}
      onClose={handleClose}
      title="Patch Manager"
      placement="right"
      maxWidth={stage ? 'max-w-none' : 'max-w-2xl'}
      padding="p-0"
      className="flex flex-col"
      closeOnOverlayClick={!busy && !bulkRunning}
    >
      {/* display: contents keeps the sheet's flex column; this only catches keys */}
      <div className="contents" onKeyDown={handleKeyDown}>
      {/* Header */}
      <div
        className="flex items-center gap-3 px-4 py-3 flex-shrink-0"
        style={{ borderBottom: '1px solid var(--border-active)' }}
      >
        <span className="font-mono-display font-bold" style={{ color: 'var(--text-primary)' }}>
          PATCHES
        </span>
        <span
          className="font-mono-display text-caption"
          style={{ color: 'var(--text-muted)' }}
        >
          now: {currentLabel}
        </span>
        {namesSyncing && !namesLoading && (
          <span
            className="font-mono-display text-caption"
            style={{ color: 'var(--text-muted)' }}
            title="Verifying cached names against the device"
          >
            syncing…
          </span>
        )}
        <button
          type="button"
          onClick={onRefreshNames}
          disabled={!connected || namesLoading || namesSyncing || bulkRunning || pending}
          className="font-mono-display text-caption px-2 py-0.5 rounded disabled:opacity-40"
          style={{ border: '1px solid rgba(0,0,0,0.20)', color: 'var(--text-muted)' }}
          title={holdOr('Re-read all slot names from the device')}
        >
          REFRESH
        </button>
        <button
          type="button"
          onClick={handleClose}
          disabled={writing}
          className="ml-auto disabled:opacity-40"
          aria-label="Close patch manager"
          title={writing ? 'Cancel the transfer, or let it finish, to close' : undefined}
          style={{ color: 'var(--text-muted)' }}
        >
          ✕
        </button>
      </div>

      {!stage && <SheetTabs tab={tab} onChange={setTab} />}

      <div id="sheet-panel-patches" role="tabpanel" aria-labelledby="sheet-tab-patches" style={shown(tab === 'patches')}>
      {/* Editor-buffer file I/O: works offline, unlike the per-slot actions */}
      <div
        className="flex items-center gap-2 px-4 py-2 flex-shrink-0"
        style={{ borderBottom: '1px solid var(--border-active)' }}
      >
        <span
          className="font-mono-display text-caption"
          style={{ color: 'var(--text-muted)' }}
        >
          FILE
        </span>
        <Button
          size="sm"
          variant="secondary"
          // It saves to the patch the pedal is on, which mid-run is whichever
          // one is being written.
          disabled={busy || bulkRunning || pending}
          onClick={() => editorFileInputRef.current?.click()}
          title={holdOr('Load a .prst file into the editor (pushes + saves to the pedal when connected)')}
        >
          IMPORT .PRST
        </Button>
        <Button
          size="sm"
          variant="secondary"
          disabled={writing || pending}
          onClick={handleEditorExport}
          title={holdOr("Name and download the editor's current patch as a .prst file")}
        >
          EXPORT .PRST
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => window.print()}
          title="Print a rig sheet: this patch, its footswitches, and the slot list"
        >
          PRINT
        </Button>
        <input
          ref={editorFileInputRef}
          type="file"
          accept=".prst"
          className="hidden"
          aria-hidden="true"
          tabIndex={-1}
          onChange={handleEditorFilePick}
        />
      </div>

      {/* User-IR slots, enumerated once per connect. The first 20 are the
          loadable User IRs; the pedal lists its 10 SnapTone names after them
          (read-only). Loading a WAV into a User IR slot opens UserIrDialog. */}
      {connected && userIrNames.length > 0 && (
        <div
          className="px-4 py-2 flex-shrink-0"
          style={{ borderBottom: '1px solid var(--border-active)' }}
        >
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <button
              type="button"
              onClick={() => setIrListOpen(!irListOpen)}
              aria-expanded={irListOpen}
              className="font-mono-display text-caption flex items-center gap-2 min-h-10"
              style={{ color: 'var(--text-muted)' }}
              title="Cabinet impulse responses stored on the device"
            >
              {irListOpen && <span aria-hidden="true">▾</span>}
              {!irListOpen && <span aria-hidden="true">▸</span>}
              USER IRS ({userIrNames.slice(0, USER_IR_SLOTS).length})
            </button>
            <button
              type="button"
              onClick={() => setIrDialogOpen(true)}
              disabled={writing}
              className="font-mono-display text-caption min-h-10 px-2 rounded border border-border-active
                hover:border-accent hover:text-accent disabled:opacity-40"
              style={{ color: 'var(--text-secondary)' }}
              title="Put an impulse response from a .wav file into one of the 20 User IR slots"
            >
              Load IR from WAV…
            </button>
            {onReadSnapToneSlots && onUploadSnapTone && (
              <button
                type="button"
                onClick={() => setNamDialogOpen(true)}
                disabled={writing}
                className="font-mono-display text-caption min-h-10 px-2 rounded border border-border-active
                  hover:border-accent hover:text-accent disabled:opacity-40"
                style={{ color: 'var(--text-secondary)' }}
                title="Turn a NAM amp model into a SnapTone and put it into one of the 10 SnapTone slots"
              >
                Import NAM…
              </button>
            )}
          </div>
          {irListOpen && (
            <>
              <ol
                aria-label="User IRs"
                className="mt-2 max-h-40 overflow-y-auto grid grid-cols-2 gap-x-4
                  font-mono-display text-caption"
                style={{ color: 'var(--text-secondary)' }}
              >
                {userIrNames.slice(0, USER_IR_SLOTS).map((irName, slotPosition) => (
                  // index IS the identity here: User-IR slots are positional on
                  // the device, and duplicate default names are expected
                  <li key={slotPosition} className="flex gap-2 py-0.5 min-w-0">
                    <span style={{ color: 'var(--text-muted)' }}>
                      {String(slotPosition + 1).padStart(2, '0')}
                    </span>
                    <span className="truncate">{irName || '—'}</span>
                  </li>
                ))}
              </ol>
              {userIrNames.length > USER_IR_SLOTS && (
                <>
                  <p
                    className="font-mono-display text-caption mt-2"
                    style={{ color: 'var(--text-muted)' }}
                    title="Read-only: the pedal's SnapTone names"
                  >
                    SNAPTONES ({userIrNames.length - USER_IR_SLOTS})
                  </p>
                  <ol
                    aria-label="SnapTones"
                    className="mt-1 max-h-40 overflow-y-auto grid grid-cols-2 gap-x-4
                      font-mono-display text-caption"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    {userIrNames.slice(USER_IR_SLOTS).map((irName, i) => (
                      <li key={i} className="flex gap-2 py-0.5 min-w-0">
                        <span style={{ color: 'var(--text-muted)' }}>
                          {String(i + 1).padStart(2, '0')}
                        </span>
                        <span className="truncate">{irName || '—'}</span>
                      </li>
                    ))}
                  </ol>
                </>
              )}
            </>
          )}
        </div>
      )}

      {/* Name-loading progress */}
      {connected && namesLoading && (
        <div className="flex items-center gap-2 px-4 py-1.5 flex-shrink-0">
          <span
            className="font-mono-display shrink-0"
            style={{ fontSize: '0.7em', color: 'var(--text-muted)' }}
          >
            Loading names… {namesLoadProgress}/256
          </span>
          <div
            className="flex-1 h-1 rounded-full overflow-hidden"
            style={{ background: 'rgba(0,0,0,0.12)' }}
          >
            <div
              className="h-full rounded-full transition-all"
              style={{
                width: `${(namesLoadProgress / 256) * 100}%`,
                background: 'var(--accent)',
              }}
            />
          </div>
        </div>
      )}

      {!connected && (
        <p
          className="font-mono-display text-caption px-4 py-2 flex-shrink-0"
          style={{ color: 'var(--text-muted)' }}
        >
          Connect the GP-200 to browse and manage its patches. The FILE row
          above works offline on the editor’s current patch.
        </p>
      )}

      {/* Patch browser */}
      <div className="flex-1 min-h-[70dvh] sm:min-h-0 flex flex-col px-2 pb-2">
        <PatchPicker
          presetNames={previewNames}
          namesLoadProgress={namesLoadProgress}
          currentSlot={shownCurrent}
          selected={selected}
          multiSelected={selection.extra}
          onSelect={handleSelect}
          onActivate={handleActivateFromPicker}
          filters={pickerFilters}
          incomingGear={findRequest}
          reorder={{
            moved: movedSet,
            onMove: handleDragMove,
            onNudge: nudge,
            disabled: !connected || busy || bulkRunning || writing || confirmingMove,
          }}
        />
      </div>
      </div>

      {errorMessage && (
        <div
          role="alert"
          className="flex items-start gap-3 px-4 py-2 flex-shrink-0 font-mono-display text-caption"
          style={{
            borderTop: '1px solid var(--accent-red, #c05050)',
            background: 'rgba(192,80,80,0.06)',
            color: 'var(--accent-red, #c05050)',
          }}
        >
          <span className="flex-1 max-h-24 overflow-y-auto">{errorMessage}</span>
          {onDismissError && (
            <button type="button" onClick={onDismissError} aria-label="Dismiss error">
              ✕
            </button>
          )}
        </div>
      )}

      {noticeMessage && (
        <div
          role="status"
          className="flex items-start gap-3 px-4 py-2 flex-shrink-0 font-mono-display text-caption"
          style={{ borderTop: '1px solid var(--border-active)', color: 'var(--text-secondary)' }}
        >
          <span className="flex-1">{noticeMessage}</span>
          {onDismissNotice && (
            <button type="button" onClick={onDismissNotice} aria-label="Dismiss message">
              ✕
            </button>
          )}
        </div>
      )}

      {/* Selected-slot actions */}
      <div
        className="px-4 py-3 space-y-2 flex-shrink-0 max-h-[40dvh] overflow-y-auto"
        hidden={tab !== 'patches'}
        style={{ borderTop: '1px solid var(--border-active)' }}
      >
        {renaming && selected !== null && (
          <div className="flex items-center gap-2">
            <span
              className="font-mono-display text-caption flex-shrink-0"
              style={{ color: 'var(--text-muted)' }}
            >
              {selectedLabel}
            </span>
            <input
              value={renameValue}
              maxLength={16}
              autoFocus
              onChange={(e) => setRenameValue(e.target.value.slice(0, 16))}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void commitRename();
                if (e.key === 'Escape') setRenaming(false);
              }}
              className="flex-1 font-mono-display text-sm rounded px-2 py-1"
              style={{
                background: 'rgba(0,0,0,0.05)',
                border: '1px solid rgba(0,0,0,0.12)',
                color: 'var(--text-primary)',
              }}
            />
            <Button size="sm" onClick={() => void commitRename()}>OK</Button>
          </div>
        )}
        {/* The new order is only a preview until APPLY. Drag rows, or press
            Alt+Up and Alt+Down; Ctrl/Cmd+Z undoes. */}
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className="font-mono-display text-caption"
            style={{ color: 'var(--text-muted)' }}
          >
            ARRANGE
          </span>
          <Button
            size="sm"
            variant="ghost"
            disabled={!canUndo(history) || writing}
            onClick={() => setHistory(undoOrder)}
            title="Undo the last move (Ctrl+Z)"
          >
            UNDO
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!canRedo(history) || writing}
            onClick={() => setHistory(redoOrder)}
            title="Redo (Ctrl+Shift+Z)"
          >
            REDO
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!pending || writing}
            onClick={resetOrder}
            title="Back to the order the pedal has"
          >
            RESET
          </Button>
          {pending && (
            <>
              <span
                className="font-mono-display text-caption"
                style={{ color: 'var(--text-secondary)' }}
                aria-live="polite"
              >
                {movedSet.size === 1 ? '1 patch moved' : `${movedSet.size} patches moved`}
              </span>
              <Button
                size="sm"
                variant="primary"
                disabled={!connected || busy || bulkRunning || writing}
                onClick={() => {
                  setPendingWrite(null);
                  setPendingImport(null);
                  setAskDiscard(false);
                  setConfirmingMove(true);
                }}
                title="Write the new order to the pedal"
              >
                APPLY
              </Button>
            </>
          )}
        </div>

        <div className="flex flex-wrap gap-1.5">
          <Button
            size="sm"
            disabled={actionsDisabled}
            onClick={() => {
              if (selected !== null) void runBusy(() => onActivate(selected));
            }}
            title={holdOr('Switch the device to this slot')}
          >
            ACTIVATE
          </Button>
          <Button
            size="sm"
            disabled={actionsDisabled}
            onClick={() => {
              if (selected !== null) void runBusy(() => onOpenInEditor(selected));
            }}
            title={holdOr('Pull this slot into the editor')}
          >
            OPEN
          </Button>
          <Button
            size="sm"
            disabled={actionsDisabled}
            onClick={() => {
              if (selected !== null) void runBusy(() => onExportSlot(selected));
            }}
            title={holdOr('Download this slot as a .prst file')}
          >
            EXPORT
          </Button>
          <Button
            size="sm"
            disabled={actionsDisabled}
            onClick={() => fileInputRef.current?.click()}
            title={holdOr('Import a .prst file into this slot. Pick several to fill the slots after it too')}
          >
            IMPORT→{selectedLabel || 'SLOT'}
          </Button>
          <Button
            size="sm"
            disabled={actionsDisabled}
            onClick={startRename}
            title={holdOr('Rename this slot (briefly switches patches)')}
          >
            RENAME
          </Button>
        </div>

        {/* Selection + arrange. Shift-click a second row for a range,
            ctrl/cmd-click to pick slots one at a time. */}
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className="font-mono-display text-caption"
            style={{ color: 'var(--text-muted)' }}
            role="status"
            aria-live="polite"
          >
            {selectedSlots.length > 1 ? `${selectedSlots.length} selected` : 'shift/ctrl-click to select more'}
          </span>
          <Button
            size="sm"
            variant="ghost"
            disabled={selected === null || busy || bulkRunning}
            onClick={selectBank}
            title="Select all four slots in this bank"
          >
            SELECT BANK
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={selectedSlots.length < 2 || busy || bulkRunning}
            onClick={clearSelection}
            title="Reduce the selection back to one slot"
          >
            CLEAR
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={actionsDisabled}
            onClick={() => {
              if (selected !== null) void runBusy(() => onCopySlot(selected));
            }}
            title={holdOr('Copy this patch into the app clipboard')}
          >
            COPY
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={actionsDisabled || clipboardLabel === null}
            onClick={() => {
              if (selected !== null) void runBusy(() => onPasteToSlot(selected));
            }}
            title={holdOr(clipboardLabel
              ? `Overwrite ${selectedLabel} with the copied patch (${clipboardLabel})`
              : 'Copy a patch first')}
          >
            PASTE{clipboardLabel ? ` (${clipboardLabel})` : ''}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={selectedSlots.length !== 2 || !connected || busy || bulkRunning || pending}
            onClick={() => {
              if (selectedSlots.length === 2) {
                void runBusy(() => onSwapSlots(selectedSlots[0], selectedSlots[1]));
              }
            }}
            title={holdOr('Exchange the two selected patches')}
          >
            SWAP
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={moveDisabled || writing || selectedSlots[0] === 0}
            onClick={() => nudge(-1)}
            title="Move the selected patches one place up (preview)"
          >
            ▲ UP
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={moveDisabled || writing || selectedSlots[selectedSlots.length - 1] === 255}
            onClick={() => nudge(1)}
            title="Move the selected patches one place down (preview)"
          >
            ▼ DOWN
          </Button>
        </div>

        <PatchSetListActions setLists={setLists} slots={selectedSlots} names={presetNames} hold={pending} />

        {/* Bulk actions */}
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            variant="ghost"
            disabled={selectedSlots.length < 2 || !connected || busy || bulkRunning || pending}
            onClick={() => void onExportSlots(selectedSlots)}
            title={holdOr('Download every selected slot as .prst files in a ZIP')}
          >
            EXPORT SELECTED
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={actionsDisabled}
            onClick={() => {
              if (selected !== null) void onExportSlots(bankSlotsOf(selected));
            }}
            title={holdOr('Download this bank (4 slots) as .prst files in a ZIP')}
          >
            EXPORT BANK
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!connected || busy || bulkRunning || pending}
            onClick={() => {
              void onExportSlots(Array.from({ length: 256 }, (_, slot) => slot));
            }}
            title={holdOr('Download all 256 slots as .prst files in a ZIP')}
          >
            EXPORT ALL
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!connected || busy || bulkRunning || pending}
            onClick={() => zipInputRef.current?.click()}
            title={holdOr('Put the patches in an exported ZIP back into their slots')}
          >
            RESTORE ZIP
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!connected || busy || bulkRunning || pending || matchSlots.length < 2}
            onClick={() => {
              setLoudnessSlots(matchSlots);
              setLoudnessOpen(true);
            }}
            title={matchTitle}
          >
            MATCH LOUDNESS
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={actionsDisabled}
            onClick={() => {
              const labels = selectedSlots.length === 1
                ? selectedLabel
                : `${selectedSlots.length} patches`;
              askToWrite({
                title: `Erase ${labels}? Each slot gets a blank INIT patch.`,
                plan: planErase(selectedSlots),
              });
            }}
            title={holdOr('Replace every selected patch with a blank one')}
          >
            ERASE
          </Button>
          {bulkRunning && (
            <span
              className="font-mono-display text-caption flex items-center gap-2"
              style={{ color: 'var(--text-muted)' }}
              role="status"
              aria-live="polite"
            >
              {bulkProgress.phase} {bulkProgress.done}/{bulkProgress.total}
              <button
                type="button"
                onClick={onCancelBulk}
                className="underline"
                style={{ color: 'var(--accent-red, #c05050)' }}
              >
                cancel
              </button>
            </span>
          )}
        </div>
        <input
          ref={fileInputRef}
          type="file"
          accept=".prst"
          multiple
          className="hidden"
          aria-hidden="true"
          tabIndex={-1}
          onChange={handleImportPick}
        />
        <input
          ref={zipInputRef}
          type="file"
          accept=".zip"
          className="hidden"
          aria-hidden="true"
          tabIndex={-1}
          onChange={(e) => void handleZipPick(e)}
        />
      </div>

      <div
        id="sheet-panel-lists"
        role="tabpanel"
        aria-labelledby="sheet-tab-lists"
        className="flex-1 min-h-0 flex-col"
        style={{ display: tab === 'lists' ? 'flex' : 'none' }}
      >
        <SetListPanel
          setLists={setLists}
          presetNames={presetNames}
          namesLoadProgress={namesLoadProgress}
          currentSlot={currentSlot}
          connected={connected}
          onActivate={onActivate}
          stage={stage}
          onStageChange={setStage}
        />
      </div>

      {confirmingMove && (
        <SlotWritePanel
          title={`Move ${movedSet.size} patches to their new slots?`}
          plan={{
            writes: movedPositions(order).map((at) => ({
              slot: at,
              preset: { patchName: presetNames[order[at]] ?? '' },
            })),
            rejected: [],
          }}
          presetNames={presetNames}
          canWrite={connected && !busy && !bulkRunning}
          onConfirm={(backup) => void confirmMove(backup)}
          onCancel={() => setConfirmingMove(false)}
          note={MOVE_NOTE}
        />
      )}

      {askDiscard && (
        <div
          role="alertdialog"
          aria-label="Discard the new order?"
          className="px-4 py-3 flex-shrink-0"
          style={{
            borderTop: '1px solid var(--accent-red, #c05050)',
            background: 'rgba(192,80,80,0.06)',
          }}
        >
          <p className="font-mono-display text-sm mb-2" style={{ color: 'var(--text-primary)' }}>
            Discard the new order?
          </p>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" autoFocus onClick={() => setAskDiscard(false)}>
              Keep arranging
            </Button>
            <Button size="sm" variant="danger" onClick={discardAndClose}>
              Discard
            </Button>
          </div>
        </div>
      )}

      {pendingWrite && (
        <SlotWritePanel
          title={pendingWrite.title}
          plan={pendingWrite.plan}
          presetNames={presetNames}
          canWrite={connected && !busy && !bulkRunning}
          onConfirm={(backup) => void confirmWrite(backup)}
          onCancel={() => setPendingWrite(null)}
        />
      )}

      {/* Overwrite confirmation, inline (a nested Dialog would double-bind
          the document Escape handler and close the whole sheet) */}
      {overwriteSlot !== null && (
        <div
          role="alertdialog"
          aria-label="Confirm overwrite"
          className="px-4 py-3 flex-shrink-0"
          style={{
            borderTop: '1px solid var(--accent-red, #c05050)',
            background: 'rgba(192,80,80,0.06)',
          }}
        >
          <p className="font-mono-display text-sm mb-2" style={{ color: 'var(--text-primary)' }}>
            Overwrite {SysExCodec.slotToLabel(overwriteSlot)}
            {' '}“{presetNames[overwriteSlot] ?? '-'}” on the device?
            This cannot be undone.
          </p>
          <div className="flex justify-end gap-2">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setPendingImport(null)}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              variant="danger"
              disabled={busy || bulkRunning}
              onClick={() => void confirmImport()}
            >
              Overwrite
            </Button>
          </div>
        </div>
      )}
      </div>
    </Dialog>
    <LoudnessDialog
      open={open && loudnessOpen}
      onClose={() => setLoudnessOpen(false)}
      connected={connected}
      slots={loudnessSlots}
      names={presetNames}
      currentSlot={currentSlot}
      activate={onActivate}
      readPatch={onReadSlot}
      writeSlots={onWriteSlots}
      capture={loudnessCapture ?? defaultCapture}
      bulkProgress={bulkProgress}
      onCancelBulk={onCancelBulk}
    />
    <UserIrDialog
      open={open && irDialogOpen}
      onClose={() => setIrDialogOpen(false)}
      connected={connected}
      readSlots={onReadUserIrSlots}
      upload={onUploadUserIr}
    />
    {onReadSnapToneSlots && onUploadSnapTone && (
      <NamImportDialog
        open={open && namDialogOpen}
        onClose={() => setNamDialogOpen(false)}
        connected={connected}
        readSlots={onReadSnapToneSlots}
        upload={onUploadSnapTone}
      />
    )}
    </>
  );
}
