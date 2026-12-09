# Additional Instructions — Weather Forecast Pro

Use the attached `DESIGN.md`, `assets/code/style.css`, and icons in `assets/logos/` as the exact design specification.

- **Theme Mode:** Atmospheric dark oceanic glassmorphism (`#0d2a3f` → `#1a4f6e` → `#29506a` gradient, `rgba(255, 255, 255, 0.14)` frosted panels, `#9fe6ff` ice-cyan accent).
- **Attached Logos:** Use `assets/logos/icon-192.svg` and `assets/logos/icon-512.svg` for PWA branding and header/install prompts.
- **Target Platform:** Responsive PWA (`index.html`, Vanilla JS, `max-width: 1120px`, 12-column grid, mobile-to-desktop).
- **Key Screens to Design:**
  1. Main Forecast View (Topbar with city search + geolocation + °C/°F toggle, Hero summary panel, 4-col Hourly strip, 5-col Daily cards, Metrics grid).
  2. Offline / Stale-Cache State (translucent `.status-banner` with last-updated timestamp & retry pill).
  3. City Disambiguation Results (`.city-results` iridescent pill chips).
- **Constraints:** Zero external CDN fonts (`"Avenir Next", "Segoe UI", system-ui, sans-serif`). Zero-dependency aesthetic, `42px` control heights, WCAG AA contrast (`#f6fbff` / `#d0e6f5` on frosted ocean glass).
