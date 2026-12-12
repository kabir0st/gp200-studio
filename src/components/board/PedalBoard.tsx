import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import type { GP200Preset, EffectSlot } from '@/core/types';
import type { PushProgress } from '@/core/devicePush';
import { getSlotModule } from '@/core/effectNames';
import { isWideSlot } from './boardLayout';
import { useFlipReorder } from './useFlipReorder';
import { useBoardFit } from './useBoardFit';
import { FxLoopArrows } from '@/components/FxLoopArrows';
import { ControllerPanel } from '@/components/ControllerPanel';
import { FootswitchPanel } from '@/components/FootswitchPanel';
import { LooperPanel } from './LooperPanel';
import type { LooperTempo } from './LooperSetup';
import { DrumsPanel } from './DrumsPanel';
import { DeviceLooperPanel } from './DeviceLooperPanel';
import { RemotePanel } from './RemotePanel';
import { DeviceStatePanel } from './DeviceStatePanel';
import { GlobalEqPanel } from '@/components/GlobalEqPanel';
import type { UseGlobalEqReturn } from '@/hooks/useGlobalEq';
import { BulkApplySection } from '@/components/BulkApplySection';
import type { DeviceStateDump } from '@/core/SysExCodec';
import type { BulkApplyProgress, BulkApplyRequest, BulkScope } from '@/core/bulkApply';
import { DrumMachinePanel } from './DrumMachinePanel';
import type { CCCommand } from '@/core/ccControl';
import type { DrumMachineApi } from '@/hooks/useDrumMachine';
import type { LooperApi } from '@/hooks/useLooper';
import type { LooperActionKind, LooperBindings } from '@/core/looperBindings';
import type { LooperTriggerMap } from '@/core/looperTriggers';
import type { LearnNotice } from '@/hooks/useLooperTriggers';
import type { PanelId } from '@/core/analyticsEvents';
import type { ThemeName } from '@/hooks/useTheme';
import { lookupPedalArt, usePedalManifest } from './pedalManifest';
import { Pedal } from './Pedal';
import { EffectPicker } from './EffectPicker';
import { ChainStrip } from './ChainStrip';
import { InfoBar } from './InfoBar';
import { CableLayer } from './CableLayer';
import { SwitcherUnit } from './SwitcherUnit';
import { BoardTopBar } from './BoardTopBar';
import { DeckDrawer } from './DeckDrawer';
import { FxScenarioPicker } from '@/components/FxScenarioPicker';
import type { DeviceModelId } from '@/core/deviceModel';
import { FootswitchTablesPanel } from '@/components/FootswitchTablesPanel';
import { useFsDraftGuard } from '@/components/useFsDraftGuard';
import { DiscardFsPrompt } from '@/components/ui/DiscardFsPrompt';
import type { FsEdit, FsModeIndex, FsTables, FsWriteResult } from '@/core/footswitchTables';
import { PatchDetailsPanel } from '@/components/PatchDetailsPanel';
import { Dialog } from '@/components/ui/Dialog';
import { Tabs } from '@/components/ui/Tabs';
import { useCoarsePointer, useSingleRowBoard } from '@/hooks/useMediaQuery';
import { prefersReducedMotion } from '@/lib/motion';
import './board.css';

type PatchSettingsTab = 'details' | 'exp' | 'ctrl' | 'fsmap' | 'bulk';

const PATCH_SETTINGS_TABS = [
  { id: 'details', label: 'Details' },
  { id: 'exp', label: 'Expression' },
  { id: 'ctrl', label: 'Footswitches' },
  { id: 'fsmap', label: 'Footswitch actions' },
  { id: 'bulk', label: 'Bulk Apply' },
];

export interface PedalBoardProps {
  preset: GP200Preset;
  onToggle: (slotIndex: number, currentlyEnabled: boolean) => void;
  onChangeEffect: (slotIndex: number, effectId: number) => void;
  onParamChange: (slotIndex: number, effectId: number, paramIndex: number, value: number) => void;
  /** reorder by array position (drag drop + keyboard grip) */
  onMove: (fromIndex: number, toIndex: number) => void;
  dragIndex: number | null;
  dragOverIndex: number | null;
  onDragStart: (index: number) => void;
  onDragOver: (e: DragEvent, index: number) => void;
  onDrop: (index: number) => void;
  patchVolume: number;
  patchPan: number;
  patchTempo: number;
  currentSlot: number | null;
  connected: boolean;
  onLoadRequest: () => void;
  /** open the patch list filtered to the patches that use this block's model */
  onFindPatches?: (block: number, model: string) => void;
  onSaveToActiveSlot?: () => void;
  /* deck: metadata, live settings, drawers */
  onPatchNameChange: (name: string) => void;
  onAuthorChange: (author: string) => void;
  onVolumeChange: (value: number) => void;
  onPanChange: (value: number) => void;
  onTempoChange: (bpm: number) => void;
  onCloseRequest: () => void;
  onFxSendChange: (pos: number) => void;
  onFxReturnChange: (pos: number) => void;
  /** Applies an FX-loop scenario by id (see core/fxScenarios). */
  onApplyFxScenario: (scenarioId: string) => void;
  /** FX-loop routing mode: 0 = parallel, 1 = serial. */
  onFxModeChange: (mode: number) => void;
  /** Per-patch style tag (index into PATCH_STYLES). */
  /** Which GP-200 variant the user has (LT has 4 footswitches). */
  deviceModel: DeviceModelId;
  onDeviceModelChange: (id: DeviceModelId) => void;
  onStyleChange: (index: number) => void;
  /** Per-patch free-text note (40 bytes on the device). */
  onNoteChange: (note: string) => void;
  onExpParamSelect: (
    page: number,
    item: number,
    blockIndex: number | null,
    paramIdx: number,
  ) => void;
  onExpMinMax: (page: number, item: number, min: number, max: number) => void;
  onCtrlBlockToggle: (ctrlIndex: number, blockIndex: number, on: boolean) => void;
  onCtrlClear: (ctrlIndex: number) => void;
  onOpenPatchManager: () => void;
  /** Whole-pedal footswitch tables (Patch/Stomp/User), read and written on demand. */
  onReadFootswitchTables: () => Promise<FsTables>;
  onWriteFootswitchChanges: (
    edits: FsEdit[],
    activeMode?: FsModeIndex | null,
  ) => Promise<FsWriteResult>;
  onActivateSlot: (slot: number) => void;
  onOpenGuide: () => void;
  /** Engagement analytics: a drawer (desktop) or tab/sheet (phone) was opened.
   *  Both trees report into the same PanelId vocabulary so "did anyone find the
   *  looper?" is one number rather than two incomparable ones. */
  onPanelOpen: (panel: PanelId) => void;
  /* loop station */
  looper: LooperApi;
  /** the practice drum machine's bar, so the loop grid can be locked to it */
  looperTempo: LooperTempo;
  looperBindings: LooperBindings;
  onLooperBindingsChange: (next: LooperBindings) => void;
  onEnableAudio: () => void;
  audioStarting: boolean;
  /** Stomp-hijacking (and the FS takeover) only apply while the looper is open. */
  onLooperDrawerOpenChange: (open: boolean) => void;
  looperTriggers: LooperTriggerMap;
  looperArmedAction: LooperActionKind | null;
  onLooperArmLearn: (action: LooperActionKind) => void;
  onLooperClearTrigger: (action: LooperActionKind) => void;
  onLooperClearAll: () => void;
  looperLearnNotice: LearnNotice | null;
  /* browser practice drum machine (Web Audio, plays with or without a device) */
  drumMachine: DrumMachineApi;
  /* built-in drums/looper/tuner remote (plain MIDI CC, src/core/ccControl.ts) */
  sendCC: (command: CCCommand | CCCommand[]) => void;
  ccChannel: number;
  onCcChannelChange: (channel: number) => void;
  /* connect-time 0x4E state dump (read-only device settings view) */
  deviceState: DeviceStateDump | null;
  /* the pedal's Global EQ (whole pedal, not part of a patch) */
  globalEq: UseGlobalEqReturn;
  /* bulk apply (PATCH SETTINGS drawer): CTRL/volume across many patches */
  canCopyCtrl: boolean;
  onBulkApply: (scope: BulkScope, apply: BulkApplyRequest) => void;
  bulkApplyProgress: BulkApplyProgress | null;
  onCancelBulkApply: () => void;
  /* stage theme: the board's power switch drives it (see hooks/useTheme.ts) */
  theme: ThemeName;
  onToggleTheme: () => void;
  /* the rocker's clack, and its mute (hooks/useUiSound.ts) */
  soundOn: boolean;
  onToggleSound: () => void;
  /* device session controls (deck-hosted; there is no separate status bar) */
  onConnectRequest: () => void;
  onDisconnect: () => void;
  onPushRequest: () => void;
  pushProgress: PushProgress | null;
  firmware: string | null;
}

/**
 * The skeuomorphic board view: chain strip → info bar → stage (cables + the
 * pedal row + switcher). Chain order = effects array order, rendered as one
 * row that wraps onto as many lines as the window needs and scales to fit it
 * (useBoardFit) rather than running off the right edge. Where a line breaks is
 * a layout outcome, not a JS split: CableLayer measures it to decide between a
 * same-line cable and a labeled stub pair.
 */
export function PedalBoard({
  preset,
  onToggle,
  onChangeEffect,
  onParamChange,
  onMove,
  dragIndex,
  dragOverIndex,
  onDragStart,
  onDragOver,
  onDrop,
  patchVolume,
  patchPan,
  patchTempo,
  currentSlot,
  connected,
  onLoadRequest,
  onFindPatches,
  onSaveToActiveSlot,
  onPatchNameChange,
  onAuthorChange,
  onVolumeChange,
  onPanChange,
  onTempoChange,
  onCloseRequest,
  onFxSendChange,
  onFxReturnChange,
  onApplyFxScenario,
  onFxModeChange,
  deviceModel,
  onDeviceModelChange,
  onStyleChange,
  onNoteChange,
  onExpParamSelect,
  onExpMinMax,
  onCtrlBlockToggle,
  onCtrlClear,
  onOpenPatchManager,
  onReadFootswitchTables,
  onWriteFootswitchChanges,
  onActivateSlot,
  onOpenGuide,
  onPanelOpen,
  looper,
  looperTempo,
  looperBindings,
  onLooperBindingsChange,
  onEnableAudio,
  audioStarting,
  onLooperDrawerOpenChange,
  looperTriggers,
  looperArmedAction,
  onLooperArmLearn,
  onLooperClearTrigger,
  onLooperClearAll,
  looperLearnNotice,
  drumMachine,
  sendCC,
  deviceState,
  globalEq,
  canCopyCtrl,
  onBulkApply,
  bulkApplyProgress,
  onCancelBulkApply,
  ccChannel,
  onCcChannelChange,
  theme,
  onToggleTheme,
  soundOn,
  onToggleSound,
  onConnectRequest,
  onDisconnect,
  onPushRequest,
  pushProgress,
  firmware,
}: PedalBoardProps) {
  const artIndex = usePedalManifest();

  // Below 720px the row stops wrapping and becomes one swiped line (see
  // useSingleRowBoard): wrapping a phone-width viewport buries the chain under
  // five short lines. Touch also gets tap reorder arrows, since HTML5
  // drag-and-drop never fires on touch.
  const singleRow = useSingleRowBoard();
  const touch = useCoarsePointer();

  // hover inspects, ⓘ pins; both keyed by slotIndex (stable across reorders)
  const [hoverSlot, setHoverSlot] = useState<number | null>(null);
  const [pinnedSlot, setPinnedSlot] = useState<number | null>(null);
  const [openDrawer, setOpenDrawer] =
    useState<'fxloop' | 'patch' | 'looper' | 'drums' | 'remote' | 'global_eq' | null>(null);
  const [pickerSlot, setPickerSlot] = useState<number | null>(null);
  const [patchTab, setPatchTab] = useState<PatchSettingsTab>('exp');
  // Tablet/landscape only (board.css acts on data-chrome inside the tablet
  // band): collapse the top bar to a patch island and drop the deck, so a
  // 480px-tall landscape screen spends its height on pedals instead of chrome.
  // Starts collapsed , that band is where the chrome does not fit, and CONNECT
  // and the toggle itself both survive the collapse. Deliberately not
  // persisted: it is a per-window fit, and the same browser on a desk should
  // not inherit the choice made on a tablet.
  const [chromeOpen, setChromeOpen] = useState(false);

  const fsGuard = useFsDraftGuard(openDrawer === 'patch', patchTab, () => setOpenDrawer(null), selectPatchTab);

  function selectPatchTab(id: string) {
    if (id === 'details' || id === 'exp' || id === 'ctrl' || id === 'fsmap' || id === 'bulk') {
      setPatchTab(id);
    }
  }

  // Report the looper drawer's open state up to App: the MIDI dispatcher tap
  // hijacks learned footswitch stomps only while the drawer is open.
  useEffect(() => {
    onLooperDrawerOpenChange(openDrawer === 'looper');
  }, [openDrawer, onLooperDrawerOpenChange]);

  // Every drawer *opens* through here so the analytics call can't be forgotten
  // on a new drawer. Closing (setOpenDrawer(null)) stays direct , only the open
  // is a discovery signal.
  const openPanel = useCallback(
    (panel: 'fxloop' | 'patch' | 'looper' | 'drums' | 'remote' | 'global_eq') => {
      setOpenDrawer(panel);
      onPanelOpen(panel);
    },
    [onPanelOpen],
  );

  const inspectKey = pinnedSlot ?? hoverSlot;
  const inspected = inspectKey !== null
    ? preset.effects.find((e) => e.slotIndex === inspectKey) ?? null
    : null;

  const pickerEffect = preset.effects.find((slot) => slot.slotIndex === pickerSlot) ?? null;

  const orderKey = preset.effects.map((e) => `${e.slotIndex}:${e.effectId}`).join(',');
  // Memoised because CableLayer takes this as an effect dependency: rebuilt inline,
  // a new array identity on every render made each hover/drag-over tear down the
  // ResizeObserver and re-measure, scheduling a rAF and a ~460ms settle timeout each
  // time. That thrash is what read as the board "glitching" while dragging.
  const modules = useMemo(
    () => preset.effects.map((e) => getSlotModule(e.slotIndex)),
    [preset.effects],
  );

  // FLIP: capture pedal positions before a reorder, then spring them to place
  const { scopeRef, capture } = useFlipReorder(orderKey);
  // …and shrink the rows to whatever the window actually leaves for them. Off
  // for the single-row board, which is meant to be swiped at full size.
  const { stageRef } = useBoardFit(scopeRef, orderKey, !singleRow);

  // Flipping the stage lights runs an electric flicker: the lamp sputters and
  // the board catches the flash. One timer for both, owned here because the
  // flash element lives on the chassis, not inside the switch.
  const [flickering, setFlickering] = useState(false);
  const flickerTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(flickerTimer.current), []);
  const handleToggleTheme = useCallback(() => {
    onToggleTheme();
    setFlickering(true);
    window.clearTimeout(flickerTimer.current);
    flickerTimer.current = window.setTimeout(() => setFlickering(false), 720);
  }, [onToggleTheme]);
  const handleReorderDrop = (index: number) => {
    capture();
    onDrop(index);
  };
  const handleReorderMove = (from: number, to: number) => {
    capture();
    onMove(from, to);
    // keep the pedal you just moved on screen (it can leave the viewport on a
    // narrow board); wait a frame so the new order is laid out first
    requestAnimationFrame(() => scrollToPedal(to));
  };

  // chain strip / reorder arrows scroll the moved pedal back into view —
  // on a phone the target is usually off-screen after the move
  const scrollToPedal = useCallback(
    (index: number) => {
      const pedal = scopeRef.current?.querySelector<HTMLElement>(`[data-chain="${index}"]`);
      if (!pedal) return;
      let behavior: ScrollBehavior = 'smooth';
      if (prefersReducedMotion()) behavior = 'auto';
      pedal.scrollIntoView({ behavior, block: 'nearest', inline: 'center' });
    },
    [scopeRef],
  );

  // each pedal sits in a fixed-size bay (compact/wide, keyed to the slot's module
  // (see isWideSlot). The pedal keeps its own natural size; the bay absorbs any
  // difference as padding, so swapping an effect never shifts a neighbour. The bay
  // (not just the pedal) is the drop target, so you don't have to aim precisely at
  // the pedal body, and while a drag is in flight every bay shows a drop slot.
  const renderPedal = (slot: EffectSlot, index: number) => {
    const bayClasses = ['pedal-bay'];
    if (isWideSlot(slot.slotIndex)) bayClasses.push('wide');
    if (dragIndex !== null) bayClasses.push('droppable');
    if (dragIndex === index) bayClasses.push('drag-source');
    if (dragOverIndex === index && dragIndex !== index) bayClasses.push('drop-target');
    return (
      <div
        key={`slot-${slot.slotIndex}`}
        className={bayClasses.join(' ')}
        onDragOver={(e) => onDragOver(e, index)}
        onDrop={() => handleReorderDrop(index)}
      >
        <Pedal
          slot={slot}
          index={index}
          art={lookupPedalArt(artIndex, slot.effectId)}
          onToggle={() => onToggle(slot.slotIndex, slot.enabled)}
          onOpenPicker={() => setPickerSlot(slot.slotIndex)}
          onParamChange={(paramIdx, value) => onParamChange(slot.slotIndex, slot.effectId, paramIdx, value)}
          onDragStart={onDragStart}
          onMove={handleReorderMove}
          onInspect={(inspecting) =>
            setHoverSlot((prev) => (inspecting ? slot.slotIndex : prev === slot.slotIndex ? null : prev))
          }
          onPin={() => setPinnedSlot((prev) => (prev === slot.slotIndex ? null : slot.slotIndex))}
          isPinned={pinnedSlot === slot.slotIndex}
          showMoveButtons={touch}
          chainLength={preset.effects.length}
          onFindPatches={onFindPatches}
        />
      </div>
    );
  };

  return (
    <div
      className={`board-view${flickering ? ' flickering' : ''}`}
      data-chrome={chromeOpen ? 'open' : 'closed'}
    >
      <BoardTopBar
        chromeOpen={chromeOpen}
        onToggleChrome={() => setChromeOpen((prev) => !prev)}
        connected={connected}
        currentSlot={currentSlot}
        firmware={firmware}
        pushProgress={pushProgress}
        onLoadRequest={onLoadRequest}
        onPushRequest={onPushRequest}
        patchName={preset.patchName}
        author={preset.author ?? ''}
        onPatchNameChange={onPatchNameChange}
        onAuthorChange={onAuthorChange}
        onOpenPatchManager={onOpenPatchManager}
        onActivateSlot={onActivateSlot}
        onOpenGuide={onOpenGuide}
        onConnectRequest={onConnectRequest}
        onDisconnect={onDisconnect}
        onCloseRequest={onCloseRequest}
        onOpenLooper={() => openPanel('looper')}
        onOpenDrums={() => openPanel('drums')}
        onOpenRemote={() => openPanel('remote')}
        onOpenGlobalEq={() => openPanel('global_eq')}
        lightsOn={theme === 'light'}
        lightsFlickering={flickering}
        onToggleLights={handleToggleTheme}
        soundOn={soundOn}
        onToggleSound={onToggleSound}
        drumsPlaying={drumMachine.playing}
        sendCC={sendCC}
      />
      {/* Only in the single-row band. On the full board every pedal is already
          on screen with its own chain number, bypass state and info chip, so the
          strip is a second copy of what is right below it; once the rows fold
          into one swipeable line it becomes the only way to reach a pedal that
          has scrolled off. Below 640px MobileShell takes over and brings its
          own chain screen. */}
      {singleRow && <ChainStrip effects={preset.effects} onJump={scrollToPedal} />}
      <InfoBar
        slot={inspected}
        art={inspected ? lookupPedalArt(artIndex, inspected.effectId) : undefined}
        pinned={pinnedSlot !== null && inspected !== null}
        onUnpin={() => setPinnedSlot(null)}
      />
      <main className="stage" ref={stageRef}>
        <section className="board-deck">
          {/* rows never wrap; the scroll wrapper handles overflow on narrow
              screens, and the cables live inside it so they scroll in lockstep
              with the pedals (the top/bottom bars stay put) */}
          <div className="board-scroll">
            <div className={`board-rows${singleRow ? ' single' : ''}`} ref={scopeRef}>
              <CableLayer
                modules={modules}
                orderKey={`${orderKey}|${singleRow ? 1 : 2}`}
                hidden={dragIndex !== null}
              />
              {/* One row in chain order that *wraps*: the chain stacks onto as
                  many lines as the window needs instead of running off the
                  right edge, and useBoardFit scales it so those lines fit the
                  stage. Rows are no longer split in JS , where a line breaks is
                  a layout outcome, which is also how CableLayer decides between
                  a same-line bezier and a labeled stub pair.
                  Below 720px (.single) the row goes back to nowrap and is
                  swiped horizontally: wrapping on a phone buries the chain
                  under many short lines. */}
              <div className="board-row">
                <span className="flow-badge" aria-hidden="true">IN ›</span>
                {preset.effects.map((slot, i) => renderPedal(slot, i))}
                <span className="flow-badge" aria-hidden="true">› OUT</span>
              </div>
            </div>
          </div>
        </section>
        {/* Floating control deck: sits outside the board chassis so it can
            stick to the bottom of the scroll stage and float over the rows. */}
        <SwitcherUnit
          preset={preset}
          patchVolume={patchVolume}
          patchPan={patchPan}
          patchTempo={patchTempo}
          currentSlot={currentSlot}
          connected={connected}
          onSaveToActiveSlot={onSaveToActiveSlot}
          onVolumeChange={onVolumeChange}
          onPanChange={onPanChange}
          onTempoChange={onTempoChange}
          onOpenFxLoop={() => openPanel('fxloop')}
          onOpenPatchSettings={() => openPanel('patch')}
        />
      </main>

      <DeckDrawer
        open={openDrawer === 'fxloop'}
        onClose={() => setOpenDrawer(null)}
        title="FX Loop Position"
      >
        <FxLoopArrows
          send={preset.fxLoopSend}
          ret={preset.fxLoopReturn}
          onSendChange={onFxSendChange}
          onReturnChange={onFxReturnChange}
        />
        <p className="font-mono-display text-caption text-text-muted mt-1 mb-4">
          Drag ↗ SEND and ↘ RETURN between blocks. Send = Return bypasses the loop.
        </p>
        <FxScenarioPicker
          preset={preset}
          onApply={onApplyFxScenario}
          onModeChange={onFxModeChange}
        />
      </DeckDrawer>

      {/* One per-patch settings surface, split into tabs: EXP assignment
          (with the live position/A-B row, moved here from the REMOTE panel),
          CTRL footswitch masks, and the bulk-apply tool that copies them
          across patches. */}
      <DeckDrawer
        open={openDrawer === 'patch'}
        onClose={fsGuard.requestClose}
        title="Patch Settings"
      >
        <Tabs
          tabs={PATCH_SETTINGS_TABS}
          active={patchTab}
          ariaLabel="Patch settings sections"
          onSelect={fsGuard.requestTab}
        />
        <div role="tabpanel" className="pt-4">
          {patchTab === 'details' && (
            <PatchDetailsPanel
              preset={preset}
              onStyleChange={onStyleChange}
              onNoteChange={onNoteChange}
            />
          )}
          {patchTab === 'exp' && (
            <ControllerPanel
              preset={preset}
              connected={connected}
              onParamSelect={onExpParamSelect}
              onMinMax={onExpMinMax}
              sendCC={sendCC}
            />
          )}
          {patchTab === 'ctrl' && (
            <FootswitchPanel
              preset={preset}
              connected={connected}
              onCtrlBlockToggle={onCtrlBlockToggle}
              onCtrlClear={onCtrlClear}
              deviceModel={deviceModel}
              onDeviceModelChange={onDeviceModelChange}
            />
          )}
          {patchTab === 'fsmap' && (
            <FootswitchTablesPanel
              connected={connected}
              read={onReadFootswitchTables}
              write={onWriteFootswitchChanges}
              onPendingChange={fsGuard.setPending}
            />
          )}
          {patchTab === 'bulk' && (
            <BulkApplySection
              connected={connected}
              canCopyCtrl={canCopyCtrl}
              progress={bulkApplyProgress}
              onApply={onBulkApply}
              onCancel={onCancelBulkApply}
            />
          )}
        </div>
        {fsGuard.ask && (
          <DiscardFsPrompt onKeep={fsGuard.keepEditing} onDiscard={fsGuard.discard} />
        )}
      </DeckDrawer>

      {/* The loop station is a big centred dialog (same footprint as the effect
          picker), not a bottom sheet: it's a full workspace, not a quick tweak. */}
      <Dialog
        open={openDrawer === 'looper'}
        onClose={() => setOpenDrawer(null)}
        title="Loop Station"
        maxWidth="max-w-4xl"
      >
        <div className="flex items-center justify-between mb-4">
          <span
            className="font-mono-display text-label font-bold tracking-wider uppercase
              text-text-secondary"
          >
            Loop Station
          </span>
          <button
            type="button"
            onClick={() => setOpenDrawer(null)}
            aria-label="Close Loop Station"
            className="ui-btn font-mono-display text-xs font-bold px-3 py-1.5 -my-1 rounded
              text-text-muted hover:text-text-primary"
          >
            ✕
          </button>
        </div>
        <LooperPanel
          looper={looper}
          tempo={looperTempo}
          bindings={looperBindings}
          onBindingsChange={onLooperBindingsChange}
          onEnableAudio={onEnableAudio}
          audioStarting={audioStarting}
          triggers={looperTriggers}
          armedAction={looperArmedAction}
          onArmLearn={onLooperArmLearn}
          onClearTrigger={onLooperClearTrigger}
          onClearAll={onLooperClearAll}
          learnNotice={looperLearnNotice}
          learnEnabled={connected}
        />
        {/* The pedal's own single loop, collapsed: same drawer as the loop
            station it gets confused with, but never competing with it. */}
        <div className="mt-4 pt-4 border-t border-border-active">
          <DeviceLooperPanel connected={connected} sendCC={sendCC} />
        </div>
      </Dialog>

      <DeckDrawer
        open={openDrawer === 'drums'}
        onClose={() => setOpenDrawer(null)}
        title="Drums"
      >
        {/* Browser practice drums first (works offline); the hardware remote
            below needs a connected GP-200. Playback survives closing this
            drawer , the hook lives in App. */}
        <p
          className="font-mono-display text-label text-text-muted uppercase
            tracking-widest mb-2"
        >
          Practice drum machine · browser audio
        </p>
        <DrumMachinePanel drums={drumMachine} />
        <div className="mt-4 pt-4 border-t border-border-active">
          <p
            className="font-mono-display text-label text-text-muted uppercase
              tracking-widest mb-2"
          >
            GP-200 hardware · MIDI remote
          </p>
          <DrumsPanel
            connected={connected}
            sendCC={sendCC}
            ccChannel={ccChannel}
            onCcChannelChange={onCcChannelChange}
          />
        </div>
      </DeckDrawer>

      <DeckDrawer
        open={openDrawer === 'remote'}
        onClose={() => setOpenDrawer(null)}
        title="MIDI Remote"
      >
        <RemotePanel connected={connected} sendCC={sendCC} />
        <div className="mt-4 pt-4 border-t border-border-active">
          <p
            className="font-mono-display text-label text-text-muted uppercase
              tracking-widest mb-2"
          >
            Device state
          </p>
          <DeviceStatePanel connected={connected} state={deviceState} />
        </div>
      </DeckDrawer>

      <DeckDrawer
        open={openDrawer === 'global_eq'}
        onClose={() => setOpenDrawer(null)}
        title="Global EQ"
        maxWidth="max-w-5xl"
      >
        <GlobalEqPanel connected={connected} eq={globalEq} />
      </DeckDrawer>

      {pickerEffect && (
        <EffectPicker
          open
          module={getSlotModule(pickerEffect.slotIndex)}
          currentEffectId={pickerEffect.effectId}
          artIndex={artIndex}
          onSelect={(effectId) => onChangeEffect(pickerEffect.slotIndex, effectId)}
          onClose={() => setPickerSlot(null)}
        />
      )}
    </div>
  );
}
