# Music Archive

[![CI](https://github.com/jarod25/music-archive/actions/workflows/ci.yml/badge.svg)](https://github.com/jarod25/music-archive/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-purple.svg)](LICENSE)

Explore your own music history, from your first stream to your latest playlist. Music Archive is an independent, open-source analytics dashboard for Spotify data exports. No Spotify API credentials or subscription to this application are required.

**Status: v0.4 development preview.** Two editions share the same dashboard: a browser-local static site for public distribution and the original single-user Python server for local use. No real user data is included.

## Features

- Import Exportify playlist CSV files, including ZIP archives with multiple CSVs.
- Import Spotify Extended Streaming History JSON files or ZIP archives.
- Merge overlapping history exports by event fingerprint; replace playlist snapshots by filename.
- Browse top tracks, artists and albums by actual time or positive-duration event count.
- Explore annual/monthly listening, daily/weekly/monthly/yearly records, skip rate and weekly heatmaps.
- Browse playlist tracks, search, reconstruct growth from surviving entries and detect identical track sets.
- Record official Wrapped totals separately. Actual time is never combined with Wrapped totals.
- Filter listening history by year, IANA time zone and inclusive cutoff date. No fixed set of years.

## Appearance

Both editions share a Midnight Blue foundation and two interchangeable accents: Mint (`#42D9A0`) and Copper (`#E9A064`). The Accent selector applies the chosen theme to navigation, buttons and charts and remembers it locally. The theme tokens live in `app/static/style.css`; use `var(--accent)` for theme-aware components. Mint is the provisional default; Copper can be selected for comparison. The interface is English by default, with authored French translations and localized number formatting. Both choices are saved locally. Translation strings live in `app/static/i18n.js` (no translation service or network calls). Imported titles, artist names and playlist names are preserved as supplied. Some low-level parser diagnostics may remain in English.

## Quick start

### Browser-local edition (recommended for public hosting)

Requires Python 3.10+ to build; no Python server or account is needed on the deployed website. Use a recent browser with IndexedDB and Web Crypto. For ZIP imports, raw DEFLATE support is required; otherwise extract ZIPs first.

    python scripts/build_static.py
    python -m http.server 8080 --bind 127.0.0.1 --directory dist

Open http://127.0.0.1:8080. The build writes a static `dist/` directory that can be served under a dedicated HTTPS origin or a subpath. No Spotify credentials, backend or external runtime libraries are needed. Data stays in browser storage, not in the hosting server. Use the Import data page to erase the local archive. Keep original exports for backups and cross-device use; browser storage can be cleared or evicted.

### Docker (single-user local server)

Requires Docker with the Compose plugin.

    git clone https://github.com/jarod25/music-archive.git
    cd music-archive
    docker compose up --build

Open http://127.0.0.1:8000. The database persists in ./data. Stop with docker compose down.

### Python

Requires Python 3.12 or 3.13.

    python -m venv .venv

Activate the environment (Windows PowerShell: .venv\Scripts\Activate.ps1; Linux/macOS: source .venv/bin/activate).

    python -m pip install -r requirements.txt
    python -m uvicorn app.main:app --host 127.0.0.1 --port 8000

Open http://127.0.0.1:8000. Swagger API documentation is at /docs. Set MUSIC_ARCHIVE_DB to override the default database path (data/archive.sqlite3).

## Get your data

### Playlists (Exportify)

1. Open [Exportify](https://exportify.app/), an independent third-party tool.
2. Sign in to Spotify and review the permissions requested.
3. Export a playlist as CSV, or choose Export All for a ZIP if available.
4. In Music Archive, choose **Import data** and select the files.

Availability depends on Exportify and Spotify API changes. Exportify source: [watsonbox/exportify](https://github.com/watsonbox/exportify).

### Full listening history (Spotify)

1. Open [Spotify account privacy settings](https://www.spotify.com/account/privacy/).
2. Request **Extended Streaming History** in the Download your data section.
3. Confirm the request if required and download the archive when Spotify makes it available.
4. Import the ZIP or the individual extended-history JSON files.

The export may take time. Its last timestamp determines the actual coverage. See [Understanding my data](https://support.spotify.com/article/understanding-my-data/). The ordinary account-data export is not yet supported as a listening-history source.

You can import new archives later: matching history events are deduplicated. The importer reports unsupported files and exclusions. Limits: 150 MiB per uploaded file, 600 MiB total declared uncompressed size per ZIP and 1,000 supported entries. Split very large archives into individual files.

## How statistics work

| Metric | Definition |
| --- | --- |
| Listening time | Sum of ms_played for accepted music events, including partial listens. |
| Positive events | Events with ms_played > 0, not Spotify's official stream count. |
| Artists | Primary/album artist as supplied in the extended history. Collaborations are not split. |
| Tracks | Spotify track URI, falling back to artist/title if unavailable. Editions remain separate. |
| Albums | Artist and album name. |
| Records and time buckets | Entire event duration attributed to its end timestamp in the selected IANA time zone. Weeks use ISO 8601. |
| Skip rate | Fraction of events with skipped=true among events with a known boolean flag. |
| Playlist growth | Reconstructed from current entries with valid addition dates; removals are not known. |
| Duplicate playlists | Same set of track identities; order and multiplicity are ignored. No automatic deletion. |

Zero-duration events are counted in total events but not rankings. Podcasts and invalid/non-musical records are excluded. Identical events cannot be distinguished with the available export fields. Playlist membership does not prove a listening event came from that playlist. The 1970 addition-date sentinel is treated as unknown. Liked tracks and saved albums are handled separately. Playlist identity is the filename stem: rename unrelated homonymous CSVs before importing.

## Privacy and deployment

The **browser-local edition** parses files in JavaScript and stores normalized data in IndexedDB. No imported contents are transmitted to the host. Storage is per browser profile and origin, not an authenticated account; other scripts on that origin may access the same storage. Prefer a dedicated subdomain, use HTTPS, and avoid third-party scripts or analytics. The browser edition is intended for static hosting. It supports UTF-8 ZIP filenames, stored and DEFLATE entries, but not encrypted, multi-disk or ZIP64 archives. Large imports or histories can be memory-intensive; use individual files if needed. The browser edition processes archive members individually, so a partly successful ZIP is possible.

The **Python edition** is a local single-user server. Docker binds to loopback by default. The browser sends imports to the local server and the normalized data stays in SQLite. IP addresses, account identifiers and user agents are not persisted; country and listening timestamps are retained. There is no telemetry or external runtime API dependency. Do not commit exports, databases or credentials. Back up the data directory locally.

There is **no authentication or multi-user isolation yet**. Do not expose the server publicly or reverse-proxy it without independently protecting every route. For public deployment, use the browser-local static edition instead. Use only synthetic data for demonstrations of the Python preview.

## Development

    python -m pip install -r requirements-dev.txt
    python -m pytest -q
    node --check app/static/app.js
    node --test tests/local.test.mjs
    python scripts/build_static.py

Optional browser smoke test (requires Playwright and Chrome/Chromium):

    python -m pip install playwright==1.57.0
    python -m playwright install chromium
    python tests/browser_smoke.py

The small test suite covers imports, deduplication, date filters, duplicate playlists, privacy-sensitive field exclusion and invalid files. CI runs on pushes to main and pull requests; it also builds and smoke-tests the static edition, and publishes the static site as a downloadable artifact on main. No additional notification integration is configured. Deployment itself is manual.

    app/main.py           FastAPI routes and import/statistics functions
    app/static/           Shared UI, local parsers and IndexedDB adapter
    scripts/build_static.py  Static site builder
    tests/                Small synthetic integration test suite
    .github/workflows/    Continuous integration
    compose.yaml          Local Docker setup

## Roadmap

- [x] Local CSV/ZIP and extended-history imports.
- [x] Core charts, rankings, records and playlist exploration.
- [ ] Validate compatibility with real extended-history exports and more schema variants.
- [ ] Cross-reference track membership and listening time; add sessions and streaks.
- [x] Browser-local storage/imports and optional self-hosted mode.
- [x] Redesigned interface, English/French language switch and responsive layout.
- [ ] Final visual review and accessibility audit.
- [ ] Public deployment and stable v1.0.

Contributions: small pull requests are welcome. Use synthetic fixtures, describe the behavior change and run the tests before submitting. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE). Not affiliated with, endorsed by or sponsored by Spotify. Spotify and Spotify Wrapped are trademarks of their respective owners.
