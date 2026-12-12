// The browser side of a GP-150 / GP-180 connection: a Gp1x0Transport over a Web MIDI input/output pair. The caller has
// already decided (from the port name) that the pair belongs to a GP-150 or GP-180; this file never looks at names to
// decide anything. Not tested on a real GP-150 or GP-180.

import type { Gp1x0Transport } from './session';

/**
 * One call of `send` is one `output.send`, so a SysEx frame (about 250 bytes) always leaves in one piece. The input's
 * message handler is attached only when the session registers its listener and is removed by close(), so a closed
 * connection leaves no handler behind and a late message is dropped.
 */
export function createWebMidiTransport(input: MIDIInput, output: MIDIOutput): Gp1x0Transport {
  let open = true;
  return {
    name: output.name || input.name || 'MIDI port',
    send(bytes) {
      if (!open) throw new Error('The MIDI connection is closed');
      output.send(bytes);
    },
    onMessage(cb) {
      if (!open) return;
      input.onmidimessage = (event) => {
        if (open && event.data) cb(event.data);
      };
    },
    close() {
      open = false;
      input.onmidimessage = null;
    },
  };
}
