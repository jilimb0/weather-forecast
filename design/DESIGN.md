---
version: "alpha"
name: "Weather Forecast Pro"
description: "Editorial-glass offline-first weather PWA with oceanic twilight gradients, frosted panels, and iridescent pill controls."
colors:
  bg_start: "#0d2a3f"
  bg_middle: "#1a4f6e"
  bg_end: "#29506a"
  panel_bg: "rgba(255, 255, 255, 0.14)"
  panel_border: "rgba(255, 255, 255, 0.32)"
  text_strong: "#f6fbff"
  text_muted: "#d0e6f5"
  text_accent: "#9fe6ff"
  danger: "#ffd8d8"
  control_bg: "rgba(255, 255, 255, 0.08)"
  control_bg_hover: "rgba(255, 255, 255, 0.14)"
  control_border: "rgba(255, 255, 255, 0.35)"
  control_border_hover: "rgba(159, 230, 255, 0.62)"
typography:
  sans: '"Avenir Next", "Segoe UI", system-ui, sans-serif'
  hero_temp: "clamp(2.5rem, 8vw, 4.5rem)"
  heading: "clamp(1.3rem, 2vw, 2.1rem)"
rounded:
  card_item: "12px"
  panel: "18px"
  control: "999px"
spacing:
  container_max_width: "1120px"
  grid_gap: "0.85rem"
  panel_padding: "1rem"
  control_height: "42px"
components:
  - "Topbar with Geolocation & Unit Toggle"
  - "Hero Weather Summary Panel"
  - "Hourly 3h Strip (4-col)"
  - "Five-Day Forecast Grid (5-col)"
  - "Iridescent Pill Control & City Chip"
  - "Offline / Error Status Banner"
---

## Overview
Weather Forecast Pro (`services-and-apps/weather-forecast`) is a zero-dependency, offline-first editorial-glass PWA (`Vanilla JS` + Service Worker). Its visual system combines an oceanic twilight gradient (`#0d2a3f` → `#1a4f6e` → `#29506a`) with frosted glass panels (`backdrop-filter: blur(7px)`) and subtle iridescent hover shimmers.

## Colors
- **Atmospheric Gradient:** `--bg-start` (`#0d2a3f`), `--bg-middle` (`#1a4f6e`), `--bg-end` (`#29506a`), layered with radial white (`0.14`) and ice-cyan (`rgba(159, 230, 255, 0.2)`) highlights.
- **Glass Surfaces & Borders:** `--panel-bg` (`rgba(255, 255, 255, 0.14)`), `--panel-border` (`rgba(255, 255, 255, 0.32)`), `--control-bg` (`rgba(255, 255, 255, 0.08)`), `--control-border` (`rgba(255, 255, 255, 0.35)`).
- **Text & Accents:** `--text-strong` (`#f6fbff`), `--text-muted` (`#d0e6f5`), `--text-accent` (`#9fe6ff`), `--danger` (`#ffd8d8`).
- **Iridescent Shimmer:** `--iridescence-a` (`rgba(153, 235, 255, 0.18)`), `--iridescence-b` (`rgba(188, 255, 220, 0.14)`), `--iridescence-c` (`rgba(166, 204, 255, 0.14)`).

## Typography
- **Font Stack:** `"Avenir Next", "Segoe UI", system-ui, sans-serif`.
- **Scale:** Topbar `h1` (`clamp(1.3rem, 2vw, 2.1rem)`), Hero temperature (`clamp(2.5rem, 8vw, 4.5rem)`, `line-height: 1`), Panel `h3` (`1.05rem`), Buttons (`0.92rem`, `font-weight: 600`).

## Layout
- **Grid:** `#app` 12-column CSS Grid (`max-width: 1120px`, `gap: 0.85rem`).
- **Strips:** `.hourly-list` (`4` columns `minmax(120px, 1fr)`), `.daily-list` (`5` columns `minmax(120px, 1fr)`).

## Elevation & Depth
- **Frosted Glass:** `.panel` uses `backdrop-filter: blur(7px)` and `box-shadow: 0 12px 20px rgba(0, 0, 0, 0.2)`.
- **Focus & Iridescence:** `focus-visible` shows `0 0 0 2px rgba(159, 230, 255, 0.18)`; interactive controls animate `iridescent-shift` (`2.6s ease infinite`) on hover.

## Shapes
- **Radii:** `--control-radius` (`999px`) for buttons/inputs/city chips, `18px` for `.panel`, `12px` for `.status-banner` and hourly/daily cards, `8px` for `.skip-link`.

## Components
- **`.btn-primary` / `.btn-utility`:** `42px` pill buttons with glass blur (`blur(6px)`) and cyan iridescent hover.
- **`.hero`:** `min-height: 220px` flex summary showing location (`#9fe6ff`), giant temperature, condition, and last-updated timestamp.
- **`.status-banner`:** Translucent `rgba(0, 0, 0, 0.2)` banner for offline cached-forecast notices and retry actions.

## Do's and Don'ts
- **Do** always render a resilient offline fallback state from cached forecasts when the API is unreachable.
- **Do** keep `42px` minimum control height and visible `.skip-link` / `focus-visible` rings for keyboard accessibility.
- **Don't** add heavy JS UI frameworks or external CDN fonts; keep it zero-dependency.
- **Don't** reduce glass text contrast below WCAG AA against the `#0d2a3f`–`#29506a` gradient.
