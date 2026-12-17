# Spotify identity resolution — MVP 0

Status: **phase 2 (derived identity resolution, preproduction)**. The raw
evidence audit remains available separately. The identity-aware views use
confirmed Spotify URIs with conservative name-based fallbacks.

## Source contracts

- Spotify Extended Streaming History supplies a track URI and
  `master_metadata_album_artist_name`, not an artist or album URI.
- Exportify playlist exports may include `Track URI`, `Artist URI(s)` and
  `Album URI`. Their track-artist credits need not be the album-artist
  credits in the history (e.g. collaborations or compilations).
- Same track URI, different display names can signal localization, a rename,
  a metadata correction or different credits. It is not evidence that a
  particular Spotify export has been localized in the user's session.
- Names, Unicode normalization, ISRC and title similarity alone must not
  merge different Spotify artist IDs or different track/album editions.

## Phase 1: audit

Research → Spotify identity audit, in DEV, owner and PROD (read-only).
The audit uses current imported collections and all positive-duration
history, independent of global listening filters. An event's duration is
counted exactly once in each coverage partition (artist and album).
The categories are:

- **Matching credit**: exact track URI, one consistent valid candidate ID
  and identical nonempty credited name. Artist matches are still evidence,
  not proof that the track and album artist are the same.
- **Candidate**: same exact track URI and consistent valid candidate ID,
  but credits differ or are missing, or multiple collection names were
  observed for that artist ID on this track.
- **Ambiguous**: conflicting IDs, multiple artist URIs, or malformed
  nonempty identifiers. No arbitrary selection.
- **Missing**: no usable matching evidence, including unlisted or local
  tracks. There is no attempt to match by name.

The audit also presents a top-20 **candidate-only** preview grouped by the actual typed IDs. Separate IDs remain separate even when their names match; events without usable evidence are not allocated to these previews. The candidate duration is explicitly shown. These are not replacement rankings.

The raw audit does not use external APIs, change history,
fingerprints, snapshots, database schema or backup formats. Valid Spotify
IDs are typed URIs with 22 alphanumeric characters. DEV reads its current
collection/event stores. PROD streams collection evidence and positive
events from a single SQLite read transaction, without sorting or storing
an additional event array. Index size is capped at 100,000 tracks and
16 Mi UTF-16 code units of retained string payload; oversized audits fail
explicitly rather than silently losing evidence. The caps do not include
object overhead and are not a process-RSS guarantee.

Run `node tests/benchmark-identity-audit.mjs 5000000` for the isolated synthetic resolver/preview scan (10,000 tracks). This is not the full application benchmark or a real-export test.

## Phase 2: deterministic derived identities

The catalog is derived from **current** imported collections, not from historical
playlist snapshots (which intentionally omit artist and album IDs). No new
Spotify API calls, authentication, schema migration or history export are needed.

- A track must have a valid exact Spotify track URI and one consistent,
  correctly typed artist/album URI across available evidence. Missing IDs
  do not contradict known ones; conflicting, malformed or multi-artist IDs
  invalidate that track's corresponding link. Album and artist evidence are independent.
- An album resolves by the exact corresponding track URI when its album URI
  is consistent. Distinct album editions with different IDs stay distinct.
- A history artist resolves only when its credited name exactly matches a
  name observed for that consistent artist ID in the catalog, or an explicit
  owner-confirmed alias. This avoids equating track and album artist blindly.
  A name match alone never attaches an ID to an unlisted/local/URI-less track.
  Unmatched, conflicting or multi-credit observations retain their original
  name-based key; they are never discarded. Consequently a fallback bucket
  may still coexist with a resolved ID and homonyms without IDs cannot be separated.
- Canonical display names use the lexicographically smallest source name
  by UTF-16 (deterministic, not a claim about Spotify's official preferred name).
  Confirmed aliases supplement evidence, not replace that display label.
  All original metadata, deduplication fingerprints and playback durations are retained.
  With the current inputs, Japanese labels will resolve automatically only
  when evidenced in the collection catalog; a Japanese-only history name
  can be explicitly confirmed instead. Replacing collection metadata may
  remove prior automatically observed aliases; explicitly confirmed aliases persist.
- Research → Spotify identity audit → Verified artist aliases: copy the
  artist URI from the evidence preview or a verified source and enter the
  exact original credit. Only DEV personal sessions and authenticated owners
  can edit; public visitors can view but not change aliases. Unknown IDs are
  retained as notes, not activated until supported by a consistent track link.
  The DEV backup and owner research-note store/publication preserve aliases.
  The optional `artist_aliases` array of `{id, name}` records is backward
  compatible with research notes v1 and existing backup formats.
  An owner may also use the existing offline `--research-notes` import;
  it replaces the entire notes document, so preserve unrelated annotations.

Dashboard, history/discovery, rankings and comparisons, entity details, search,
recap, insights, collection research, archaeology/time machine, musical profiles,
chaos, lifecycle, concentration and playlist diversity use the derived keys.
Search recognizes known aliases; multi-artist comparisons use IDs, not names.
Track identities, raw quality and evidence audit, journal, snapshots, track
candidate matching and classification labels remain independent of this
projection. Exported aggregates use the same resolved results as their views.

DEV retains one bounded catalog per collection/annotation revision, invalidates
its result caches on edits, and projects events as they stream. Python PROD
and owner derive evidence in a SQLite read snapshot; the shared Node analytics
bridge receives the compact metadata catalog once, not an expanded history.
Native dashboard calculations avoid transporting history to Node. Entity
details use the indexed track URI candidate set, then an exact resolved-key
predicate. Version 0.9.3 invalidates older prepared aggregate snapshots; regenerate
them normally before public deployment. No additional persistent history index.
The catalog retains at most 100,000 evidence tracks and 16 Mi UTF-16 code units;
the limits are explicit and are not guarantees of total process RSS.

## Validation and release gates

- `tests/test_identity_resolution.py`: actual DEV/admin/PROD fixture parity,
  exact millisecond accounting, localized alias, homonyms, conflicts, multi-credit,
  missing URI/ID, album identity, entity lookup, ranking, search and research.
- `tests/local.test.mjs`: independent evidence ordering, alias removal/cache
  invalidation, raw immutability, compressed backup/restore and reimport.
- `tests/test_owner_auth.py`: owner session and write-origin restrictions,
  alias validation and preservation of unrelated notes.
- `node tests/benchmark-identity-resolution.mjs 5000000` and
  `node tests/benchmark-identity-resolution.mjs 50000000`: isolated synthetic
  projection + grouping of 10,000 tracks, 100 artists and 1,000 albums.
  One local run measured 5M in 1.35 s (93 MiB peak process RSS) and 50M in
  11.60 s (92 MiB peak RSS), excluding catalog builds (~0.1 s).
  These are **not** full application benchmarks; the fixture reuses a small
  event pool and measures the added projection/aggregation only.
- Full CI, existing application scale acceptance, manual owner/public/DEV UI
  rehearsal and private real-export reconciliation remain release gates.
  No claim is made about localization in the user's actual Spotify export
  until it can be checked at the next normal export. No immediate new export
  is required to implement or test this change.
