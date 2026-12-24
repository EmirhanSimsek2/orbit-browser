import type { MediaGrant } from './types';

const LABELS: Array<[MediaGrant['kind'], string]> = [
  ['camera', 'Kamera'],
  ['microphone', 'Mikrofon'],
  ['screen', 'Ekran'],
];

/** "Kamera", "Kamera ve Mikrofon", "Kamera, Mikrofon ve Ekran" */
export function describeMediaGrants(grants: readonly MediaGrant[]): string {
  const names = LABELS.filter(([kind]) => grants.some((g) => g.kind === kind)).map(([, label]) => label);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} ve ${names[names.length - 1]}` : (names[0] ?? '');
}
