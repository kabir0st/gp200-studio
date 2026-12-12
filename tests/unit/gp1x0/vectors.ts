// Short control-message frames from the GP-180 USB captures of majabojarska/Valeton-GP180-Rev-Eng (GPL-3.0), the
// protocol of the GP-150 / GP-180, via VLTN-Tone-Studio's gp150 tests (GPL-3.0). Protocol facts only: hello, ACKs, one
// parameter edit, one model change, a module switched off, the knobs and a resend request. No preset data.
// Hex without separators.
export const FRAMES = {
  /** usb-connect: host hello, pedal hello reply, host state query, pedal ACK, pedal reply, host ACK */
  connect: [
    'f07f51000001030000f7',
    'f07f4d000002030000f7',
    'f07f250c0000000000000105030008000000030001070001000700010000020000f7',
    'f07f00000000000000f7',
    'f07f2610000000010100010a0b000c0000000300010700010007000100000800000001000000000000f7',
    'f07f74000000000100f7',
  ],
  /** MOD G-Chorus Depth 19 (module 8, param 0, model 0x01000004), host message 118 */
  paramModDepth19:
    'f07f5c180000007600000102060104000000000003030303000303030001000000000400000000000100000000090804010008000000000000f7',
  /** DLY model 0x0B00001D (module 9), host message 57 */
  modelDly: 'f07f7c14000000390000010c0b01000000000000030302030003020300000c0000010d00000000000b0009000000000000f7',
  /** module 3 (NS) off, host message 11 */
  blockNsOff: 'f07f6e100000000b0000010501000c0000000000030301030003010300000800000003000000000000f7',
  /** knobs 1-3 = PRE, tempo, AMP; host message 101 */
  knobsPreBpmAmp:
    'f07f1018000000650000010c0d01040000000000030500030005000300010000000000000000000000000d0000000000000004000000000000f7',
  /** host resend request seen during a save on the pedal: message 7, packet 30, offset 3451, 119 bytes */
  resend: 'f07f1f00000306071e01007b1a77000000f7',
};
