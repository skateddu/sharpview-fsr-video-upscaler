// Pure logic with no extension APIs, so node --test can import it (hence the .ts extensions).
import { DEFAULT_SHARPNESS, QUALITIES, type ChosenQuality, type Quality } from '../core/modes.ts';

/** Stored with the settings, to tell schema versions apart if a future one needs a migration. */
export const SETTINGS_VERSION = 2;

/** all: active everywhere except excluded sites · allowlist: only on allowed sites. */
export type SiteMode = 'all' | 'allowlist';

/** Corners of the video where the info label can go (labels are i18n keys). */
export const INFO_POSITION_CHOICES = [
  { value: 'top-left', labelKey: 'optionsInfoTopLeft' },
  { value: 'top-right', labelKey: 'optionsInfoTopRight' },
  { value: 'bottom-left', labelKey: 'optionsInfoBottomLeft' },
  { value: 'bottom-right', labelKey: 'optionsInfoBottomRight' },
] as const;
export type InfoPosition = (typeof INFO_POSITION_CHOICES)[number]['value'];

export interface Settings {
  version: number;
  /** Master switch. */
  enabled: boolean;
  quality: ChosenQuality;
  /** RCAS sharpening in %: 100 = maximum, 0 = off. */
  sharpness: number;
  denoise: boolean;
  /** Smooths banding on gradients (compressed video) before upscaling. */
  deband: boolean;
  /** Label with resolution and fps on top of the video. */
  showInfo: boolean;
  /** Always the short label text (quality, scale and fps), not only when the full one does not fit. */
  infoCompact: boolean;
  infoPosition: InfoPosition;
  /** A/B comparison: left half with plain bilinear. */
  compare: boolean;
  /** Minimum scale factor to activate upscaling. */
  minScale: number;
  /** Below the threshold, sharpening only (RCAS) instead of the original video. */
  sharpenNative: boolean;
  siteMode: SiteMode;
  blockedSites: string[];
  allowedSites: string[];
}

export const DEFAULT_SETTINGS: Settings = {
  version: SETTINGS_VERSION,
  enabled: true,
  quality: 'high',
  sharpness: DEFAULT_SHARPNESS,
  denoise: true,
  deband: false,
  showInfo: false,
  infoCompact: false,
  infoPosition: 'top-left',
  compare: false,
  minScale: 1.05,
  sharpenNative: false,
  siteMode: 'all',
  blockedSites: [],
  allowedSites: [],
};

/** i18n keys of each quality: full label (popup) and short one (label on the video). */
export const QUALITY_KEYS: Record<Quality, { label: string; short: string }> = {
  anime: { label: 'qualityAnime', short: 'qualityAnimeShort' },
  high: { label: 'qualityHigh', short: 'qualityHighShort' },
  light: { label: 'qualityLight', short: 'qualityLightShort' },
  minimal: { label: 'qualityMinimal', short: 'qualityMinimalShort' },
};

/** Activation thresholds offered in the options (labels are i18n keys). */
export const MIN_SCALE_CHOICES: readonly { value: number; labelKey: string }[] = [
  { value: 1.05, labelKey: 'optionsMinScale105' },
  { value: 1.25, labelKey: 'optionsMinScale125' },
  { value: 1.5, labelKey: 'optionsMinScale150' },
  { value: 2, labelKey: 'optionsMinScale200' },
];

/** Turns any stored value, even a corrupted or partial one, into valid settings. */
export function normalizeSettings(raw: unknown): Settings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_SETTINGS;
  const bool = (k: keyof Settings) => (typeof r[k] === 'boolean' ? (r[k] as boolean) : (d[k] as boolean));
  const num = (k: keyof Settings, min: number, max: number) => {
    const v = r[k];
    return typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : (d[k] as number);
  };
  return {
    version: SETTINGS_VERSION,
    enabled: bool('enabled'),
    quality: QUALITIES.includes(r.quality as ChosenQuality) ? (r.quality as ChosenQuality) : d.quality,
    sharpness: Math.round(num('sharpness', 0, 100)),
    denoise: bool('denoise'),
    deband: bool('deband'),
    showInfo: bool('showInfo'),
    infoCompact: bool('infoCompact'),
    infoPosition: INFO_POSITION_CHOICES.find((c) => c.value === r.infoPosition)?.value ?? d.infoPosition,
    compare: bool('compare'),
    minScale: num('minScale', 1, 4),
    sharpenNative: bool('sharpenNative'),
    siteMode: r.siteMode === 'allowlist' ? 'allowlist' : 'all',
    blockedSites: normalizeHostList(r.blockedSites),
    allowedSites: normalizeHostList(r.allowedSites),
  };
}

/**
 * Normalized hostname from a URL or a hand-typed name: lowercase, without "www.", port,
 * path or trailing dot. null if it is not a website (about:, file:, moz-extension:…).
 */
export function normalizeHost(input: string | null | undefined): string | null {
  if (!input) return null;
  let s = input.trim().toLowerCase();
  if (!s) return null;
  if (s.includes('://')) {
    let url: URL;
    try {
      url = new URL(s);
    } catch {
      return null;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    s = url.hostname;
  } else {
    s = s.split(/[/?#]/)[0].replace(/:\d+$/, '');
  }
  s = s.replace(/\.$/, '').replace(/^www\./, '');
  return /^[a-z0-9.-]+$/.test(s) && !s.startsWith('.') && !s.includes('..') ? s : null;
}

export function normalizeHostList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const hosts = raw.map((h) => (typeof h === 'string' ? normalizeHost(h) : null)).filter((h): h is string => !!h);
  return [...new Set(hosts)].sort();
}

/** A "youtube.com" entry also covers its subdomains (m.youtube.com). */
function coversHost(entry: string, host: string): boolean {
  return host === entry || host.endsWith(`.${entry}`);
}

function siteMatches(list: readonly string[], host: string): boolean {
  return list.some((entry) => coversHost(entry, host));
}

/** Per-site rules, ignoring the master switch. A null host is always enabled. */
export function isSiteEnabled(s: Settings, host: string | null): boolean {
  if (!host) return s.siteMode === 'all';
  return s.siteMode === 'all' ? !siteMatches(s.blockedSites, host) : siteMatches(s.allowedSites, host);
}

export function isActiveOn(s: Settings, host: string | null): boolean {
  return s.enabled && isSiteEnabled(s, host);
}

/** List changes to enable or disable a site, consistent with the current site mode. */
export function setSiteEnabled(s: Settings, host: string, on: boolean): Pick<Settings, 'blockedSites' | 'allowedSites'> {
  // Also removes parent-domain entries covering the host (e.g. youtube.com for m.youtube.com).
  const without = (list: string[]) => list.filter((entry) => !coversHost(entry, host));
  const add = (list: string[]) => normalizeHostList([...list, host]);
  if (s.siteMode === 'all') {
    return { blockedSites: on ? without(s.blockedSites) : add(s.blockedSites), allowedSites: s.allowedSites };
  }
  return { blockedSites: s.blockedSites, allowedSites: on ? add(s.allowedSites) : without(s.allowedSites) };
}
