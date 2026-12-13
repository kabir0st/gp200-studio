/**
 * A stand-in GP-200 for the guide screenshots, loaded into the page by
 * scripts/capture-guide-shots.mjs through the dev server. It is the pedal the
 * tests use, filled with patches from an EXPORT ALL backup, plus a USB audio
 * input that plays a plucked chord. Nothing here ships with the app.
 */
import { createDefaultPreset } from '../src/core/defaultPreset';
import { planRestore } from '../src/core/patchBackup';
import { FakePedal } from '../tests/support/fakePedal';

/** A GP-200 ships with patches in the first 34 banks. Later banks of a backup
 *  may be the owner's own, so they are never photographed. */
const FACTORY_SLOTS = 34 * 4;
/** 7D, "Scotland Kiss": the patch on the board in every shot. */
const START_SLOT = 27;

const IR_NAMES = ['412 V30 dyn', '412 V30 ribbon', '212 Green', '112 Open back', '410 Tweed', '810 Bass'];
const TONE_NAMES: Record<number, string> = { 0: 'Clean Combo', 1: 'Edge Combo', 2: 'Plexi Crunch', 5: 'Green Drive' };

/** Low cut 70 Hz, a little warmth, less mud, some bite, high cut 9 kHz. */
const EQ = [1, 70, 0.71, 0, 20, 0.71, 0, 1, 120, 0.9, 2.5, 1, 420, 1.6, -3.5, 1, 1600, 0.9, 1.5, 1, 4200, 1.4, 3, 0, 20000, 0.71, 0, 1, 9000, 0.71, 50];

async function seed(pedal: FakePedal, backupUrl: string): Promise<void> {
  const spare = { ...createDefaultPreset(), patchName: "It's GP-200" };
  for (let slot = 0; slot < 256; slot++) pedal.place(slot, spare);
  const zip = new Uint8Array(await (await fetch(backupUrl)).arrayBuffer());
  for (const { slot, preset } of (await planRestore(zip)).writes) {
    if (slot < FACTORY_SLOTS) pedal.place(slot, preset);
  }
  pedal.current = START_SLOT;
  pedal.editBuffer = pedal.slots[START_SLOT].slice();
  IR_NAMES.forEach((name, i) => { pedal.irSlots[i] = { name, flag: 0 }; });
  for (const [i, name] of Object.entries(TONE_NAMES)) pedal.snapToneSlots[Number(i)] = { name, flag: 0, sum: 0 };
  EQ.forEach((value, i) => { pedal.globalEq[i] = Math.fround(value); });
}

/** One strum a second, as a plucked-string model: something with a believable waveform and level. */
function strum(ctx: AudioContext): AudioBuffer {
  const seconds = 4;
  const buffer = ctx.createBuffer(1, ctx.sampleRate * seconds, ctx.sampleRate);
  const out = buffer.getChannelData(0);
  let random = 1;
  const noise = () => { random = (random * 16807) % 2147483647; return (random / 2147483647) * 2 - 1; };
  for (let beat = 0; beat < seconds; beat++) {
    for (const hz of [[110, 165, 220, 277], [98, 147, 196, 247]][beat % 2]) {
      const line = Float32Array.from({ length: Math.round(ctx.sampleRate / hz) }, noise);
      for (let n = 0; n < ctx.sampleRate; n++) {
        const i = n % line.length;
        line[i] = 0.4975 * (line[i] + line[(i + 1) % line.length]);
        out[beat * ctx.sampleRate + n] += line[i] * 0.16;
      }
    }
  }
  return buffer;
}

/** The pedal's USB audio. Each patch has its own level, and its volume setting scales it. */
function installAudio(pedal: FakePedal): void {
  const devices = navigator.mediaDevices;
  const info = (kind: string) => ({ deviceId: `gp200-${kind}`, groupId: 'gp200', kind, label: 'GP-200 Analog Surround 2.1' });
  devices.enumerateDevices = async () => [info('audioinput'), info('audiooutput')] as MediaDeviceInfo[];
  devices.getUserMedia = async () => {
    const ctx = new AudioContext();
    const source = new AudioBufferSourceNode(ctx, { buffer: strum(ctx), loop: true });
    const gain = new GainNode(ctx);
    const out = new MediaStreamAudioDestinationNode(ctx);
    source.connect(gain).connect(out);
    source.start();
    setInterval(() => {
      const level = [0.5, 0.85, 0.35, 0.6][pedal.current % 4];
      gain.gain.value = level * (pedal.stored(pedal.current).patchVolume / 50);
    }, 50);
    const [track] = out.stream.getAudioTracks();
    Object.defineProperty(track, 'label', { value: info('audioinput').label });
    return out.stream;
  };
}

/**
 * On connect the app asks for every IR and SnapTone name with the payload the
 * maker's editor uses. A real pedal ignores that payload and answers; FakePedal
 * plays one that has no such slots. Blank the payload, so that it answers too.
 */
function answerNameSweep(pedal: FakePedal): void {
  const { send } = pedal.output;
  pedal.output.send = (data) => {
    const frame = new Uint8Array(data);
    if (frame[8] === 0x11 && frame[9] === 0x1C) frame.fill(0, 29, frame.length - 1);
    send(frame);
  };
}

/** What `navigator.requestMIDIAccess` resolves to from now on. */
export async function plugIn(backupUrl: string) {
  const pedal = new FakePedal();
  await seed(pedal, backupUrl);
  answerNameSweep(pedal);
  installAudio(pedal);
  return pedal.access();
}
