import type { BrowserSettings } from './types';

export const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0];

export const isSameZoom = (a: number, b: number): boolean => Math.abs(a - b) < 0.01;

/** Zoom of a site: its own one, else the default. Pages without a host (new tab, local files) start at 100%. */
export function zoomForHost(
  settings: Pick<BrowserSettings, 'siteZoomFactors' | 'defaultZoom'>,
  host: string | null
): number {
  return host ? (settings.siteZoomFactors[host] ?? settings.defaultZoom) : 1.0;
}
