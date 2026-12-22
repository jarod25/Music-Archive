# Spotify Account Data import (preproduction)

Account Data and Extended Streaming History are separate Spotify exports. Import either ZIP, or supported original JSON members, in any order in DEV or in the owner workspace/CLI. PROD remains read-only. The importer recognizes the official member names, not arbitrary JSON renamed to an account file.

| File | Retained projection |
| --- | --- |
| `StreamingHistory_music_N.json` | End minute (UTC), actual milliseconds, original artist and track credit, separate source marker |
| `PlaylistN.json` | Current ordered music/local/episode entries, surviving addition dates, sanitized add/remove/attribute operations |
| `YourLibrary.json` | Liked tracks, saved album membership, followed artists (name and URI) |
| `WrappedYYYY.json` | Exact exported total in ms, rounded integer minutes in the existing Wrapped archive, ranked IDs, genres and selected unique counts/percentile |
| `YourSoundCapsule.json` | Weekly observed totals and supplied top ten lists |
| `SearchQueries.json` | Monthly search counts only (UTC) |

Account-folder members outside this list (including podcasts, payment, address, identifiers, messages and inferences) are ignored, not parsed or retained. File names in other folders continue through the existing import rules. No account name, collaborator/operation author, search term, IP, or unapproved account fields are retained. Exported playlist titles, tracks that have been removed from playlists, followed artists, ranked IDs and search **counts** are visible after explicit publication; review the archive before publishing.

## History reconciliation

- Music events in Account Data have minute precision, no track URI and no album, device, country, skip or shuffle details. The stored timestamp is a canonical minute boundary, not evidence of the exact second. Counters keep same-minute repeated identical events within a member distinct by ordinal. Equal signatures across overlapping members are treated as duplicates; indistinguishable occurrences split across files cannot be disambiguated.
- Extended History has precedence throughout its **observed first-to-last music minute**. Account events inside that inclusive interval are reported as covered and excluded, even if individual names or durations do not match. This intentionally conservative interval policy avoids inflating listening time; genuine gaps in Extended History cannot be verified/repaired by this policy. Original exports are needed to reconsider excluded events. This is not a claim of event-level matching.
- Outside that interval, account events contribute their actual milliseconds as provisional listening. When a later Extended History import expands the interval, remove superseded account events in the same transaction/member commit; original extended identities remain intact. Import order, repetitions and backup restore preserve the same accepted totals. Result counts distinguish covered, replaced, duplicate and newly imported rows.
- No inferred Spotify track IDs: name/title-only entries may appear separately from a known URI. Album, country and skip-related statistics have unknown metadata for these rows; second-level ordering and estimated sessions are approximate. The Research → Spotify Account Data view reports provisional time and event count.

## Collections and official statistics

- The native playlist format has no reliable playlist ID. Use a hash of the normalized snapshot (name, entry URI/added date sequence, and exported operations). Exact reimports are idempotent; changed or ambiguous snapshots remain separate, even if named identically. Do not automatically merge them with Exportify CSVs or assume reconstruction of historical positions.
- Playlist detail → Spotify playlist operations shows paginated exported add/remove occurrences and attribute changes. These are separate from existing imported snapshots and the surviving-entry growth chart. The history may be incomplete. No previous attribute values or historical track order are asserted.
- Native entries lack track duration, ISRC, artist/album URI, release date and artwork. Unknown duration is represented by the existing zero sentinel (displayed as unknown in detail). Exportify is still useful for richer metadata. Liked membership updates the existing Liked collection; exact matching URIs retain previously imported CSV metadata. Saved album membership is replaced by the native snapshot, retaining prior known add dates by exact URI.
- Imported Wrapped minutes update the official total for that year; exact milliseconds and exported ranks are displayed separately, never added to calculated listening. Names are only displayed where known by exact evidence; otherwise show Spotify URIs. Weekly Sound Capsule and monthly search totals also remain separate from derived playback statistics.
- New browser backups carrying account provenance use version 3. Version 1/2 backups still restore. The owner SQLite migration creates two auxiliary tables; older read-only archives return empty account projections without migration. Public API writes remain blocked.

## Validation

Synthetic tests cover import order, identical repeated occurrences, replacement, playlist homonyms, privacy allowlisting, Wrapped/Sound Capsule, search aggregates, migration and backup roundtrip. Real exports and their private results must never be committed. Run `python -m pytest -q`, `node --test tests/local.test.mjs`, and `python scripts/build_static.py`.
