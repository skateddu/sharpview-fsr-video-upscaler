# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.6.0] - 2026-12-27

### Added

- **Quality per site**: "Only on this site" in the popup keeps the chosen quality for the current
  site (subdomains included), e.g. Anime4K on an anime site and FSR1 everywhere else. The quality
  shortcut changes the site's quality when it has its own; the options list the sites, to change
  or remove them.
- **Maximum output resolution** (options, Activation): on large screens the image is computed at
  most at 1080p, 1440p or 2160p and Firefox stretches it to the video's size, to save GPU work.
  A video already as large as the limit stays native, with its own message.

## [1.5.1] - 2026-12-20

### Fixed

- **Clearer "Not needed" message**: it read as if the video were as large as the player's box.
  It now gives the video's resolution and the screen pixels it is shown on (e.g. "the video is
  1280×720 and is shown on 794×447 screen pixels"). A video enlarged by less than the activation
  threshold chosen in the options gets its own message instead, as it is not "not needed"
- **Spanish**: the options section and the compact text help use the same terms as the popup
  and the activation threshold

## [1.5.0] - 2026-12-10

### Added

- **Info label options** (options page → Info on the video): the label can go in any corner of
  the video, and can always use the compact text (quality, magnification and fps) instead of the
  full one ([#3])

### Changed

- The info label of a video shown natively sits on the picture, as when it is upscaled, instead
  of the video's box: no longer in the letterbox bars

### Fixed

- **`privacy.resistFingerprinting` in browsers with Tor Browser's patches**: videos stopped with
  "Rendering error (NotSupportedError)", because the frame cost was measured by reading a pixel
  back, which those browsers refuse in that mode. The GPU is now waited for with `gl.finish()`,
  and a failed measurement no longer stops rendering ([#2])

## [1.4.2] - 2026-12-04

### Fixed

- **Firefox Mini Window** (Firefox 160+): a video cropped with "Move Section to Mini Window" is
  zoomed by the browser, which the page does not see in `devicePixelRatio`. Sharpview now counts
  the zoom of the visual viewport, so the crop is upscaled to the window's real resolution;
  the same applies to pinch zoom ([#1])
- **Info label**: it no longer grows with the Mini Window or pinch zoom, and on small videos it
  switches to a compact text instead of spilling out of the video

## [1.4.1] - 2026-11-14

### Fixed

- **No more freeze when Anime4K starts**: its 25 shader programs took about 200 ms to compile
  in a single frame. They now compile one per frame, with FSR1 shown meanwhile (under a
  second); Firefox has no parallel shader compilation
- **Info label and popup on GPUs without half-float render targets** said "Anime4K" while FSR1
  was drawn in its place; they now show FSR1

## [1.4.0] - 2026-11-06

### Added

- **Anime4K quality** for animation: the "Mode B (Fast)" preset of
  [Anime4K](https://github.com/bloc97/Anime4K) v4 (MIT), chosen from the quality menu or with
  the quality shortcut, which now cycles through three qualities. It gently removes
  compression artifacts and blur, then doubles the resolution, and above ×2.4 doubles it again with a
  lighter network. The original mpv shader files run unchanged on a small interpreter of mpv's
  hook format. About 1.5 ms per 1080p → 1440p frame on an RTX 5070 Ti Laptop (FSR1: 0.2 ms);
  on a slow GPU it falls back to FSR1 first. Needs half-float render targets, otherwise FSR1 is
  used. Sharpness does not apply to it; deband does

## [1.3.0] - 2026-11-05

### Added

- **Movable A/B line**: with the comparison on, hold Ctrl and move the mouse over the video to
  move the line; it is back in the middle every time the comparison is turned on. A hint in the
  popup explains it

### Changed

- **Popup and info label skip idle videos**: paused videos that have loaded nothing yet (hover
  previews with `preload="none"`, e.g. on store pages, or players not started) are no longer
  listed; they appear as soon as they play. Upscaling is unchanged

### Fixed

- **Videos zoomed with CSS** (`transform: scale()` or the `scale` property, as zoom-to-fill
  extensions such as UltraWideo do) are now upscaled at their enlarged size. Before, the canvas
  covered them at their original size (`scale` property) or they stayed native (`transform`).
  Rotated or mirrored videos still stay native

## [1.2.0] - 2026-10-23

### Added

- **Deband** (off by default): a checkbox in the popup and a shortcut to assign in Firefox.
  Before upscaling, a pass at the source resolution blends the flat steps that compression
  leaves on gradients, while edges and fine detail stay as they are (same approach as mpv's
  deband). Intermediate textures switch to half float and the output is dithered, so the
  rebuilt gradients do not turn back into steps; about 0.03–0.15 ms more per 4K frame on an
  RTX 5070 Ti

### Changed

- **Light quality is now Bicubic + RCAS** instead of Bilinear + RCAS: sharper, closer to FSR1
  (Catmull-Rom with 9 bilinear taps, about 0.12 ms more per 4K frame on an RTX 5070 Ti)
- **Slow GPU fallback in three steps**: FSR1 → Bicubic + RCAS → Bilinear + RCAS → native video.
  Bilinear + RCAS is no longer offered in the popup, but stays as the last step and for
  sharpening at native size

## [1.1.0] - 2026-10-14

### Added

- **Sharpening at native size**: an option to apply RCAS sharpening only to videos below the
  activation threshold that are shown at least at their resolution (off by default)
- **GPU time per frame** in the info label and in the popup
- **French, German and Spanish** translations of the interface
- **Release workflow**: pushing a `vX.Y.Z` tag builds the package and publishes a GitHub release
  with the zip and the changelog notes; it can also be run by hand for an existing tag

### Changed

- README links the add-on on addons.mozilla.org; roadmap removed
- **Accessibility**: darker green in the light theme, for at least 4.5:1 contrast on text and
  buttons; the sharpness slider announces the value it shows ("Off" or the percentage)
- **Options**: site entries that are not valid are listed instead of disappearing silently

### Fixed

- Black video with audio playing when upscaling started before the first frame was decoded (e.g.
  a live stream still loading): the upscaler texture stayed empty until the extension was
  turned off and on
- The popup shows the shortcuts set in Firefox instead of the default ones, and hides the
  unassigned ones

## [1.0.0] - 2026-10-08

First release.

### Added

- **FSR1 upscaling** of HTML5 videos on WebGL2: AMD FidelityFX Super Resolution 1 (EASU + RCAS)
  ported to GLSL ES 3.0, drawn on a canvas laid over each `<video>` that follows `object-fit`,
  `object-position` and the page layout, including transformed ancestors and centering
  transforms
- **Two qualities**: FSR1 (EASU + RCAS) and a lighter Bilinear + RCAS, with sharpness as a
  linear percentage (87% = AMD's default; 0% skips the RCAS pass)
- **Frame-accurate rendering**: one render per video frame, also at 60 fps, using
  `getVideoPlaybackQuality().totalVideoFrames` because `requestVideoFrameCallback` fires at
  ~25 Hz in Firefox
- **Video discovery** on any page: incremental DOM scanning, iframes and shadow DOM (including
  closed roots), videos moved or replaced by the page
- **Automatic fallbacks** to the original video: when upscaling is not needed (configurable
  threshold), for DRM-protected and cross-origin videos, for CSS-scaled or rotated videos, when
  only the `<video>` element is fullscreen, and when the GPU cannot keep up (after first trying
  the lighter quality)
- **Resource management**: no work for paused, hidden or off-screen videos; WebGL contexts
  released when off screen, at most 12 per frame
- **Popup**: master and per-site switches, quality, sharpness, A/B comparison, info label, live
  state of the tab's videos with readable reasons
- **Options page**: "everywhere except excluded sites" or "allowed sites only" (subdomains
  included), activation threshold, shortcuts, reset
- **Keyboard shortcuts**: `Alt+Shift+U` on/off, `Alt+Shift+G` quality, `Alt+Shift+I` info label,
  `Alt+Shift+O` A/B comparison
- **Settings** synced with the Firefox account (`storage.sync`), with a versioned schema
- **Per-tab badge** (ON / OFF) and a welcome page to grant site access
- **Localization**: English (reference) and Italian
- **Privacy**: no network requests and no data collection; no console output in the published
  package
- **Playground** to compare modes side by side and measure the cost per frame
- **Tests**: unit (node --test), rendering regression against reference images, end-to-end on a
  fixture with 13 layouts, popup and options in English and Italian; CI on GitHub Actions

[Unreleased]: https://github.com/skateddu/sharpview-fsr-video-upscaler/compare/v1.6.0...HEAD
[1.6.0]: https://github.com/skateddu/sharpview-fsr-video-upscaler/compare/v1.5.1...v1.6.0
[1.5.1]: https://github.com/skateddu/sharpview-fsr-video-upscaler/compare/v1.5.0...v1.5.1
[1.5.0]: https://github.com/skateddu/sharpview-fsr-video-upscaler/compare/v1.4.2...v1.5.0
[1.4.2]: https://github.com/skateddu/sharpview-fsr-video-upscaler/compare/v1.4.1...v1.4.2
[1.4.1]: https://github.com/skateddu/sharpview-fsr-video-upscaler/compare/v1.4.0...v1.4.1
[1.4.0]: https://github.com/skateddu/sharpview-fsr-video-upscaler/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/skateddu/sharpview-fsr-video-upscaler/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/skateddu/sharpview-fsr-video-upscaler/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/skateddu/sharpview-fsr-video-upscaler/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/skateddu/sharpview-fsr-video-upscaler/releases/tag/v1.0.0
[#1]: https://github.com/skateddu/sharpview-fsr-video-upscaler/issues/1
[#2]: https://github.com/skateddu/sharpview-fsr-video-upscaler/issues/2
[#3]: https://github.com/skateddu/sharpview-fsr-video-upscaler/issues/3
