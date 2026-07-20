# demo fonts

Faces bundled for the `/flow` route's font dropdown.

The canvas can only rasterize a family the **browser** knows. A bare family name
in `ctx.font` that matches nothing falls back to sans-serif *silently* — no error,
just the wrong shape. So every font offered in the dropdown is either declared
here via `@font-face` or is a system family we know exists.

Installing a font on your Mac is **not** enough, and is a trap: Theia installs as
three separate families named `Theia 0.2.300` / `Theia 0.2.400` / `Theia 0.2.500`,
so `"Theia"` matched nothing and the weight slider did nothing. Declaring it via
`@font-face` renames it to one `Theia` family with real weights.

## Adding a font

1. Drop the file here (`.woff2` preferred — ~17 KB vs ~60 KB for `.otf`).
2. Add an `@font-face` block per weight in `../style.css`.
3. Add the family name to `BUNDLED_FONTS` in `../flow.ts`.

Ship the license alongside anything redistributable.

## What's here

| Font | Weights | Source | License |
|------|---------|--------|---------|
| Theia | 300/400/500 | `modules/celilo-website/site/public/fonts/` (the brand font) | in-repo |
| Fira Sans | 300/400/500 | Google Fonts, latin subset | SIL OFL 1.1 — `OFL-FiraSans.txt` |
