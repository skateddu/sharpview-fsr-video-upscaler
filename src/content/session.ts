import { Upscaler, FrameLoop, lowerQuality, type Quality, type RenderOptions } from '../core';
import { QUALITY_KEYS, toRenderOptions, type Settings } from '../shared/settings';
import { PERMANENT_CODES, describeStatus, type Status, type StatusCode, type VideoStatus } from '../shared/status';
import { t } from '../shared/i18n';
import { log } from '../shared/log';
import { evaluateLayout, fitLabel, MIN_BOX, nativeGeometry, visibleRect, type Layout, type LayoutInput } from './layout';
import type { Rect } from '../core/geometry';
import { Overlay, videoOrigin } from './overlay';
import { FpsMeter, PerfGovernor, type GpuBudget } from './perf';

/** How long a video must stay off screen before its WebGL context is released. */
const RELEASE_OFFSCREEN_MS = 10_000;
/**
 * Periodic re-check when not drawing every frame (video paused or not active): moves without
 * resizing, page zoom, a WebGL context becoming available again.
 */
const RECHECK_MS = 1000;

const ACTIVE: Status = { code: 'active' };

let nextSessionId = 1;

/**
 * Upscaling of a single <video>: a canvas laid over the content area, updated on every new
 * frame. When upscaling is not possible or not needed the canvas is hidden and the original
 * video stays visible; in that case the session is re-evaluated only when something can
 * change the outcome (size, visibility, settings, source) and once per second.
 */
export class VideoSession {
  /** Sequential number, to tell sessions apart in the logs. */
  readonly id = nextSessionId++;
  private readonly overlay = new Overlay();
  private readonly loop: FrameLoop;
  private readonly resizeObserver: ResizeObserver;
  private readonly intersectionObserver: IntersectionObserver;
  private readonly recheckTimer: number;
  private readonly meter = new FpsMeter();
  private readonly governor = new PerfGovernor();
  private upscaler: Upscaler | null = null;
  private status: Status = { code: 'waiting' };
  /** Permanent status for the current source (DRM, cross-origin, WebGL errors). */
  private failure: Status | null = null;
  private disposed = false;
  /** null until IntersectionObserver has answered. */
  private onScreen: boolean | null = null;
  private releaseTimer = 0;
  /** The GPU could not keep up: quality reduced below the chosen one. */
  private reduced: Quality | null = null;
  /** Not even the lightest quality kept up: native video until the source or quality changes. */
  private gpuSlow = false;
  /** Rendering options for the settings and the effective quality. */
  private options: RenderOptions;
  /** Rendering options below the activation threshold: bilinear at ~1:1, then RCAS. */
  private sharpenOptions: RenderOptions;
  /** The last frame was drawn below the threshold, with sharpening only. */
  private sharpenOnly = false;
  private frames = 0;
  /** Measure the cost of the next frame (once per FpsMeter window). */
  private measureNext = true;
  /** Last measured cost: upload + draw until the GPU has completed it, in ms. */
  private frameCost = 0;
  /** Position of the A/B line, moved with Ctrl + mouse; back to the middle when turned on again. */
  private split = 0.5;

  constructor(
    readonly video: HTMLVideoElement,
    private settings: Settings,
    private readonly budget: GpuBudget,
  ) {
    this.options = this.renderOptions(settings.quality);
    this.sharpenOptions = this.renderOptions('minimal');
    this.loop = new FrameLoop(video, this.onVideoFrame);
    this.resizeObserver = new ResizeObserver(this.update);
    this.resizeObserver.observe(video);
    this.intersectionObserver = new IntersectionObserver(this.onIntersection, { rootMargin: '100px' });
    this.intersectionObserver.observe(video);
    this.recheckTimer = window.setInterval(() => {
      if (this.video.paused || this.status.code !== 'active') this.update();
    }, RECHECK_MS);
    video.addEventListener('loadstart', this.onNewSource);
    video.addEventListener('emptied', this.onNewSource);
    video.addEventListener('resize', this.update);
    document.addEventListener('fullscreenchange', this.update);
    window.visualViewport?.addEventListener('resize', this.update);
    this.loop.start();
    this.update();
  }

  get active(): boolean {
    return this.status.code === 'active';
  }

  setSettings(settings: Settings): void {
    const qualityChanged = settings.quality !== this.settings.quality;
    if (settings.compare && !this.settings.compare) this.split = 0.5;
    this.settings = settings;
    if (qualityChanged) this.resetDegrade();
    this.options = this.renderOptions(this.effectiveQuality());
    this.sharpenOptions = this.renderOptions('minimal');
    this.update();
  }

  /**
   * Moves the A/B line to the pointer if it is over this video's canvas; returns false if not.
   * A paused video is redrawn at once, a playing one with its next frame.
   */
  moveSplit(clientX: number, clientY: number): boolean {
    if (!this.settings.compare || !this.overlay.shown) return false;
    const r = this.overlay.canvas.getBoundingClientRect();
    if (clientX < r.left || clientX > r.right || clientY < r.top || clientY > r.bottom) return false;
    this.split = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    this.options.split = this.sharpenOptions.split = this.split;
    if (this.video.paused) this.update();
    return true;
  }

  dispose(): void {
    this.disposed = true;
    this.loop.stop();
    this.resizeObserver.disconnect();
    this.intersectionObserver.disconnect();
    clearInterval(this.recheckTimer);
    clearTimeout(this.releaseTimer);
    this.video.removeEventListener('loadstart', this.onNewSource);
    this.video.removeEventListener('emptied', this.onNewSource);
    this.video.removeEventListener('resize', this.update);
    document.removeEventListener('fullscreenchange', this.update);
    window.visualViewport?.removeEventListener('resize', this.update);
    this.releaseGpu();
    this.overlay.remove();
  }

  /** Reduces the load by one step and re-evaluates (exposed for tests). */
  degrade(): void {
    this.stepDown();
    this.update();
  }

  /** Releases the GPU if the video is off screen (requested when the budget is full). */
  releaseIfOffscreen(): void {
    if (this.onScreen === false) this.releaseGpu();
  }

  snapshot(): VideoStatus {
    const v = this.video;
    const shown = this.overlay.shown;
    const r = shown ? this.overlay.canvas.getBoundingClientRect() : null;
    return {
      ...this.status,
      id: v.id,
      session: this.id,
      relevant: this.isRelevant(),
      active: shown,
      quality: this.effectiveQuality(),
      sharpenOnly: shown && this.sharpenOnly,
      degraded: this.reduced !== null || this.gpuSlow,
      fps: shown ? Math.round(this.meter.fps) : 0,
      videoFps: Math.round(this.meter.videoFps),
      costMs: shown ? Math.round(this.frameCost * 10) / 10 : 0,
      input: `${v.videoWidth}×${v.videoHeight}`,
      output: `${this.overlay.canvas.width}×${this.overlay.canvas.height}`,
      canvasRect: r && { x: r.x, y: r.y, width: r.width, height: r.height },
      frames: this.frames,
      split: this.options.split,
    };
  }

  /**
   * Real-size video (not a preview, tracker or hidden element) that has loaded or started
   * something: paused ones with nothing loaded (hover previews with preload="none", players not
   * started yet) are left out of the popup and the info label.
   */
  private isRelevant(): boolean {
    const v = this.video;
    return v.isConnected && v.clientWidth >= MIN_BOX && v.clientHeight >= MIN_BOX && (v.videoWidth > 0 || !v.paused);
  }

  private effectiveQuality(): Quality {
    const quality = this.reduced ?? this.settings.quality;
    // Without half-float targets the renderer draws FSR1 instead of Anime4K: say so.
    return quality === 'anime' && this.upscaler && !this.upscaler.supportsAnime4k ? 'high' : quality;
  }

  private renderOptions(quality: Quality): RenderOptions {
    return toRenderOptions(this.settings, quality, this.split);
  }

  /**
   * Ladder: high → light → minimal → native video (GPU released). Takes effect from the next
   * frame. Sharpening only already uses the minimal pipeline: straight to the native video.
   */
  private stepDown(): void {
    this.governor.reset();
    const lower = this.sharpenOnly ? null : lowerQuality(this.effectiveQuality());
    if (lower) {
      this.reduced = lower;
      this.options = this.renderOptions(lower);
    } else {
      this.gpuSlow = true;
      this.releaseGpu();
    }
  }

  private resetDegrade(): void {
    this.reduced = null;
    this.gpuSlow = false;
    this.governor.reset();
    this.options = this.renderOptions(this.settings.quality);
  }

  private readonly onNewSource = () => {
    this.failure = null;
    this.meter.reset();
    this.resetDegrade();
    this.update();
  };

  /** New frames are drawn only while active; load, seek and pause are always evaluated. */
  private readonly onVideoFrame = (kind: 'frame' | 'still') => {
    if (kind === 'still' || this.active) this.update();
  };

  private readonly onIntersection = (entries: IntersectionObserverEntry[]) => {
    this.onScreen = entries[entries.length - 1].isIntersecting;
    clearTimeout(this.releaseTimer);
    // Off screen for a long time (feeds, video grids): release the WebGL context.
    if (!this.onScreen) this.releaseTimer = window.setTimeout(() => this.releaseGpu(), RELEASE_OFFSCREEN_MS);
    this.update();
  };

  /** Evaluates the status, draws the current frame if active, updates overlay and diagnostics. */
  private readonly update = () => {
    if (this.disposed) return;
    const status = this.render();
    if (status.code !== 'active') this.showNative(status);
    if (status.code !== this.status.code || status.detail !== this.status.detail) {
      const v = this.video;
      log(`#${this.id}`, status.code, status.detail ?? '', `${v.videoWidth}×${v.videoHeight}`, v.currentSrc.slice(0, 100));
      this.status = status;
    }
  };

  private render(): Status {
    const v = this.video;
    if (this.failure) return this.failure;
    if (this.gpuSlow) return { code: 'gpu-slow' };
    if (!v.isConnected) return { code: 'removed' };
    if (this.onScreen === null) return { code: 'waiting' };
    if (!this.onScreen) return { code: 'offscreen' };
    if (!v.videoWidth || !v.videoHeight) return { code: 'no-frame' };
    if (v.mediaKeys) return this.fail({ code: 'drm' });
    if (document.fullscreenElement === v) return { code: 'fullscreen-video' };

    const style = getComputedStyle(v);
    const result = evaluateLayout(this.layoutInput(style));
    if (!result.ok) return result.status;

    const upscaler = this.acquireUpscaler();
    if (!(upscaler instanceof Upscaler)) return upscaler;

    const fixed = style.position === 'fixed';
    const area = this.overlay.show(v, result.layout, videoOrigin(v, fixed), fixed, style.zIndex === 'auto' ? '' : style.zIndex);
    this.sharpenOnly = result.layout.sharpenOnly;
    const error = this.draw(upscaler, result.layout);
    if (error) return error;

    this.frames++;
    this.updateStats();
    if (this.gpuSlow) return { code: 'gpu-slow' };
    if (this.settings.showInfo) this.showLabel(...this.activeLabel(result.layout), area, fixed);
    else this.overlay.hideLabel();
    return ACTIVE;
  }

  /** What evaluateLayout needs, from the video and its computed style. */
  private layoutInput(style: CSSStyleDeclaration): LayoutInput {
    const v = this.video;
    return {
      videoWidth: v.videoWidth,
      videoHeight: v.videoHeight,
      boxWidth: v.clientWidth,
      boxHeight: v.clientHeight,
      display: style.display,
      visibility: style.visibility,
      transform: style.transform,
      scale: style.scale,
      rotate: style.rotate,
      objectFit: style.objectFit,
      objectPosition: style.objectPosition,
      // Pinch zoom and Firefox Mini Window crops zoom the visual viewport: not in devicePixelRatio.
      devicePixelRatio: devicePixelRatio * viewportZoom(),
      minScale: this.settings.minScale,
      sharpenNative: this.settings.sharpenNative && this.settings.sharpness > 0,
      maxOutput: this.settings.maxOutput,
    };
  }

  /** Upscaler ready to use, or the status preventing it. */
  private acquireUpscaler(): Upscaler | Status {
    if (!this.upscaler) {
      if (!this.budget.acquire(this)) return { code: 'budget' };
      try {
        this.upscaler = new Upscaler(this.overlay.canvas);
      } catch (e) {
        this.budget.release(this);
        return this.fail({ code: 'webgl-error', detail: errorText(e) });
      }
    }
    if (this.upscaler.contextLost) return { code: 'context-lost' };
    return this.upscaler;
  }

  /** Draws the current frame; returns the error status if it fails. */
  private draw(upscaler: Upscaler, layout: Layout): Status | null {
    const v = this.video;
    const canvas = this.overlay.canvas;
    const outW = Math.min(upscaler.maxSize, layout.outWidth);
    const outH = Math.min(upscaler.maxSize, layout.outHeight);
    if (canvas.width !== outW || canvas.height !== outH) {
      canvas.width = outW;
      canvas.height = outH;
    }
    const t0 = performance.now();
    try {
      upscaler.render(v, v.videoWidth, v.videoHeight, layout.sharpenOnly ? this.sharpenOptions : this.options);
    } catch (e) {
      // Checked by name: the error may come from another compartment, where instanceof fails.
      if ((e as { name?: unknown } | null)?.name === 'SecurityError') return this.fail({ code: 'cross-origin' });
      return this.fail({ code: 'render-error', detail: errorText(e) });
    }
    if (this.measureNext) {
      this.measureNext = false;
      // Synchronous wait on the GPU once per window: the real cost of our work. A failed
      // measurement only leaves the previous cost: the frame is drawn all the same.
      try {
        upscaler.finish();
        this.frameCost = performance.now() - t0;
      } catch (e) {
        log(`#${this.id} cannot measure the frame cost:`, errorText(e));
      }
    }
    return null;
  }

  private updateStats(): void {
    if (!this.meter.frame(performance.now(), this.videoFrames)) return;
    this.measureNext = true;
    if (this.video.paused || !this.governor.sample(this.meter.fps, this.meter.videoFps, this.frameCost)) return;
    log(
      `#${this.id} rendering cannot keep up, reducing the load:`,
      `${this.meter.fps.toFixed(0)}/${this.meter.videoFps.toFixed(0)} fps, ${this.frameCost.toFixed(1)} ms per frame`,
    );
    this.stepDown();
  }

  private readonly videoFrames = () => this.video.getVideoPlaybackQuality().totalVideoFrames;

  /** Info label text, full and compact (for small videos, such as a Mini Window crop). */
  private activeLabel(layout: Layout): [string, string] {
    const v = this.video;
    const s = this.settings;
    const flags = [
      layout.sharpenOnly ? t('labelSharpenOnly') : t(QUALITY_KEYS[this.effectiveQuality()].short),
      this.reduced && !layout.sharpenOnly ? t('labelReduced') : '',
      s.sharpness ? '' : t('labelNoSharpening'),
      s.deband ? t('labelDeband') : '',
      s.compare ? 'A/B' : '',
    ].filter(Boolean);
    const scale = `×${layout.scale.toFixed(2)}`;
    const full =
      `${flags.join(' ')} · ${v.videoWidth}×${v.videoHeight} → ${this.overlay.canvas.width}×${this.overlay.canvas.height} · ` +
      `${scale} · ${this.meter.fps.toFixed(0)}/${this.meter.videoFps.toFixed(0)} fps · ${this.frameCost.toFixed(1)} ms`;
    return [full, `${flags.join(' ')} · ${scale} · ${this.meter.fps.toFixed(0)} fps`];
  }

  /** The compact label if chosen, otherwise whichever fits the video's width on screen. */
  private showLabel(full: string, compact: string, area: Rect, fixed: boolean): void {
    const s = this.settings;
    const zoom = viewportZoom();
    const text = s.infoCompact ? compact : fitLabel(full, compact, area.width * zoom);
    this.overlay.label(this.video, text, area, s.infoPosition, fixed, zoom);
  }

  /** Original video visible; with info enabled the label explains why. */
  private showNative(status: Status): void {
    this.overlay.hide();
    const v = this.video;
    if (!this.settings.showInfo || !this.isRelevant()) {
      this.overlay.hideLabel();
      return;
    }
    const style = getComputedStyle(v);
    const fixed = style.position === 'fixed';
    const full = t('labelNative', describeStatus(status, t));
    const short = SHORT_NATIVE_KEYS[status.code];
    const compact = short ? t('labelNative', t(short, [status.detail ?? '?'])) : full;
    // On the visible content, as when upscaled (letterboxing, own scale, clip); else the box.
    const origin = this.overlay.corrected(videoOrigin(v, fixed));
    const g = nativeGeometry(this.layoutInput(style));
    const area = g
      ? visibleRect({ x: origin.x + g.content.x, y: origin.y + g.content.y }, g.content, g.clip)
      : { ...origin, width: v.clientWidth, height: v.clientHeight };
    this.showLabel(full, compact, area, fixed);
  }

  /** Releases the WebGL context and prepares a fresh canvas for next time. */
  private releaseGpu(): void {
    if (!this.upscaler) return;
    this.upscaler.dispose();
    this.upscaler = null;
    this.budget.release(this);
    this.overlay.replaceCanvas();
  }

  /** Permanent status for the current source: also releases the GPU. */
  private fail(status: Status): Status {
    if (!PERMANENT_CODES.has(status.code)) throw new Error(`not a permanent status: ${status.code}`);
    this.failure = status;
    this.releaseGpu();
    return status;
  }
}

function errorText(e: unknown): string {
  return e instanceof Error ? `${e.name}: ${e.message}` : String(e);
}

/** Zoom of the visual viewport: pinch zoom, or the crop of a Firefox Mini Window. */
/** Short text of the native label, for statuses whose full message does not fit small videos. */
const SHORT_NATIVE_KEYS: Partial<Record<StatusCode, string>> = {
  'not-needed': 'labelNotNeeded',
  'below-threshold': 'labelBelowThreshold',
  'output-limit': 'labelOutputLimit',
};

function viewportZoom(): number {
  return window.visualViewport?.scale ?? 1;
}
