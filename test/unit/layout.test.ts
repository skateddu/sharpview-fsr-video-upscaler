import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateLayout,
  fitLabel,
  LABEL_CHAR_PX,
  LABEL_SPARE_PX,
  outputLimitFactor,
  ownScale,
  nativeGeometry,
  placeLabel,
  visibleRect,
  type LayoutInput,
} from '../../src/content/layout.ts';

const base: LayoutInput = {
  videoWidth: 640,
  videoHeight: 360,
  boxWidth: 960,
  boxHeight: 720,
  display: 'block',
  visibility: 'visible',
  transform: 'none',
  scale: 'none',
  rotate: 'none',
  objectFit: 'contain',
  objectPosition: '50% 50%',
  devicePixelRatio: 2,
  minScale: 1.05,
  sharpenNative: false,
  maxOutput: 0,
};

test('eligible layout: content, clipping, scale and output', () => {
  const r = evaluateLayout(base);
  assert.ok(r.ok);
  assert.deepEqual(r.layout.content, { x: 0, y: 90, width: 960, height: 540 });
  assert.deepEqual(r.layout.clip, [0, 0, 0, 0]);
  assert.equal(r.layout.scale, 3);
  assert.equal(r.layout.sharpenOnly, false);
  assert.deepEqual([r.layout.outWidth, r.layout.outHeight], [1920, 1080]);
});

test('cover: clipped on the sides', () => {
  const r = evaluateLayout({ ...base, boxWidth: 640, boxHeight: 640, objectFit: 'cover' });
  assert.ok(r.ok);
  const [t, right, b, l] = r.layout.clip;
  assert.equal(t + b, 0);
  assert.ok(l > 0 && Math.abs(l - right) < 1e-9);
});

test('reasons to stay native, in the order they are checked', () => {
  const code = (patch: Partial<LayoutInput>) => {
    const r = evaluateLayout({ ...base, ...patch });
    return r.ok ? 'ok' : r.status.code;
  };
  assert.equal(code({ display: 'none' }), 'hidden');
  assert.equal(code({ visibility: 'hidden' }), 'hidden');
  assert.equal(code({ transform: 'matrix(0.866, 0.5, -0.5, 0.866, 0, 0)' }), 'transform');
  assert.equal(code({ rotate: '90deg' }), 'transform');
  assert.equal(code({ boxWidth: 100 }), 'too-small');
  assert.equal(code({ devicePixelRatio: 0.5 }), 'not-needed');
  // A hidden video is not judged by size or scale.
  assert.equal(code({ display: 'none', boxWidth: 10 }), 'hidden');
});

test('not-needed reports the scale with two decimals, the video and its size on screen', () => {
  const r = evaluateLayout({ ...base, devicePixelRatio: 1, boxWidth: 640, boxHeight: 360 });
  assert.ok(!r.ok);
  assert.deepEqual(r.status, { code: 'not-needed', detail: '1.00', args: ['640×360', '640×360'] });
});

test('enlarged below the activation threshold: below-threshold, not not-needed', () => {
  // ×3 (960 CSS px × dpr 2 / 640) with a ×4 threshold.
  const r = evaluateLayout({ ...base, minScale: 4 });
  assert.ok(!r.ok);
  assert.deepEqual(r.status, { code: 'below-threshold', detail: '3.00', args: ['4'] });
});

test('the activation threshold is inclusive', () => {
  assert.ok(evaluateLayout({ ...base, minScale: 3 }).ok);
  assert.ok(!evaluateLayout({ ...base, minScale: 3.01 }).ok);
});

test('below the threshold: sharpening only, when enabled, for videos at least at their resolution', () => {
  // 640×360 shown at 640×360 physical pixels: ×1.00.
  const native = { ...base, devicePixelRatio: 1, boxWidth: 640, boxHeight: 360, sharpenNative: true };
  const r = evaluateLayout(native);
  assert.ok(r.ok);
  assert.equal(r.layout.sharpenOnly, true);
  assert.deepEqual([r.layout.outWidth, r.layout.outHeight], [640, 360]);
  // Rounding just below ×1 is still sharpened; a downscaled video stays native.
  assert.ok(evaluateLayout({ ...native, boxWidth: 630, boxHeight: 354 }).ok);
  const smaller = evaluateLayout({ ...native, boxWidth: 480, boxHeight: 270 });
  assert.ok(!smaller.ok);
  assert.deepEqual(smaller.status, { code: 'not-needed', detail: '0.75', args: ['640×360', '480×270'] });
  // Above the threshold it is regular upscaling.
  const up = evaluateLayout({ ...base, sharpenNative: true });
  assert.ok(up.ok && !up.layout.sharpenOnly);
});

test('ownScale: translations, scale from transform and from the scale property', () => {
  assert.deepEqual(ownScale('none', 'none', 'none'), [1, 1]);
  assert.deepEqual(ownScale('', '', ''), [1, 1]);
  assert.deepEqual(ownScale('matrix(1, 0, 0, 1, -320, -180)', 'none', 'none'), [1, 1]);
  assert.deepEqual(ownScale('matrix(1.1, 0, 0, 1.1, 0, 0)', 'none', 'none'), [1.1, 1.1]);
  // Zoom-to-fill extensions: individual properties, also non-uniform, combined with transform.
  assert.deepEqual(ownScale('none', '1.5', 'none'), [1.5, 1.5]);
  assert.deepEqual(ownScale('none', '1.25 1.5', 'none'), [1.25, 1.5]);
  assert.deepEqual(ownScale('none', '125% 150%', 'none'), [1.25, 1.5]);
  assert.deepEqual(ownScale('matrix(2, 0, 0, 2, 0, 0)', '1.5 1', 'none'), [3, 2]);
  assert.deepEqual(ownScale('none', '1.5 1.5 1', 'none'), [1.5, 1.5]);
});

test('ownScale: what the canvas cannot follow', () => {
  assert.equal(ownScale('matrix(-1, 0, 0, 1, 0, 0)', 'none', 'none'), null);
  assert.equal(ownScale('none', '-1 1', 'none'), null);
  assert.equal(ownScale('matrix(0.866, 0.5, -0.5, 0.866, 0, 0)', 'none', 'none'), null);
  assert.equal(ownScale('matrix(1, 0, 0.5, 1, 0, 0)', 'none', 'none'), null);
  assert.equal(ownScale('matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)', 'none', 'none'), null);
  assert.equal(ownScale('none', '1 1 2', 'none'), null);
  assert.equal(ownScale('none', 'none', '10deg'), null);
});

test('scaled video: the canvas covers the enlarged content, clipped to the enlarged box', () => {
  // 960×720 box, ×1.5 zoom: content 1440×810 at (0, 135), still inside the 1440×1080 box.
  const r = evaluateLayout({ ...base, scale: '1.5' });
  assert.ok(r.ok);
  assert.deepEqual(r.layout.content, { x: 0, y: 135, width: 1440, height: 810 });
  assert.deepEqual(r.layout.clip, [0, 0, 0, 0]);
  assert.equal(r.layout.scale, 4.5);
  assert.deepEqual([r.layout.outWidth, r.layout.outHeight], [2880, 1620]);
  // Stretched horizontally only (16:9 on an ultrawide screen): the scale is the smaller axis.
  const wide = evaluateLayout({ ...base, scale: '1.33 1' });
  assert.ok(wide.ok);
  assert.equal(wide.layout.content.width, 960 * 1.33);
  assert.equal(wide.layout.content.height, 540);
  assert.equal(wide.layout.scale, 3);
});

test('fitLabel: full text when it fits, compact one otherwise', () => {
  const full = 'FSR1 · 640×360 → 1920×1080 · ×3.00 · 30/30 fps · 1.2 ms'; // 55 characters
  const compact = 'FSR1 · ×3.00 · 30 fps';
  assert.equal(fitLabel(full, compact, 1280), full);
  assert.equal(fitLabel(full, compact, 55 * LABEL_CHAR_PX + LABEL_SPARE_PX), full);
  assert.equal(fitLabel(full, compact, 320), compact);
});

test('placeLabel: each corner of the visible area, 8 px in on screen', () => {
  const area = { x: 10, y: 20, width: 400, height: 300 };
  const at = (position: Parameters<typeof placeLabel>[1]) => {
    const p = placeLabel(area, position, 1);
    return [p.left, p.top, p.translate, p.transformOrigin];
  };
  assert.deepEqual(at('top-left'), [18, 28, '0 0', '0 0']);
  assert.deepEqual(at('top-right'), [402, 28, '-100% 0', '100% 0']);
  assert.deepEqual(at('bottom-left'), [18, 312, '0 -100%', '0 100%']);
  assert.deepEqual(at('bottom-right'), [402, 312, '-100% -100%', '100% 100%']);
  assert.equal(placeLabel(area, 'top-left', 1).maxWidth, 400 - 16);
  // Zoomed 4× (Mini Window crop): scaled back, 8 px from the edges and as wide as the area on screen.
  const zoomed = placeLabel(area, 'bottom-right', 4);
  assert.deepEqual([zoomed.left, zoomed.top, zoomed.scale, zoomed.maxWidth], [408, 318, 0.25, 1600 - 16]);
});

test('nativeGeometry and visibleRect: the label of a native video goes on the picture, not the bars', () => {
  // 640×360 contained in a 960×720 box: bars of 90 px above and below.
  const g = nativeGeometry({ ...base, boxWidth: 960, boxHeight: 720 });
  assert.ok(g);
  assert.deepEqual(visibleRect({ x: 100 + g.content.x, y: 50 + g.content.y }, g.content, g.clip), {
    x: 100,
    y: 140,
    width: 960,
    height: 540,
  });
  assert.equal(nativeGeometry({ ...base, rotate: '90deg' }), null);
});

test('output limit: smaller output with the same aspect, a lower scale, landscape and portrait', () => {
  // 1280×720 on a 3840×2160 screen area (×3), limited to 1440p.
  const r = evaluateLayout({ ...base, videoWidth: 1280, videoHeight: 720, boxWidth: 1920, boxHeight: 1080, maxOutput: 1440 });
  assert.ok(r.ok);
  assert.deepEqual([r.layout.outWidth, r.layout.outHeight], [2560, 1440]);
  assert.equal(r.layout.scale, 2);
  // A wide film is limited by the width; a portrait video by its long side.
  const wide = evaluateLayout({ ...base, videoWidth: 960, videoHeight: 400, boxWidth: 1920, boxHeight: 800, maxOutput: 1440 });
  assert.ok(wide.ok);
  assert.deepEqual([wide.layout.outWidth, wide.layout.outHeight], [2560, 1067]);
  const tall = evaluateLayout({ ...base, videoWidth: 360, videoHeight: 640, boxWidth: 540, boxHeight: 960, maxOutput: 1080 });
  assert.ok(tall.ok);
  assert.deepEqual([tall.layout.outWidth, tall.layout.outHeight], [1080, 1920]);
  // Within the limit nothing changes.
  const small = evaluateLayout({ ...base, maxOutput: 1440 });
  assert.ok(small.ok);
  assert.deepEqual([small.layout.outWidth, small.layout.outHeight], [1920, 1080]);
});

test('output limit: a video already as large as the limit stays native, with its own status', () => {
  const r = evaluateLayout({ ...base, videoWidth: 1920, videoHeight: 1080, boxWidth: 1920, boxHeight: 1080, maxOutput: 1080 });
  assert.deepEqual(r, { ok: false, status: { code: 'output-limit', detail: '1080', args: ['1920×1080'] } });
  // Not enlarged anyway: the usual status, with the size on screen without the limit.
  const native = evaluateLayout({ ...base, videoWidth: 1920, videoHeight: 1080, boxWidth: 960, boxHeight: 540, maxOutput: 1080 });
  assert.ok(!native.ok);
  assert.equal(native.status.code, 'not-needed');
  assert.deepEqual(native.status.args, ['1920×1080', '1920×1080']);
});

test('outputLimitFactor: 16:9 box of the limit, turned for portrait outputs', () => {
  assert.equal(outputLimitFactor(0, 3840, 2160), 1);
  assert.equal(outputLimitFactor(1440, 3840, 2160), 2 / 3);
  assert.equal(outputLimitFactor(1440, 1920, 1080), 1);
  assert.equal(outputLimitFactor(1080, 2160, 3840), 0.5);
  assert.equal(outputLimitFactor(1080, 3440, 1440), 1920 / 3440);
});
