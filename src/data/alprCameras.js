import { defaultSurface } from './surfaceServices.js';
import { createApplicationAlpr } from '../app/layers/alprCameras.js';
import { createSourceSlot } from '../sources/sourceSlot.js';
import { createAlprTileSource } from '../layers/alpr/index.js';
import {
  createUkAugmentedAlprSource,
  createUkPackAlprSource,
} from '../layers/alpr/ukPackSource.js';
export * from '../layers/alpr/index.js';
const slot = createSourceSlot(
  createUkAugmentedAlprSource(createAlprTileSource(), createUkPackAlprSource()),
  ['fetch'],
  'ALPR source',
  { destroy: () => {}, detailZoom: () => null },
);
export const configureAlprSource = slot.configure;
export default createApplicationAlpr({
  surface: defaultSurface,
  source: slot.source,
});
