// Upscaling eligibility and geometry of a <video>. Pure logic, tested with node --test.
import { clipInsets, contentRect, type Rect } from '../core/geometry.ts';
import type { InfoPosition } from '../shared/schema.ts';
import type { Status } from '../shared/status.ts';

/** Videos smaller than this (CSS px) are previews, ads or trackers: ignored. */
export const MIN_BOX = 128;

/**
 * Lowest scale for sharpening only: a video shown at its resolution, allowing for rounding.
 * Smaller videos stay native, as bilinear without mipmaps would downscale worse than Firefox.
 */
export const MIN_SHARPEN_SCALE = 0.98;

/**
 * Factor (≤ 1) that fits a `width`×`height` output in the limit (Settings.maxOutput): a 16:9
 * frame of `maxOutput` lines, turned for portrait outputs (the limit is on the long side).
 */
export function outputLimitFactor(maxOutput: number, width: number, height: number): number {
  if (!maxOutput || width <= 0 || height <= 0) return 1;
  const long = Math.round((maxOutput * 16) / 9);
  return Math.min(1, long / Math.max(width, height), maxOutput / Math.min(width, height));
}

export interface LayoutInput {
  videoWidth: number;
  videoHeight: number;
  /** clientWidth/clientHeight of the <video>: content box, without borders. */
  boxWidth: number;
  boxHeight: number;
  /** Computed values (getComputedStyle). */
  display: string;
  visibility: string;
  transform: string;
  /** Individual transform properties, e.g. "1.33 1.33" and "none" (zoom-to-fill extensions). */
  scale: string;
  rotate: string;
  objectFit: string;
  objectPosition: string;
  devicePixelRatio: number;
  minScale: number;
  /** Below minScale, sharpening only instead of the original video (and sharpness > 0). */
  sharpenNative: boolean;
  /** Output resolution limit in lines (Settings.maxOutput); 0 = no limit. */
  maxOutput: number;
}

export interface Layout {
  /** Content rectangle relative to the video's box, in CSS px (may extend beyond the box). */
  content: Rect;
  /** Insets to clip (top, right, bottom, left) so that it stays inside the box. */
  clip: [number, number, number, number];
  /** Magnification in physical pixels relative to the source (within the output limit). */
  scale: number;
  /** Below the threshold: sharpening only, without upscaling. */
  sharpenOnly: boolean;
  /** Output resolution in physical pixels, within the output limit (before GPU limits). */
  outWidth: number;
  outHeight: number;
}

export type LayoutResult = { ok: true; layout: Layout } | { ok: false; status: Status };

export function evaluateLayout(i: LayoutInput): LayoutResult {
  const no = (code: Status['code'], detail?: string, args?: string[]): LayoutResult => ({
    ok: false,
    status: args ? { code, detail, args } : { code, detail },
  });
  if (i.display === 'none' || i.visibility === 'hidden') return no('hidden');
  const zoom = ownScale(i.transform, i.scale, i.rotate);
  if (!zoom) return no('transform');
  if (i.boxWidth < MIN_BOX || i.boxHeight < MIN_BOX) return no('too-small');

  const { content, clip } = geometry(i, zoom);
  const dpr = i.devicePixelRatio;
  const fullW = content.width * dpr;
  const fullH = content.height * dpr;
  const onScreen = Math.min(fullW / i.videoWidth, fullH / i.videoHeight);
  // With the output limit the image is computed smaller and the browser stretches it to the player.
  const limit = outputLimitFactor(i.maxOutput, fullW, fullH);
  const scale = onScreen * limit;
  const sharpenOnly = scale < i.minScale;
  if (sharpenOnly && !(i.sharpenNative && scale >= MIN_SHARPEN_SCALE)) {
    // Enough on screen, but not within the limit: the video is already about as large as the limit.
    if (onScreen >= i.minScale) return no('output-limit', String(i.maxOutput), [`${i.videoWidth}×${i.videoHeight}`]);
    const shown = onScreen.toFixed(2);
    // Enlarged by less than the user's threshold, or shown at most at its resolution.
    if (Number(shown) > 1) return no('below-threshold', shown, [String(i.minScale)]);
    const screen = `${Math.round(fullW)}×${Math.round(fullH)}`;
    return no('not-needed', shown, [`${i.videoWidth}×${i.videoHeight}`, screen]);
  }

  return {
    ok: true,
    layout: {
      content,
      clip,
      scale,
      sharpenOnly,
      outWidth: Math.round(fullW * limit),
      outHeight: Math.round(fullH * limit),
    },
  };
}

/**
 * Content rectangle and the insets that keep it inside the box, with the video's own scale
 * (`zoom`, from ownScale). The scale enlarges box and content alike; the canvas is not scaled, so
 * it takes the enlarged size (where it sits on screen is measured by the overlay).
 */
function geometry(i: LayoutInput, [sx, sy]: [number, number]): Pick<Layout, 'content' | 'clip'> {
  const c = contentRect(i.objectFit, i.videoWidth, i.videoHeight, i.boxWidth, i.boxHeight, i.objectPosition);
  const content = { x: c.x * sx, y: c.y * sy, width: c.width * sx, height: c.height * sy };
  return { content, clip: clipInsets(content, i.boxWidth * sx, i.boxHeight * sy) };
}

/** Content and clip of a video shown natively, for its label; null if its transform cannot be followed. */
export function nativeGeometry(i: LayoutInput): Pick<Layout, 'content' | 'clip'> | null {
  const zoom = ownScale(i.transform, i.scale, i.rotate);
  return zoom && i.videoWidth && i.videoHeight ? geometry(i, zoom) : null;
}

/**
 * Horizontal and vertical scale of the video from its computed `transform`, `scale` and `rotate`
 * (translations are measured on screen by the overlay). null for anything the canvas cannot
 * follow: rotation, skew, mirroring, 3D.
 */
export function ownScale(transform: string, scale: string, rotate: string): [number, number] | null {
  if (rotate && rotate !== 'none') return null;
  let sx = 1;
  let sy = 1;
  if (transform && transform !== 'none') {
    const m = /^matrix\(([^)]+)\)$/.exec(transform);
    if (!m) return null; // matrix3d or anything else
    const [a, b, c, d] = m[1].split(',').map(Number);
    if (Math.abs(b) > 1e-6 || Math.abs(c) > 1e-6) return null;
    sx = a;
    sy = d;
  }
  if (scale && scale !== 'none') {
    const parts = scale.trim().split(/\s+/).map((v) => (v.endsWith('%') ? parseFloat(v) / 100 : Number(v)));
    if (parts.length > 2 && parts[2] !== 1) return null;
    sx *= parts[0];
    sy *= parts[1] ?? parts[0];
  }
  return sx > 0 && sy > 0 ? [sx, sy] : null;
}

/** Average width of a character of the info label (12px monospace), in its own CSS px. */
export const LABEL_CHAR_PX = 7.2;
/** Distance of the label from the video's edges, in px on screen. */
export const LABEL_MARGIN_PX = 8;
/** Horizontal padding of the label plus its margins from the video's edges. */
export const LABEL_SPARE_PX = 12 + 2 * LABEL_MARGIN_PX;

/**
 * The full label text if it fits in `width` (the video's width on screen, in the label's CSS
 * px), otherwise the compact one. What still does not fit is cut with an ellipsis.
 */
export function fitLabel(full: string, compact: string, width: number): string {
  return full.length * LABEL_CHAR_PX + LABEL_SPARE_PX <= width ? full : compact;
}

/** Styles that put the label in place. */
export interface LabelPlacement {
  left: number;
  top: number;
  translate: string;
  transformOrigin: string;
  /** 1/zoom, so that the label keeps its size on screen. */
  scale: number;
  /** Within the area's width on screen, less the margins (in the label's CSS px). */
  maxWidth: number;
}

/**
 * Label in a corner of `area` (the visible part of the video, in the containing block's CSS
 * px), with `zoom` the visual viewport's (pinch zoom, Firefox Mini Window crops). The anchor is
 * the label's matching corner: a translate by -100% moves its box there whatever its size, and
 * scaling by 1/`zoom` about that corner keeps it in place.
 */
export function placeLabel(area: Rect, position: InfoPosition, zoom: number): LabelPlacement {
  const margin = LABEL_MARGIN_PX / zoom;
  const right = position.endsWith('right');
  const bottom = position.startsWith('bottom');
  return {
    left: right ? area.x + area.width - margin : area.x + margin,
    top: bottom ? area.y + area.height - margin : area.y + margin,
    translate: `${right ? '-100%' : '0'} ${bottom ? '-100%' : '0'}`,
    transformOrigin: `${right ? '100%' : '0'} ${bottom ? '100%' : '0'}`,
    scale: 1 / zoom,
    maxWidth: Math.max(0, area.width * zoom - 2 * LABEL_MARGIN_PX),
  };
}

/** Visible part of the content, its corner at `at`: the content less the clip insets. */
export function visibleRect(at: { x: number; y: number }, content: Rect, clip: Layout['clip']): Rect {
  const [ct, cr, cb, cl] = clip;
  return { x: at.x + cl, y: at.y + ct, width: content.width - cl - cr, height: content.height - ct - cb };
}
