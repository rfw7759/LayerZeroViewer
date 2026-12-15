# Homepage demo: video player and porting guide

## What to hand off

Copy this entire folder. It is a static HTML/CSS/JavaScript demo with native HTML
video, not a React app or a live 3D viewer. No build, npm install, GLB files, Mesh
Optimizer, or other repository folders are required.

```text
Home Page Demo/
  index.html       Page, product names, video bases, buttons, inline SVG artwork/filter
  styles.css       Layout, frame sizes, player states and hero effects
  main.js          Hero loading/reverse intro/scroll scrubbing, effects and page interactions
  video-viewer.js  Shared product-video controller
  dock.js          Floating Tuning panel
  assets/          Only referenced page images, SVGs and globe land.json
  video/           12 product MP4s, 24 product posters, hero scrub MP4 and poster
  README.md        This handoff guide
```

The legacy GLB viewer, unused artwork, and original `Hero.mp4` were removed.
`Hero.scrub.mp4` is the deployed hero; keep future source renders outside this
folder. Product MP4s are the supplied renders, played muted and inline.

Serve this folder over HTTP(S), not `file://` (ES modules and fetch require it).
For example, with Python 3 installed, from inside this folder:

```powershell
python -m http.server 8086 --bind 127.0.0.1
```

Then open `http://127.0.0.1:8086/`. Alternatively use your host application's
static-file server. There is no backend.

### Remaining non-video dependencies

- The Proof globe lazy-loads D3 7.8.5 and TopoJSON 3.0.2 from
  `https://cdnjs.cloudflare.com`, plus local `assets/land.json`. The video players
  themselves use no external libraries. To make the whole page offline, vendor
  those libraries with their licenses and change the two script URLs in `main.js`.
- The original brand font files were not present. Broken parent-folder font
  requests were removed; the existing CSS font stacks use installed/system
  fallbacks. Supply appropriately licensed fonts and local `@font-face` rules
  when the final site typography is available.
- Many navigation/CTA links are design placeholders (`href="#"`). Wire these to
  real routes in the destination site.

## Product assets and naming

Each article's `data-video-base` selects its own set:

| Product | Base (relative to the page) |
| --- | --- |
| 800A 4-pole eSTS | `video/800A240-415V-4Pole-eSTS` |
| ePODs 400-500 kVA | `video/ePODs400-500kVa0240-415` |
| ARM 600 eRDPs | `video/RDP-ARM-600-2_02` |

Each base needs all four case-sensitive suffixes:

| Button / index | Suffix |
| --- | --- |
| Front / 0 | `_Front` |
| Doors / 1 | `_Doors` |
| Perspective / 2 | `_Perspective` |
| Top / 3 | `_Top` |

For **each** suffix supply:

```text
<base>_<view>.mp4         Clip
<base>_<view>.first.webp  First decoded frame (loading poster)
<base>_<view>.webp        Last decoded frame (completed-view poster)
```

The current product clips are 2048 x 2048, 30 fps, 31 frames each.
Keep adjacent clips' endpoints aligned around the full cycle; the controller
cannot hide a change of pose, exposure or camera between renders.
Do not substitute the last-frame poster for the first-frame poster: this causes
a destination-frame flash while a new clip loads.

### Markup contract

`main.js` imports `setupVideoViewers` and calls it once for the document.
For a product-only integration, import `setupVideoViewers` from `video-viewer.js`
and call `setupVideoViewers(document)` after all product markup is mounted.
Do not also import the demo's `main.js` in that case, or initialize twice.

```html
<article data-video-player data-video-base="video/800A240-415V-4Pole-eSTS">
  <div class="product__media">
    <video class="product__video" muted playsinline preload="none"
      aria-label="800A 4-pole eSTS"></video>
  </div>
  <div data-views role="group" aria-label="Model view">
    <button type="button" data-view="0" aria-pressed="false">Front</button>
    <button type="button" data-view="1" aria-pressed="false">Doors</button>
    <button type="button" data-view="2" aria-pressed="true">Perspective</button>
    <button type="button" data-view="3" aria-pressed="false">Top</button>
  </div>
</article>
```

Buttons must appear in that DOM order. The controller uses their order, and the
button initially marked `aria-pressed="true"`, to determine the start view.
Use exactly one initially pressed button. Preserve the full `.views` markup in
`index.html` if you want the styled progress indicators.

Retain the product media/player rules in `styles.css`, including
`.video-handoff`, its `[hidden]` rule, `.video-status`, and `.video-toggle`.
The controller creates the canvas handoff, status message and Pause/Play/Retry
button itself. Existing frame aspect ratios stay in CSS; `object-fit: cover`
fills without stretching and crops excess image area.

### Playback behavior

- Starts on Perspective; cycles Perspective -> Top -> Front -> Doors -> repeat.
  The underlying order remains Front -> Doors -> Perspective -> Top.
- Each clip plays once, then holds its last frame until the six-second view
  interval expires. Longer clips finish before advancing.
- Click a view to replay it. Mouse-hovering a different view also selects it.
  Hovering or keyboard-focusing the menu holds automatic advancement, not the
  clip itself.
- Only one product plays at a time: normally the visible one nearest the
  viewport center; manual selection takes precedence until scrolling.
- Scrolling fully out of view resets to the start view; returning replays it
  from the first frame. Explicit Pause remains paused.
- Hidden tabs pause playback. Reduced motion starts products paused, with
  Play/view selection available.
- During a switch the outgoing decoded frame is drawn to a canvas until the
  incoming video presents a frame (`requestVideoFrameCallback`, or a double-rAF
  fallback). Generation guards ignore stale callbacks from rapid selections.
- Playback errors show Retry; autoplay rejection offers Play. Errors are
  reported to the console and on the module.

## Hero: loading, reverse intro and scroll

The hero is separate from the product controller. Keep its markup **without**
`data-video-player`. Its `data-src` points to `video/Hero.scrub.mp4`, its poster
to `video/Hero.first.webp`, and `data-fps="30"` must match the encode.

`main.js` fetches the complete scrub MP4 into a blob before opening the loading
gate. This avoids partial buffering preventing arbitrary frame seeks. Loading
errors or the 20-second stall timeout log an error and open the page rather
than blocking it indefinitely.

At the top of the page, the `lz:open` event starts a one-off reverse intro
(last frame to first, implemented with seeks). Scrolling interrupts it and
hands over to the unchanged scroll mapping. Reduced motion skips the intro.
Desktop scroll progress follows the sticky hero-to-strip section; below 1024px
it follows the media scrolling out of view. Seek targets use frame centers and
the latest scroll target wins when a previous seek completes.

The current hero is 3000 x 1688, 30 fps, 118 frames (3.933 seconds), with every
frame a keyframe. Preserve the all-keyframe encode for responsive seeking.
`INTRO_SPEED` controls reverse-intro speed, and CSS `--pin` controls the desktop
scroll distance. Keep the hero section, `.opener__stage`, media clipping and
`--video-shift` logic together when porting.

Desktop mouse effects include parallax, depth vignette, color-burn glow with a
noise mask, and red/blue chromatic separation via inline SVG filter `#hero-ca`.
Keep that filter's markup/IDs and the CSS if retaining aberration. Effects are
disabled on narrow/touch layouts and with reduced motion.

The Tuning panel has live sliders, Copy and Reset. Its values are saved in the
current browser's localStorage (`lz-tune.r2v3.hero-fx`); they are **not** bundled
defaults for other users. To ship a chosen look, copy the values into `FX` in
`main.js`. Other dock sections tune Proof and Contact. You may omit the
`dock.js` script for a production port: the interactions still use defaults
and any previously saved tuning values, but the panel is not created.

## Updating the media

Use FFmpeg/FFprobe on the authoring machine, not in the browser or at deployment.
Run these commands from this folder, and check each command succeeds before
deploying. The source hero below is an example path outside the handoff folder.

### Hero

```powershell
ffmpeg -y -v error -i "C:\renders\Hero.mp4" -map 0:v:0 -an -c:v libx264 -preset slow -tune fastdecode -crf 18 -g 1 -keyint_min 1 -sc_threshold 0 -pix_fmt yuv420p -movflags +faststart ".\video\Hero.scrub.mp4"
ffmpeg -y -v error -i "C:\renders\Hero.mp4" -frames:v 1 -c:v libwebp -quality 90 ".\video\Hero.first.webp"
ffprobe -v error -select_streams v:0 -count_frames -show_entries stream=r_frame_rate,nb_read_frames,duration -of compact ".\video\Hero.scrub.mp4"
ffprobe -v error -select_streams v:0 -skip_frame nokey -count_frames -show_entries stream=nb_read_frames -of csv=p=0 ".\video\Hero.scrub.mp4"
```

The total frame count and keyframe count must match. Update `data-fps` in
`index.html` if the frame rate changes. Use constant-frame-rate H.264/yuv420p,
not a variable-frame-rate export. The source render is not needed at runtime.

### All product posters

Replace the twelve MP4s using the same names, then regenerate **both** posters
for every clip. This PowerShell loop stops if generation fails:

```powershell
$bases = '800A240-415V-4Pole-eSTS', 'ePODs400-500kVa0240-415', 'RDP-ARM-600-2_02'
foreach ($base in $bases) {
  foreach ($view in 'Front', 'Doors', 'Perspective', 'Top') {
    $stem = ".\video\${base}_$view"
    ffmpeg -y -v error -i "$stem.mp4" -frames:v 1 -c:v libwebp -lossless 1 -compression_level 6 "$stem.first.webp"
    if ($LASTEXITCODE -ne 0) { throw "First poster failed: $stem" }
    ffmpeg -y -v error -i "$stem.mp4" -vf reverse -frames:v 1 -c:v libwebp -lossless 1 -compression_level 6 "$stem.webp"
    if ($LASTEXITCODE -ne 0) { throw "Last poster failed: $stem" }
  }
}
```

`reverse` decodes the short clip in memory to select its exact last frame.
For much longer exports, use a streaming last-frame extraction instead.

## Deployment / framework checklist

- Copy local assets with case and paths intact. All relative media/fetch URLs
  resolve against the page URL, not the JavaScript module URL. If mounting at a
  nested route or using a bundler, put the files in the static/public directory
  and adjust the markup bases and `assets/land.json` fetch accordingly.
- Serve JavaScript as JavaScript, MP4 as `video/mp4`, WebP as `image/webp` and
  land data as JSON. Support byte ranges for native product playback.
- Keep media same-origin. A CDN needs fetch CORS for the hero, and product
  videos need `crossorigin="anonymous"` plus CORS headers before setting `src`
  for canvas frame capture. Do not remove the handoff to hide CORS failures.
- A restrictive CSP must allow the inline bootstrap/styles/SVG data URLs,
  `blob:` hero media, local fetches, and the globe CDN (or vendor its scripts).
- Replace/purge cached MP4s **and** posters together; use versioned URLs or a
  coordinated cache invalidation when retaining the same filenames.
- The scripts initialize once and register page-level listeners. They do not
  expose an unmount/dispose API. In an SPA, keep this page mounted or add
  lifecycle cleanup (listeners, rAFs and blob URL) before repeated mounting.
- Check reverse intro, scroll positions 0/half/end, every product's four views,
  rapid view changes, cycling, leave/re-enter, Pause, reduced motion and mobile.
  Test on real iOS/Android devices before launch.
