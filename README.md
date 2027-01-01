# Music Archive

[![CI](https://github.com/jarod25/music-archive/actions/workflows/ci.yml/badge.svg)](https://github.com/jarod25/music-archive/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-purple.svg)](LICENSE)

Explore your own music history, from your first stream to your latest playlist. Music Archive is an independent, open-source analytics dashboard for Spotify data exports. No Spotify API credentials or subscription to this application are required.

**Status: v0.9.3 preproduction preview.** Two deployment modes share the dashboard: a temporary public development demo (`dev`) and a read-only owner archive (`prod`). No real user data is included.

## Features

- Import Exportify playlist CSV files, including ZIP archives with multiple CSVs.
- Import Spotify Extended Streaming History JSON files or ZIP archives.
- Import native Spotify Account Data: provisional listening, playlists and exported operations, liked tracks, saved albums, followed artists, Wrapped, Sound Capsule and monthly search counts.
- Merge overlapping history exports by event fingerprint; retain changed playlist sequences by source filename.
- Browse top tracks, artists and albums by actual time or positive-duration event count.
- Explore annual/monthly listening, daily/weekly/monthly/yearly records, skip rate and weekly heatmaps.
- Browse playlist tracks, search, reconstruct growth from surviving entries and detect identical track sets.
- Compare playlist sets, inspect shared/unique tracks, find similar playlists and recordings sharing an ISRC.
- Explore unique library tracks, artist credits, album release decades, known addition dates and album counts.
- Estimate listening sessions, active-day streaks and discoveries; compare years and inspect artist/track/album details.
- Match current playlist membership to past listening events by exact Spotify track URI (not playlist playback attribution).
- Use browser-local backup/restore and background processing with bounded result caching.
- Record official Wrapped totals separately. Actual time is never combined with Wrapped totals.
- Filter listening history by year, IANA time zone and inclusive cutoff date. No fixed set of years.

## Appearance

Both editions share a Midnight Blue foundation and two interchangeable accents: Mint (`#42D9A0`) and Copper (`#E9A064`). The Accent selector applies the chosen theme to navigation, buttons and charts and remembers it locally. The theme tokens live in `app/static/style.css`; use `var(--accent)` for theme-aware components. Mint is the provisional default; Copper can be selected for comparison. The interface is English by default, with authored French translations and localized number formatting. Both choices are saved locally. Translation strings live in `app/static/i18n.js` (no translation service or network calls). Imported titles, artist names and playlist names are preserved as supplied. Derived artist/album labels may differ in identity-aware analytics; see [Spotify identity resolution](docs/spotify-identity-resolution.md). Some low-level parser diagnostics may remain in English.

## Architecture

```mermaid
flowchart TD
    subgraph DEV["DEV — browser-only demo"]
        Files["Spotify JSON / Exportify CSV / ZIP"] --> Worker["Web Worker · imports and analytics"]
        Worker <--> Memory[("Temporary in-memory archive")]
        Worker <--> Demo["Shared dashboard"]
    end
    subgraph OWNER["Private owner workspace"]
        Exports["Private exports"] --> Admin["Authenticated FastAPI admin / CLI"]
        Admin <--> Working[("Writable SQLite archive")]
    end
    subgraph PROD["PROD — read-only archive"]
        Public[("Published SQLite archive")] --> API["FastAPI · read-only statistics API"]
        API --> Dashboard["Shared dashboard"]
    end
    Working -->|Explicit publication| Public
```

## Deployment modes

| | dev | prod |
| --- | --- | --- |
| Hosting | Static HTML/CSS/JS, dedicated dev origin | FastAPI + SQLite, dedicated production subdomain |
| Data | Temporary worker memory, per page | Owner's prepared read-only SQLite archive |
| Imports | Visitors can import their own files | No import, reset or backup controls |
| Persistence | Lost on reload, closing or leaving the page | Owner database persists |
| Network | No uploaded contents, no database | Read-only statistics API |

Only language and accent preferences are saved in browser localStorage in dev. Imported content is not written to cookies, IndexedDB, localStorage or a server. Manual backup downloads remain optional, explicitly initiated by the visitor.

### Dev: static demo

    python scripts/build_static.py
    python -m http.server 8080 --bind 127.0.0.1 --directory dist

Serve the generated `dist/` directory on the development domain (HTTPS recommended). Open http://127.0.0.1:8080 locally. Navigation within the SPA retains the current session; a reload or leaving the page clears it. No backend required.

### Prod: owner archive

Requires Python 3.12+ and Node.js (the Docker image includes both). Prepare the database privately, with the public service stopped:

    python -m pip install -r requirements.txt
    python -m app.admin --db data/archive.sqlite3 /private/path/playlists.zip /private/path/history.zip
    docker compose up --build -d

For manually entered Wrapped totals, add `--wrapped 2026=12345` (example only). The CLI migrates existing databases and closes the WAL for read-only access. Re-run it offline when updating the archive. Keep a backup of the database before updates. Compose binds to loopback and mounts the data directory read-only; configure a reverse proxy with HTTPS and request rate limits on the production subdomain.

The public API serves calculated statistics, playlist contents and filtered rankings. Raw listening history and HTTP writes are blocked, and the database connection is read-only. **Read-only does not mean private:** listening dates, countries, playlist names and tracks, and detailed aggregates can reveal personal information. Review the database and visible data before publishing. Do not mount private exports or credentials into the web root. No public deployment is performed by CI.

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

The export may take time. Its last timestamp determines the actual coverage. See [Understanding my data](https://support.spotify.com/article/understanding-my-data/). The ordinary Account Data export is supported as a separate, provisional source; see [Spotify Account Data import](docs/spotify-account-data.md).

**Optional import period:** In **Import data**, set either or both inclusive dates and the time zone (UTC by default). For example, leave the start empty and set the end to 2026-12-31 in Asia/Tokyo to import recorded listening through the end of 2026 in Japan. The date is the playback end date in that zone; January events are not inserted. Blank bounds are unlimited. The selected range applies to all selected files and ZIP members, including provisional Spotify Account Data listening. Current playlist/library snapshots, official Wrapped and other Account Data summaries are imported independently, not reconstructed as of that date. Existing listening data is not deleted by the range; use an empty working archive if you need a strictly bounded first archive. Keep the original ZIP privately: reimport it with a different range to add skipped events without duplicating existing matching events. DEV and owner show counts of out-of-range events separately from duplicate and invalid events.

The offline owner CLI supports the same selection:

    python -m app.admin --db data/archive.sqlite3 --until 2026-12-31 --tz Asia/Tokyo /private/path/history.zip
    python -m app.admin --db data/archive.sqlite3 --since 2026-12-01 --until 2026-12-31 --tz Asia/Tokyo /private/path/history.zip

You can import new archives later: matching history events are deduplicated. The importer reports unsupported files and exclusions. Limits: 150 MiB per uploaded file, 600 MiB total declared uncompressed size per ZIP and 1,000 supported entries. Split very large archives into individual files.

## Music recap and global search

**Music recap** builds a custom summary for any inclusive date range using the recorded history, not official Wrapped statistics. Select the time zone, ranking metric, Top 5/10, artists/tracks/albums, Mint/Copper and story (1080×1920), square (1080×1080) or landscape (1920×1080). PNG images are rendered with local Canvas and fonts, and CSV includes the underlying metrics. Recap data is also available as structured text for accessibility. Ranking and ranking-change views export their currently filtered results as CSV. Missing or partial coverage is signalled. No external image service or AI is used. CSV text is escaped against spreadsheet formula injection.

The recap also shows listening by album release decade. It matches exact Spotify track URIs against imported playlist metadata; missing dates and conflicting decades remain separate. This does not infer a song's recording date.

**Search archive** covers recorded listening and current playlists, even entries outside rankings, with category filters, accent-insensitive search, paginated results, collection membership and links to annual detail. Album artwork is available only if a supported Spotify CDN URL was supplied in the CSV; the user must explicitly load it. Loading a cover makes a request to Spotify's image CDN, but not an upload of listening history. Other hosts and query strings are rejected. Re-import older CSVs to retain artwork metadata.

## Annual ranking history

Open Rankings → Ranking history for a selected year range (up to 100 years), Top 10/25/50/100, artists/tracks/albums and either listening duration or positive-duration event count. The summary contains the best full rank, years in top, longest verified consecutive top streak, returns, last selected year rank and maximum annual listening share. Search covers all heard entities, even those never in the selected top; results are paginated. Select a name to show annual full ranks, signed changes, recorded listening time, event count, listening share and status. Toggle rank (logarithmic scale) and share charts. Shares use total recorded listening time, regardless of the rank metric.

All metrics are scoped to the selected years. A first observed entry is not necessarily a lifetime first. A return requires a recorded year outside the top after an earlier top appearance; an entirely missing year alone cannot establish an exit. Missing years break verified consecutive streaks, have null shares, and are not connected in charts. Ranks are not invented for unheard entities; when the year has positive listening events, zero share means no recorded listens for that entity. Boundary years may be partial; internal export gaps cannot be detected reliably. Ties use name and identity. Artist identity uses a confirmed Spotify artist URI when available, otherwise the original credited name.

## Ranking movements and daily calendar

Open Rankings → Ranking changes. Select two inclusive date ranges or calendar-year presets, time zone, artists/tracks/albums, listening duration or positive-duration event count, and Top 10/25/50/100. The table shows the union of both top lists, full ranks (including ranks outside the selected top), signed rank changes, top entries/exits and the metric in each period. Ranks are calculated across every heard entity, with deterministic name/identity tie-breaking. A missing rank means no positive-duration event in that period, not proof that the artist was never heard. If either period has no recorded listening, movement is unavailable. Coverage warnings flag ranges beyond observed archive boundaries; gaps inside the archive cannot be verified. Overlapping ranges are allowed and totals are not normalized by period length. Artist identity uses a confirmed Spotify artist URI when available, otherwise the original history credit.

Listening → Activity includes a clickable daily calendar. Intensity is relative to the most active day in the displayed year and respects the listening filters. Blank days do not establish that the export is complete.

## Advanced analysis and backups

The **Playlists** page now has Collections, Library statistics, Compare playlists and Recording versions tabs. Re-import existing Exportify CSVs to populate the newly preserved ISRC, album URI and artist URI fields. Playlist comparison uses the Jaccard similarity of distinct music track identities (shared / union), excludes episodes and does not mutate either playlist. Recording versions group distinct Spotify URIs sharing a valid ISRC; these are not audio-fingerprint matches. Artist credit breakdowns use the exact credited artist string, not individual collaborators. Album release decades use the exported album date. Earliest addition dates refer to surviving playlist entries.

**Listening** includes session/discovery, annual comparison and playlist matching tabs. A session starts when the estimated gap between positive playback intervals exceeds 30 minutes. Intervals are inferred from event end timestamps minus playback duration; sessions can be affected by overlapping devices and filtering. The longest session uses summed listening duration, not wall-clock time. Streaks count consecutive local calendar days with positive listening time. A discovery is the first positive event in the imported archive; incomplete history cannot prove a first-ever listen. Repeat share counts events after the first occurrence of the same track within the selected period. Annual comparison uses all years within the selected inclusive date range, not the year selector. Click a ranking entry for its monthly timeline and first/last known listening dates. Playlist matching uses current membership and exact Spotify track URIs only.

In dev, **Import data → Backup & restore** optionally downloads a versioned JSON file containing normalized temporary session data. Restore validates the format before replacing the in-memory session. Backups may contain sensitive listening details; keep them private. The current backup limit is 600 MiB. The Python edition uses its SQLite database as the backup source; stop the application before copying the database directory.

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

The development demo has no persistent music storage or upload backend. Its dedicated worker performs imports and calculations in memory. An explicit manual backup contains personal data and is saved only by the visitor. Browser language and accent preferences are not music data.

Production is an owner-managed, public read-only archive. SQLite is opened with `mode=ro` and `PRAGMA query_only=ON`; the HTTP middleware rejects all writes and blocks raw data and administration routes. Advanced analysis executes on the server and returns computed results instead of sending the raw event collection to the browser. Production caches at most 16 advanced aggregate responses and 12 dashboard statistics responses keyed by the immutable database file revision; the caches do not contain raw event collections. The production database and source exports must never be committed. A reverse proxy should enforce rate limits and HTTPS. Only publish data you intend visitors to see.

Playlist display names normalize Unicode, spacing, underscores and common acronyms while preserving emoji grapheme clusters. Original filename stems remain the import identities. Exportify cannot reliably recover the original Spotify title capitalization or omitted characters; the formatting is best effort.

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
    app/static/           Shared UI, local parsers and temporary memory adapter
    scripts/build_static.py  Static site builder
    tests/                Small synthetic integration test suite
    .github/workflows/    Continuous integration
    compose.yaml          Local Docker setup

## Roadmap

- [x] Custom PNG/CSV listening recaps, global archive search, optional album art and matched release decades.
- [x] Synthetic 1M-event recap/search regression and expanded responsive browser checks.

- [x] Local CSV/ZIP and extended-history imports.
- [x] Core charts, rankings, records and playlist exploration.
- [ ] Validate compatibility with real extended-history exports and more schema variants.
- [x] Cross-reference track membership and listening time; add sessions, streaks and discovery.
- [x] Playlist comparisons, library breakdowns and ISRC recording groups.
- [x] Background processing, bounded cache and optional manual backups.
- [ ] Validate performance with a real large extended history and refine memory consumption if needed.
- [x] Temporary browser demo and read-only owner archive.
- [x] Redesigned interface, English/French language switch and responsive layout.
- [ ] Final visual review and accessibility audit.
- [ ] Public deployment and stable v1.0.

Contributions: small pull requests are welcome. Use synthetic fixtures, describe the behavior change and run the tests before submitting. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE). Not affiliated with, endorsed by or sponsored by Spotify. Spotify and Spotify Wrapped are trademarks of their respective owners.

## Custom playlist display names

In DEV, open a playlist and use **Playlist display name**. The original filename stem remains its import identity. Names can be reset and are preserved in an explicitly downloaded session backup, but are never persisted automatically. Re-importing the same source does not erase its label.

For PROD, stop the public service and supply an owner-only UTF-8 JSON object mapping original filename stems to display names, e.g. `{"my__playlist":"My Playlist","other":null}`. Run `python -m app.admin --db data/archive.sqlite3 --playlist-labels /private/path/labels.json` before restarting the service. Unknown sources fail the label transaction; null resets a label. The CLI also migrates the database schema. Visitors have no rename endpoint.

Playlist tracks link to the global search detail (album artwork remains opt-in). The listening calendar has a single keyboard tab stop; arrow keys navigate days/weeks and Home/End jump to the beginning/end of the year.

## Import progress and resource limits

The DEV importer reports the selected file, ZIP member, and processed history record count; duplicate, excluded and new events are reported separately. History normalization and SHA-256 use batches of 512 after JSON parsing, retaining only new events in a per-member staging map before committing them. ZIP decompression fills a single declared-size output buffer. This reduces intermediate allocations, but still requires the JSON member and the complete session archive to fit in memory; it is not a streaming JSON parser or an out-of-core database. Extract oversized archives and import smaller members individually. The 150 MiB compressed/input and 600 MiB total declared ZIP extraction limits remain in place.

The app sets a restrictive Content Security Policy (same-origin scripts/workers and requests, opt-in Spotify CDN images, inline styles only for charts and layout), no-referrer and a local SVG favicon. PROD also sets anti-framing, MIME-sniffing and permissions headers. These are defense-in-depth, not a penetration-test certification. For static hosting configure equivalent response headers including frame-ancestors at your host; meta CSP cannot enforce frame-ancestors. No Spotify API integration is required.

## Cross-edition validation and benchmarks

CI compares DEV's actual memory API against PROD's actual HTTP API on shared synthetic exports, including calendar boundaries, Unicode, duplicate imports, zero-duration events, literal playlist search and advanced analytics. Dashboard ranking ties use deterministic UTF-16 name/key ordering; dates exposed by PROD are normalized to millisecond UTC strings. Existing ordinary event fingerprints are not migrated between editions; historical Python and JavaScript fingerprint formats are independent. This is a regression fixture, not proof of universal equivalence for all possible export formats.

Run `node tests/benchmark-import.mjs 100000` for a quick measurement or `node tests/benchmark-import.mjs 1000000` for the full CI import benchmark. The script generates JSON chunks of up to 25,000 records, actually imports and hashes them, repeats the first chunk, then computes dashboard totals. It reports input bytes, timings, baseline, retained and peak process RSS (Linux runner units). It does not measure browser memory or real Spotify files, and peak RSS includes fixture generation. Browser smoke also checks shared palette contrast and skip-link navigation; full accessibility conformance requires further review.

## Expanded feature roadmap (pre-1.0)

- **0.7.10 — Listening exploration:** inclusive global start/end dates (intersection with year; comparison/recap pages retain their own dates), private DEV chronological journal, explicitly fictional isolated demo, diversity/concentration, monthly summary table, replay intervals/consecutive repeats, shuffle coverage, cumulative time thresholds.
- **0.7.11 — Playlist archive:** implemented dated snapshots, explicit source identity, additions/removals/order changes, snapshot comparisons, backup and SQLite migrations. No invented past snapshots from surviving tracks.
- **0.7.12 — Advanced comparisons:** implemented multi-artist ranking/share chart and device/platform distribution (retain only necessary platform labels, never device identifiers; old imports may lack platform metadata).
- **0.7.13 — Historical reporting:** implemented manually entered official Wrapped top lists and complete downloadable report, with provenance separated from computed listening history.
- **0.7.14 — Final pre-data refinement:** interactive monthly calendar, true calendar distances and gaps on timeline charts, obsolete IndexedDB adapter removed, million-event import benchmark.
- **0.8:** real extended-history compatibility, correctness, reimport and memory/load validation. **0.9:** final visual/UX/accessibility review with real data. **1.0:** stable release and documentation.

Listening insights use positive-duration events and the selected local date range. Artist shares measure time concentration, not genre diversity. Effective artist count is the reciprocal of the sum of squared shares. Repeat gaps use playback end timestamps, including earlier observations outside the period. Consecutive repeats count adjacent positive events within the selection, not proven repeat-mode usage. Monthly summaries include observed months only. Shuffle is calculated over known boolean flags with unknown counts separate. The journal includes zero-duration events but only exists in temporary DEV; the public server rejects it. The fictional demo must start from an empty session, is clearly labelled, blocks personal imports and personal backup exports until cleared, and is never shipped as user history. No Spotify API or playlist artwork integration.

## Playlist history

Open a collection and choose **Playlist history**. Each changed ordered sequence of track occurrences is stored as a numbered observation. Identical adjacent sequences do not create a new version; changes to title/artist metadata alone do not create one when the URI remains identical. The source key is the original filename stem, not the custom display name. Different stems remain separate collections. A later return to an earlier sequence is a new observation.

Compare any two recorded versions in either direction. Added/removed counts include duplicate occurrences. Shared occurrences are matched by URI (or exact artist/title if URI is absent) and occurrence ordinal; reordered counts measure changed positions in the relative sequence of shared occurrences, so insertion alone does not count as a reorder. With duplicate identical tracks the actual moved physical occurrence cannot be identified. Search and paging apply to the selected change list, not the totals. Versions retain compact track identity/title/artist, not full historical metadata or artwork. The timestamp is the import observation in UTC, not the original playlist modification time. Older collections have an unknown-date baseline when first reimported; no history is inferred from addition dates. No playlist cover or Spotify integration.

DEV stores history only in memory and includes it in explicit backups (format v2, v1 accepted). PROD uses an additive SQLite table initialized by the offline admin command. Existing databases can still be read before migration, but show no snapshots. Keep the public service stopped when updating its database. History in PROD is publicly visible, including removed titles; do not publish collections whose history you want private. Full historical sequences use additional memory/disk space proportional to the number and size of changed observations.

## Multi-artist comparison and platforms

Rankings → Compare artists: select up to six artists across up to 100 calendar years, search the catalog, and switch between full annual rank, listening-time share and listening duration. Rank uses the selected time/event metric and includes every heard artist, not only the selection. Missing years remain gaps; an unheard artist in an observed year has zero time/share but no rank. CSV includes raw durations and shares. Boundary years may be partial.

Listening → Listening insights shows time and positive-duration events by broad platform category. The import maps the Spotify platform string to an allowlisted category (Android, iOS, Windows, macOS, Linux, web, speaker, TV, console, other). Missing strings are unknown, unrecognized strings are other. This is a conservative heuristic, not device identification; raw platform strings, IDs and user agents are not retained. Existing event fingerprints remain unchanged. Reimport the original exports to fill missing categories where the existing fingerprint matches. Legacy SQLite schemas and old backups remain readable with unknown platforms. No Spotify API.

## Official Wrapped and full reports

The Official Wrapped archive stores manually transcribed annual lists (up to 10 ordered entries each for artists, tracks and albums), independently of existing official minute totals and computed listening metrics. Missing ranks stay missing. Use the private editor in DEV/admin or the offline owner command in PROD: `python -m app.admin --db data/archive.sqlite3 --wrapped-details /private/wrapped.json`. The JSON is an array, e.g. `[{"year":2024,"artists":[{"name":"Artist"}],"tracks":[{"name":"Song","artist":"Artist"}]}]`. Existing minute totals are edited independently with `--wrapped 2024=1234`. No official values are inferred or fetched. Old backups and database schemas remain readable; optional wrapped_details are included in session backups. PROD visitors can read but cannot edit.

Music recap → Download complete report exports a standalone printable HTML document for the selected inclusive dates/time zone, with top 25 artists/tracks/albums, totals, sessions, records, monthly summaries, diversity, replay, milestones, shuffle, platforms, countries, release decades and separate official Wrapped figures for intersecting years. The HTML has no scripts or external assets; open it in a browser and use Print → Save as PDF if desired. All user strings are escaped. Demo reports are marked fictional. This does not export raw event timestamps, full playlist membership or every individual analysis. No Spotify API.

## Monthly calendar and final pre-data checks

Listening → Monthly calendar shows a Monday-first month grid, keyboard navigation, daily recorded duration and monthly totals, discoveries and leading artist/track. The calendar intersects the global year/date filters with the first and last observed event in the selected time zone. Days outside those bounds are unavailable; inside the bounds, zero positive recorded listening cannot distinguish silence from missing source data. The existing annual heatmap remains available. Time-series charts position observations according to their real month/year distances and break lines across missing observations; no missing data is interpolated, including reconstructed playlist growth.

The obsolete, unused IndexedDB adapter has been removed. The active DEV worker remains entirely memory-backed. CI now runs the actual million-event chunked JSON import benchmark (not merely aggregation) in addition to the existing shared DEV/PROD fixtures and Chromium checks. Synthetic data has limited artist/track cardinality, and the Node RSS measurement includes fixture generation; it does not establish real-browser or mobile memory limits. The next milestone is validation with real extended-history exports, followed by visual review and the stable release.

## Pre-data hardening (0.7.15)

The public service bounds concurrent expensive computations to two per process (cache hits can be served without occupying slots). Oversized query strings and invalid playlist parameters are rejected. The admin HTTP preview rejects foreign Origin headers; it still has no authentication and must never be exposed publicly. Production container uses UID/GID 10001, read-only root and data mounts, no Linux capabilities, no-new-privileges and a bounded temporary filesystem. Ensure the prepared database and its directory are readable/traversable by UID 10001 without making private exports world-readable. Run owner ingestion on the host while the service is stopped. An anonymous temporary file stages the compact JSON input to Node for advanced server analytics; it is automatically closed, and no raw data is returned by that endpoint. The 512 MiB container tmpfs is a deliberate limit; exceptionally large server analysis inputs may need a larger private temporary filesystem. Set reverse-proxy rate, connection and request-body limits before public use. Aggregate queries and playlist history can still reveal detailed personal activity; the public mode is not anonymization.

DEV interns common metadata strings in a bounded pool and uses flat SHA-256 hex identifiers, without changing fingerprints. PROD inserts history in 2,048-record batches; both still parse individual JSON members in memory. The existing CI runs PyPA pip-audit against resolved Python runtime requirements and checks dependency consistency. It checks known Python package advisories, not container OS/Node CVEs or unknown vulnerabilities. No separate scheduled audit or automatic dependency update is enabled. CI includes a non-root read-only Docker smoke and actual offline admin CLI test. This is a defensive code review and synthetic validation, not an external penetration test or a guarantee of production capacity.

The dependency scan found known Starlette advisories with the old FastAPI dependency range. The runtime now pins FastAPI 0.163.2 (GHSA-f56c-v883-vx8r fix) and Starlette 1.10.0; the CI rechecks the resolved dependency set and runtime behavior.

## Bounded imports and hot-path refinement (0.7.16)

Both editions reject supported ZIP members declaring more than 150 MiB before extraction, in addition to the existing 600 MiB total and 150 MiB archive limits. Split oversized individual JSON/CSV files into valid smaller exports before importing. DEV promotes cache hits to the most-recent position and iterates stored events directly for statistics; PROD avoids a per-row Python search callback when no playlist search is requested. The CI checkout does not persist Git credentials. Synthetic regressions cover oversized ZIP declarations and unfiltered/paginated results. No real data or deployment changes.

## Large-history processing (0.7.17)

DEV scans a JSON member for batch boundaries and parses at most 512 top-level records at once; the original text and staged normalized records still remain in RAM. PROD decodes ordinary UTF-8 JSON one top-level record at a time, preserving the existing SQLite savepoint rollback and fingerprints. Legacy UTF-16/32 members retain the bounded whole-array compatibility path. Analysis accepts event iterators for single-pass operations; chronological calculations avoid redundant sorts on ordered data. DEV journal reuses a lazily sorted reference index (invalidated when new history is imported or cleared) and returns only the requested page. The production stats top-100 selection uses a bounded heap. CI exercises two million actually imported synthetic events including UTC/Tokyo statistics, journal pagination and insights. This is not a mobile capacity guarantee or streaming decompression of arbitrary-sized files. The benchmark accepts up to five million events for manual testing on adequately sized hosts; archive/member limits remain unchanged.

## Production capacity and request isolation (0.7.18)

The Python-to-Node bridge now streams normalized NDJSON through a pipe rather than storing the entire analysis input in the container's temporary filesystem. Node retains parsed events for calculations requiring the archive in memory; its heap is bounded (default 1536 MiB, configurable via MUSIC_ARCHIVE_NODE_HEAP_MIB from 256 to 8192). The child deadline is 60 seconds including transmission, output is limited to 32 MiB, and the subprocess is killed/reaped on failure. Two computation slots remain per process; concurrent identical cache misses return 503 with Retry-After rather than duplicating computation. LRU aggregate caches have approximate serialized-size budgets (8 MiB analysis, 4 MiB stats, 2 MiB playlists) as well as entry limits. Admin JSON body limits are enforced on received chunks, not just Content-Length. Unexpected HTTP 500 responses retain security headers and omit exception details. CI now runs an actual two-million-event PROD ingestion, SQLite stats and Node insights benchmark in addition to DEV. Linux parent/child RSS peaks are reported separately, not summed. Public results are intentionally detailed: a visitor can infer individual activity from narrow date filters, timestamps, low-count aggregates or playlist snapshots. The mode is not private or anonymized. Do not publish until visible fields and data are reviewed. TLS/rate limiting and branch protection still require deployment/repository settings.

## Portable large backups, timezone hot path and container audit (0.7.19)

Portable backup format remains JSON v2 (v1 accepted), with a 600 MiB total limit. Export constructs small Blob chunks rather than one giant string. Restore incrementally decodes UTF-8 and validates each top-level array record; one record is limited to 150 Mi characters and duplicate top-level keys are rejected. The session is only replaced after full validation, including snapshot references, and the staged event map becomes the active store without rebuilding it. Existing and staged sessions may coexist during validation, so restoring on a low-memory device still needs care. CI adds a 500,000-event backup/restore roundtrip. Shared local timezone conversion uses verified compact Intl formatting with a formatToParts fallback, preserving IANA conversion and DST boundaries. Tables can receive keyboard focus for horizontal scrolling and new server resource-limit messages are localized. Container OS/package inventory uses the official Grype v0.122.1 Linux amd64 release binary with pinned SHA-256, scans the locally built image archive, and reports findings without automatically failing on vulnerability severity; scanner errors still fail CI. Review findings before deployment. No real data is shipped.

## Indexed query scopes and reproducible CI (0.7.20)

PROD stats use indexed UTC candidate bounds for selected dates/years, followed by exact local-date filtering. Global available years and coverage are independently recovered by indexed seeks and exact checks at UTC year boundaries. Entity queries stream only matching candidates (including unknown metadata and missing URI identities) and the shared engine still performs exact identity matching. An additive artist/album index accelerates selective queries at the cost of additional database space and ingestion work; initialize or migrate offline with the owner CLI. Playlist-only search skips unnecessary history, while decades and chronological queries safely narrow future events where possible. CI benchmarks a filtered year and an entity lookup, pins the existing GitHub Actions to immutable commit SHAs, and offers a manual 5-million-event stress option in the existing workflow (default remains two million). The manual option is not a capacity claim until it has actually succeeded. The public service remains read-only and the production data remains offline until publication is explicitly chosen.

## Music research (0.7.21)

The Research page adds data quality/coverage, current collection vs positive-duration history, selected-playlist overlap, non-merging track-identity candidates, observed rediscoveries and a same-calendar-day time machine. Both editions use one shared engine. See [the research methodology and roadmap](docs/music-research.md). These are observations over supplied files, not proof of complete history, actual discovery, confirmed recording equivalence, or playlist ancestry. The new views use all imported observations and explicitly selected controls instead of global filters. Public PROD still intentionally exposes aggregate personal listening details; review before publishing.

## Musical eras, DNA and chaos (0.7.22)

The Research page adds three evidence-based views: monthly artist-share segmentation, annual artist profiles and explicitly defined playlist/observed-session transitions. Thresholds, exclusions, known-metadata denominators and missing periods are documented in [the research methodology](docs/music-research.md). No genre or language is inferred; no actual playback queue, true discovery date or confirmed era is reconstructed. No new persistence or dependencies.

## Research refinements (0.7.23)

Detected eras include representative tracks ranked by observed duration; fixed three-month gradual-drift signals require two moderate monthly shifts and a net redistribution of at least 60%. Directional playlist overlap and monthly changes have accessible meter views. Playlist history includes distinct-identity retention, disappearance and return across recorded snapshots, not proof of uninterrupted retention. Worker lifecycle guards prevent late events from an abandoned worker affecting a new session. See the research methodology.

## Streamed research and runtime reduction (0.7.24)

Quality, collection listening, time machine and artist profiles now aggregate NDJSON records as they arrive in the production Node child. Archaeology and musical chaos also stream when the trusted SQLite source guarantees chronological order; the CLI checks monotonic timestamps. DEV and legacy JSON use the same reducers, with chronological sorting only when needed. This removes the full array of parsed history records for these analyses; aggregate maps still scale with unique identities and observed month/artist pairs. CI benchmarks these endpoints on real synthetic SQLite ingestion. The container copies only the official Node 22 binary, rather than a distribution Node package and its dependency tree. The current runtime aligns both official Node and Python images on Alpine 3.24; see [runtime security](docs/runtime-security.md). Image tags remain mutable; Grype inventory must be reviewed for residual findings. Offline administration verifies checkpoint and journal mode before reporting readiness.

## Explicit owner research annotations (0.7.25)

DEV can name a detected era by exact timezone/month boundaries and record an explicit owner judgment about two displayed candidate identities. Reviews never merge tracks or change calculated metrics. Annotations live only in worker RAM, can be explicitly exported/imported as a versioned JSON document, and are included in optional local backups. PROD reads only annotations explicitly imported offline using `python -m app.admin --db path/to/archive.sqlite3 --research-notes path/to/notes.json`; this replaces the existing annotations. **Every imported annotation is public in PROD**, so review the JSON first. No automatic export or network integration. The file is capped at 1 MiB and 2,000 records; old DBs without the additive table return empty annotations. Era labels do not silently migrate when segmentation or timezone changes. Older backup readers ignore the optional notes field.

## Sourced musical classifications (0.7.26)

Optional owner-supplied exact-track classifications (genre, subgenre, language) extend research annotations without any API dependency. One label and explicit source per identity/dimension; no inferred labels, no transfer between candidate versions or artists. The classification view reports coverage, weight shares among known and all records, annual profiles, and transitions in playlist or observed listening order. The same chronological exclusions as Musical Chaos apply. Source claims are owner-supplied, not verified automatically. Older notes files without classifications remain valid; all explicitly published notes are public in PROD.

## Listening lifecycle and streamed core insights (0.7.27)

New listening lifecycle view: first observed year, later observations, annual new/returning identities and listening share, second-observation delay and 7/30/90/365-day return cohorts. A full follow-up window before the archive's last positive observation is required for the rate denominator; missing history remains unknown. Core history and insights also stream ordered SQLite records into shared reducers, avoiding a full event array in production. Threshold and monthly top selection avoid repeated allocations. Benchmarks cover the new lifecycle endpoints.

## High-cardinality scale and shared chronological order (0.7.28)

DEV keeps at most one sorted event-reference index, switching between stable chronological order and descending journal order with its existing tie rule. New imports and session resets invalidate it. Multiple chronological analyses reuse the same references. The normal CI still verifies 2M events and now imports 24 collections of 10k rows each for genealogy/candidate/retention tests. A dedicated High-cardinality scale workflow exercises 5M events with 100k distinct tracks and 10k distinct artists (DEV and PROD), called by CI on every pull request or a 5M manual CI dispatch, and still available as a standalone manual workflow. The required `checks` job fails closed unless regular tests, security, and all applicable scale jobs succeed; ordinary main pushes retain the 2M suite. Results must be read from the workflow; this is not a guarantee for all devices or real archives.

## Packed internal analysis transport (0.7.29)

SQLite analysis rows travel to the Node subprocess as fixed-width JSON arrays in batches of at most 256 records, eliminating repeated property names and millions of per-row writes. The child validates batch shape and chronological order and reconstructs the same normalized records. Legacy object NDJSON and JSON inputs remain supported; this is internal transport, not a change to public APIs, backup formats, or SQLite data. CI compares both encodings and exercises batch boundaries and malformed input. Performance improvements must be assessed from benchmark logs rather than assumed.

## Compressed portable backups (0.7.30)

DEV optionally exports a gzip-compressed copy of the same version-2 JSON backup (`.json.gz`). Browser-native compression is streamed from bounded serialization chunks; no complete uncompressed JSON Blob is created. Restore detects gzip by magic bytes, not extension, and streams decompression through the existing transactional validator. Compressed input/output remains limited to 600 MiB and expanded content to 2 GiB; individual parser values retain their existing limit. Plain JSON compatibility is unchanged. The compressed Blob and restored event store still require memory; large restores may exceed device capacity, particularly when replacing a populated session. Compression is not encryption. The regular CI tests a 500k-event compressed roundtrip; five-million-event backup capacity is not yet established by that test. Keep original exports.

## Container release gate and resource policy (0.7.31)

CI now parses the scanner's JSON inventory and fails on every critical match and every high-severity match with a known fix (`fix.state=fixed`). It still reports residual high findings, including unpatched or unknown states; a green gate does not certify an image as secure. Invalid scan results fail closed. The Compose deployment uses one concurrent expensive calculation by default to reduce peak memory pressure; `MUSIC_ARCHIVE_ANALYSIS_SLOTS` accepts 1–4 (standalone default 2). This is not a total memory ceiling; select heap/concurrency limits for the host. Container Uvicorn disables access logs (which may contain query strings with listening entities) and the Server header. Reverse-proxy access logs require separate configuration. Review residual vulnerabilities, TLS, rate limiting and all public fields before deployment.

## Large classification catalogs and backup stress (0.7.32)

The earlier 2,000 combined annotation limit is superseded by a 2,000 manual era/review limit plus 60,000 exact-identity classifications, with a shared 16 MiB serialized notes limit. This accommodates three dimensions for a 10k-track collection subject to source-string sizes. Older version-1 notes remain valid; older app releases will reject oversized newer files. Public annotation projections reduce unnecessary response transfers for era/review pages, but all published notes remain public and validation still reads the complete bounded notes record. The high-cardinality workflow adds a fresh-session gzip backup/restore at 5M events, while regular CI continues to exercise a populated-session replacement at 500k. A fresh restore is not a guarantee that replacing an existing 5M-event session fits in the same memory.

## Research page-block caching (0.7.33)

The public page size remains 50. For collection listening, archaeology, profiles, classifications, lifecycle and time machine, DEV and PROD can cache up to 200 aggregate rows per query block and return 50-row projections without rescanning history for adjacent pages. Non-aligned offsets crossing a block boundary fall back to an exact 50-row calculation. The internal size is not exposed as a query option; existing cache entry/byte budgets and archive invalidation remain in effect. Candidate groups are deliberately excluded because their nested rows may be large. Tests verify page parity, invalidation and actual server cache reuse.

## Bounded DEV cache and read reuse (0.7.34)

DEV's six-entry LRU now also uses an 8 MiB conservative serialized-size estimate (three bytes per JSON UTF-16 code unit), skipping oversized results rather than retaining them. This is not a heap limit. PROD UI coalesces concurrent identical default-options read requests only, releasing promises after success or failure; no local mutations or personal imports are coalesced. General SQLite statistics no longer impose chronological traversal on order-independent aggregates, and unpack fixed-width rows directly. Tests verify cache eviction, rejected-read recovery and storage-order-independent statistics. Benchmark logs establish actual performance.

## Bulk classifications (0.7.35)

DEV classifications accept an explicit UTF-8 CSV with exactly four named columns `identity,dimension,label,source` (any order; standard comma-separated quoting). Download the empty template from Music research → classifications. Each record must have an exact track identity, one of `genre`, `subgenre`, `language`, a nonempty label and source. Import validates the complete batch in the worker and merges by exact identity/dimension, replacing matched entries, preserving unrelated notes, reporting added/updated/unchanged counts and invalidating cached analysis. Duplicate pairs or malformed records reject the whole batch; no inferred classifications. Limits remain 60k classifications and 16 MiB notes. PROD stays read-only: export the validated JSON and explicitly import offline if you intend it to be public.

## Listening concentration (0.7.36)

Research measures how observed positive-duration music listening is distributed across exact tracks or known artists, weighted by elapsed listening milliseconds or positive events. Global and local-year summaries include top 1/5/10/25% identity shares (ceil to whole identities), top ten identity share, counts needed to reach 50% and 80% of known weight, reciprocal Simpson concentration, normalized Shannon entropy and Gini. Artist coverage is known weight / all positive music weight, not assumed complete. No inference of global popularity or genres. The shared reducer streams PROD events and uses maps of observed identities and year memberships, sorted once per summary. CI benchmarks the endpoint and checks reference calculations and edition parity.

## Streamed legacy analytics (0.7.37)

Entity details, ranking comparison/history, multi-artist rankings, search, recap and listening decades now use the same generator reducers in DEV and the PROD NDJSON child. This removes the full parsed event array for these seven analysis routes. Catalog and per-year ranking maps still grow with distinct identities and observed years; this is not a universal constant-memory guarantee. Existing input chronology and public result semantics are preserved. Empty selections, invalid parameters, both internal encodings and production ranking/recap load are covered in CI.

## Playlist diversity comparison (0.7.38)

A sortable, searchable comparison of current playlists reports music entry count, distinct identities, repeated entries within each playlist, known artist-credit coverage, effective artist credits and normalized entropy, dominant artist credit, known album-release decade count/coverage and local URI entries. Raw artist credits are retained; verified Spotify IDs group equivalent credits for analysis (multi-artist credits are not split into individuals). Weights are playlist entries, not listening time; missing credits are excluded from distribution denominators. Empty distributions are unknown. All calculations use a single pass per collection plus sorting the collection summaries; no all-pairs track comparison. The page cache and 240k-entry collection benchmark cover this view.

## Scoped collection loading (0.7.39)

PROD loads only the exact playlist IDs needed by single-collection library/candidate/listening comparisons, two-playlist comparisons and playlist-mode classification/chaos. Queries that require the full library, such as genealogy and listening-mode release mapping, still load it. Playlist-only search avoids reading track rows; empty search skips both data sources. Exact ID matching and legacy invalid-library-ID fallback are preserved. Notes validation runs inside the computation slot. Library aggregation no longer creates a whole-library flattened array. Tests verify actual source scope and API behavior.

## DEV-first calendar and metric reuse (0.7.40)

General DEV statistics compute both duration and positive-event-count top lists in one scan, cache by identical filter scope and invalidate on archive mutation. Top 100 uses a bounded heap rather than sorting every identity, preserving deterministic ties. Hot-loop aggregation avoids redundant map writes and reuses the most recent composite album key. The shared clock uses a fixed UTC+09:00 conversion only for Asia/Tokyo in the historical interval 1970–2026 (IANA tzdb `asia`, Japan daylight-saving rules ended in 1951; source https://data.iana.org/time-zones/tzdb/asia). Runtime sample checks fall back to Intl if inconsistent; all other time zones, older and later dates use Intl. No change to stored UTC timestamps. DEV benchmark now includes Paris and a cached Tokyo metric switch, at 2M and 5M events. Results are measured in CI, not guaranteed device timings.

## Cooperative DEV prefetch (0.7.41)

After a successful eligible view has been displayed for one second, DEV can opportunistically warm up to three likely analysis requests in the existing worker. Quality, concentration, listening insights and unscoped listening history are the only supported speculative reducers. Work advances in slices of at most 2,048 events and a soft 6ms processing budget, yielding to queued foreground messages. Starting a foreground request or hiding/navigating the page cancels pending speculation. Initial/final reducer operations and message delivery are not hard real-time bounded. No extra event store, speculative sort, persistent storage, or network calls. Quality is allowed through 5M events with at most 50k playlist entries; other warmups are limited to 250k events. Chronological reducers reuse an existing sorted index or abandon speculation on unordered input. Speculation skips known low-memory/low-core devices, does not evict cached foreground results, and stores only completed results within the existing six-entry/8MiB estimated cache budget. Imports and edits invalidate the cache; current-page calculations take priority. These conservative limits intentionally trade hit rate for responsiveness. No guaranteed immediate navigation; a cold view may still calculate normally.

## DEV import hot path (0.7.42)

Canonical UTC ISO timestamps are validated directly against Gregorian calendar and time-field constraints, returning the original normalized string when possible. The existing Date-based path remains for offsets, unusual timestamps and other valid legacy formats. SHA-256 identity input and output are unchanged; reduce transient object copies and duplicate-map lookups. A same-run timestamp microbenchmark compares the previous and current normalization, alongside the full 2M/5M import benchmark. The microbenchmark is not an end-to-end import speedup guarantee. Prefetched cache entries remain lower eviction priority until requested. Exact legacy parser equivalence, leap years, boundary times, fingerprint compatibility and speculative-cache promotion are covered by regression tests.

## Compact DEV event identities (0.7.43)

The private DEV store packs each SHA-256 identity into 32 Latin-1 code units rather than retaining a 64-character hexadecimal string. The stored event and map share the packed key; the full lowercase hex identity is reconstructed for backup serialization and exact lookups. Journal timestamp ties compare packed keys in the same order as hexadecimal IDs. DEV import staging receives packed digests directly from Web Crypto, avoiding hexadecimal round trips; public parser/backup helpers retain the original ordinary event shape; restore validates directly into a new compact store before atomic replacement. No fingerprint truncation, schema migration, persistent storage, or change to portable JSON/GZIP. Actual JS heap savings depend on engine representation; CI measures isolated 500k-event legacy/compact stores in separate processes and repeats the full scale suite. This is a conservative intermediate step, not yet a columnar event store.

## Chronological streaming and journal access (0.7.44)

DEV tracks whether imported insertion order is nondecreasing by normalized UTC timestamp. Ordered archives stream directly through chronological reducers without allocating or rescanning a full reference array. Unordered archives retain a stable sorted index; reset/import/restore semantics preserve the order guarantee. The unfiltered journal reads only the requested 50-row slice from its descending index after validating filters/time zone; filtered queries retain the full exact scan. Tokyo's established 1970–2026 fixed-offset path reuses calendar-day validation and next-day conversion, with Intl fallback for other inputs. CI checks ordered/unordered parity, restore, journal paging and large-scale timings. The first journal view can still require a sort; no universal instant result is implied.

## DEV foreground read coalescing (0.7.45)

Concurrent identical default-options statistics, analyses and selected metadata reads share one worker request, with canonical query order. Imports, writes and session clears are strict ordering barriers; pending reads from before the barrier cannot satisfy later reads. Backups and explicit options/progress calls never share. Worker failure, session discard and request completion release shared promises. This avoids redundant computations and structured-clone transfers when views request the same data simultaneously, without persisting user data. Already executing distinct foreground computations are not preempted.

## DEV hybrid history parsing (0.7.46)

History members up to 8 Mi UTF-16 code units use native JSON parsing once, releasing raw records in batches of 512; larger members retain the bounded scanner. Full SHA-256 identity, file-level atomicity and privacy filtering are unchanged. CI compares the native and bounded paths on identical synthetic input and exercises the 2M/5M import and analytics suites. Browser performance depends on the device; no fixed speedup is promised.

## DEV exact history member reimport (0.7.47)

A session-local LRU of at most 256 successful history member summaries uses full SHA-256 of validated member bytes (up to 16 MiB). Identical JSON members, including ZIP members after length and CRC validation, reuse exact eligible/excluded counts, preserving the analytics cache. Changed bytes, larger members and evicted entries take the normal parser/deduplication path. Clear and successful restore reset the index; no filenames, raw file contents or summaries persist beyond the worker session. CI compares byte-identical and changed-byte reimports.

## DEV import clock and owned history rows (0.7.48)

Imports and backup restore display a monotonic elapsed timer, actual worker progress when available, and an indeterminate dashboard refresh phase. The clock stops on completion or error and reports the total elapsed time. No fake percentage or ETA is displayed. The worker's fresh normalized history rows are filled with their final full SHA-256 digest rather than copied again; public fingerprint inputs are not mutated. Tests compare both row paths and the browser clock during a deliberately delayed worker response.

## DEV reusable UTF-8 fingerprint buffer (0.7.49)

History imports reuse a private 4 KiB UTF-8 encoding buffer for ordinary event identities, relying on Web Crypto's synchronous input snapshot at digest invocation. Long or unsupported inputs use the original encoding path. No cryptographic algorithm, event identifier, backup or privacy boundary changes. Node and real Chromium tests cover mixed-length concurrent inputs, Unicode and fallback. CI alternates both encoding paths on identical input to measure the tradeoff.

## DEV stats hot path (0.7.50)

Reuse local-day metadata for consecutive events without assuming chronology, changing time-zone rules or regrouping numeric sums. Avoid redundant name comparisons and unfiltered playlist array copies. Tests compare ordered, reverse and interleaved histories across UTC and IANA zones and both ranking metrics. CI records same-run timings.

## DEV ZIP streaming (0.7.51)

Raw DEFLATE reads bounded 64 KiB views of the worker-owned archive instead of creating a compressed Blob copy. CRC32 is accumulated during extraction and length and checksum still gate every member before import. Oversized, truncated, corrupt and unsupported members remain rejected. CI compares the previous Blob path and the streaming path on identical input.

## DEV CSV row projection (0.7.52)

Playlist and saved-album imports project directly from each parsed CSV row using a precomputed header-index plan. They no longer retain a complete intermediate raw table or allocate an object for every ignored column. Existing alias priority, duplicate-header behavior, quoting and malformed CSV rejection are preserved. CI compares 100,000-entry reference and projected paths.

## DEV import stage diagnostics (0.7.53)

Opt-in internal diagnostics measure source setup, parsing, normalization, encoding/digest and staging separately. CI compares bounded 128–2048-record batches on the same input and runner, preserving exact identifiers and progress. Production retains the existing 512-record batch and does not collect timing data. No user data or timing telemetry is sent anywhere.

## DEV compact staging (0.7.54)

Normalize directly into private compact event rows, fill their full SHA-256 digest, validate the entire staging map, then transfer row ownership to the session archive. The first nonempty import can adopt the staging map; subsequent imports reuse its row objects. Public fingerprint output and backup JSON remain unchanged. Tests cover duplicate/invalid staging, chronological order and exact serialized output.

## DEV joined digest batches (0.7.55)

Owned import rows join the existing Web Crypto digest promises once per bounded batch, then fill their full SHA-256 IDs synchronously. This removes one async wrapper and continuation per eligible event without changing the cryptographic primitive, order, duplicate counts or public fingerprint contract. CI compares both paths on the same runner.

## DEV prefetch promotion (0.7.56)

When a user requests the exact analysis already being cooperatively warmed, the worker takes ownership of that reducer and finishes it rather than repeating its completed steps. Matching uses the actual canonical cache key. Unrelated requests, writes and hidden tabs cancel speculation; errors or uncached results fall back to the ordinary exact read. No archive copy or persistent storage is introduced.

## PROD import hot path (0.7.57)

Owner imports use bounded native JSON parsing for members up to 8 Mi UTF-16-independent Python characters and retain incremental scanning for larger members. Strict UTF-8 decoding and legacy BOM handling remain intact. All-new SQLite insertion batches skip redundant platform enrichment updates; mixed batches retain legacy enrichment. Tests verify exact persisted identities and rollback on the forced scanner path.

## PROD shared ranking metrics (0.7.58)

The immutable PROD archive calculates both top-list ranking metrics from one SQLite scan, caches the common output once and returns only the requested metric. Switching between plays and listening time no longer requires another full scan while the scoped revision remains cached. The existing bounded cache, duplicate-miss protection and request validation remain in place. Local-day metadata is also reused inside the SQL statistics loop.

## DEV backup row reader (0.7.59)

Backup array elements contained in the current decoded UTF-8 chunk are parsed synchronously without extra resolved promises or fragment arrays. Cross-chunk values retain the original streaming parser and all byte/value limits. Arbitrary chunk boundary, Unicode, duplicate key and malformed JSON parity tests cover both paths. CI measures the same-run row reader speed and full 5M restore.

## DEV accurate finalization progress (0.7.60)

Imports now report actual validation and insertion counts after history parsing, an explicitly phase-local percentage, and measured average history records per second when at least one second has elapsed. The global elapsed clock remains independent. Cached no-op reimports do not invent insertion work. Progress observers cannot interrupt atomic store publication; there is no fabricated global ETA.

## DEV indexed UTC journal (0.7.61)

The existing descending canonical UTC history index now resolves date and year filters by binary search, then reads only the selected range. Unfiltered text search skips redundant time-zone conversion; non-UTC date filters retain exact IANA conversion. No extra index or retained search-result array. Parity tests cover ties, leap days, empty ranges and arbitrary pages; scale CI measures filtered journal navigation.

## DEV filtered journal page reuse (0.7.62)

Text searches and non-UTC date filters reuse a bounded 200-row result block across adjacent 50-row pages. UTC date-only and unfiltered queries retain direct index access. The ordinary result-cache byte ceiling and import invalidation remain in place; arbitrary crossing offsets get an exact page. No persistent search index or raw-data copy is introduced. Scale CI measures first and next filtered pages.

## DEV packed restore insertion (0.7.63)

Restore validates the public event schema and packs each full SHA-256 identity once for duplicate detection and direct compact-row insertion. No intermediate normalized event object or second hex conversion is needed. Plain-map restore remains compatible; malformed or duplicate backups still fail without replacing the active archive. Same-run insertion timings and complete 5M restore tests verify the change.

## DEV bounded ZIP lookahead (0.7.64)

While an eligible JSON member is being hashed, the worker may decompress at most one subsequent deflated member of up to 8 MiB. Current members above 16 MiB and larger next members remain sequential. Import and validation order, CRC checks, per-member atomicity and warnings are unchanged; extraction failures are settled immediately and handled when that member is reached. The same-run benchmark compares actual extraction plus hashing and exact IDs.

## DEV and PROD member-local platform normalization (0.7.65)

Repeated short platform strings reuse their last derived category within a history member. The full fingerprint input stays unchanged, raw strings are never interned into the archive, and long/non-string inputs retain the original classification semantics. Tests compare exact digests and categories in both editions, including mixed types and private fixture metadata. DEV CI measures the normalization phase with repeated platforms.

## DEV normalized Tokyo clock (0.7.66)

Statistics over validated archive rows reuse the last UTC hour's Tokyo day/hour within the existing verified 1970–2026 interval. Raw-input callers and all other time zones retain the checked conversion, including historical/future fallback. No change to import or restore validation. Same-run clock benchmarks and exact stats parity tests cover nonchronological data and interval boundaries.

## DEV indexed local-date journal (0.7.67)

Non-UTC date filters narrow candidates using the existing canonical UTC index and a conservative one-day margin, then still convert each candidate using the exact IANA clock. Calendar extremes and non-indexed sources retain the old full scan. No additional persistent index. Tests cover both DST changes, half/quarter-hour zones, year boundaries and arbitrary pagination; same-run benchmark compares the complete filtered response.

## DEV direct digest decoding (0.7.68)

Decode validated lowercase hexadecimal SHA-256 IDs directly into their 32 Latin-1 code units without 32 intermediate substring lookups. Explicit 64-character length checks reject malformed IDs consistently in both backup stores, including trailing line terminators. Existing canonical IDs remain bit-for-bit compatible. Same-run decoding benchmark and all-byte/malformed-ID tests cover the change.

## DEV prefetch failure isolation (0.7.69)

Speculative task keys are resolved only when a task actually exists. Key resolution and cancellation/cleanup failures cannot escape into the foreground request; state is detached before cleanup and stale scheduled callbacks are ignored. The ordinary request remains responsible for validation and errors. Deterministic failure and subsequent-promotion tests cover recovery. High-cardinality CI also triggers on worker, prefetch and cache changes.

## DEV semantic no-op import cache reuse (0.7.70)

A fully validated history member that adds no event and enriches no metadata preserves existing analytics caches even when its bytes differ from previous files. New rows and platform enrichment still invalidate results. Counts and warnings remain exact. Tests cover formatting, ignored fields, empty/excluded history, legacy metadata enrichment and new records; scale CI checks cached stats after a no-op import.

## DEV bounded metadata interning (0.7.71)

In addition to the existing 200,000-entry and 2,048-code-unit per-string limits, the metadata interning pool now admits at most 16 Mi UTF-16 code units of distinct string payload (up to about 32 MiB of UTF-16 character data, excluding JS object/map overhead). Values beyond the limit remain unchanged in their event rows. This limits extra retained metadata from diverse or rejected imports; it is not a cap on the entire archive heap. Tests cover independent budgets, Unicode, reset and exact fingerprint parity.

## DEV adjacent exact identity reuse (0.7.72)

Within an owned digest batch, consecutive events whose complete canonical identity strings are exactly equal share the same Web Crypto SHA-256 promise and packed output. Each input record still contributes to the original duplicate/excluded counts and ordering. No raw identity cache persists across batches. CI checks reference digest parity and compares unique and repeated fixtures separately; internal diagnostics count actual digest calls and reuses.

## Strict security report validation (0.7.73)

The container audit rejects unknown severity/fix-state labels and malformed fix-version lists rather than silently accepting a malformed report. Documented unknown values remain distinct from unrecognized labels; the existing policy still blocks critical and fixable high findings and reports residual findings. Scanner-controlled package and ID strings are JSON-escaped in logs. Tests cover malformed reports, recognized inventory states and control characters. The actual scanner must pass CI before merge.

## DEV adaptive import resource budget (0.7.74)

Browser capability hints select bounded native Web Crypto batches of 128, 256 or 512 records and native JSON thresholds of 1, 4 or 8 Mi UTF-16 code units. Low-resource hints disable ZIP lookahead, and missing hints retain the previous default. These are conservative resource choices, not a measured free-memory limit or guaranteed worker thread count. Imports retain a fixed budget for the full file, exact fingerprints, progress and member-level atomicity. CI compares the three profiles on identical fixtures; real low-resource browser performance still needs validation.

## Shared library counters (0.7.75)

DEV counts unique track/local URIs directly while traversing playlist memberships, skipping irrelevant URI sets and temporary filtered arrays. PROD computes both distinct URI counts and the membership count in one SQLite aggregate query using FILTER to exclude nonmatching rows before DISTINCT. The initial CASE-based variant was rejected after local timings showed a slowdown. Exact case-sensitive prefixes, null/empty values, duplicates and total membership semantics are retained. Comparative benchmarks use 250k synthetic entries; SQL timing must confirm whether the combined query is beneficial before treating it as a speedup.

## DEV library scalar reuse (0.7.76)

The worker retains four scalar library counts across history imports, ranking metrics and time scopes. Successful playlist replacement/import, demo loading, clear and restore invalidate the summary. No URI set or second archive is retained; saved albums and listening statistics remain independent. Direct aggregation callers retain the ordinary count path. Tests cover each mutation boundary and comparative eight-scope timings on 250k playlist entries.

## DEV history scope summaries (0.7.77)

Cache global UTC bounds and available local years for up to four time zones per archive revision. Subsequent filtered stats skip irrelevant UTC dates before IANA conversion, using a conservative one-day margin outside UTC and retaining exact filters, original iteration order and calendar-extreme fallback. New history, clear and restore invalidate summaries. No extra event index. Tests compare exact results and scope timings on identical fixtures.

## DEV local-day selection reuse (0.7.78)

Reuse the exact year and date filter decision for consecutive events sharing a local day. Convert the year only on a day change and extract the heatmap hour only for selected positive-duration events. Preserve original aggregate order, zero-duration counts and skip rate, all time zones, and the ordinary no-reuse path. Tests compare full results with ordered/unordered events and cached/global summaries; the benchmark compares day reuse with the per-event reference.

## Preproduction deployment rehearsal (0.7.79)

The runtime-security CI now exercises the real offline owner CLI twice on an existing synthetic archive, including a legacy schema migration, overlapping listening imports, changed playlists, snapshots, Wrapped details, saved albums and annotations. It builds the production image, runs the actual Compose service on a temporary loopback port with a read-only database, verifies public JSON and blocked routes, replaces the container and compares the full responses from the same DB. It checks the database SHA-256 and absence of journal files, and verifies a missing DB returns 503. No registry push, real data or public deployment. Run locally with `bash tests/docker_smoke.sh` after installing development dependencies, Node 22, Python 3.13 and Docker Compose. The rehearsal also compares the real final container against the native runtime on a bounded synthetic 100k-event workload. Production deployment still needs real host/reverse-proxy validation and a privately prepared archive.

## DEV playlist page reuse (0.7.80)

Cache monthly playlist growth across pages, searches and listening imports (16 entries, 1 MiB estimated JSON budget); clear it whenever the playlist collection changes or is restored. Filtered pages count every match while retaining only the requested page, not a full reference array. Exact pagination and mutation tests and comparative 100k-entry/20-page timings cover the change. Public response shape and legacy slice coercion are preserved.

## DEV filtered playlist page reuse (0.7.81)

Searches reuse a bounded block of up to 500 matching track references across adjacent pages (8 entries, 2 MiB estimated JSON). Queries crossing a block or using legacy noninteger offsets retain the exact direct path. The total match count stays exact. Current labels are projected separately, and collection replacement, restore and clear invalidate the blocks. CI compares public page responses and measures a 100k-entry collection.

## DEV chronological scope termination (0.7.82)

With a trusted history summary, canonical timestamps compare directly against coarse UTC date boundaries without slicing each date. An archive whose existing store tracks ascending chronological order stops at the upper bound; unordered histories retain exact scanning. No additional index or sort. Tests compare complete results across time zones and scopes, verify actual visited rows, and cover out-of-order append invalidation.

## DEV collection summary reuse (0.7.83)

Keep the original exact playlist summary algorithm; the initial single-traversal candidate was rejected because comparative CI measurements showed a slowdown. Identical content still uses exact sorted JSON signatures; no probabilistic equivalence. Keep a separate one-entry, 2 MiB estimated JSON cache across unrelated history imports, and invalidate on labels, playlist mutation, restore and clear. Tests cover duplicate and empty collections, label propagation and all invalidation boundaries; benchmark measures actual cache reuse after a history-only import on 100k memberships.

## DEV adaptive speculative resource limits (0.7.84)

Apply conservative device capability hints in the worker as well as the UI. Small-device profiles disable speculative analysis entirely; intermediate profiles use shorter cooperative slices and lower event/collection ceilings. Full foreground requests still use the ordinary exact algorithms with no new restriction. Missing hints retain existing defaults; this is not a heap measurement. Tests verify profile decisions, actual cooperative batches and exact foreground result parity.

## DEV chronological journal construction (0.7.85)

A verified chronological store builds its descending journal index by reversing the owned reference array and sorting only equal-timestamp runs by the complete packed digest. Small runs use in-place insertion; medium runs have a bounded temporary slice and large runs fall back to the exact full sort. Unordered archives use the ordinary comparator. Tests cover run thresholds, exact ties, source order and append invalidation; benchmarks compare unique and tied fixtures.

## DEV avoid doomed chronological speculation (0.7.86)

The worker rejects chronological prefetch when an out-of-order import has invalidated insertion order and no chronological index exists. This avoids a potentially long partial scan and temporary reducer allocations before the former order check could abort. Foreground requests still sort exactly; existing chronological indexes and unordered-independent reducers remain eligible. Tests cover append, index switching and exact foreground results. No additional retained cache or archive copy.

## DEV local journal interior range (0.7.87)

For a validated descending journal index within supported calendar bounds, binary-search both the padded candidate range and the guaranteed interior UTC dates. Interior dates need no local-day conversion: IANA offsets are less than one day. Text misses are discarded before boundary conversion. The original exact local scan remains the fallback at calendar extremes or without a trusted index. No extra retained index. Tests compare complete results with the prior indexed scan and benchmarks compare identical candidates with dense and selective queries.

## DEV era track ownership (0.7.88)

During musical era assembly, transfer the privately owned first monthly track map into the era and reuse new track records from later months rather than cloning them. Discard sparse monthly track maps when no longer needed. Preserve chronological month order, first metadata, exact sum order and ranking ties. No additional retained cache and no mutation of source events. Compare complete responses with the former copying implementation and benchmark a generated 120k-event, high-cardinality fixture. This reduces intermediate object allocations; peak RSS improvement must be measured rather than assumed.

## Extreme-scale diagnostics (0.7.89)

The independent Extreme scale workflow exercises 10,000,000 actual DEV JSON imports (100,000 distinct tracks, 30-second synthetic timestamp spacing) and the full existing analysis sequence. It records import/analysis memory checkpoints and requires at least 10 GiB of available runner RAM and cgroup allowance before using an 8 GiB Node heap. This is a Node worker-core stress test, not a browser certification or backup test. Run locally on a suitably sized machine with `node --max-old-space-size=8192 tests/benchmark-import.mjs 10000000 100000 dense`.

Separate 25M and 50M tests feed generated rows directly to the real statistics and concentration reducers, with 5-second synthetic spacing and exact expected totals, identity counts, heatmap sums and concentration checks. They do not retain the full archive or perform imports, backups or SQLite operations. Run `node --expose-gc --max-old-space-size=3072 tests/benchmark-streaming-scale.mjs 50000000`. The workflow is manual-only (since 0.7.100). Existing 5M DEV/PROD/backup gates remain unchanged. The portable backup limits (600 MiB compressed/input and 2 GiB expanded) remain unchanged; larger full-session restore and 25M/50M retained archives require separate design and verification. Do not extrapolate these tests to browser RAM or supported production capacity.

## DEV direct calendar counters (0.7.90)

For normalized archive rows, a day's private aggregation record links directly to its week, month and year counters. Updating these references avoids repeated calendar map lookups and a duplicate day metadata map. Every positive event still contributes to each counter in the same order, including unordered histories; no approximate or regrouped sums. The prior path remains available for comparison and untrusted inputs. Full parity tests include date filters, zero durations, multiple time zones and totals exceeding the safe integer range. Same-run 250k-event benchmark; performance gains must be confirmed by CI.

## Experimental segmented history store (0.7.91)

The existing DEV store remains the default. An opt-in prototype divides full packed SHA-256 keys into bounded prefix maps (splitting saturated prefixes recursively), with numeric positions into insertion-ordered 65,536-row blocks. Replacements preserve positions, staged imports validate before mutation, and rows are transferred without cloning. Tests exercise adversarial shared prefixes, block boundaries, exact duplicate handling, chronology, analytics and portable restore. The separate Segmented archive scale workflow compares both backends at 1M events and attempts a retained 25M-event archive via the actual JSON parser and digest staging/commit path, then validates stats, concentration and journal. This is not a browser or full public DEV API test. It requires 13 GiB available runner memory and an 11 GiB Node heap; the 50M case is opt-in on suitably provisioned machines. Run `node --expose-gc --max-old-space-size=11264 tests/benchmark-segmented-store.mjs 25000000 segmented`. No production activation or backup-limit change until the new representation has demonstrated acceptable memory, latency and exactness.

## DEV Paris hourly conversion reuse (0.7.92)

Normalized archive timestamps in Europe/Paris can reuse the previous UTC hour's local date/hour projection between 1970 and 2026, where the IANA Europe rules describe whole-hour offsets and hour-aligned transitions (https://data.iana.org/time-zones/tzdb/europe). The runtime supplies the first conversion and both hour endpoints must agree before reuse. Sparse hours incur no extra checks, and unsupported ranges, untrusted input or disagreeing endpoints use the general Intl path. Tests compare forward, reverse and sparse sequences spanning historical and current DST rules; a same-run 250k-event benchmark measures the effect.

## Insights hot aggregate reuse (0.7.93)

Reuse the most recent local-day scope, monthly aggregation record and active-day membership during listening insights; only insert track, month and platform aggregates when first created. Historical repeat tracking, event order, rankings and existing output remain unchanged. No retained global cache. Compare full results including scoped and unordered histories and a same-run 250k-event benchmark.

## Experimental columnar history blocks (0.7.94)

The new opt-in columnar backend extends the segmented digest index with 65,536-event blocks, Float64 date/duration columns, eight Uint32 metadata-code columns and a shared dictionary. Canonical timestamps are reconstructed exactly; uncommon noncanonical diagnostic values keep their original representation. Full digest identity and insertion order are retained. Lightweight row views expose the existing read interface, portable serialization and platform enrichment; they are live position views, not detached row snapshots. The existing DEV store remains the default. The columnar workflow compares segmented and columnar storage on the same 1M-event fixture and attempts 50M actual JSON imports with guarded RSS, then validates statistics and concentration. The 50M test deliberately excludes materializing an entire journal index, browser deployment, backups at that scale and all other analyses. Existing backup limits are unchanged. Report RSS, JS heap, ArrayBuffer and external memory separately; no claim of lower memory or faster runtime until measurements are available. Command: `node --expose-gc --max-old-space-size=9216 tests/benchmark-segmented-store.mjs 50000000 columnar reducers-only`.

## Trusted DEV research clocks (0.7.95)

The DEV worker explicitly opts into normalized date conversion for history, listening insights, data quality, concentration and musical profiles. The trusted flag is an internal argument, not a query parameter; direct callers and PROD retain their checked default. Cooperative prefetch uses the same conversion as foreground. Tests verify exact output, DST, older/future fallback and restored-session cache promotion. Same-run 250k-event benchmarks compare full analysis results in Europe/Paris.

## PROD narrow event transport (0.7.96)

The archaeology, lifecycle, concentration and musical-profile reducers receive only timestamp, URI, title, artist and duration. SQLite does not read unused album, shuffle and platform fields, and the bounded subprocess bridge supports a five-field internal row protocol. Other analyses keep their original full transport. Tests compare the full and projected protocols and HTTP endpoint results, including DST, zero-duration events and missing metadata. Run `python -c 'from scripts.benchmark_prod import benchmark_core_transport; benchmark_core_transport()'` for the same-run transport diagnostic. No database migration or public API change.

## PROD request-local hour projection (0.7.97)

For UTC-normalized stored timestamps in Tokyo and Paris in 1970–2026, reuse a local date/hour only after the runtime's hour endpoints agree with its first observation. Parse every input, preserve general conversion for other zones, offsets and historical/future dates. No global cache or database migration. Full endpoint parity and 250k-event same-run benchmarks.

## PROD semantic research cache keys (0.7.98)

After public validation and page planning, five audited research kinds ignore parameters that their reducers never read. Explicit and implicit equivalent defaults share the same bounded revision-aware cache and in-flight duplicate protection. Other kinds retain their entire parameter set. Real timezone, mode, metric, text, limit and page distinctions remain where applicable. Endpoint tests count actual calculation calls and verify unchanged output and error handling.

## Scoped history collections (0.7.99)

Listening history needs no playlist catalog unless a specific playlist is selected. PROD skips collection loading for unselected history and reads only the exact selected ID otherwise; DEV passes only the matching in-memory collection. Unknown and noncanonical IDs still produce an unselected result. Tests compare complete outputs with full collection input and count actual database collection loads.

## Shared-server resource budget (0.7.100)

Regular CI keeps the 2M and 5M workloads; the extreme, segmented and columnar stress workflows are manual-only. The regular PROD benchmarks now use one computation slot and a 1024 MiB Node old-space cap rather than raising it to 3072 MiB at 5M. Logs report separate parent/child peak RSS and cumulative CPU seconds for the full benchmark, including fixture import. These are not simultaneous memory or per-request CPU measurements.

For an optional starting deployment profile on a shared host, use `docker compose -f compose.yaml -f compose.shared.yaml up -d --build`. The override sets one expensive computation slot, 1 CPU worth of quota, 1536 MiB container memory and a 1024 MiB Node old-space ceiling. Adjust `MUSIC_ARCHIVE_CPUS`, `MUSIC_ARCHIVE_MEMORY_LIMIT` and `MUSIC_ARCHIVE_NODE_HEAP_MIB` in the Compose environment to match the host's actual budget. The override does not modify the default Compose file or any other application. The Node cap is not a total process memory cap, and the container limit includes all its processes and charged memory. This profile can reduce throughput, trigger timeouts or OOM kills under pressure; the CI Node heap test is not certification of this container limit or CPU quota. Observe real RSS, cgroup memory, CPU and latency under concurrent mixed application traffic before using it in production. Static DEV still performs its computation on the visitor's device, not on this service. No new data retention or public API changes.

## PROD calendar counter references (0.7.101)

Private day/week/month/year aggregate counters are reused through the per-day clock metadata, replacing repeated hash-table updates while preserving the original numeric addition order. The result schema, date filtering and ranking logic remain unchanged. A same-database bounded date-range benchmark compares elapsed time and process CPU against the legacy implementation; exact parity covers unordered imports, large durations, zero events and multiple zones.

## Optional offline dashboard precalculation (0.7.102)

With the public service stopped, use `python -m app.admin --db data/archive.sqlite3 --precompute-stats` (optionally alongside the usual imports). After checkpointing, it prepares full-history dashboard results for UTC, Tokyo and Paris, including both ranking metrics. Each optional sidecar is limited to 4 MiB, atomically written with owner-only temporary-file permissions, and read only for the matching unfiltered PROD request. Give the non-root service account read permission on these files if needed (e.g. owner/group assignment and mode 0640); never expose the data directory via the web server. The files contain the same public aggregates as the API, not raw events. They are local trusted owner files, not a signed interchange format. No HTTP write or new public endpoint.

The sidecar binds to the exact database inode, size, mtime and ctime, application version, and (for non-UTC) timezone-data file hash. Missing, stale, copied, oversized or unreadable results fall back to normal calculation. Rebuild after data or application updates or moving/copying the database to a new host, ideally using the same runtime timezone data as the service. SQLite database publication must still happen with writers stopped; the stat signature is not a cryptographic database content digest. No background precalculation on the production web service, no extra retained cache, and no change to arbitrary date filters. CI tests verify cold cache bypass and stale fallback.

## Scoped annual ranking aggregates (0.7.103)

Keep global observed coverage and canonical metadata across all history, but allocate per-identity annual counters only for years selected by the ranking request. Full-range behavior and selected artist timelines remain unchanged; no approximation or loss of metadata from outside the requested years. Exact comparisons cover unordered input, one-sided ranges, search, detail, ties and multiple time zones. Same-run benchmark on ten synthetic years, selecting two.

## Bounded research rankings (0.7.104)

History, entity details, insights and recap use exact stable top-k selection rather than sorting entire identity maps for fixed-length outputs. The heap retains only k row references plus insertion positions for stable cutoff ties. Recap peak day uses a single scan. Tests compare native stable sort and exercise tied research results; benchmark measures 250k candidate rows. No approximate rankings or change to result limits.

## Demand-specific Musical DNA lists (0.7.105)

Compute and sort persistent/movement result lists only when the requested page uses them. Preserve persistent count, qualified-year metadata, movement availability and exact per-year calculations. Tests compare every output mode, sparse years and offsets with the previous implementation. Same-run 120k-event benchmark.

## Adaptive research result paging (0.7.106)

Collection listening and archaeology stream candidate rows into an exact stable bounded heap for pages whose requested prefix is at most 4096 rows. Deeper pages retain native full sorting; arbitrary offsets cannot grow the heap without bound. Global counters and total matches remain exact. Tests compare bounded and exhaustive pages across modes, offsets and ties; a 250k candidate benchmark measures the selection phase.

## Timestamp and journal hot paths (0.7.107)

Canonical UTC timestamps retain Python datetime validation but reuse their formatted date/time prefix for milliseconds transport. Other timestamp forms retain the previous formatter. Local journal pages without text searches count guaranteed interior UTC days directly from binary-search bounds and project only the page; uncertain boundary days retain exact IANA conversion. Same-run parity and CPU/timing benchmarks cover both paths.

The same release also retains only identity markers for out-of-collection tracks when their metadata cannot appear in the requested view, and uses stable bounded ranking selection for shallow annual ranking pages and artist search options. Counts, canonical metadata and exact rank ordering remain unchanged.

## Compact production statistics identities (0.7.108)

The Python aggregate engine retains private positional counters rather than public dictionaries per artist, track and album. Only returned top-ranking rows are materialized as public objects. Exact tie ordering, metadata selection and both listening metrics are preserved; parity and same-database CPU/wall-time benchmarks compare the reference implementation.

## Narrower history transport and import normalization (0.7.109)

The production bridge selects only the five fields used by audited history reducers, including artist/track rankings, collection listening, history, time machine and listening classification. Album-dependent views and observation-quality analyses retain the full projection. Hot positional SQLite cursors return tuples rather than named row wrappers. Canonical UTC import timestamps reuse their validated source spelling, preserving exact stored timestamps and SHA-256 fingerprints. Parity tests cover full/compact transport, missing metadata, Unicode and time-zone boundaries; the import timestamp benchmark compares both paths.

## Broad archive search (0.7.110)

Search scores are normalized once per matching candidate. Shallow pages use a stable bounded selection and history-only results do not allocate empty collection membership maps. Exact ranking, totals, selection details and deep pages are preserved by parity tests and same-run benchmarks.

## Snapshot version summaries (0.7.111)

Adjacent playlist snapshot summaries compute exact occurrence counts and relative-order changes without materializing unused comparison rows. Each version's occurrence keys are built once and only the previous key array is retained between versions. The selected comparison and retention semantics remain unchanged. Same-run benchmarks and randomized parity cover duplicate tracks, local identities and reversed comparisons.

## Snapshot page reuse (0.7.112)

Read-only production snapshot queries reuse bounded four-page blocks in the existing aggregate LRU cache, keyed by database revision and exact query parameters. Public page sizes stay at 100 comparisons or 50 retention rows. Unaligned boundary pages retain exact fallback; legacy and empty histories preserve their existing response shapes. No additional cache budget is allocated.

## Production duplicate playlist groups (0.7.113)

Use positional SQLite rows, release mutable identity sets as they are frozen, and reuse the resulting groups instead of reconstructing set keys for every playlist. Preserve exact URI and fallback identities, duplicate ordering, empty-playlist behavior and public results. A same-run 250k-membership benchmark compares CPU, wall time and peak traced Python allocations (not total RSS).

## Production dashboard numeric ranking cutoff (0.7.114)

High-cardinality compact dashboard rankings select the 101 highest numeric scores before formatting UTF-16 tie keys. If the 101st score is strictly below the 100th, no second scan is needed. Otherwise only identities tied at the numeric boundary are revisited. Small collections and sampled dense ties retain the original path; late dense ties may incur a second scan. Exact stable name/key ordering is preserved. The benchmark measures varied, ordered and tied scores separately; no additional retained index or cache.

## Production album-aware history transport (0.7.115)

The search, recap and album ranking/entity reducers use a six-field internal row encoding. SQLite no longer reads shuffle or platform for these audited analyses; the bounded NDJSON bridge continues to validate row width and chronological order. Existing five- and eight-field protocols remain supported; observation-quality and listening-insights reducers retain their full fields. Tests compare full and projected outputs across time zones and API endpoints; a same-run transport benchmark measures the payload and wall time.

## Production playlist summary reuse (0.7.116)

Playlist pages reuse the unfiltered count and monthly addition counts for the same database revision and playlist ID. Filtered queries still count matching rows exactly; pagination, growth exclusions and row projection are unchanged. A separate bounded LRU holds at most 16 aggregate entries and 128 KiB of estimated JSON size (not a heap measurement); no tracks or history rows are stored. Admin requests bypass the cache. Tests check response parity, revision invalidation and missing playlists, and a ten-page synthetic benchmark includes the cold miss.

## Production daily calendar rollup (0.7.117)

The dashboard updates one daily duration accumulator per positive event rather than four calendar accumulators. After the scan it folds positive local days into monthly, calendar-year and ISO-week totals using exact integer sums; heatmap, countries, records and rankings retain their original behavior. The same-database benchmark compares the original counters, mutable references and the daily rollup. No extra retained cache or database index.

## Ranking comparison window scope (0.7.118)

Both editions retain complete archive coverage but skip constructing track and album identities for positive events outside both requested periods. The active periods are recomputed only when the local day changes; arbitrary input ordering and overlapping windows remain supported. Complete ranks and metadata ordering are unchanged. Tests compare both paths across time zones, and the import harness measures narrow and wide windows before the large import.

## Production collection metadata projection (0.7.119)

Search receives only URI, title, artist, album and artwork, while listening decades receives URI and release date. SQLite ordering and collection labels are retained, and legacy databases without artwork receive null. The raw admin source and all unaudited reducers still receive full metadata. The benchmark separately measures JSON payload size, source-building and serialization CPU/wall time, and traced Python allocation peaks (not total RSS).

## Production indexed period and coverage scopes (0.7.120)

Recap and ranking comparison stream disjoint indexed UTC date ranges covering the requested local periods and the archive edges. One day of padding on either side preserves local date selection, and the first/last two UTC calendar days contain the local date extrema for offsets strictly under 24 hours. UTC needs no padding. Ranges are merged before streaming to preserve order without duplicates; full or unsupported ranges retain the original scan. Bounds and rows share one read transaction. Admin remains unchanged. The benchmark compares actual full and scoped reducer outputs on the same database.

## Audited history transport contracts (0.7.121)

The production analysis bridge selects fixed three-, four- or seven-field row layouts for audited reducers, retaining the previous core, album and full formats. Positive-only reducers skip zero-duration rows in SQLite; quality, profile, time-machine and coverage-sensitive rankings retain them. Artist-only entity views still receive titles for their top tracks. All encoding widths are validated; legacy platform metadata remains nullable. The benchmark measures SQL plus JSON batching separately from the full analysis, with 25% zero-duration synthetic observations. Full output parity tests cover all affected families and multiple time zones.


## Initial bulk history import (0.7.122)

Large initial JSON loads on an empty archive defer only the three known nonunique secondary history indexes within the existing import transaction. The primary key remains indexed, duplicate handling is unchanged, and secondary indexes are rebuilt before committing. Existing history and custom index definitions retain the ordinary import path. The request buffer is passed directly to the import worker; ZIP members are released before decompressing the next one. The production benchmark compares complete initial imports in both modes, including exact row digest parity and integrity checks; this does not predict incremental import speed.


### Shared offline dashboard preparation

The owner-only `--precompute-stats` path computes the UTC, Tokyo and Paris full-history dashboards from one SQLite read transaction, sharing identity rankings, counters and library metadata. Local calendar and available-year aggregates remain exact for each timezone, including DST boundaries and zero-duration coverage. Snapshot formats, revision and timezone fingerprints and read-only HTTP paths are unchanged. Extra calendar state is temporary; no new persistent database tables are required. The production benchmark compares complete independent versus shared dashboard outputs on one imported fixture.


### Validated clock transport

The private Python/Node NDJSON header marks timestamps already validated by `public_timestamp`. Date-aware reducers reuse the existing normalized clock path for documented UTC-hour intervals in Tokyo and Paris. Legacy offset timestamps and dates outside the interval retain the general conversion; other transports do not opt in. Complete bridge parity and timing are measured separately from the clock microbenchmark.


### Bounded chronological Insights months

Validated ordered histories finalize a month's distinct counts and top identities once even the conservative two-day source/target offset window makes that month immutable. Global listening, repeat and track metadata counters remain exact, and final top-track names use the same global catalog. Unvalidated input retains the original reducer path. The isolated benchmark compares separate Node processes and checks complete result digests, reporting wall time, CPU and peak RSS; this is not whole-application memory.


### Bounded annual research state

The ordered, validated transport can finalize immutable annual research buckets for history, lifecycle and concentration while retaining exact global counters. A conservative two-day offset boundary protects local-year changes; historical and extended-year keys retain the ordinary path. History reuses its repeat catalog instead of a duplicate seen set, and lifecycle retains only identity fields actually consumed by its cohort metrics. Unordered input does not opt into streaming. Separate process benchmarks measure CPU, wall time and peak RSS after the main stress summary.


### Optional offline analysis preparation

With the public service stopped and the same Node/runtime environment as deployment, run
`python -m app.admin --db data/archive.sqlite3 --precompute-analysis` (optionally with `--precompute-stats`).
This prepares a fixed set of twenty-one full-history/default analysis keys: quality, history,
Insights, track concentration by time, and track lifecycle annual profiles, detected musical eras and annual musical DNA profiles for UTC,
Tokyo and Paris. First-page internal research blocks can also serve their existing
subpages. Other filters, deep pages and request families use the normal live calculation.

Each sidecar is at most 2 MiB (42 MiB total for the fixed allowlist), owner-written atomically
with mode 0600, and read only in PROD. Missing, stale, malformed or oversized sidecars fall
back to live computation. The exact planned request key, database inode/size/timestamps,
application version, Node runtime, ICU/tzdb and locale must match. The public server
does not create or update these files; grant its non-root account read access only to
the intended deployment data, just as with dashboard snapshots. Do not publish private
archive sidecars in a repository. Preparation is optional and may take time; it trades
offline CPU and bounded disk space for less cold-request CPU/RAM on the public host.
The benchmark measures real preparation and cold calculation versus verified sidecar
loading on the same fixture; the load timing excludes the one-time Node fingerprint probe.


### Packed annual ranking counters

Validated normalized histories can use one slot per observed identity/year with packed Float64 time/play counters and Uint32 ranks instead of an object per identity/year. The global catalog's identity string is reused, sorting keeps exact rank and metadata tie rules, and missing identities and timelines retain the same semantics. Unvalidated callers keep the reference object path. Paired full reducer benchmarks in separate Node processes verify output digests and report wall/CPU/RSS after the main stress summary; the static build allowlist includes the module.


### Benchmark RSS attribution

On Linux the per-executable Node high-water mark is read from `/proc/self/status` (`VmHWM`), rather than relying on `getrusage` maximum RSS, which can inherit a larger Python parent's peak across exec. Standalone reducers report the metric source. The synthetic PROD benchmark temporarily preloads an exit observer, collecting each actual Node child's RSS and CPU by endpoint, with no change to the public server or NDJSON protocol. It retains the previous aggregate child RSS metric for historical comparison but labels its limitation. The observer is not included in the production image or enabled in production. Other platforms report the fallback metric with its limitation explicitly.


### Initial and incremental import metadata CPU

Reuse one JSON encoder with the exact legacy fingerprint serialization settings per JSON member. A bounded 128-entry short-platform cache complements the previous single-value fast path for alternating devices; long and non-string values retain the original classifier behavior. Raw platform strings are never persisted, and the cache is released at member completion. Paired import-path benchmarks verify exact stored row digests and measure wall/CPU, including deduplication and SQLite insertion.


### Early analytic search rejection

Default searches without a selected detail reject nonmatching names before constructing track, album and outer JSON identities. Match-cache order, Unicode normalization, selected-detail behavior and ranking tie rules are unchanged. The full synthetic PROD stress workload now measures a targeted search endpoint and attributes its child RSS; a paired isolated reducer benchmark separately covers rare and broad queries.


### Bounded musical profile scans

For ordered normalized archives with indexed bounds inside 1970–9997, profile calculations close completed monthly or annual buckets during the scan. Era transitions and drift retain only the necessary preceding months and count eras without building unused aggregates. Representative tracks, chronological sum order, sparse months and exact gap rules are preserved. Other input retains the reference non-streaming path. The bounds and rows share a read transaction; paired per-process CPU/RSS benchmarks check exact output digests.


### Native UTC history quality

UTC quality history counts and coverage are reduced directly from a SQLite cursor, using the same public timestamp validation and exact case-sensitive music prefixes as the shared reducer. The JS engine still calculates library quality from collections and handles all non-UTC requests or unusual legacy field types. No schema change or cached personal data; the direct scan is bounded by the existing analysis timeout. Paired application benchmark checks exact parity with the existing bridge.


### Sealed completed ranking years

Bounded top-ranking and multi-artist views can release completed years' hash tables during validated ordered scans, retaining sorted numeric catalog ordinals, exact-size counters and ranks. Catalog metadata remains global until final ranking (including late metadata changes); binary lookup is restricted to bounded candidate timelines. Broad ranking searches retain hash lookup. Native numeric sorting handles non-monotonic identities, and non-safe timestamps retain the unsealed path. Paired per-process benchmarks verify both sequential and permuted identity order.


### Fixed dashboard identity metadata

Artist keys and album (artist, album) keys determine their displayed metadata exactly. The compact dashboard scan updates their counters directly, retaining canonical metadata tie-breaking for tracks whose URI can have different names or artists. The reference compact path remains available for paired application benchmarks and exact parity checks.


### Reuse full dashboard rankings across cached timezone switches

When a full-history dashboard result for UTC, Tokyo or Paris is already present in the bounded result cache at the same database revision, a different supported zone can reuse the exact identity rankings and timezone-independent counts. Only timestamp and duration columns are read to reconstruct the requested calendar, heatmap, records and available years. The database signature must remain unchanged and no nonempty WAL/journal may be present; otherwise normal calculation is used. Filtered scopes and arbitrary zones retain independent calculation. No extra retained identity catalog is introduced.


### Audited collection entry projections

History playlist membership needs only URI; release-based listening analysis needs URI and release date; quality, genealogy, collection listening, track candidates, playlist classifications, chaos and diversity each use their own fixed private column contract. The original playlist and entry order, timestamp normalization for `added`, fallback identity metadata, optional legacy ISRC/artwork fields, and public full-source endpoint are preserved. Reference full-column calculations remain available for parity tests; the synthetic benchmark reports row materialization, serialized header size and Python allocations.


### Core analysis cache contracts

History, Insights, entity detail, search, ranking history/comparison, multi-artist timelines, recap and decades have explicit semantic cache fields. Only parameters not consumed by the reducer or its SQL query planner are excluded after public validation. Empty strict timezones and invalid settings remain distinguishable; unknown families retain all fields. The optional analysis snapshot allowlist also includes the two default musical profile views, using existing bounded atomic sidecars and exact revision/runtime checks.


### Next phase: real-export validation (0.8)

The 0.7 performance phase ends after the final batch passes all required CI and 5M DEV, PROD and backup checks. The 0.8 phase will prioritize private real-export import and independent reconciliation of counts, durations, deduplication, time zones, coverage and ranking identities; review usability and analysis quality; and measure end-to-end performance on representative real archives. Keep real exports, raw IP addresses, personal databases, backups, prepared responses and any private validation logs out of Git and public CI. Only synthetic regression fixtures and code are committed. Optional connection-location analysis must distinguish connection geography from actual physical location, use local resolution if implemented, and avoid retention or disclosure of raw IPs. Deployment readiness is a separate subsequent phase.


### Private real-export validation (0.8)

From a local checkout with the application dependencies installed, run `python -m scripts.validate_private_export /path/to/history.zip`. Use a Spotify Extended Streaming History ZIP containing JSON history arrays (not a combined playlist export). A disposable private temporary database is used, never the deployment database. The validator independently parses the original archive, checks exact event fingerprints and stored fields, re-import idempotence, SQLite integrity, and calendar/count/heatmap/country parity for UTC, Tokyo and Paris, including the latest observed local year. The default output only reports pass/fail; `--show-summary` prints private aggregate counts and timing for local inspection. Do not attach that output, exports, IPs, or SQLite files to public issues, commits or CI logs. The validator does not contact external services. Public tests use synthetic events only. Full UI and other analytical views are separate validation steps.


### Foreground loading feedback

Longer foreground refreshes show an accent-colored sticky loading pill after 160 ms. Analysis result placeholders have an inline spinner; report downloads show feedback on the disabled action. Superseded requests cannot dismiss the active view's indicator, and failed refreshes replace pending placeholders with the actual error. Reduced-motion preferences disable the rotation. No simulated completion percentage is displayed for indeterminate calculations. The local private-export validator also reconciles exact top-100 artist, track and album rankings for both time and event counts.


### Optional edition reconciliation on private archives

Add `--compare-editions` to the private validation command to import the original ZIP into the actual temporary DEV memory engine twice and compare 44 complete API responses against the disposable read-only PROD database. The matrix covers dashboards, both ranking metrics, date filters, UTC/Tokyo/Paris, history, quality, insights, ranking history/comparison, search and entity details, recap, all six musical profile views, lifecycle, concentration and other research views. Search terms and years are chosen from the archive locally. Temporary subprocess output is private and bounded per response; no raw results or personal query terms are printed. The comparison is exact, not tolerance-based. Musical profiles now use the observed chronological order in DEV as in PROD, including representative metadata and floating-point sum order. The extra subprocess is opt-in and synthetic in public tests.


### Private backup reconciliation

Add `--check-backups` to the local private-export validator to exercise a disposable SQLite backup using the SQLite backup API, compare the complete schema and every stored row, and roundtrip DEV JSON and gzip backups. The normalized DEV backup content (excluding its creation timestamp) is compared by a streamed SHA-256 digest, and an invalid restore must leave the active archive unchanged. The optional `--show-summary` flag includes private sizes and timings; do not publish them. These checks validate the application's portable data and SQLite copy, not the host's production backup schedule, encryption or disaster recovery. CI uses synthetic data only.

### Retained-object cache limits

PROD result caches additionally charge Python keys and result objects using bounded object-graph traversal. Estimated retained-object limits are 16 MiB for analyses, 8 MiB for dashboard results, 4 MiB for playlist lists and 1 MiB for playlist summaries (29 MiB summed per process). Existing serialized limits and LRU entry limits also apply. Oversized results remain usable but are not retained; cache hits do not repeat size accounting. This estimates retained built-in objects, not process RSS, allocator fragmentation, active responses, subprocesses or SQLite buffers. Validate the working set under the target container memory limit; lower retention can trade RAM for cold recomputation.

Oversized expanded dashboard objects can use a compact JSON representation within the existing serialized and retained-object budgets. Small dashboards retain the direct object fast path. Compact cache hits decode outside the cache lock; transient decoded objects and concurrent responses are not covered by the retained-object cap. Other caches continue to reject oversized expanded results.


### Portable offline snapshots

After preparing snapshots with the owner CLI, stop the public service and all
writers, checkpoint SQLite, then run:

```sh
python -m app.snapshot_transfer seal --db data/archive.sqlite3
```

Copy the database, its prepared snapshot JSON files and
`archive.sqlite3.snapshot-transfer.json` together over a trusted deployment
channel, preserving their basename. Before starting the public container,
on the destination (with writable access and the same application version):

```sh
python -m app.snapshot_transfer rebind --db data/archive.sqlite3
```

The owner-only command streams a SHA-256 check of the database and verifies
every listed snapshot before staging replacements. It changes only the
file-identity metadata. The runtime, timezone-data and version checks remain
active when serving requests; a mismatch still falls back to normal
calculation. The manifest is trusted deployment metadata, not a cryptographic
signature. Do not expose or commit it or the prepared private archive.
Keep the service stopped during rebinding; publication is atomic per file,
not across the directory. If interrupted during publication, recopy the
original sidecars and manifest before retrying. Rebinding is a one-time step
for each copy, not a request-time operation. Prepare fresh snapshots and seal
again for a new database revision.

Annual ranking-history PROD requests reuse bounded 100-row internal blocks while exposing unchanged 25-row pages; arbitrary offsets crossing block boundaries use exact pages. Local quality for Tokyo and Paris within the audited 1970–2026 UTC interval counts every event in Python and passes at most 65,536 observed-hour representatives to the shared JavaScript calendar. Legacy offsets, out-of-range timestamps and excessive distinct hours fall back to the original reducer. No approximation of event counts or coverage within the supported interval; other timezones use the original paths.

### v0.8 performance validation scope

The final performance-phase checks cover full cold dashboard scans, streaming/native history import and member rollback, combined history/collection backup roundtrips, bounded caches and the read-only computation-slot contract. Full cold dashboard measurements bypass application caches and snapshots; OS page caches are not purged. The standalone private backup validator can also accept a separate collections ZIP with `collections=Path(...)` and never prints archive rows. Keep private exports, databases, sidecars and backup measurements outside the repository. Synthetic CI stress runs validate software behavior, not the actual VPS's cgroup limits or shared CPU contention. Final deployment, browser visual acceptance and sustained shared-host resource measurements belong to the v0.9 preproduction phase.

### Owner-only browser administration (v0.9)

The public production deployment stays strictly read-only, even if an owner credential is sent to it. No admin link or login button is added to the public UI. DEV remains a temporary browser-local workspace. A separate authenticated HTTP admin process can import into an owner's writable **working copy**, never the live production database or the production read-only mount. Publication is an explicit authenticated action when the optional public target is configured.

To test locally on a private machine, create the working directory and a generated owner credential:

```sh
mkdir -p data/owner
python -m app.owner_auth data/owner/owner.hash
MUSIC_ARCHIVE_MODE=admin \\
MUSIC_ARCHIVE_DB=data/owner/archive.sqlite3 \\
MUSIC_ARCHIVE_ADMIN_ORIGIN=http://127.0.0.1:8001 \\
MUSIC_ARCHIVE_ADMIN_HASH_FILE=data/owner/owner.hash \\
uvicorn app.main:app --host 127.0.0.1 --port 8001 --no-access-log --no-server-header
```

Open `http://127.0.0.1:8001/` directly. The private login page requests the username `owner` and the generated high-entropy password. Save that password in a password manager; the server stores only its SHA-256 digest. Do not substitute a human-chosen password or commit the hash file. Generate a new file and restart the owner service to rotate credentials. The server issues a random opaque session token in an HttpOnly, SameSite=Strict, host-only cookie (Secure and __Host-prefixed on HTTPS). HTTP Basic is no longer accepted by the HTTP service. Only token digests are retained in bounded process memory (up to eight active sessions, 30 minutes idle and eight hours absolute lifetime). A new login rotates the current token; Sign out revokes it on the server and clears the cookie. Restarting the process invalidates every session; credential rotation also requires restart. A passive session check and static asset requests do not renew inactivity. On five failed login attempts in a rolling 60-second window, further credential attempts receive HTTP 429 until the window opens. This single-owner global limiter is deliberately bounded but can temporarily prevent legitimate login, so also restrict the admin upstream and apply proxy-level rate limits. Use exactly one owner worker; sessions are not shared across workers. An operation already accepted before logout may finish; logout is not an import or publication cancellation. Production and DEV do not expose login or logout routes or controls.

Admin startup fails if the configured origin or credential digest is missing or invalid. The middleware authenticates every route before touching the database and requires the exact owner Origin on writes. HTTPS is mandatory for non-loopback origins. The future VPS deployment must use a dedicated admin origin, a separate writable working directory, a private/loopback upstream, trusted proxy forwarding of scheme/host, HTTPS and authentication rate limiting. Do not expose the admin upstream directly or use the public archive directory as its writable mount. Restrict trusted proxy addresses; do not accept spoofable forwarding headers from the internet. The existing production Compose file is unchanged. A private SSH tunnel is an alternative for accessing the loopback-only owner service. Real proxy, TLS, browser and deployment integration remain preproduction acceptance tasks.

### Explicit owner publication

On Linux, optionally set `MUSIC_ARCHIVE_PUBLICATION_DB` to the absolute path of the live public SQLite file, in a separate existing directory from the working database and outside the web root. Only the authenticated owner process may write this directory; PROD must mount the **directory**, read-only (not a single bound database file), to observe atomic file replacement. Use one owner worker; do not run external writers or publishers concurrently. Both processes must have compatible file permissions (new files use mode 0600). Keep enough free disk space for a staging copy and a copy of the previous public database. Do not expose the directory as static files.

In the private Import data workspace, review the working archive and choose Publish public archive, then confirm. The server copies committed working data with SQLite's backup API, validates the staged schema and quick_check, ensures rollback-journal mode, retains the previous public file as `archive.sqlite3.previous`, then atomically replaces the public database. Ordinary imports never publish automatically. The public API remains read-only, and requests spanning a revision change receive a retryable 503 instead of a mixed-generation response. Existing precomputed results become stale and are ignored; choose Refresh public statistics to rebuild them in an isolated read-only subprocess (up to three dashboards and 21 default analyses, bounded by size limits). This is an explicit owner operation rather than automatic background work. It may take several minutes on large archives; the upstream request timeout and CPU/RAM budget must be validated in preproduction. If preparation fails, the published database is unchanged and missing or stale sidecars fall back to normal calculations. Restore previous public archive validates and atomically restores the retained copy without changing the working archive or consuming the recovery file. To return to the newer working data, publish again. The previous file is a recovery copy, not a complete backup strategy. Do not restore by replacing the public file while other writers are active. Real shared-filesystem permissions, proxy upload timeouts, and browser acceptance must be checked in preproduction. No infrastructure configuration is changed here.

Publication, restoration and precomputation share the owner write lock. A normal activation failure restores the earlier recovery generation; if both activation and the compensating rename fail, the retained recovery file must be recovered manually. The publication directory must support same-filesystem atomic renames and hard links. Use the explicit confirmation actions; no public UI or unauthenticated API can trigger them.

The authenticated owner sidebar includes Security sessions, showing only the active session count and remaining absolute lifetime. Sign out other sessions revokes every prior token and rotates the current browser's token atomically, preserving its original absolute deadline. The page itself is a passive check and does not renew the idle timer. No token, IP address or device fingerprint is displayed. Already accepted operations may still complete. If the password itself is compromised, rotate the credential and restart the service; session revocation alone is not credential rotation.

Private HTML uses `Referrer-Policy: same-origin` so native login, logout and session-revocation forms preserve the required exact Origin header. It still sends no referrer to other origins. Public PROD retains `no-referrer`; missing, null and cross-site write origins remain rejected in the owner service.

## Spotify identity audit

Research → Spotify identity audit measures how much positive listening history can be linked to artist and album ID evidence from Exportify by exact Spotify track URI. It distinguishes matching credits, candidates, conflicting IDs and missing evidence without changing the current rankings. See [identity resolution design and remaining MVP 0 gates](docs/spotify-identity-resolution.md).

## MVP 0 acceptance

See [MVP 0 acceptance checklist](docs/mvp0-acceptance.md) for the local synthetic-data rehearsal, manual product acceptance and deployment gates. Passing CI is necessary but does not replace the owner's visual and privacy review.
