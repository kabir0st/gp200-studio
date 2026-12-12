import type { HostProps } from './sheetHost';

/** Everything the sheet needs that a test does not care about. */
export function sheetProps(overrides: Partial<HostProps> = {}): HostProps {
  const noop = () => undefined;
  const resolved = () => Promise.resolve();
  return {
    open: true,
    onClose: noop,
    connected: true,
    presetNames: new Array<string | null>(256).fill(null),
    namesLoadProgress: 256,
    currentSlot: 0,
    onActivate: resolved,
    onOpenInEditor: resolved,
    onExportSlot: resolved,
    onExportSlots: resolved,
    bulkProgress: null,
    onCancelBulk: noop,
    onImportToSlot: resolved,
    onWriteSlots: resolved,
    onReadSlot: () => Promise.reject(new Error('unused')),
    onCopySlot: resolved,
    onPasteToSlot: resolved,
    onSwapSlots: resolved,
    onMoveSlots: () => Promise.resolve(true),
    clipboardLabel: null,
    onRenameSlot: resolved,
    onRefreshNames: noop,
    onImportFile: noop,
    onExportRequest: noop,
    userIrNames: [],
    onReadUserIrSlots: () => Promise.resolve([]),
    onReadSnapToneSlots: () => Promise.resolve([]),
    onRenameToneSlot: () => Promise.reject(new Error('unused')),
    onUploadUserIr: () => Promise.reject(new Error('unused')),
    ...overrides,
  };
}
