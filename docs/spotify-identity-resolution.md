# Spotify identity resolution — MVP 0

Status: **phase 1 (evidence audit)**. Existing listening rankings still use
the documented name-based artist and album identity. Do not treat this
change as completion of the identity migration.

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

The common JS resolver does not use external APIs, change history,
fingerprints, snapshots, database schema or backup formats. Valid Spotify
IDs are typed URIs with 22 alphanumeric characters. DEV reads its current
collection/event stores. PROD streams collection evidence and positive
events from a single SQLite read transaction, without sorting or storing
an additional event array. Index size is capped at 100,000 tracks and
16 Mi UTF-16 code units of retained string payload; oversized audits fail
explicitly rather than silently losing evidence. The caps do not include
object overhead and are not a process-RSS guarantee.

Run `node tests/benchmark-identity-audit.mjs 5000000` for the isolated synthetic resolver/preview scan (10,000 tracks). This is not the full application benchmark or a real-export test.

## Remaining migration gates

1. Resolve confirmed album identities and explicitly verified album-artist
   identities; do not promote candidates to authoritative IDs without
   a documented evidence policy. Provide a safe fallback for unmatched
   history, local tracks, collaborations and homonyms.
2. Preserve original source names, provenance and fingerprints. Define
   canonical labels separately from keys, handle alias search and reimports
   deterministically, and preserve backup/restore and publication behavior.
3. Apply the same keys to dashboard, ranking history/comparison, entity
   details, search, recap, research, profiles and report exports in DEV,
   owner and PROD. Check SQL narrowing and projected column contracts,
   cache invalidation and offline snapshots. Avoid inconsistent partial
   changes to the existing analytics.
4. Validate with synthetic localized credits, homonyms, conflicting IDs,
   missing IDs, multi-artist credits, import order, backup roundtrip and
   exact DEV/PROD totals. Measure cold/warm queries, peak RSS and existing
   5M-event acceptance workloads. A private real-export check remains
   useful at the next normal export; no immediate new export is required.
