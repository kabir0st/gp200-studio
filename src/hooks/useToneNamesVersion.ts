import { useSyncExternalStore } from 'react';
import { getToneNamesVersion, subscribeToneNames } from '@/core/toneNames';

/** Re-renders the caller when a User IR or SnapTone is renamed (or the names are cleared). */
export function useToneNamesVersion(): number {
  return useSyncExternalStore(subscribeToneNames, getToneNamesVersion, getToneNamesVersion);
}
