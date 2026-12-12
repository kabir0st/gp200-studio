import { useState } from 'react';
import type { PushProgress } from '@/core/devicePush';
import { SysExCodec } from '@/core/SysExCodec';
import { tunerShow, type CCCommand } from '@/core/ccControl';
import { COFFEE_URL } from '../Credits';
import { ActionIcon } from './ActionIcon';
import { PowerSwitch, SoundToggle } from './PowerSwitch';
import { DeckPop } from './DeckPop';

interface BoardTopBarProps {
  connected: boolean;
  patchName: string;
  author: string;
  onPatchNameChange: (name: string) => void;
  onAuthorChange: (author: string) => void;
  currentSlot: number | null;
  firmware: string | null;
  pushProgress: PushProgress | null;
  onLoadRequest: () => void;
  onPushRequest: () => void;
  onOpenPatchManager: () => void;
  onConnectRequest: () => void;
  onDisconnect: () => void;
  onCloseRequest: () => void;
  onOpenGuide: () => void;
  /* feature drawers + device tuner remote (moved up from the deck) */
  onOpenLooper: () => void;
  onOpenDrums: () => void;
  onOpenRemote: () => void;
  onOpenGlobalEq: () => void;
  /** browser drum machine is sounding (it survives the drawer closing) */
  drumsPlaying: boolean;
  sendCC: (command: CCCommand | CCCommand[]) => void;
  /** Step to another device slot: switches the pedal and pulls the patch. */
  onActivateSlot: (slot: number) => void;
  /* stage lights: the red rocker that switches light/dark (hooks/useTheme.ts) */
  lightsOn: boolean;
  lightsFlickering: boolean;
  onToggleLights: () => void;
  /* mute for the rocker's clack (src/lib/uiSound.ts) */
  soundOn: boolean;
  onToggleSound: () => void;
  /** Tablet band only: is the full chrome showing, or just the patch island?
   *  Rendered on every tree, but board.css only acts on it between 640px and
   *  the tablet ceiling , the desktop bar has the width to show everything and
   *  the phone has its own tab bar. */
  chromeOpen: boolean;
  onToggleChrome: () => void;
}

/** Device slots are 0..255, and the Patch −/+ steppers wrap across both ends. */
const SLOT_COUNT = 256;

function stepSlot(slot: number, delta: number): number {
  return (slot + delta + SLOT_COUNT) % SLOT_COUNT;
}

function connectionLabel(connected: boolean, firmware: string | null): string {
  if (!connected) return 'OFFLINE';
  if (firmware) return `USB-MIDI · FW ${firmware}`;
  return 'USB-MIDI';
}

function syncLabel(pushProgress: PushProgress): string {
  if (pushProgress.phase === 'done') return '✓ SENT';
  return `SYNC ${pushProgress.completed}/${pushProgress.total}`;
}

function tunerBtnClass(open: boolean): string {
  if (open) return 'deck-btn tuner-active';
  return 'deck-btn';
}

function drumsBtnClass(playing: boolean): string {
  if (playing) return 'deck-btn drums-active';
  return 'deck-btn';
}

/**
 * Sticky top bar owning the non-patch device actions (device load/save-as,
 * patch manager incl. .prst file import/export, connect/close) and the
 * session status readout, split out of the deck so the bottom deck holds
 * only patch edits.
 */
export function BoardTopBar({
  connected,
  patchName,
  author,
  onPatchNameChange,
  onAuthorChange,
  currentSlot,
  firmware,
  pushProgress,
  onLoadRequest,
  onPushRequest,
  onOpenPatchManager,
  onConnectRequest,
  onDisconnect,
  onCloseRequest,
  onOpenGuide,
  onOpenLooper,
  onOpenDrums,
  onOpenRemote,
  onOpenGlobalEq,
  drumsPlaying,
  sendCC,
  onActivateSlot,
  lightsOn,
  lightsFlickering,
  onToggleLights,
  soundOn,
  onToggleSound,
  chromeOpen,
  onToggleChrome,
}: BoardTopBarProps) {
  // Device tuner toggle (CC58). Local best-effort state: the pedal doesn't
  // report tuner visibility, so a front-panel close can drift this until the
  // next click resyncs it.
  const [tunerOpen, setTunerOpen] = useState(false);
  // Patch name/author editor, moved up from the deck so patch identity sits with
  // the slot readout it belongs with.
  const [metaOpen, setMetaOpen] = useState(false);

  let slotLabel = '-';
  if (currentSlot !== null) slotLabel = SysExCodec.slotToLabel(currentSlot);
  let firmwareTitle: string | undefined;
  if (firmware) firmwareTitle = `GP-200 firmware ${firmware}`;
  let dotClass = 'deck-dot';
  if (connected) dotClass = 'deck-dot on';

  let syncClass = 'deck-sync';
  if (pushProgress && pushProgress.phase === 'done') syncClass = 'deck-sync done';

  const stepDisabled = !connected || currentSlot === null;

  function handleToggleTuner() {
    const next = !tunerOpen;
    setTunerOpen(next);
    sendCC(tunerShow(next));
  }

  function handleToggleMeta() {
    setMetaOpen((prev) => !prev);
  }

  function handleCloseMeta() {
    setMetaOpen(false);
  }

  function handlePrevPatch() {
    if (currentSlot === null) return;
    onActivateSlot(stepSlot(currentSlot, -1));
  }

  function handleNextPatch() {
    if (currentSlot === null) return;
    onActivateSlot(stepSlot(currentSlot, 1));
  }

  return (
    <div className="board-topbar">
      <div className="board-topbar-left">
        <button
          type="button"
          className="deck-btn"
          title="Multi-track loop station (records the GP-200's USB audio)"
          onClick={onOpenLooper}
        >
          <ActionIcon name="loop" />
          <span className="db-label">LOOP</span>
        </button>
        <button
          type="button"
          className={drumsBtnClass(drumsPlaying)}
          title="Practice drum machine (browser) + GP-200 drums/looper remote"
          onClick={onOpenDrums}
        >
          <ActionIcon name="drums" />
          <span className="db-label">DRUMS</span>
        </button>
        <button
          type="button"
          className={tunerBtnClass(tunerOpen)}
          disabled={!connected}
          title="Open/close the tuner on the GP-200's screen"
          onClick={handleToggleTuner}
        >
          <ActionIcon name="tuner" />
          <span className="db-label">TUNER</span>
        </button>
        <button
          type="button"
          className="deck-btn"
          title="MIDI remote: virtual CTRL taps, bank/patch stepping, tempo, EXP1, quick knobs"
          onClick={onOpenRemote}
        >
          <ActionIcon name="remote" />
          <span className="db-label">REMOTE</span>
        </button>
        <button
          type="button"
          className="deck-btn"
          title="Global EQ of the whole pedal (not saved in a patch)"
          onClick={onOpenGlobalEq}
        >
          <ActionIcon name="geq" />
          <span className="db-label">GLOBAL EQ</span>
        </button>
        {/* Stage lights: lit = light theme, dark = dark theme. It sits with the
            other environment controls in the bar rather than on the board, so
            the pedals own the board. */}
        <PowerSwitch
          on={lightsOn}
          flickering={lightsFlickering}
          onToggle={onToggleLights}
        />
        <SoundToggle on={soundOn} onToggle={onToggleSound} />
      </div>

      <div className="board-topbar-status">
        <span className={dotClass} aria-hidden="true" />
        {metaOpen && (
          <DeckPop label="Patch name and author" onClose={handleCloseMeta}>
            <label className="dp-field">
              <span>
                Patch name <b>{`${patchName.length}/16`}</b>
              </span>
              <input
                value={patchName}
                maxLength={16}
                autoFocus
                onChange={(event) => onPatchNameChange(event.target.value.slice(0, 16))}
                onKeyDown={(event) => event.key === 'Enter' && handleCloseMeta()}
              />
            </label>
            <label className="dp-field">
              <span>
                Author <b>{`${author.length}/16`}</b>
              </span>
              <input
                value={author}
                maxLength={16}
                onChange={(event) => onAuthorChange(event.target.value.slice(0, 16))}
                onKeyDown={(event) => event.key === 'Enter' && handleCloseMeta()}
              />
            </label>
            <p className="dp-note">Shown on the device display. 16 characters max.</p>
          </DeckPop>
        )}
        <div className="deck-slot-stepper">
          <button
            type="button"
            className="deck-btn quiet"
            disabled={stepDisabled}
            title="Previous patch"
            aria-label="Previous patch"
            onClick={handlePrevPatch}
          >
            <ActionIcon name="patch-prev" />
          </button>
          {/* Fixed-width well: the name truncates instead of shoving the arrows
              around, so the whole cluster stays put as patches change. */}
          <span className="deck-patch-well">
            <button
              type="button"
              className="deck-name editable"
              title="Edit patch name & author"
              aria-expanded={metaOpen}
              onClick={handleToggleMeta}
            >
              {patchName || 'Untitled'}
            </button>
            <span className="deck-slot">{slotLabel}</span>
          </span>
          <button
            type="button"
            className="deck-btn quiet"
            disabled={stepDisabled}
            title="Next patch"
            aria-label="Next patch"
            onClick={handleNextPatch}
          >
            <ActionIcon name="patch-next" />
          </button>
        </div>
        <span className="board-topbar-conn">
          <span className="deck-conn" title={firmwareTitle}>
            {connectionLabel(connected, firmware)}
          </span>
          {pushProgress && (
            <span className={syncClass} role="status" aria-live="polite">
              {syncLabel(pushProgress)}
            </span>
          )}
        </span>
      </div>

      <div className="board-topbar-actions">
        <button
          type="button"
          className="deck-btn"
          title="Browse device patches · import/export .prst files"
          onClick={onOpenPatchManager}
        >
          <ActionIcon name="patches" />
          <span className="db-label">PATCHES</span>
        </button>
        {connected && (
          <>
            <button type="button" className="deck-btn" onClick={onLoadRequest}>
              <ActionIcon name="load" />
              <span className="db-label">LOAD</span>
            </button>
            <button
              type="button"
              className="deck-btn"
              title="Save to another slot"
              onClick={onPushRequest}
            >
              <ActionIcon name="save" />
              <span className="db-label">SAVE AS</span>
            </button>
            <button
              type="button"
              className="deck-btn quiet"
              title="Disconnect device"
              aria-label="Disconnect device"
              onClick={onDisconnect}
            >
              <ActionIcon name="disconnect" />
            </button>
          </>
        )}
        {!connected && (
          <button type="button" className="deck-btn primary" onClick={onConnectRequest}>
            <ActionIcon name="connect" />
            <span className="db-label">CONNECT GP-200</span>
          </button>
        )}
        <a
          className="deck-btn quiet"
          href={COFFEE_URL}
          target="_blank"
          rel="noopener noreferrer"
          title="Support this project"
          aria-label="Buy me a coffee"
        >
          <ActionIcon name="coffee" />
        </a>
        <button
          type="button"
          className="deck-btn quiet"
          title="Open the guide"
          aria-label="Open guide"
          onClick={onOpenGuide}
        >
          <ActionIcon name="guide" />
        </button>
        <button
          type="button"
          className="deck-btn quiet"
          title="Close preset"
          onClick={onCloseRequest}
        >
          <ActionIcon name="close" />
          <span className="db-label">CLOSE</span>
        </button>
        {/* Collapses the bar to the patch island and hides the deck, for the
            short landscape screens where the chrome was eating a third of the
            board. Last in the group so the collapsed island reads
            "patch · CONNECT · CONTROLS", and kept out of the hidden set (with
            CONNECT) so there is always a way back. Hidden outside the tablet
            band, where nothing collapses. */}
        <button
          type="button"
          className="deck-btn quiet chrome-toggle"
          aria-expanded={chromeOpen}
          title={chromeOpen ? 'Hide the controls' : 'Show the controls'}
          onClick={onToggleChrome}
        >
          <ActionIcon name={chromeOpen ? 'chrome-hide' : 'chrome-show'} />
          <span className="db-label">{chromeOpen ? 'HIDE' : 'CONTROLS'}</span>
        </button>
      </div>
    </div>
  );
}
