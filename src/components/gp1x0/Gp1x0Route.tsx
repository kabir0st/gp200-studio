import { Suspense, lazy } from 'react';
import { Gp1x0Shell } from './Gp1x0Shell';

// The page's code (pedal hook, session, effect list) is only fetched when someone opens /gp150-gp180.
const Gp1x0Page = lazy(() => import('./Gp1x0Page').then((m) => ({ default: m.Gp1x0Page })));

export function Gp1x0Route() {
  return (
    <Suspense fallback={<Gp1x0Shell />}>
      <Gp1x0Page />
    </Suspense>
  );
}
