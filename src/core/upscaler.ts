import vertSrc from './shaders/fullscreen.vert.glsl';
import commonSrc from './shaders/common.glsl';
import bilinearSrc from './shaders/bilinear.frag.glsl';
import easuSrc from './shaders/easu.frag.glsl';
import bicubicSrc from './shaders/bicubic.frag.glsl';
import rcasSrc from './shaders/rcas.frag.glsl';
import debandSrc from './shaders/deband.frag.glsl';
import anime4kOutSrc from './shaders/anime4k-out.frag.glsl';

import { ANIME4K_MODE_B } from './anime4k';
import { HookPipeline } from './hook-pipeline';

import { DEFAULT_SHARPNESS, MODE_PASSES, type UpscaleMode, type UpscalePass } from './modes';

export interface RenderOptions {
  mode: UpscaleMode;
  /** RCAS sharpening in percent (linear on the shader parameter): 100 = maximum, 0 = off. */
  sharpness: number;
  /** Reduces sharpening where RCAS detects noise. */
  denoise: boolean;
  /** Smooths banding (steps on gradients from compression) before upscaling. */
  deband: boolean;
  /** Fraction (0..1) of the width shown with plain bilinear on the left, for comparison. < 0 disables. */
  split: number;
}

export const DEFAULT_OPTIONS: RenderOptions = {
  mode: 'fsr',
  sharpness: DEFAULT_SHARPNESS,
  denoise: true,
  deband: false,
  split: -1,
};

const FRAG_HEADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
`;

/** Uniforms set on every pass; the samplers (u_src, u_in) are bound once per program. */
const UNIFORMS = ['u_outSize', 'u_flipY', 'u_split', 'u_inSize', 'u_sharpness', 'u_denoise', 'u_dither', 'u_clamp'] as const;

type UniformName = (typeof UNIFORMS)[number];

interface Program {
  program: WebGLProgram;
  loc: Record<UniformName, WebGLUniformLocation | null>;
}

type ProgramName = UpscalePass | 'rcas' | 'deband';

/** Intermediate render target, reallocated when its size or format changes. */
interface Target {
  tex: WebGLTexture;
  fbo: WebGLFramebuffer;
  w: number;
  h: number;
  float: boolean;
}

/** The raw source, for the split comparison. */
const SRC_UNIT = 0;
/** Input of the current pass: the source, the debanded source or the upscaled frame. */
const IN_UNIT = 1;
/** Highlight statistics of Anime4K (STATSMAX), for its last pass. */
const STATS_UNIT = 2;

/**
 * FSR1 upscaler on WebGL2, with Anime4K for animation and lighter bicubic and bilinear
 * pipelines. Draws `source` onto the canvas given to the constructor, at the canvas's current
 * resolution (canvas.width × canvas.height).
 */
export class Upscaler {
  readonly gl: WebGL2RenderingContext;
  readonly rendererName: string;
  /** Maximum output side (the GPU's texture limit). */
  readonly maxSize: number;

  private programs!: Record<ProgramName, Program>;
  private vao!: WebGLVertexArrayObject;
  private srcTex!: WebGLTexture;
  /** Upscaled frame before RCAS, at the output size. */
  private mid!: Target;
  /** Debanded source, at the source size. */
  private deb!: Target;
  /** Anime4K, created the first time it is used. */
  private anime: HookPipeline | null = null;
  /** Half-float render targets are available (EXT_color_buffer_float): required by Anime4K. */
  private floatTargets = false;
  private srcW = 0;
  private srcH = 0;

  constructor(readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
    });
    if (!gl) throw new Error('WebGL2 not available');
    this.gl = gl;
    this.rendererName = String(gl.getParameter(gl.RENDERER));
    this.maxSize = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), 8192);

    canvas.addEventListener('webglcontextlost', (e) => e.preventDefault());
    canvas.addEventListener('webglcontextrestored', () => this.init());
    this.init();
  }

  get contextLost(): boolean {
    return this.gl.isContextLost();
  }

  /**
   * Uploads the current frame of `source` and draws it onto the canvas.
   * Throws SecurityError if the source is cross-origin without CORS.
   */
  render(source: TexImageSource, srcW: number, srcH: number, opts: RenderOptions): void {
    const gl = this.gl;
    if (gl.isContextLost() || srcW === 0 || srcH === 0) return;
    const outW = gl.drawingBufferWidth;
    const outH = gl.drawingBufferHeight;
    const split = opts.split >= 0 ? opts.split * outW : -1;

    this.upload(source, srcW, srcH);
    gl.bindVertexArray(this.vao);

    // Debanded gradients have in-between values: half-float targets and a dithered output keep them.
    const float = opts.deband && this.floatTargets;
    let input = this.srcTex;
    if (opts.deband) {
      this.ensure(this.deb, srcW, srcH, float);
      this.pass('deband', input, this.deb, opts);
      input = this.deb.tex;
    } else if (this.deb.w) {
      // Turned off: give back its memory (64 MB for a 4K source in half float).
      this.ensure(this.deb, 0, 0, false);
    }

    let { upscale, rcas }: { upscale: UpscalePass; rcas: boolean } = MODE_PASSES[opts.mode];
    if (upscale === 'anime4k') {
      // FSR1 meanwhile: while the programs compile, a few per frame, and for good without
      // half-float targets (Anime4K's feature maps have negative values).
      const anime = this.floatTargets ? this.anime4k() : null;
      if (anime) {
        this.renderAnime4k(anime, input, srcW, srcH, opts, split);
        return;
      }
      ({ upscale, rcas } = MODE_PASSES.fsr);
    }
    // Another mode: give back Anime4K's textures (about 230 MB for a 1080p source).
    this.anime?.release();
    // RCAS is skipped for the modes without it and at zero sharpening (it would change nothing).
    if (!rcas || opts.sharpness <= 0) {
      this.pass(upscale, input, null, opts, split, opts.deband);
      return;
    }
    this.ensure(this.mid, outW, outH, float);
    this.pass(upscale, input, this.mid, opts);
    this.pass('rcas', this.mid.tex, null, opts, split, opts.deband);
  }

  /** False while Anime4K cannot be used: FSR1 is drawn in its place. */
  get supportsAnime4k(): boolean {
    return this.floatTargets;
  }

  /** Compiles all of Anime4K's programs now (tests and benchmarks), instead of over a few frames. */
  warmUp(): void {
    if (this.floatTargets) this.anime4k(true);
  }

  /** Anime4K's pipeline once its programs are compiled: one more per call, or all of them. */
  private anime4k(all = false): HookPipeline | null {
    const anime = (this.anime ??= new HookPipeline(this.gl, ANIME4K_MODE_B));
    while (!anime.compileNext()) if (!all) return null;
    return anime;
  }

  /** Anime4K on the source (or the debanded source), then scaled to the canvas. */
  private renderAnime4k(
    anime: HookPipeline,
    input: WebGLTexture,
    srcW: number,
    srcH: number,
    opts: RenderOptions,
    split: number,
  ): void {
    const gl = this.gl;
    const { main, saved } = anime.run({ tex: input, w: srcW, h: srcH }, gl.drawingBufferWidth, gl.drawingBufferHeight);
    const stats = saved.get('STATSMAX');
    gl.activeTexture(gl.TEXTURE0 + STATS_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, stats ? stats.tex : null);
    const { program, loc } = this.programs.anime4k;
    gl.useProgram(program);
    gl.uniform1i(loc.u_clamp, stats ? 1 : 0);
    // Half-float result: always dithered to the 8-bit output.
    this.pass('anime4k', main.tex, null, opts, split, true);
  }

  /**
   * Measures the average cost per frame (upload + passes) by rendering `frames` times.
   * finish() forces synchronization with the GPU.
   */
  benchmark(source: TexImageSource, srcW: number, srcH: number, opts: RenderOptions, frames = 120): number {
    if (opts.mode === 'anime4k') this.warmUp();
    this.render(source, srcW, srcH, opts);
    this.finish();
    const t0 = performance.now();
    for (let i = 0; i < frames; i++) this.render(source, srcW, srcH, opts);
    this.finish();
    return (performance.now() - t0) / frames;
  }

  dispose(): void {
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }

  /**
   * Waits until the GPU has completed the submitted commands. gl.finish() blocks in Firefox (its
   * time grows with the work like a readPixels'), and unlike readPixels it is not refused by
   * browsers with Tor Browser's resistFingerprinting patches.
   */
  finish(): void {
    this.gl.finish();
  }

  private init(): void {
    const gl = this.gl;
    this.programs = {
      bilinear: this.link(bilinearSrc),
      bicubic: this.link(bicubicSrc),
      easu: this.link(easuSrc),
      rcas: this.link(rcasSrc),
      deband: this.link(debandSrc),
      anime4k: this.link(anime4kOutSrc),
    };
    // The old context's objects are gone: rebuilt the next time it is used.
    this.anime = null;
    this.vao = gl.createVertexArray()!;
    this.srcTex = this.createTexture(gl.LINEAR);
    this.mid = this.createTarget(gl.NEAREST);
    this.deb = this.createTarget(gl.LINEAR);
    // Extensions must be enabled again after a context loss.
    this.floatTargets = gl.getExtension('EXT_color_buffer_float') !== null;
    this.srcW = this.srcH = 0;
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  }

  private upload(source: TexImageSource, w: number, h: number): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + SRC_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, this.srcTex);
    if (w !== this.srcW || h !== this.srcH) {
      // Explicit storage: texImage2D from a video with no frame yet would leave the texture empty for good.
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      this.srcW = w;
      this.srcH = h;
    }
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
  }

  private createTarget(filter: number): Target {
    const gl = this.gl;
    const tex = this.createTexture(filter);
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { tex, fbo, w: 0, h: 0, float: false };
  }

  private ensure(t: Target, w: number, h: number, float: boolean): void {
    if (w === t.w && h === t.h && float === t.float) return;
    const gl = this.gl;
    // Any unit but the source's: every pass binds its own input before drawing.
    gl.activeTexture(gl.TEXTURE0 + IN_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    if (float) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    Object.assign(t, { w, h, float });
  }

  /** Draws `name` reading `input`, into `target` or (null) onto the canvas. */
  private pass(
    name: ProgramName,
    input: WebGLTexture,
    target: Target | null,
    opts: RenderOptions,
    split = -1,
    dither = false,
  ): void {
    const gl = this.gl;
    const { program, loc } = this.programs[name];
    const w = target ? target.w : gl.drawingBufferWidth;
    const h = target ? target.h : gl.drawingBufferHeight;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fbo : null);
    gl.viewport(0, 0, w, h);
    gl.activeTexture(gl.TEXTURE0 + IN_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, input);
    gl.useProgram(program);
    gl.uniform2f(loc.u_outSize, w, h);
    gl.uniform1i(loc.u_flipY, target ? 0 : 1);
    gl.uniform1f(loc.u_split, split);
    gl.uniform2f(loc.u_inSize, this.srcW, this.srcH);
    gl.uniform1f(loc.u_sharpness, Math.min(1, Math.max(0, opts.sharpness / 100)));
    gl.uniform1i(loc.u_denoise, opts.denoise ? 1 : 0);
    gl.uniform1i(loc.u_dither, dither ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private createTexture(filter: number): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  private link(fragBody: string): Program {
    const gl = this.gl;
    const program = gl.createProgram()!;
    gl.attachShader(program, this.compile(gl.VERTEX_SHADER, vertSrc));
    gl.attachShader(program, this.compile(gl.FRAGMENT_SHADER, FRAG_HEADER + commonSrc + fragBody));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`Shader link failed: ${gl.getProgramInfoLog(program)}`);
    }
    const loc = {} as Program['loc'];
    for (const name of UNIFORMS) loc[name] = gl.getUniformLocation(program, name);
    // Texture units never change: bind the samplers once.
    gl.useProgram(program);
    gl.uniform1i(gl.getUniformLocation(program, 'u_src'), SRC_UNIT);
    gl.uniform1i(gl.getUniformLocation(program, 'u_in'), IN_UNIT);
    gl.uniform1i(gl.getUniformLocation(program, 'u_stats'), STATS_UNIT);
    return { program, loc };
  }

  private compile(type: number, src: string): WebGLShader {
    const gl = this.gl;
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error(`Shader compilation failed: ${gl.getShaderInfoLog(shader)}`);
    }
    return shader;
  }
}
