# Accessibility

## Caption / echo text contrast (WCAG 2.1 AA)

The orb overlay has no static background — `.orb-caption` and `.orb-echo`
(`frontend/src/screens/Orb.tsx`, styled in `frontend/src/index.css`) sit on
top of the animated canvas orb (`frontend/src/orb/renderer.ts`), whose color
and glow intensity change per `OrbState` (`frontend/src/orb/palette.ts`).
Because the backdrop is neither fixed nor a flat color, contrast can't be
checked by eyeballing one screenshot — it has to be measured against the
darkest and brightest frames the orb can actually produce at the exact pixel
region the text occupies.

### Method

The text sits well outside the core orb (radius `R`, ~100–140px) but inside
its outer volumetric glow gradient (radius `gR = R * 3.4`), so the only
backdrop contributors at the caption/echo position are:

1. `.orb-root`'s CSS `radial-gradient` (bg-2 → bg-1 → bg-0)
2. `.orb-nebula`'s two low-alpha radial gradients
3. the canvas's outer glow gradient (`OrbRenderer.draw`, the `gg` gradient)

These were reimplemented in a small Node script (not committed — one-off
analysis) that mirrors the gradient math exactly (canvas `createRadialGradient`
stops interpolate linearly by distance from center; the CSS radial-gradient
is evaluated the same way per the elliptical-gradient spec), evaluated at a
1920×1080 reference viewport for every `OrbState`, including the `wake`/
`success` bloom transient (+0.16 scale, the brightest instant the orb
reaches). Because `R`/`gR` scale with `min(W, H)`, and the caption zone's
`top: 63%` offset scales with `H`, the resulting distance-to-glow-radius
ratio is resolution-independent for any landscape window — 1920×1080 stands
in for all of them.

Composited backdrop colors at the two text positions, across all 9 states
plus the bloom transient:

| state | caption backdrop (rgb) | echo backdrop (rgb) |
|---|---|---|
| idle | 11,22,29 | 10,20,26 |
| wake | 23,40,46 | 20,35,41 |
| wake + bloom | 24,43,50 | 22,39,45 |
| listening | 17,33,39 | 15,29,35 |
| thinking | 17,18,34 | 14,17,29 |
| executing | 33,30,24 | 28,26,22 |
| speaking | 21,34,40 | 18,29,35 |
| success | 16,38,33 | 14,33,30 |
| success + bloom | 16,41,35 | 15,37,32 |
| error | 25,18,24 | 22,17,22 |
| awaiting | 14,27,33 | 13,23,29 |

Darkest: `thinking` (indigo, low glow). Brightest: `wake + bloom` (cyan bloom
spike). The whole range sits close to near-black, since the caption zone is
far enough out on the glow falloff that the orb never lights it past a faint
tint — the "darkest vs. brightest orb frame" swing turned out to be a small
factor compared to the text's own color/opacity.

### Findings

**`.orb-caption`** (`--jv-text-hi` `#eaf1f6`, full opacity, 21px) was already
comfortably compliant with no changes: **12.89:1** (worst case, `wake+bloom`)
up to **16.22:1** (`thinking`). Both clear the 4.5:1 AA threshold for normal
text by a wide margin.

**`.orb-echo`** (`--jv-text-mid` `#8b94a0`, 14.5px italic) failed AA in every
single state, including the darkest: **2.71:1 – 2.96:1**. This wasn't
primarily an orb-brightness problem — the `.orb-echo.visible` rule rendered
the whole element at CSS `opacity: 0.6`, which blends 40% of the (near-black)
backdrop into the glyph itself, capping its effective luminance regardless of
what's behind it. A dark text-shadow scrim alone could not fix this: even
with a fully opaque black shadow directly behind the glyph, group opacity
still caps the achievable ratio around **3.4:1** at best, because the shadow
only darkens the reference backdrop, not the glyph color the opacity is
diluting.

### Fix

Two changes in `frontend/src/index.css`:

1. `.orb-echo.visible` opacity raised from `0.6` → `0.85` — keeps the
   "quieter, secondary" look (still noticeably dimmer than the full-opacity
   caption, still smaller and italic) without the alpha blend eating most of
   the available contrast budget.
2. Added `--jv-caption-shadow: 0 1px 2px rgba(2,3,6,0.85), 0 0 6px rgba(2,3,6,0.5);`
   applied as `text-shadow` to both `.orb-caption` and `.orb-echo`, as a
   margin of safety against future palette/glow tuning (caption didn't need
   it to pass, but it costs nothing and tightens the floor).

Re-measured with the fix applied, worst case across all 9 states + bloom:

| element | worst state | ratio | AA threshold |
|---|---|---|---|
| `.orb-caption` | wake+bloom | 12.89:1 (no scrim needed; 18.09:1 measured against the scrim-darkened halo) | 4.5:1 |
| `.orb-echo` | thinking | **5.17:1** | 4.5:1 |

Every state clears 4.5:1 with a minimum ~15% margin, so incidental font
substitution or minor palette tweaks won't immediately regress this.

### Re-checking after future changes

If `ORB_PALETTE`, the renderer's glow math, or the caption zone's `top`
offset change, re-run the same kind of check: find the composited backdrop
color at the caption/echo screen position for every `OrbState` (steady state
and, for `wake`/`success`, the bloom transient), and confirm
`contrast(text-color-at-its-actual-opacity, backdrop) >= 4.5:1` for the
worst case. Don't just check the flat `--jv-text-*` variable against
`--jv-bg-0` — that ignores both the glow tint and any opacity applied to the
element, which is what actually caused the `.orb-echo` regression here.
