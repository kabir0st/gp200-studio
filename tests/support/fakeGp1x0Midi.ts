// A fake Web MIDI stack for the GP-150 / GP-180 code: a MIDIAccess whose ports wrap a MockPedal, so the real transport
// and session run against the simulator. Every message sent to a port is logged per port, so a test can assert that
// nothing ever reached a GP-200 port.
import { MockPedal, portFamily, type MockPedalOptions } from '@/gp1x0';

export interface SentMessage {
  portName: string;
  portId: string;
  bytes: Uint8Array;
}

export interface FakeGp1x0MidiOptions {
  /** One input and one output per name, in this order. */
  portNames: string[];
  /** Which name is the simulator (default: the first name that is not a GP-200). Others swallow messages and never reply. */
  pedalPortName?: string;
  /** Model of the simulator (default: from the pedal port's name, else gp150). */
  model?: 'gp150' | 'gp180';
  mock?: MockPedalOptions;
  /** requestMIDIAccess rejects with an error of this name. */
  denyWith?: string;
  /** Access resolves with sysexEnabled false. */
  sysexEnabled?: boolean;
}

export interface FakeMidiPort {
  id: string;
  name: string;
  type: 'input' | 'output';
  state: 'connected' | 'disconnected';
  connection: 'open' | 'closed';
  manufacturer: string;
  onmidimessage?: ((e: { data: Uint8Array }) => void) | null;
  send?: (bytes: Uint8Array) => void;
}

export interface FakeGp1x0Midi {
  access: MIDIAccess;
  mock: MockPedal;
  requests: { sysex: boolean }[];
  /** Everything ever sent, in order. */
  sent: SentMessage[];
  /** Messages sent to ports with this name. */
  sentTo(name: string): SentMessage[];
  /** Messages sent to ports whose name says GP-200. */
  sentToGp200(): SentMessage[];
  /** The fake port objects. */
  inputs: FakeMidiPort[];
  outputs: FakeMidiPort[];
  /** Pull the cable: every port of that name goes 'disconnected' and onstatechange fires. */
  unplug(name: string): void;
  uninstall(): void;
}

export function createFakeGp1x0Midi(opts: FakeGp1x0MidiOptions): FakeGp1x0Midi {
  const pedalName =
    opts.pedalPortName ?? opts.portNames.find((n) => portFamily(n) !== 'gp200') ?? opts.portNames[0] ?? '';
  const model = opts.model ?? (portFamily(pedalName) === 'gp180' ? 'gp180' : 'gp150');
  const mock = new MockPedal({ ...opts.mock, model });
  const pedalIndex = opts.portNames.indexOf(pedalName);
  const transport = mock.transport();
  const sent: SentMessage[] = [];
  const inputs: FakeMidiPort[] = [];
  const outputs: FakeMidiPort[] = [];
  const requests: { sysex: boolean }[] = [];
  let wiredInput: FakeMidiPort | null = null;

  opts.portNames.forEach((name, i) => {
    const input: FakeMidiPort = {
      id: `in-${i}`, name, type: 'input', state: 'connected', connection: 'closed', manufacturer: 'Fake', onmidimessage: null,
    };
    const output: FakeMidiPort = {
      id: `out-${i}`, name, type: 'output', state: 'connected', connection: 'closed', manufacturer: 'Fake',
      send(bytes) {
        sent.push({ portName: name, portId: output.id, bytes: Uint8Array.from(bytes) });
        if (i === pedalIndex) transport.send(Uint8Array.from(bytes));
      },
    };
    inputs.push(input);
    outputs.push(output);
    if (i === pedalIndex) wiredInput = input;
  });
  transport.onMessage((bytes) => {
    const handler = wiredInput?.onmidimessage;
    if (handler) handler({ data: Uint8Array.from(bytes) });
  });

  const toMap = (ports: FakeMidiPort[]) => new Map(ports.map((p) => [p.id, p]));
  const access = {
    inputs: toMap(inputs),
    outputs: toMap(outputs),
    sysexEnabled: opts.sysexEnabled ?? true,
    onstatechange: null as ((e: { port: FakeMidiPort }) => void) | null,
  };

  const fake: FakeGp1x0Midi = {
    access: access as unknown as MIDIAccess,
    mock,
    requests,
    sent,
    sentTo: (name) => sent.filter((m) => m.portName === name),
    sentToGp200: () => sent.filter((m) => portFamily(m.portName) === 'gp200'),
    inputs,
    outputs,
    unplug(name) {
      for (const p of [...inputs, ...outputs]) if (p.name === name) p.state = 'disconnected';
      for (const p of [...inputs, ...outputs]) if (p.name === name) access.onstatechange?.({ port: p });
    },
    uninstall() {
      Reflect.deleteProperty(navigator, 'requestMIDIAccess');
    },
  };

  Object.defineProperty(navigator, 'requestMIDIAccess', {
    configurable: true,
    writable: true,
    value: async (o: { sysex: boolean }) => {
      requests.push({ sysex: o.sysex });
      if (opts.denyWith) throw Object.assign(new Error('denied'), { name: opts.denyWith });
      return access;
    },
  });
  return fake;
}

/** Install the fake as navigator.requestMIDIAccess. Call `uninstall()` (or delete the property) in afterEach. */
export const installFakeGp1x0Midi = createFakeGp1x0Midi;
