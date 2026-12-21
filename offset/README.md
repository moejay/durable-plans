# Offset · Durable Pair

Open [Offset.html](Offset.html) from a checkout for the visual guide. No build or network required. Keep this directory together: the specimens load the same CSS, font and marks as the product.

- [Design rules](DESIGN.md) cover identity, controls, review states, accessibility and voice. Ask Design before introducing a missing component.
- [tokens.css](tokens.css) is the source for the web. [tokens.json](tokens.json) is its portable export: `color.ink` maps to `--dp-color-ink`. Update both in the same PR; do not copy the declarations into a page.
- Use [ink](dp-ink.svg) on light surfaces and [paper](dp-paper.svg) on ink. Keep the [Manrope license](Manrope-LICENSE.txt) with [the variable font](Manrope-latin.woff2).
- [Team avatars](avatars/) use the agent handle as the filename. Edit the SVG, export the matching 512 × 512 PNG, and check the [circular crops](avatars/proof.png) at 48, 64 and 96 px. The lead uses `durable-plans`.

## Interactive review example

Use the demo plan and the canonical agent walkthrough. Label the replies as simulated. Keep the example local and usable offline after loading. Let readers select the sentence by keyboard or pointer, edit the suggested comment, then choose **Show changes**. Keep the original quote on revision 1. **Replay** returns to the first step.

At 760 px and wider, place the conversation beside the document. Below that, show the quote in a full-width sheet, preserve drafts on close and return focus to the anchor. Provide a static reading order for reduced motion. Keep **Join a review** available separately.
