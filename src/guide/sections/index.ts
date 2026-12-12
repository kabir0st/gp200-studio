import type { ComponentType } from 'react';
import { OverviewBody } from './overview';
import { EditorBody } from './editor';
import { PedalsBody } from './pedals';
import { DeckBody } from './deck';
import { DrawersBody } from './drawers';
import { FootswitchActionsBody } from './footswitchActions';
import { BulkBody } from './bulk';
import { LooperBody } from './looper';
import { DrumsBody } from './drums';
import { RemoteBody } from './remote';
import { GlobalEqBody } from './globalEq';
import { PatchesBody } from './patches';
import { SetListsBody } from './setLists';
import { IrLoaderBody } from './irLoader';
import { NamImportBody } from './namImport';
import { LoudnessBody } from './loudness';
import { ConnectBody } from './connect';
import { FilesBody } from './files';
import { Gp1x0Body } from './gp1x0';
import { RequirementsBody } from './requirements';

/**
 * Section slug → body component. Static imports on purpose: these are the only
 * modules the prerenderer renders, and a lazy() boundary would make them
 * unreachable from renderToStaticMarkup.
 *
 * Everything imported transitively from here must be SSR-safe — no module-scope
 * window/document/AudioContext, no gsap. tests/unit/prerenderSafety.test.ts
 * enforces that under a node environment.
 */
export const SECTION_BODIES: Readonly<Record<string, ComponentType>> = {
  overview: OverviewBody,
  'pedalboard-editor': EditorBody,
  'changing-effects': PedalsBody,
  'control-deck': DeckBody,
  'patch-settings': DrawersBody,
  'footswitch-actions': FootswitchActionsBody,
  'bulk-apply': BulkBody,
  'loop-station': LooperBody,
  'drum-machine': DrumsBody,
  'midi-remote': RemoteBody,
  'global-eq': GlobalEqBody,
  'managing-patches': PatchesBody,
  'set-lists': SetListsBody,
  'load-ir-from-wav': IrLoaderBody,
  'import-nam-model': NamImportBody,
  'match-loudness': LoudnessBody,
  'connect-gp-200': ConnectBody,
  'prst-files': FilesBody,
  'gp-150-gp-180': Gp1x0Body,
  requirements: RequirementsBody,
};
