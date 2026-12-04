# Music research: methodology and roadmap

Status: 0.7.21, synthetic validation only. No real owner archive included.

| Topic | Existing foundation (0.7.20) | Roadmap |
|---|---|---|
| Data quality | Normalization, import warnings, coverage dates | P0 centralized coverage and provenance, added in 0.7.21 |
| Track identity | URI/fallback keys, ISRC groups, local URI count | P0 review-only candidate groups, added; manual validation later |
| Collection vs listening | Playlist membership and listening history | P1 observed-key joins and signed observed-add delay, added |
| Playlist genealogy | Pairwise comparison, similarity and snapshots | P1 selected-reference directional overlap and membership counts, added |
| Archaeology | Discovery/replay/session summaries, rank history | P1 observed gaps and absence, added |
| Time machine | Calendar, arbitrary period recap and rank comparisons | P2 same local calendar day across observed years, added |
| Eras | Monthly observations, annual rankings | P2 adjacent-month artist share distance, sparse/gap-aware segmentation and manual labels |
| DNA | Artist comparison, effective artist count, annual ranks | P2 shared era/annual profile and persistence indicators |
| Chaos | Concentration, shuffle coverage, consecutive repeats | P2 playlist-order vs chronological-session transition measures |
| Classification | No normalized genre or language field | P3 optional explicit provenance-tagged metadata and manual corrections |

## Definitions

- Entry = one current imported playlist row. Identity = nonempty URI, otherwise exact tuple of artist credit and title. Metadata-only identity is a fallback, not proof of identical audio. Local and Spotify URIs remain distinct.
- Candidate evidence: syntactically valid shared ISRC; normalized (NFKC, case, whitespace) full artist/title; or normalized artist/title after removal of a narrowly marked suffix (e.g. "(Live)", "- Remix"). No audio fingerprint, all-pairs matching, automatic merge, or claim of confirmed equivalence. Groups can overlap; local/Spotify group counts are evidence groups, not pairs or confirmed matches. Up to 20 members/group and 50 groups/page.
- Genealogy compares a selected reference collection to other current collections: unique intersection, intersection/reference, intersection/other, Jaccard = intersection/union. Duplicate entries count once per collection. A contained collection does not establish historical origin. Existing snapshot comparisons remain separate.
- Collection vs listening uses positive-duration observed music events and identity keys. Earliest addition date comes from surviving current entries. Signed delay is truncated elapsed UTC 24-hour days from first observed play to that addition; negative means earlier addition. Not actual discovery or continuous retention. No matching history does not prove a never-played track.
- Archaeology sorts by observed playback-end timestamp if needed. A return is an adjacent pair of positive plays of the same identity or artist at least the selected number of 24-hour days apart. Largest qualifying gap and return date are reported once per identity. Inactivity is measured at last positive event anywhere in the archive, not wall-clock today. No assumption of continuous coverage.
- Time machine matches month/day in the selected IANA timezone; lists years containing observations (including zero-duration records), no fabricated empty days. February 29 only in observed leap years. Top five positive-duration artists/tracks per observed date.
- Quality: counts per entry or event, URI type, known metadata, valid ISRC, syntactically supplied album release dates, non-sentinel addition dates, platform and shuffle coverage. Interior unobserved months are gaps between recorded months, not asserted missing exports. Raw source dates are observations; no genre/language fields in the current schema. No inferred genres or audio sizes.

## Performance and privacy

Selected-reference genealogy is O(total playlist memberships), not all-pairs. Candidate grouping uses hash buckets and distinct IDs, O(entries) grouping plus sorting groups/members; no pair enumeration. History joins are O(events + entries) plus sorting unique matches, and archaeology sorts event references only if needed. Returned rows are paginated; relationship list is capped at 100. No raw history journal is added to PROD. Date-level summaries still reveal personal activity; publishing remains an explicit owner decision. DEV keeps imported data in RAM only; no new dependencies, storage, network calls or API tokens. Existing backup and SQLite schemas unchanged.

## Remaining work

- P2 eras/DNA: evidence thresholds and no segmentation across unknown months; distinguish listening shares, diversity and semantic genres. Bounded monthly/annual aggregates, comparison tests and labels without changing history.
- P2 chaos: explicit playlist order versus observed chronological order; sessions, tie handling, unknown metadata coverage, normalized transition metrics and no semantic claims.
- P3 manual validation / genre metadata: versioned optional backup and offline PROD import, source/provenance, no silent identity merge. Test privacy and migration.
- Real data validation: privately import supported exports, compare source counts, investigate missing fields, performance on desktop/mobile and optional 5M synthetic stress. Public release blocked until container audit findings are assessed and repository protection configured.
