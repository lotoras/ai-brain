# Fit map — style direction → motion

The six directions come from `site-style/references/anti-defaults.md`. Read the direction from DESIGN.md.
Registry examples are starting points; search for the nearest equivalent.

| Direction | Fitting effects (example items) | Avoid |
|---|---|---|
| **Editorial** | Split-text or line reveal on headings (`@react-bits/SplitText-JS-CSS`), image parallax, slow crossfades | Particles, neon, beams |
| **Swiss-minimal** | Text reveal, marquee of type (`@magicui/marquee`), grid-line draw-in, number counters | Aurora, glow, blobs |
| **Warm-organic** | Grain, gentle float on imagery, slow colour fields taken from the photography, Lottie illustrations | Beams, glitch, hard cuts |
| **Technical-mono** | Dot or retro grid (`@magicui/retro-grid`), typed or scramble text (`@magicui/hyper-text`) on real output or data, a border beam (`@magicui/border-beam`) only on the one primary action | Soft blobs, serif flourish, fake terminal chrome or status readouts |
| **Brutalist** | Hard marquee, abrupt cuts, oversized type scroll, cursor-follow | Glassmorphism, soft glow |
| **Luxury** | Slow fades, light sweep or shimmer on type (`@magicui/shimmer`-style), subtle parallax, Ken Burns on imagery | Bouncy springs, particles, many moving parts |
| **Every direction** | — | Unless the user names it: purple or aurora gradient blobs, glowing orbs, glassmorphism blur, animated gradient borders on many elements, pulsing status dots, parallax that follows nothing, fade-up on every section |

**Motion test** (the test from `site-style/references/anti-defaults.md`, applied to motion): an effect must
lead the eye to the main action, show a change, or tell the subject's story (the product, the place,
the craft). Cut an effect that only shows the maker could build it.

## Motion level (DESIGN.md "Motion: none | subtle | expressive")

- **none** — static only. Offer nothing ambient; at most a state change on user action.
- **subtle** — one effect, no loop faster than 6 s. Slow fades, a single marquee, gentle parallax.
- **expressive** — one ambient effect plus scroll choreography (pinned sections, scrubbed reveals).

Always one ambient loop per viewport. If the direction and the Motion level disagree, the lower level wins; say so in the question.
