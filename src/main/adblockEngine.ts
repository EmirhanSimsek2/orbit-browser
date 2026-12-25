import fs from 'node:fs';
import path from 'node:path';
import { FiltersEngine, Request, type Fetch, type RequestType } from '@ghostery/adblocker';
import { getDomain } from 'tldts-experimental';
import { extractHostname } from './urlUtils';

const FALLBACK_AD_BLOCK_DOMAINS = [
  'doubleclick.net',
  'googlesyndication.com',
  'googleadservices.com',
  'adservice.google.com',
  'google-analytics.com',
  'googletagmanager.com',
  'adnxs.com',
  'criteo.com',
  'criteo.net',
  'taboola.com',
  'outbrain.com',
  'amazon-adsystem.com',
  'scorecardresearch.com',
  'quantserve.com',
  'pubmatic.com',
  'rubiconproject.com',
  'openx.net',
  'casalemedia.com',
  'moatads.com',
  'hotjar.com',
  'ads.yahoo.com',
  'adroll.com',
  'adsrvr.org',
  'smartadserver.com',
  'zedo.com',
  'popads.net',
  'propellerads.com',
];

const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const RESOURCE_TYPE_MAP: Record<string, RequestType> = {
  mainFrame: 'main_frame',
  subFrame: 'sub_frame',
  stylesheet: 'stylesheet',
  script: 'script',
  image: 'image',
  font: 'font',
  object: 'object',
  xhr: 'xmlhttprequest',
  ping: 'ping',
  cspReport: 'csp_report',
  media: 'media',
  webSocket: 'websocket',
  other: 'other',
};

function matchesFallbackDomain(urlStr: string): boolean {
  const host = extractHostname(urlStr);
  if (!host) return false;
  return FALLBACK_AD_BLOCK_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
}

/**
 * EasyList + EasyPrivacy network & cosmetic adblocker backed by @ghostery/adblocker,
 * with local binary caching and a built-in fallback domain list while offline/booting.
 */
export class AdblockEngine {
  private cachePath: string;
  private engine: FiltersEngine | null = null;
  private cacheMtimeMs = 0;
  private cacheRead = false;
  private updatePromise: Promise<boolean> | null = null;

  constructor(dataDir: string) {
    this.cachePath = path.join(dataDir, 'adblock-engine.bin');
  }

  /** Reads the cached lists on first use: they cost time and memory that a switched-off blocker does not need. */
  private loadCachedSync(): void {
    if (this.cacheRead) return;
    this.cacheRead = true;
    try {
      if (!fs.existsSync(this.cachePath)) return;
      const stat = fs.statSync(this.cachePath);
      const buf = fs.readFileSync(this.cachePath);
      if (buf.byteLength === 0) return;
      this.engine = FiltersEngine.deserialize(new Uint8Array(buf));
      this.cacheMtimeMs = stat.mtimeMs;
    } catch (err) {
      console.error('[AdblockEngine] Could not use the cached filter lists:', err);
      this.engine = null;
      this.cacheMtimeMs = 0;
    }
  }

  private saveCachedSync(engine: FiltersEngine): void {
    let tmpPath = '';
    try {
      fs.mkdirSync(path.dirname(this.cachePath), { recursive: true });
      const data = engine.serialize();
      tmpPath = `${this.cachePath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmpPath, data);
      fs.renameSync(tmpPath, this.cachePath);
      this.cacheMtimeMs = Date.now();
    } catch (err) {
      console.error('[AdblockEngine] Could not cache the filter lists:', err);
      if (tmpPath) {
        try {
          fs.unlinkSync(tmpPath);
        } catch {
          // ignore cleanup failure
        }
      }
    }
  }

  isEasyListLoaded(): boolean {
    this.loadCachedSync();
    return this.engine !== null;
  }

  /** Used in tests or offline custom rule injection. */
  setEngineForTesting(engine: FiltersEngine | null): void {
    this.cacheRead = true;
    this.engine = engine;
  }

  /** Resolves false when newer lists were due but could not be downloaded. */
  async ensureUpToDate(fetcher: Fetch): Promise<boolean> {
    this.loadCachedSync();
    if (this.engine && Date.now() - this.cacheMtimeMs < CACHE_TTL_MS) {
      return true;
    }
    if (this.updatePromise) {
      return this.updatePromise;
    }

    this.updatePromise = (async () => {
      try {
        const fresh = await FiltersEngine.fromPrebuiltAdsAndTracking(fetcher);
        this.engine = fresh;
        this.saveCachedSync(fresh);
        this.cacheMtimeMs = Date.now(); // also when it could not be cached: do not download it again at once
        return true;
      } catch (err) {
        console.warn(
          '[AdblockEngine] EasyList update skipped (using cache/fallback):',
          err instanceof Error ? err.message : String(err)
        );
        return false;
      } finally {
        this.updatePromise = null;
      }
    })();

    return this.updatePromise;
  }

  shouldBlock(details: { url: string; sourceUrl?: string; resourceType: string }): boolean {
    if (details.resourceType === 'mainFrame') {
      return false;
    }
    this.loadCachedSync();

    if (this.engine) {
      try {
        const mappedType = RESOURCE_TYPE_MAP[details.resourceType] ?? 'other';
        const req = Request.fromRawDetails({
          url: details.url,
          sourceUrl: details.sourceUrl || '',
          type: mappedType,
        });
        const result = this.engine.match(req);
        return Boolean(result.match);
      } catch {
        return false;
      }
    }

    return matchesFallbackDomain(details.url);
  }

  getCosmeticCss(url: string, hostname: string): string {
    this.loadCachedSync();
    if (!this.engine || !hostname) return '';
    try {
      const domain = extractDomainLabel(hostname);
      const res = this.engine.getCosmeticsFilters({
        url,
        hostname,
        domain,
        getBaseRules: false,
        getInjectionRules: false,
        getExtendedRules: false,
        getRulesFromDOM: false,
        getRulesFromHostname: true,
      });
      return res.styles || '';
    } catch {
      return '';
    }
  }
}

export function extractDomainLabel(hostname: string): string {
  const clean = hostname.trim().toLowerCase();
  if (!clean) return '';
  return getDomain(clean) || clean;
}
