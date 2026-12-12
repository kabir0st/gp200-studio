import { useEffect } from 'react';
import { clearToneNames, setToneNamesFromList } from '@/core/toneNames';

/** Mirror the pedal's slot names (20 User IRs, then 10 SnapTones) into the effect-name store. */
export function useToneNameSync(userIrNames: readonly string[]): void {
  useEffect(() => {
    if (userIrNames.length === 0) clearToneNames();
    else setToneNamesFromList(userIrNames);
  }, [userIrNames]);
}
