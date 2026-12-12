import { lazy, Suspense, useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { usePreset } from '@/hooks/usePreset';
import { applyFxScenario, findFxScenario } from '@/core/fxScenarios';
import { useToneNameSync } from '@/hooks/useToneNameSync';
import { useMidiDevice } from '@/hooks/useMidiDevice';
import { useLooper } from '@/hooks/useLooper';
import { useDrumMachine } from '@/hooks/useDrumMachine';
import type { WriteReport } from '@/hooks/useLoudnessMatch';
import { useAudioEngine } from '@/components/AudioEngineProvider';
import {
  defaultLooperBindings,
  applyExp,
  type LooperBindings,
} from '@/core/looperBindings';
import { loadLooperStore, saveLooperStore } from '@/core/looperTriggers';
import { useLooperTriggers } from '@/hooks/useLooperTriggers';
import { useLooperHotkeys } from '@/hooks/useLooperHotkeys';
import { barSecondsFromTempo } from '@/core/looperTransport';
import { SIGNATURES } from '@/core/drumMachine';
import { PRSTDecoder } from '@/core/PRSTDecoder';
import { PRSTEncoder } from '@/core/PRSTEncoder';
import { PUSH_PASSES, pushPresetToDevice, type PushProgress } from '@/core/devicePush';
import { EFFECT_MAP } from '@/core/effectNames';
import type { GP200Preset } from '@/core/types';

import { Landing } from '@/components/Landing';
import { StartScreen } from '@/components/start/StartScreen';
import { PedalBoard, type PedalBoardProps } from '@/components/board/PedalBoard';
import { useIsPhone } from '@/hooks/useMediaQuery';
import { useCoalescedParamSend } from '@/hooks/useCoalescedParamSend';
import { useTheme } from '@/hooks/useTheme';
import { useDeviceModel } from '@/hooks/useDeviceModel';
import { useUiSound } from '@/hooks/useUiSound';
import { playSwitchClick } from '@/lib/uiSound';

// Lazy so the phone tree and its stylesheet stay out of the desktop bundle.
const MobileShell = lazy(() => import('@/components/mobile/MobileShell'));
import { DeviceSlotBrowser } from '@/components/DeviceSlotBrowser';
import { RigSheet } from '@/components/RigSheet';
import { FirmwareCompatDialog } from '@/components/FirmwareCompatDialog';
import { ExportPresetDialog } from '@/components/ExportPresetDialog';
import { PatchManagerSheet } from '@/components/PatchManagerSheet';
import { useSetLists } from '@/hooks/useSetLists';
import { createDefaultPreset } from '@/core/defaultPreset';
import { slotFilename, type SlotWrite } from '@/core/patchBackup';
import {
  describeMoveOutcome,
  describeOutcome,
  slotLabels,
  type SlotWriteOutcome,
} from '@/core/slotBatch';
import { slotAfterMove } from '@/core/slotOrder';
import { slotsForScope, type BulkApplyRequest, type BulkScope } from '@/core/bulkApply';
import { SysExCodec } from '@/core/SysExCodec';
import { track } from '@/core/analytics';
import { useEngagementTracking } from '@/hooks/useEngagementTracking';
import { useSlotBatch } from '@/hooks/useSlotBatch';
import { downloadBlob } from '@/lib/download';

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * The three URLs this app answers on: the start screen (connect, or open a
 * blank preset), the long-form home page that tours the product, and the
 * editor. All go through BASE_URL for the same reason every runtime asset path
 * does (see the `base` note in vite.config.ts): it is '/' today, and moving the
 * site back into a subfolder stays a one-line change.
 */
const START_PATH = import.meta.env.BASE_URL;
const HOME_PATH = `${import.meta.env.BASE_URL}home`;
const EDITOR_PATH = `${import.meta.env.BASE_URL}editor`;

/**
 * Is the browser on this path right now, trailing slash or not?
 *
 * Production drops the trailing slash at the edge (wrangler.jsonc,
 * `html_handling: "drop-trailing-slash"`), so `/editor/` never survives to
 * reach the app there. It does survive on a plain static server, and a typed
 * or pasted URL can carry one anywhere — a page that silently showed the
 * landing instead of the editor because of one character would be a miserable
 * thing to diagnose. Cheaper to not depend on the CDN having tidied up.
 */
function atPath(target: string): boolean {
  const strip = (path: string) => path.replace(/\/+$/, '');
  return strip(window.location.pathname) === strip(target);
}

function App() {
  const {
    preset, loadPreset, setPatchName, setAuthor, toggleEffect, changeEffect,
    reorderEffects, setParam, setFxLoopSend, setFxLoopReturn, setFxLoopMode, setCtrlBlock,
    setCtrlMask, setExpAssignment, setPatchVolume, setPatchPan, setPatchTempo,
    setPatchStyle, setPatchNote,
    reset,
  } = usePreset();
  const midiDevice = useMidiDevice();
  useToneNameSync(midiDevice.userIrNames); // renamed User IRs / SnapTones show in every effect list
  const setLists = useSetLists();
  const isPhone = useIsPhone();
  // Stage theme (light/dark). Owned here rather than in the board so both
  // trees switch the same document attribute; the board's power switch and the
  // phone's DEVICE tab are two views of this one state.
  const { theme, toggleTheme } = useTheme();
  // Which GP-200 variant is in front of the user; only the footswitch count
  // differs, and the .prst keeps all 8 CTRL records either way.
  const { deviceModel, setDeviceModel } = useDeviceModel();
  // The rocker's clack. Wrapped here rather than in the board so the phone's
  // DEVICE-tab toggle makes the same noise — both trees flip the same switch.
  const { soundOn, toggleSound } = useUiSound();
  const handleToggleTheme = useCallback(() => {
    // the position we're moving TO: lights on = light theme
    playSwitchClick(theme !== 'light');
    toggleTheme();
  }, [theme, toggleTheme]);
  const audioEngine = useAudioEngine();
  const looper = useLooper(audioEngine);
  // Per-patch VOL/PAN/TEMPO live in the preset (decoded from the .prst / device
  // dump), so the deck reflects the loaded patch instead of a constant. The
  // tempo is read up here because the drum machine can be asked to follow it.
  const patchVolume = preset?.patchVolume ?? 50;
  const patchPan = preset?.patchPan ?? 0;
  const patchTempo = preset?.patchTempo ?? 120;
  // Practice drum machine: lives here (not in a drawer) so the beat keeps
  // playing while the drawer is closed and across the phone/desktop swap.
  const drumMachine = useDrumMachine(audioEngine, patchTempo);
  // Keyboard transport for the loop station. Bound at the window rather than in
  // the drawer: the loop plays on with the drawer closed, so the keys must too.
  useLooperHotkeys(looper, looper.ready);
  // One drum-machine bar, offered to the looper as a grid to lock its own bar
  // to , the only way to get a loop length with no human reaction time in it.
  // Steps are 16ths in every signature, so a bar is steps/4 quarter-note beats.
  const drumBarSeconds = barSecondsFromTempo(
    drumMachine.bpm,
    SIGNATURES[drumMachine.signature].steps / 4,
  );

  // Loop-station hardware bindings. State drives the LooperPanel UI; the ref
  // mirror is what the once-per-connection MIDI callbacks read (so they see the
  // current map without re-registering); same pattern as presetRef below.
  const [looperBindings, setLooperBindings] = useState<LooperBindings>(() => {
    return loadLooperStore()?.bindings ?? defaultLooperBindings;
  });
  const looperBindingsRef = useRef(looperBindings);
  looperBindingsRef.current = looperBindings;
  const looperRef = useRef(looper);
  looperRef.current = looper;

  // Whether the looper dialog is open (reported up from PedalBoard).
  // Ref only, nothing renders from it: the MIDI tap reads it to decide if a
  // learned stomp is hijacked into a looper action or left to the pedal.
  const looperPanelOpenRef = useRef(false);
  const looperTriggers = useLooperTriggers({
    midiDevice,
    looperRef,
    panelOpenRef: looperPanelOpenRef,
  });

  // Persist bindings + learned triggers so they survive a reload.
  useEffect(() => {
    saveLooperStore(looperBindings, looperTriggers.triggers);
  }, [looperBindings, looperTriggers.triggers]);

  // NOTE: the Loop Station does NOT rewrite the GP-200's global FootSwitch
  // settings. Two attempts at that "takeover" have now been reverted (c380497,
  // then again 2026-07-18): the settings protocol is write-only, so whatever
  // the app writes on open cannot be read back and restored on close , it
  // clobbers the user's real FS Mode and TAP targets for good. The second
  // attempt broke a user's working Stomp configuration.
  //
  // The pedal is therefore left alone. In Stomp mode a press emits the
  // effect-toggle frame the MIDI-learn tap recognizes, and the hijack path
  // sends a toggle-back to undo it (see useLooperTriggers / revertFor). That
  // undo covers ONE effect block, so it is correct only for a switch that
  // toggles one block , hence the warning in LooperPanel telling the user to
  // clear extra CTRL assignments from a switch before binding it.

  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [slotBrowserMode, setSlotBrowserMode] = useState<'pull' | 'push' | null>(null);
  const [clipboard, setClipboard] = useState<{ preset: GP200Preset; label: string } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [showExportDialog, setShowExportDialog] = useState(false);
  const [firmwareWarningDismissed, setFirmwareWarningDismissed] = useState(false);

  // Engagement analytics. No-op unless this is a production build served from a
  // production host (see src/core/analytics.ts), so dev and tests never report.
  const { markEditorEntry, trackPanelOpen } = useEngagementTracking({
    status: midiDevice.status,
    deviceInfo: midiDevice.deviceInfo,
    errorMessage: midiDevice.errorMessage,
    hasPreset: preset !== null,
    isPhone,
    audioActive: audioEngine.active,
    audioError: audioEngine.error,
    looperTrackCount: looper.tracks.length,
    drumsPlaying: drumMachine.playing,
    drumKit: drumMachine.kitId,
    drumPattern: drumMachine.patternId,
    drumBpm: drumMachine.bpm,
  });

  // The guide is a separate prerendered document now, so this is a navigation
  // rather than a view swap. It opens in a new tab deliberately: from the board
  // a same-tab navigation would discard an unsaved preset. The landing page
  // links to it with a plain <a href> instead, which is what crawlers follow.
  const openGuide = useCallback(() => {
    track('view_change', { view: 'guide' });
    window.open('/guide', '_blank', 'noopener');
  }, []);
  const [pushProgress, setPushProgress] = useState<PushProgress | null>(null);
  const pushAbortRef = useRef<AbortController | null>(null);

  const [showPatchManager, setShowPatchManager] = useState(false);
  /** "Find patches that use this model" from a pedal; the sheet applies it as a gear filter */
  const [patchSearch, setPatchSearch] = useState<{ block: number; model: string; nonce: number } | null>(null);
  const slotBatch = useSlotBatch(midiDevice);
  // How the last restore, import or erase went, when it went well.
  const [batchNotice, setBatchNotice] = useState<string | null>(null);

  // Synchronous view of the preset for device-message validation callbacks
  // (the callbacks are registered once per connection, so they'd otherwise
  // close over a stale preset).
  const presetRef = useRef<GP200Preset | null>(preset);
  presetRef.current = preset;

  /* ── The address bar ─────────────────────────────────────────────────────
   * There is no router here, and adding one would be a lot of machinery for
   * three URLs. The board is simply what this component renders once a preset
   * exists, so the whole of "routing" is keeping `location.pathname` in step
   * with that one boolean, in both directions. With no preset, the path only
   * picks which front page to show: '/home' gets the tour, anything else the
   * start screen.
   *
   * Driven off the preset rather than off each button on purpose: all five
   * ways into the editor (blank, device, import, slot, the landing's sticky
   * bar) end in a loadPreset, so one effect covers every one of them and a
   * sixth cannot be added that forgets to.
   *
   * scripts/prerender.mjs emits a real dist/editor/index.html, so /editor is
   * a file the CDN serves rather than a path needing an SPA rewrite — which
   * is what lets wrangler.jsonc keep `not_found_handling: "404-page"` and go
   * on returning honest 404s for everything else. */

  // Arriving at /editor directly — a bookmark, a shared link, a reload.
  //
  // Once, on load, and the guard is load-bearing rather than defensive: this
  // effect's condition is "no preset, and the URL says /editor", and CLOSE
  // produces exactly that state for the instant before the effect below has
  // rewritten the URL. Left to re-run, it would reopen the editor the moment
  // it was closed, and CLOSE would look like a dead button.
  const urlHandled = useRef(false);
  useEffect(() => {
    if (urlHandled.current) return;
    urlHandled.current = true;
    if (presetRef.current || !atPath(EDITOR_PATH)) return;
    markEditorEntry('blank');
    loadPreset(createDefaultPreset());
  }, [markEditorEntry, loadPreset]);

  // Mirror open/closed into the URL. The guard matters: on a direct load the
  // path is already right, and pushing it again would put a duplicate entry
  // in the history that Back would appear to do nothing on.
  useEffect(() => {
    // Closed and already on a front page ('/' or '/home'): both are right.
    // Only leaving the editor needs the URL rewritten, and CLOSE always lands
    // on the start screen, the page the board's own CLOSE button implies.
    if (!preset && !atPath(EDITOR_PATH)) return;
    const target = preset ? EDITOR_PATH : START_PATH;
    if (atPath(target)) return;
    // Only ever move between the URLs this app owns. If it has been mounted
    // anywhere else — a dev server's SPA fallback answering a guide URL with
    // index.html is the real case — then rewriting that URL silently throws
    // away the address the reader asked for, and the guide link they clicked
    // looks like it bounced them home.
    if (!atPath(START_PATH) && !atPath(HOME_PATH) && !atPath(EDITOR_PATH)) return;
    window.history.pushState(null, '', `${target}${window.location.search}`);
  }, [preset]);

  // Back and Forward. On a popstate the URL has already changed and the app
  // has to catch up, so here the address bar is the source of truth.
  //
  // Going back out of the editor discards the loaded patch — which is exactly
  // what the board's own CLOSE button does (`onCloseRequest: reset` below),
  // so this adds a second door to a room that was already unlocked, not a new
  // way to lose work.
  //
  // Which front page shows with no preset is read from the URL at render time,
  // so a popstate always forces a render. Nearly every one would get it anyway
  // from the preset changing; the exception is a jump between '/' and '/home'
  // that skips the editor entry between them (a long-press on Back).
  const [, rerenderForLocation] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const onPopState = () => {
      const wantsEditor = atPath(EDITOR_PATH);
      if (wantsEditor && !presetRef.current) {
        markEditorEntry('blank');
        loadPreset(createDefaultPreset());
      } else if (!wantsEditor && presetRef.current) {
        reset();
      }
      rerenderForLocation();
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [markEditorEntry, loadPreset, reset]);

  // Reset the firmware warning once the device disconnects, so reconnecting
  // to a different (or updated) device shows the warning fresh if it applies.
  useEffect(() => {
    if (midiDevice.status === 'disconnected') setFirmwareWarningDismissed(false);
  }, [midiDevice.status]);

  // Ask for audio capture as soon as the board opens, so the permission
  // prompt fires up front and the IN/OUT meters show by default instead of
  // hiding behind the AUDIO IN button. Once only: after a denial or a manual
  // ✕, the AudioMeters button stays as the fallback and we don't re-prompt.
  const audioAutoRequested = useRef(false);
  useEffect(() => {
    if (!preset || audioAutoRequested.current) return;
    audioAutoRequested.current = true;
    void audioEngine.enable();
  }, [preset, audioEngine]);

  // Send the whole preset to the device for live preview (no flash write).
  // Aborts any push still in flight so two loads never interleave on the wire.
  // Resolves to whether the whole preset was sent: an aborted push leaves the
  // pedal holding half of it, which must not be saved.
  const sendPresetToDevice = useCallback(async (decoded: GP200Preset): Promise<boolean> => {
    if (midiDevice.status !== 'connected') return false;
    pushAbortRef.current?.abort();
    const ac = new AbortController();
    pushAbortRef.current = ac;
    setPushProgress({ completed: 0, total: decoded.effects.length * PUSH_PASSES, phase: 'configuring' });
    try {
      await pushPresetToDevice(
        decoded,
        {
          sendEffectChange: midiDevice.sendEffectChange,
          sendParamChange: midiDevice.sendParamChange,
          sendToggle: midiDevice.sendToggle,
          sendReorder: midiDevice.sendReorder,
          sendAuthor: midiDevice.sendAuthor,
          sendPatchVolume: midiDevice.sendPatchVolume,
          sendPatchPan: midiDevice.sendPatchPan,
          sendPatchTempo: midiDevice.sendPatchTempo,
          sendCtrlAssignment: midiDevice.sendCtrlAssignment,
        },
        {
          signal: ac.signal,
          onProgress: (p) => { if (!ac.signal.aborted) setPushProgress(p); },
        },
      );
    } finally {
      if (pushAbortRef.current === ac) pushAbortRef.current = null;
    }
    return !ac.signal.aborted;
    // midiDevice is a fresh object every render (see useMidiDevice/useMidiSend);
    // depending on midiDevice.status alone avoids re-creating this callback (and
    // therefore re-triggering effects that depend on it) on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [midiDevice.status]);

  // Clear the "done" push indicator a moment after it finishes.
  useEffect(() => {
    if (pushProgress?.phase !== 'done') return;
    const id = setTimeout(() => setPushProgress(null), 2000);
    return () => clearTimeout(id);
  }, [pushProgress]);

  // A push takes ~15s. If the pedal moves to another patch meanwhile, the rest
  // would land on that one, so stop.
  const activeSlotRef = useRef(midiDevice.currentSlot);
  useEffect(() => {
    if (activeSlotRef.current === midiDevice.currentSlot) return;
    activeSlotRef.current = midiDevice.currentSlot;
    if (!pushAbortRef.current) return;
    pushAbortRef.current.abort();
    setPushProgress(null);
  }, [midiDevice.currentSlot]);

  // Abort an in-flight push the moment the device drops.
  useEffect(() => {
    if (midiDevice.status !== 'connected') {
      pushAbortRef.current?.abort();
      pushAbortRef.current = null;
      setPushProgress(null);
    }
  }, [midiDevice.status]);

  // After connect: if the local cache seeded a full set of names (progress
  // already 256), silently re-verify them against the device in the background;
  // otherwise fill in the missing names with the visible loading pass.
  useEffect(() => {
    if (midiDevice.status !== 'connected') return;
    if (midiDevice.namesLoadProgress < 256) {
      midiDevice.loadPresetNames();
    } else {
      midiDevice.syncPresetNames();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [midiDevice.status]);

  // Mirror hardware-initiated changes (knob turns, on-device toggles/effect
  // swaps, slot changes) back into local state; the device is the source of
  // truth for its own editing buffer, which isn't reflected in saved data.
  useEffect(() => {
    if (midiDevice.status !== 'connected') return;
    midiDevice.setOnDeviceToggle((blockIndex, enabled) => toggleEffect(blockIndex, enabled));
    return () => midiDevice.setOnDeviceToggle(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [midiDevice.status]);

  useEffect(() => {
    if (midiDevice.status !== 'connected') return;
    // Hardware footswitch toggles emit effect-change-shaped frames with the
    // effect id zeroed out (decodes to COMP). Validate before applying: the
    // id must exist, the block's module can't change on hardware, and a
    // same-id "change" is a toggle ack, not a swap; applying it would reset
    // the params to defaults. Return value tells the dispatcher whether to
    // suppress the FX-state messages that follow a real swap.
    midiDevice.setOnDeviceEffectChange((blockIndex, effectId) => {
      const slot = presetRef.current?.effects.find((e) => e.slotIndex === blockIndex);
      const next = EFFECT_MAP[effectId];
      if (!slot || !next) return false;
      if (slot.effectId === effectId) return false;
      const cur = EFFECT_MAP[slot.effectId];
      if (cur && cur.module !== next.module) return false;
      changeEffect(blockIndex, effectId);
      return true;
    });
    return () => midiDevice.setOnDeviceEffectChange(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [midiDevice.status]);

  // Once connected, mirror the device's active preset into the editor; the
  // handshake already pulled it (midiDevice.currentPreset); the user shouldn't
  // have to press LOAD to see what their pedal is doing.
  useEffect(() => {
    if (midiDevice.status === 'connected' && midiDevice.currentPreset) {
      markEditorEntry('device');
      loadPreset(midiDevice.currentPreset);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [midiDevice.status]);

  useEffect(() => {
    if (midiDevice.status !== 'connected') return;
    midiDevice.setOnDeviceParamChange((blockIndex, paramIndex, value) => setParam(blockIndex, paramIndex, value));
    return () => midiDevice.setOnDeviceParamChange(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [midiDevice.status]);

  // Loop-station EXP binding. (Footswitches are NOT wired here: the GP-200
  // doesn't emit the standard CC frames midiControlMap.ts hypothesizes, so
  // stomps reach the looper through the MIDI-learn tap in useLooperTriggers.)
  // The callback reads the ref mirrors so it stays registered once per
  // connection.
  useEffect(() => {
    if (midiDevice.status !== 'connected') return;
    midiDevice.setOnExpPosition((value) => {
      const target = looperBindingsRef.current.expTarget;
      if (!target) return;
      const gain = applyExp(value);
      if (target.kind === 'selectedTrackGain') {
        const selected = looperRef.current.selectedTrack;
        if (selected !== null) looperRef.current.setTrackGain(selected, gain);
        return;
      }
      looperRef.current.setMasterGain(gain);
    });
    return () => midiDevice.setOnExpPosition(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [midiDevice.status]);

  useEffect(() => {
    if (midiDevice.status !== 'connected') return;
    midiDevice.setOnDeviceChange(async (slot) => {
      if (slot === null) return;
      try {
        const fresh = await midiDevice.pullPreset(slot);
        loadPreset(fresh);
      } catch {
        // Device slot switched but the read failed, so keep showing the last
        // loaded preset rather than clearing the editor.
      }
    });
    return () => midiDevice.setOnDeviceChange(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [midiDevice.status]);

  // Stable reference (useCallback([]) inside useMidiDevice), safe to close over.
  const saveToSlot = midiDevice.saveToSlot;
  // Settles once the latest import has been sent and saved, which takes ~20s.
  // Everything else that writes to the pedal waits for it, or the two would
  // mix on the wire.
  const importDoneRef = useRef<Promise<void>>(Promise.resolve());
  const handleFile = useCallback((buffer: Uint8Array) => {
    try {
      const decoded = new PRSTDecoder(buffer).decode();
      markEditorEntry('import');
      loadPreset(decoded);
      setLoadError(null);
      track('preset_import', { target: 'editor', ok: true });
      // Live-push the import, then commit it to the active slot (the SAVE
      // flow), so an import lands on the pedal permanently without a
      // separate save step. Nothing is sent while disconnected.
      // CTRL footswitch masks ride along: pushPresetToDevice writes all 8
      // records in its tail pass, so the save-commit picks them up too.
      const targetSlot = activeSlotRef.current;
      if (targetSlot === null) return;
      importDoneRef.current = (async () => {
        const sent = await sendPresetToDevice(decoded);
        if (sent) await new Promise((settle) => setTimeout(settle, 250));
        if (activeSlotRef.current !== targetSlot) {
          setLoadError('Import not saved: the pedal changed patch or disconnected before it finished');
          return;
        }
        if (!sent) return; // a newer import took over, and saves itself
        await saveToSlot(decoded.patchName, targetSlot);
      })().catch((err) => setLoadError(`Failed to save to device: ${errorText(err)}`));
    } catch (err) {
      let message = String(err);
      if (err instanceof Error) message = err.message;
      setLoadError(`Error loading file: ${message}`);
      track('preset_import', { target: 'editor', ok: false });
    }
  }, [loadPreset, sendPresetToDevice, saveToSlot, markEditorEntry]);

  function handleExportConfirm(name: string, author: string | undefined, slot: number) {
    if (!preset) return;
    setPatchName(name);
    if (author !== undefined) setAuthor(author);
    const encoded = new PRSTEncoder().encode({ ...preset, patchName: name, author, slotIndex: slot });
    downloadBlob(encoded, `${name || 'preset'}.prst`);
    setShowExportDialog(false);
    track('preset_export', { scope: 'editor' });
  }

  // ── Patch-manager handlers ────────────────────────────────────────────
  async function handleActivateSlot(slot: number) {
    if (midiDevice.status !== 'connected') return;
    // Switch the device, then pull the slot and mirror it into the board.
    // We can't rely on the incoming slot-change echo here: sendSlotChange
    // synchronously advances currentSlotRef (via onSlotChange), so the echo
    // matches the "same-slot frame" branch in useMidiDevice and is ignored,
    // meaning onDeviceChange never fires. Pulling explicitly (like OPEN /
    // handlePullConfirm) keeps the UI in sync regardless of the echo.
    midiDevice.sendSlotChange(slot);
    try {
      const pulled = await midiDevice.pullPreset(slot);
      markEditorEntry('slot');
      loadPreset(pulled);
      setLoadError(null);
    } catch {
      setLoadError('Failed to load preset from device');
    }
  }

  async function handleOpenInEditorSlot(slot: number) {
    try {
      const pulled = await midiDevice.pullPreset(slot);
      markEditorEntry('slot');
      loadPreset(pulled);
      if (midiDevice.status === 'connected') midiDevice.sendSlotChange(slot);
      setLoadError(null);
    } catch {
      setLoadError('Failed to load preset from device');
    }
  }

  async function handleExportSlot(slot: number) {
    try {
      const pulled = await midiDevice.pullPreset(slot);
      const encoded = new PRSTEncoder().encode({ ...pulled, slotIndex: slot });
      downloadBlob(encoded, slotFilename(slot, pulled.patchName));
      setLoadError(null);
      track('preset_export', { scope: 'slot' });
    } catch {
      setLoadError(`Failed to export ${SysExCodec.slotToLabel(slot)} from device`);
    }
  }

  async function handleExportSlots(slots: number[]) {
    try {
      const { saved, failed } = await slotBatch.exportSlots(slots);
      if (saved > 0) track('preset_export', { scope: 'bulk' });
      if (failed.length > 0) {
        // A backup with a patch missing has to say which one (#12).
        setLoadError(
          `Export is incomplete: ${saved} patches saved, ${failed.length} could not be `
          + `read (${slotLabels(failed.map(({ slot }) => slot))})`,
        );
      } else {
        setLoadError(null);
      }
    } catch (err) {
      setLoadError(`Export failed: ${errorText(err)}`);
    } finally {
      resumeNameLoading();
    }
  }

  // Reading a slot pauses the background name enumeration.
  function resumeNameLoading() {
    if (midiDevice.status === 'connected' && midiDevice.namesLoadProgress < 256) {
      void midiDevice.loadPresetNames();
    }
  }

  // Restore, import of several files, and erase.
  async function handleWriteSlots(writes: SlotWrite[], backup: boolean): Promise<WriteReport> {
    const activeSlot = activeSlotRef.current;
    setLoadError(null);
    setBatchNotice(null);
    let outcome: SlotWriteOutcome;
    try {
      await importDoneRef.current;
      // Rejects only before the first write: later failures are in the outcome.
      outcome = await slotBatch.writeSlots(writes, backup);
    } catch (err) {
      setLoadError(`Nothing was written: ${errorText(err)}`);
      track('preset_import', { target: 'bulk', ok: false });
      resumeNameLoading();
      return { complete: false, message: `Nothing was written: ${errorText(err)}.` };
    }
    const { complete, message } = describeOutcome(outcome);
    track('preset_import', { target: 'bulk', ok: complete });
    try {
      // Every write selects its slot. Go back to where the player was, unless
      // nothing was tried: then the editor still shows what the pedal has.
      if (outcome.written.length + outcome.failed.length > 0 && activeSlot !== null) {
        midiDevice.sendSlotChange(activeSlot);
        await new Promise((settle) => setTimeout(settle, 200));
        await reloadSlot(activeSlot);
      }
    } finally {
      // After the reload: only now is it done, and the reload's own error would
      // say less than this one.
      if (complete) setBatchNotice(message);
      else setLoadError(message);
      resumeNameLoading();
    }
    return { complete, message };
  }

  // Rearranging patches, from the manager's preview. True when the pedal was
  // touched, so the preview can start over from what is there now.
  async function handleMoveSlots(order: number[], backup: boolean): Promise<boolean> {
    const activeSlot = activeSlotRef.current;
    setLoadError(null);
    setBatchNotice(null);
    let outcome: Awaited<ReturnType<typeof slotBatch.moveSlots>>;
    try {
      await importDoneRef.current;
      // Rejects only before the first write: later failures are in the outcome.
      outcome = await slotBatch.moveSlots(order, backup);
    } catch (err) {
      setLoadError(`Nothing was moved: ${errorText(err)}`);
      resumeNameLoading();
      return false;
    }
    const { complete, message } = describeMoveOutcome(outcome);
    if (outcome.held !== null && outcome.heldPreset) {
      setClipboard({
        preset: outcome.heldPreset,
        label: SysExCodec.slotToLabel(outcome.held),
      });
    }
    const touched = outcome.written.length + outcome.failed.length > 0;
    try {
      // The player's patch may have moved: follow it, and show it as stored.
      if (touched && activeSlot !== null) {
        const target = slotAfterMove(order, outcome.written, activeSlot);
        midiDevice.sendSlotChange(target);
        await new Promise((settle) => setTimeout(settle, 200));
        await reloadSlot(target);
      }
    } finally {
      if (complete) setBatchNotice(message);
      else setLoadError(message);
      resumeNameLoading();
    }
    return touched;
  }

  // A whole-patch write leaves the pedal on the slot it wrote. The editor has to
  // follow, or SAVE would store that patch under the old one's name.
  function showWritten(stored: GP200Preset) {
    if (presetRef.current) loadPreset(stored);
  }

  async function handleImportToSlot(slot: number, bytes: Uint8Array) {
    try {
      const decoded = new PRSTDecoder(bytes).decode();
      await importDoneRef.current;
      // Whole-patch write: full fidelity including the CTRL/EXP controls tail,
      // and much faster than sending every parameter.
      showWritten(await midiDevice.pushPreset(decoded, slot));
      setLoadError(null);
      track('preset_import', { target: 'slot', ok: true });
    } catch (err) {
      setLoadError(`Failed to write to ${SysExCodec.slotToLabel(slot)}: ${errorText(err)}`);
      track('preset_import', { target: 'slot', ok: false });
    }
  }

  // In-app patch clipboard, for copy/paste and swap in the patch manager.
  // Built on pullPreset/pushPreset — the same proven read and flash-upload
  // path the per-slot EXPORT and IMPORT buttons already use — rather than the
  // device's own patch-move message, which is decoded but not hardware-verified
  // and would reshuffle all 256 slots if it turned out to be wrong.
  async function handleCopySlot(slot: number) {
    try {
      const pulled = await midiDevice.pullPreset(slot);
      setClipboard({ preset: pulled, label: SysExCodec.slotToLabel(slot) });
      setLoadError(null);
    } catch {
      setLoadError(`Failed to copy ${SysExCodec.slotToLabel(slot)} from device`);
    }
  }

  async function handlePasteToSlot(slot: number) {
    if (!clipboard) return;
    try {
      await importDoneRef.current;
      showWritten(await midiDevice.pushPreset({ ...clipboard.preset, slotIndex: slot }, slot));
      setLoadError(null);
    } catch (err) {
      setLoadError(`Failed to paste into ${SysExCodec.slotToLabel(slot)}: ${errorText(err)}`);
    }
  }

  async function handleSwapSlots(first: number, second: number) {
    if (first === second) return;
    const firstLabel = SysExCodec.slotToLabel(first);
    const secondLabel = SysExCodec.slotToLabel(second);
    let rescue = '';
    try {
      await importDoneRef.current;
      // Read both before writing either: a failed read then leaves the pedal
      // untouched instead of half-swapped.
      const a = await midiDevice.pullPreset(first);
      const b = await midiDevice.pullPreset(second);
      // From here until the second write lands, the first patch may exist
      // nowhere on the pedal. Keep it where the user can paste it back.
      setClipboard({ preset: a, label: firstLabel });
      rescue = `. “${a.patchName}” from ${firstLabel} is on the clipboard: paste it to get it back`;
      await midiDevice.pushPreset({ ...b, slotIndex: first }, first);
      showWritten(await midiDevice.pushPreset({ ...a, slotIndex: second }, second));
      setClipboard(clipboard);
      setLoadError(null);
    } catch (err) {
      setLoadError(`Failed to swap ${firstLabel} and ${secondLabel}: ${errorText(err)}${rescue}`);
    } finally {
      if (midiDevice.status === 'connected') midiDevice.loadPresetNames();
    }
  }

  // Renaming and bulk apply hop between slots, so the pedal ends up holding the
  // active slot as stored. Show that, or the editor would keep offering edits
  // the pedal no longer has.
  async function reloadSlot(slot: number | null) {
    if (!presetRef.current || slot === null) return;
    try {
      loadPreset(await midiDevice.pullPreset(slot));
    } catch {
      setLoadError('Failed to load preset from device');
    }
  }

  async function handleRenameSlot(slot: number, name: string) {
    const activeSlot = activeSlotRef.current;
    try {
      await importDoneRef.current;
      await midiDevice.renameSlot(slot, name);
      setLoadError(null);
      await reloadSlot(activeSlot);
    } catch (err) {
      setLoadError(`Failed to rename ${SysExCodec.slotToLabel(slot)}: ${errorText(err)}`);
    }
  }

  async function handleBulkApply(
    scope: BulkScope,
    apply: BulkApplyRequest,
  ) {
    if (midiDevice.status !== 'connected') return;
    const options: Parameters<typeof midiDevice.bulkApply>[1] = {};
    if (apply.ctrl && preset?.ctrlAssignments?.length) {
      options.ctrlAssignments = preset.ctrlAssignments;
    }
    if (apply.volume !== null) options.volume = apply.volume;
    if (!options.ctrlAssignments && options.volume === undefined) return;
    const activeSlot = activeSlotRef.current;
    try {
      await importDoneRef.current;
      const slots = slotsForScope(scope);
      if (apply.backup && !(await slotBatch.backUp(slots))) return; // cancelled
      const { done, cancelled, failed } = await midiDevice.bulkApply(slots, options);
      if (failed.length > 0) {
        setLoadError(
          `Bulk apply is incomplete: ${done} patches updated, ${failed.length} not confirmed `
          + `(${slotLabels(failed)})`,
        );
      } else {
        setLoadError(null);
      }
      track('bulk_apply', { ok: failed.length === 0, done, cancelled });
      await reloadSlot(activeSlot);
    } catch (err) {
      setLoadError(`Bulk apply failed: ${errorText(err)}`);
      track('bulk_apply', { ok: false });
    }
  }

  function handleOpenPatchManager() {
    setShowPatchManager(true);
    trackPanelOpen('patch_manager');
    if (midiDevice.status === 'connected' && midiDevice.namesLoadProgress < 256) {
      void midiDevice.loadPresetNames();
    }
  }

  async function handlePullConfirm(slot: number) {
    setSlotBrowserMode(null);
    try {
      const pulled = await midiDevice.pullPreset(slot);
      markEditorEntry('slot');
      loadPreset(pulled);
      if (midiDevice.status === 'connected') midiDevice.sendSlotChange(slot);
      setLoadError(null);
    } catch {
      setLoadError('Failed to load preset from device');
    }
  }

  async function handlePushConfirm(slot: number) {
    if (!preset) return;
    try {
      await importDoneRef.current;
      await midiDevice.pushPreset(preset, slot);
      setLoadError(null);
    } catch (err) {
      setLoadError(`Failed to save to ${SysExCodec.slotToLabel(slot)}: ${errorText(err)}`);
    } finally {
      setSlotBrowserMode(null);
    }
  }

  async function handleSaveToActiveSlot() {
    if (!preset || midiDevice.currentSlot === null) return;
    // Save-commit persists the device's edit buffer, which every live edit
    // (toggle, param, reorder, VOL/PAN/TEMPO, EXP and , since the 0x12/0x14
    // capture , CTRL footswitch masks) already reached.
    try {
      await importDoneRef.current;
      await midiDevice.saveToSlot(preset.patchName, midiDevice.currentSlot);
      setLoadError(null);
    } catch (err) {
      setLoadError(`Failed to save to device: ${errorText(err)}`);
    }
  }

  function handleOpenBrowser(mode: 'pull' | 'push') {
    setSlotBrowserMode(mode);
    trackPanelOpen('slot_browser');
    if (midiDevice.namesLoadProgress < 256) midiDevice.loadPresetNames();
  }

  // Landing "open current preset", for coming back after a deck CLOSE: the
  // auto-load effect only fires on the connect transition. Read the slot again
  // rather than use the handshake's copy, which is of whatever was selected and
  // stored back then. SAVE would put that patch's name on the current one.
  async function handleOpenCurrent() {
    if (midiDevice.currentSlot === null) return;
    try {
      const pulled = await midiDevice.pullPreset(midiDevice.currentSlot);
      markEditorEntry('device');
      loadPreset(pulled);
      setLoadError(null);
    } catch {
      setLoadError('Failed to load preset from device');
    }
  }

  // Slot mutation handlers shared by the list view and the board view:
  // update local preset state, mirror to the device when connected.
  const handleSlotToggle = useCallback((slotIndex: number, currentlyEnabled: boolean) => {
    toggleEffect(slotIndex);
    if (midiDevice.status === 'connected') midiDevice.sendToggle(slotIndex, !currentlyEnabled);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toggleEffect, midiDevice.status]);

  const handleSlotEffectChange = useCallback((slotIndex: number, effectId: number) => {
    changeEffect(slotIndex, effectId);
    if (midiDevice.status === 'connected') midiDevice.sendEffectChange(slotIndex, effectId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changeEffect, midiDevice.status]);

  // One frame per parameter on the wire. A knob drag reports far more often
  // than that, and the extra frames are values nobody ever saw.
  const sendParamCoalesced = useCoalescedParamSend(midiDevice.sendParamChange);

  const handleSlotParamChange = useCallback((slotIndex: number, effectId: number, paramIndex: number, value: number) => {
    setParam(slotIndex, paramIndex, value);
    if (midiDevice.status === 'connected') sendParamCoalesced(slotIndex, paramIndex, effectId, value);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setParam, midiDevice.status, sendParamCoalesced]);

  const handleDragStart = useCallback((index: number) => setDragIndex(index), []);
  const handleDragOver = useCallback((e: React.DragEvent, index: number) => {
    e.preventDefault();
    setDragOverIndex(index);
  }, []);

  // Safety net for the drag state. The React onDragEnd on the board wrapper only
  // fires if the event can bubble from the source pedal, and a cross-row move
  // unmounts that pedal (the rows are separate parents). A window listener has no
  // such dependency, so drag state can never stay stuck , which matters because a
  // stuck dragIndex hides every cable on the board until reload.
  useEffect(() => {
    const clear = () => {
      setDragIndex(null);
      setDragOverIndex(null);
    };
    window.addEventListener('dragend', clear);
    window.addEventListener('drop', clear);
    return () => {
      window.removeEventListener('dragend', clear);
      window.removeEventListener('drop', clear);
    };
  }, []);

  // Shared by drag-and-drop and keyboard reordering. slotIndex (the immutable
  // PRST block identity) is preserved by reorderEffects; only array order changes.
  const moveSlot = useCallback((fromIndex: number, toIndex: number) => {
    if (!preset) return;
    if (fromIndex === toIndex || toIndex < 0 || toIndex >= preset.effects.length) return;
    reorderEffects(fromIndex, toIndex);
    if (midiDevice.status === 'connected') {
      const order = preset.effects.map((e) => e.slotIndex);
      const [moved] = order.splice(fromIndex, 1);
      order.splice(toIndex, 0, moved);
      midiDevice.sendReorder(order, preset.fxLoopSend, preset.fxLoopReturn);
    }
  }, [preset, reorderEffects, midiDevice]);

  const handleDrop = useCallback((toIndex: number) => {
    if (dragIndex !== null) moveSlot(dragIndex, toIndex);
    setDragIndex(null);
    setDragOverIndex(null);
  }, [dragIndex, moveSlot]);

  const firmwareOk = midiDevice.deviceInfo?.versionAccepted ?? false;
  const showFirmwareDialog =
    midiDevice.status === 'connected' &&
    midiDevice.deviceInfo !== null &&
    !firmwareOk &&
    !firmwareWarningDismissed;

  if (!preset) {
    // Both front pages take the same five props, and both are prerendered with
    // the same stub (src/prerender/entry-server.tsx); only the path picks one.
    const FrontPage = atPath(HOME_PATH) ? Landing : StartScreen;
    return (
      <FrontPage
        midiDevice={midiDevice}
        onOpenBlank={() => {
          markEditorEntry('blank');
          loadPreset(createDefaultPreset());
        }}
        onOpenCurrent={() => void handleOpenCurrent()}
        loadError={loadError}
        onDismissError={() => setLoadError(null)}
      />
    );
  }

  // One props object feeds both the desktop board and the phone shell, so a new
  // capability can't reach one tree and silently skip the other: adding a field
  // to PedalBoardProps is a type error here until it's supplied, and both
  // branches receive it. All logic stays here; the trees differ only in layout.
  const boardProps: PedalBoardProps = {
    preset: preset,
    onToggle: handleSlotToggle,
    onChangeEffect: handleSlotEffectChange,
    onParamChange: handleSlotParamChange,
    onMove: moveSlot,
    dragIndex: dragIndex,
    dragOverIndex: dragOverIndex,
    onDragStart: handleDragStart,
    onDragOver: handleDragOver,
    onDrop: handleDrop,
    patchVolume: patchVolume,
    patchPan: patchPan,
    patchTempo: patchTempo,
    currentSlot: midiDevice.currentSlot,
    connected: midiDevice.status === 'connected',
    onLoadRequest: () => handleOpenBrowser('pull'),
    onFindPatches: (block, model) => {
      setPatchSearch({ block, model, nonce: Date.now() });
      setShowPatchManager(true);
    },
    onSaveToActiveSlot: midiDevice.status === 'connected' ? handleSaveToActiveSlot : undefined,
    onPatchNameChange: setPatchName,
    onAuthorChange: setAuthor,
    onVolumeChange: (v) => { setPatchVolume(v); if (midiDevice.status === 'connected') midiDevice.sendPatchVolume(v); },
    onPanChange: (pan) => {
      setPatchPan(pan);
      // sendPatchPan takes the device encoding: left pan = 256 + signed value.
      if (midiDevice.status === 'connected') midiDevice.sendPatchPan(pan & 0xFF);
    },
    onTempoChange: (v) => { setPatchTempo(v); if (midiDevice.status === 'connected') midiDevice.sendPatchTempo(v); },
    onCloseRequest: reset,
    onFxSendChange: (pos) => {
      const clamped = Math.max(1, Math.min(11, pos));
      const nextReturn = Math.max(clamped, preset.fxLoopReturn);
      const sendChanged = clamped !== preset.fxLoopSend;
      const returnPushed = nextReturn !== preset.fxLoopReturn;
      setFxLoopSend(clamped);
      if (midiDevice.status === 'connected') {
        const order = preset.effects.map((e) => e.slotIndex);
        if (sendChanged) midiDevice.sendFxLoopMove(order, clamped, nextReturn, 'send');
        if (returnPushed) midiDevice.sendFxLoopMove(order, clamped, nextReturn, 'return');
      }
    },
    onFxReturnChange: (pos) => {
      const clamped = Math.max(1, Math.min(11, pos));
      const nextSend = Math.min(clamped, preset.fxLoopSend);
      const returnChanged = clamped !== preset.fxLoopReturn;
      const sendPushed = nextSend !== preset.fxLoopSend;
      setFxLoopReturn(clamped);
      if (midiDevice.status === 'connected') {
        const order = preset.effects.map((e) => e.slotIndex);
        if (returnChanged) midiDevice.sendFxLoopMove(order, nextSend, clamped, 'return');
        if (sendPushed) midiDevice.sendFxLoopMove(order, nextSend, clamped, 'send');
      }
    },
    // A scenario is just a loop mode plus AMP/CAB bypass states, so it reuses
    // the same per-block toggle path the board uses. Only blocks whose state
    // actually changes get a message, to keep the device quiet.
    onApplyFxScenario: (scenarioId) => {
      const scenario = findFxScenario(scenarioId);
      if (!scenario) return;
      const next = applyFxScenario(preset, scenario);
      setFxLoopMode(next.fxLoopMode);
      for (const slot of next.effects) {
        const before = preset.effects.find((e) => e.slotIndex === slot.slotIndex);
        if (!before || before.enabled === slot.enabled) continue;
        toggleEffect(slot.slotIndex, slot.enabled);
        if (midiDevice.status === 'connected') midiDevice.sendToggle(slot.slotIndex, slot.enabled);
      }
    },
    onFxModeChange: (mode) => setFxLoopMode(mode),
    deviceModel,
    onDeviceModelChange: setDeviceModel,
    // Not mirrored live. What used to go out here as a "style name" frame is
    // really a save-commit to slot 1 (record 0x2003), so picking a style could
    // overwrite 01-B with the edit buffer. The style still travels in .prst
    // files and whole-patch uploads.
    onStyleChange: (index) => setPatchStyle(index),
    onNoteChange: (note) => {
      setPatchNote(note);
      if (midiDevice.status === 'connected') midiDevice.sendNote(note.slice(0, 40));
    },
    onExpParamSelect: (page, item, blockIndex, paramIdx) => {
      // Persist with the patch; also apply live when a device is attached
      // (there is no live "unassign" message; that lands on SAVE).
      setExpAssignment(page, item, { blockIndex, paramIndex: paramIdx });
      if (midiDevice.status === 'connected' && blockIndex !== null) {
        midiDevice.sendExpParamSelect(page, item, blockIndex, paramIdx);
      }
    },
    onExpMinMax: (page, item, min, max) => {
      setExpAssignment(page, item, { min, max });
      if (midiDevice.status === 'connected') {
        midiDevice.sendExpMinMax(page, item, min, max);
      }
    },
    // CTRL masks write live (0x12/0x14, decoded from dumps/ctrl-assignment).
    // The device frame carries the WHOLE mask, so send the resulting mask
    // rather than the bit that changed, and carry the record's saved toggle
    // state through untouched so the write can't flip it.
    onCtrlBlockToggle: (ctrlIndex, blockIndex, on) => {
      setCtrlBlock(ctrlIndex, blockIndex, on);
      if (midiDevice.status !== 'connected') return;
      const current = preset?.ctrlAssignments?.find(
        (assignment) => assignment.ctrlIndex === ctrlIndex,
      );
      const bit = 1 << blockIndex;
      const base = current?.blockMask ?? 0;
      let nextMask = base & ~bit;
      if (on) nextMask = base | bit;
      midiDevice.sendCtrlAssignment(ctrlIndex, nextMask, current?.state ?? 0);
    },
    onCtrlClear: (ctrlIndex) => {
      setCtrlMask(ctrlIndex, 0);
      if (midiDevice.status !== 'connected') return;
      const current = preset?.ctrlAssignments?.find(
        (assignment) => assignment.ctrlIndex === ctrlIndex,
      );
      midiDevice.sendCtrlAssignment(ctrlIndex, 0, current?.state ?? 0);
    },
    onOpenPatchManager: handleOpenPatchManager,
    onReadFootswitchTables: midiDevice.readFootswitchTables,
    onWriteFootswitchChanges: midiDevice.writeFootswitchChanges,
    onActivateSlot: handleActivateSlot,
    onOpenGuide: openGuide,
    onPanelOpen: trackPanelOpen,
    looper: looper,
    looperTempo: {
      bpm: drumMachine.bpm,
      barSeconds: drumBarSeconds,
      label: `${drumMachine.bpm} BPM · ${drumMachine.signature}`,
    },
    looperBindings: looperBindings,
    onLooperBindingsChange: setLooperBindings,
    onLooperDrawerOpenChange: (open) => {
      looperPanelOpenRef.current = open;
      // Closing the dialog disarms any in-progress MIDI-learn so a stray
      // stomp doesn't bind after the panel is gone.
      if (!open) looperTriggers.cancelLearn();
    },
    looperTriggers: looperTriggers.triggers,
    looperArmedAction: looperTriggers.armedAction,
    onLooperArmLearn: looperTriggers.armLearn,
    onLooperClearTrigger: looperTriggers.clearTrigger,
    onLooperClearAll: looperTriggers.clearAllTriggers,
    looperLearnNotice: looperTriggers.learnNotice,
    drumMachine: drumMachine,
    sendCC: midiDevice.sendCC,
    deviceState: midiDevice.deviceState,
    globalEq: midiDevice.globalEq,
    canCopyCtrl: (preset?.ctrlAssignments?.length ?? 0) > 0,
    onBulkApply: handleBulkApply,
    bulkApplyProgress: midiDevice.bulkApplyProgress ?? slotBatch.progress,
    onCancelBulkApply: () => {
      slotBatch.cancel();
      midiDevice.cancelBulkApply();
    },
    ccChannel: midiDevice.ccChannel,
    onCcChannelChange: midiDevice.setCcChannel,
    onEnableAudio: () => void audioEngine.enable(),
    audioStarting: audioEngine.starting,
    theme: theme,
    onToggleTheme: handleToggleTheme,
    soundOn: soundOn,
    onToggleSound: toggleSound,
    onConnectRequest: () => void midiDevice.connect(),
    onDisconnect: midiDevice.disconnect,
    onPushRequest: () => handleOpenBrowser('push'),
    pushProgress: pushProgress,
    firmware: midiDevice.deviceInfo?.firmwareValues.join('.') || null,
  };

  return (
    <div className="app-shell w-full flex flex-col overflow-hidden">
      {loadError && (
        <div className="mx-4 mt-3 mb-2 px-4 py-3 rounded-lg font-mono-display text-sm flex items-center justify-between bg-accent-red/10 border border-accent-red/30 text-accent-red">
          <span>{loadError}</span>
          <button onClick={() => setLoadError(null)} className="ml-3 font-bold">✕</button>
        </div>
      )}

      {/* THE view. Below 640px the pedalboard is replaced wholesale by the
          phone shell , the board is built around fixed-width enclosures in a
          horizontal stage and does not fold to a phone. The two trees never
          coexist; all state lives out here and survives the swap. */}
      {isPhone ? (
        <Suspense fallback={<div className="flex-1" />}>
          <MobileShell {...boardProps} />
        </Suspense>
      ) : (
        <div
          className="flex-1 min-h-0 flex flex-col"
          onDragEnd={() => { setDragIndex(null); setDragOverIndex(null); }}
        >
          <PedalBoard {...boardProps} />
        </div>
      )}

      {/* Hidden on screen; the print stylesheet swaps it in for the whole
          page, so PRINT works from anywhere without the board's layout,
          scroll containers or open dialogs getting in the way. */}
      <RigSheet
        preset={preset}
        currentSlot={midiDevice.currentSlot}
        presetNames={midiDevice.presetNames}
      />

      <PatchManagerSheet
        open={showPatchManager}
        findRequest={patchSearch}
        onClose={() => { setShowPatchManager(false); setPatchSearch(null); }}
        connected={midiDevice.status === 'connected'}
        presetNames={midiDevice.presetNames}
        slotGear={midiDevice.slotGear}
        setLists={setLists}
        namesLoadProgress={midiDevice.namesLoadProgress}
        namesSyncing={midiDevice.namesSyncing}
        currentSlot={midiDevice.currentSlot}
        onActivate={handleActivateSlot}
        onOpenInEditor={handleOpenInEditorSlot}
        onExportSlot={handleExportSlot}
        onExportSlots={handleExportSlots}
        bulkProgress={slotBatch.progress}
        onCancelBulk={slotBatch.cancel}
        onImportToSlot={handleImportToSlot}
        onWriteSlots={handleWriteSlots}
        onReadSlot={midiDevice.readPatch}
        onMoveSlots={handleMoveSlots}
        onCopySlot={handleCopySlot}
        onPasteToSlot={handlePasteToSlot}
        onSwapSlots={handleSwapSlots}
        clipboardLabel={clipboard?.label ?? null}
        onRenameSlot={handleRenameSlot}
        onRefreshNames={() => void midiDevice.refreshNames()}
        onImportFile={handleFile}
        onExportRequest={() => setShowExportDialog(true)}
        userIrNames={midiDevice.userIrNames}
        onReadUserIrSlots={midiDevice.readUserIrSlots}
        onReadSnapToneSlots={midiDevice.readSnapToneSlots}
        onRenameToneSlot={midiDevice.renameToneSlot}
        onUploadUserIr={midiDevice.uploadUserIr}
        onUploadSnapTone={midiDevice.uploadSnapTone}
        errorMessage={loadError}
        onDismissError={() => setLoadError(null)}
        noticeMessage={batchNotice}
        onDismissNotice={() => setBatchNotice(null)}
      />

      {slotBrowserMode && (
        <DeviceSlotBrowser
          mode={slotBrowserMode}
          presetNames={midiDevice.presetNames}
          namesLoadProgress={midiDevice.namesLoadProgress}
          currentSlot={midiDevice.currentSlot}
          onConfirm={slotBrowserMode === 'pull' ? handlePullConfirm : handlePushConfirm}
          onCancel={() => setSlotBrowserMode(null)}
        />
      )}

      {showFirmwareDialog && midiDevice.deviceInfo && (
        <FirmwareCompatDialog
          detectedVersion={midiDevice.deviceInfo.firmwareValues.join('.') || 'unknown'}
          onContinue={() => setFirmwareWarningDismissed(true)}
          onDisconnect={() => { midiDevice.disconnect(); setFirmwareWarningDismissed(true); }}
        />
      )}

      {/* Mounted only while open so the name/author/slot fields reseed from
          the preset current at open time (they are useState-initialized). */}
      {showExportDialog && (
        <ExportPresetDialog
          open
          onClose={() => setShowExportDialog(false)}
          initialName={preset.patchName}
          initialAuthor={preset.author}
          initialSlot={preset.slotIndex}
          onConfirm={handleExportConfirm}
        />
      )}
    </div>
  );
}

export default App;
