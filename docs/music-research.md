# Music research: methodology and roadmap

Status: 0.7.22, synthetic validation only. No real owner archive included.

| Topic | Existing foundation (0.7.20) | Roadmap |
|---|---|---|
| Data quality | Normalization, import warnings, coverage dates | P0 centralized coverage and provenance, added in 0.7.21 |
| Track identity | URI/fallback keys, ISRC groups, local URI count | P0 review-only candidate groups, added; manual validation later |
| Collection vs listening | Playlist membership and listening history | P1 observed-key joins and signed observed-add delay, added |
| Playlist genealogy | Pairwise comparison, similarity and snapshots | P1 selected-reference directional overlap and membership counts, added |
| Archaeology | Discovery/replay/session summaries, rank history | P1 observed gaps and absence, added |
| Time machine | Calendar, arbitrary period recap and rank comparisons | P2 same local calendar day across observed years, added |
| Eras | Monthly observations, annual rankings | P2 adjacent-month artist share distance and sparse/gap-aware segmentation added in 0.7.22; manual labels later |
| DNA | Artist comparison, effective artist count, annual ranks | P2 annual profiles and recurring artists added in 0.7.22 |
| Chaos | Concentration, shuffle coverage, consecutive repeats | P2 playlist-order vs observed-session transition measures added in 0.7.22 |
| Classification | No normalized genre or language field | P3 optional explicit provenance-tagged metadata and manual corrections |

## Definitions

- Entry = one current imported playlist row. Identity = nonempty URI, otherwise exact tuple of artist credit and title. Metadata-only identity is a fallback, not proof of identical audio. Local and Spotify URIs remain distinct.
- Candidate evidence: syntactically valid shared ISRC; normalized (NFKC, case, whitespace) full artist/title; or normalized artist/title after removal of a narrowly marked suffix (e.g. "(Live)", "- Remix"). No audio fingerprint, all-pairs matching, automatic merge, or claim of confirmed equivalence. Groups can overlap; local/Spotify group counts are evidence groups, not pairs or confirmed matches. Up to 20 members/group and 50 groups/page.
- Genealogy compares a selected reference collection to other current collections: unique intersection, intersection/reference, intersection/other, Jaccard = intersection/union. Duplicate entries count once per collection. A contained collection does not establish historical origin. Existing snapshot comparisons remain separate.
- Collection vs listening uses positive-duration observed music events and identity keys. Earliest addition date comes from surviving current entries. Signed delay is truncated elapsed UTC 24-hour days from first observed play to that addition; negative means earlier addition. Not actual discovery or continuous retention. No matching history does not prove a never-played track.
- Archaeology sorts by observed playback-end timestamp if needed. A return is an adjacent pair of positive plays of the same identity or artist at least the selected number of 24-hour days apart. Largest qualifying gap and return date are reported once per identity. Inactivity is measured at last positive event anywhere in the archive, not wall-clock today. No assumption of continuous coverage.
- Time machine matches month/day in the selected IANA timezone; lists years containing observations (including zero-duration records), no fabricated empty days. February 29 only in observed leap years. Top five positive-duration artists/tracks per observed date.
- Quality: counts per entry or event, URI type, known metadata, valid ISRC, calendar-valid supplied album release dates (year, year-month or day), non-sentinel addition dates, platform and shuffle coverage. Interior unobserved months are gaps between recorded months, not asserted missing exports. Raw source dates are observations; no genre/language fields in the current schema. No inferred genres or audio sizes.

## Performance and privacy

Selected-reference genealogy is O(total playlist memberships), not all-pairs. Candidate grouping uses hash buckets and distinct IDs, O(entries) grouping plus sorting groups/members; no pair enumeration. History joins are O(events + entries) plus sorting unique matches, and archaeology sorts event references only if needed. Returned rows are paginated; relationship list is capped at 100. No raw history journal is added to PROD. Date-level summaries still reveal personal activity; publishing remains an explicit owner decision. DEV keeps imported data in RAM only; no new dependencies, storage, network calls or API tokens. Existing backup and SQLite schemas unchanged.

## Remaining work

- P2 refinement: optional manually named periods; representative tracks per detected era; accessible timeline/relationship graphics; longer-term multi-period trends and comparison controls. Current first versions provide tables and explicit metrics without treating them as genres or causal explanations.
- P3 manual validation / genre metadata: versioned optional backup and offline PROD import, source/provenance, no silent identity merge. Test privacy and migration.
- Real data validation: privately import supported exports, compare source counts, investigate missing fields, performance on desktop/mobile and optional 5M synthetic stress. Public release blocked until container audit findings are assessed and repository protection configured.


## Artist-based eras and DNA (0.7.22)

Positive-duration records are aggregated by calendar month in the selected IANA timezone. Artist shares use known artist credit and known-artist listening duration only; no credit splitting or inferred genres. A month/year qualifies if it has at least 20 known-artist positive records on 3 distinct local days and at least 80% of positive listening time with a known artist. These thresholds are transparent heuristic defaults, not statistical guarantees or proof of complete coverage.

Total variation = 1 - sum(min(p_i,q_i)) across artist share distributions. Zero means identical shares and one means no overlap. Adjacent qualifying months with distance below 0.30 have a small observed shift, 0.30–<0.60 moderate, ≥0.60 abrupt. An era segment starts after an abrupt shift, missing month, or insufficient evidence. No interpolation or causal labels. Moderate adjacent changes are not proof of a progressive historical trend. The same distance is used for adjacent qualifying annual profiles. Artist presence counts qualified years, not continuous listening; "in every qualified year" needs at least two such years. Recent changes compare only the latest two adjacent qualified years, in percentage points. Representative artists are top five by known listening time (ties by name); effective artist count is inverse Simpson concentration (1 / sum(p_i²)).

## Musical chaos (0.7.22)

No opaque composite score. Playlist transitions compare consecutive music entries in stored order, retaining duplicates; non-music entries break adjacency. Listening transitions use consecutive positive-duration music observations ordered by playback-end UTC timestamp, skipping timestamp groups with ties (including their boundaries), overlapping observations and gaps >30 minutes between previous end and estimated next start. This is not a reconstruction of the actual queue or shuffle order. Artist change counts only pairs with both credits known. Track identity changes compare observed keys. Album-decade change counts only pairs with two known decades; listening uses only URI matches with one unambiguous observed album decade in imported playlist metadata. Album release may differ from original recording. Unknown genre/language never gets fabricated. Artist concentration weights playlist entries or listening duration; decade jump buckets are 0, 10, 20, 30 and ≥40 years.

Processing is linear in observations plus sorting distinct month/artist aggregates, except chronology which sorts references only for unsorted input. Top five artist summaries use bounded selection rather than sorting entire catalogs. No all-pairs track comparisons. Month/artist maps are proportional to observed distinct pairs; synthetic scale tests do not establish memory guarantees for arbitrary data cardinality. All output remains aggregate and paginated; public privacy limitations still apply.

## Research refinements (0.7.23)

Era representative tracks are the top five observed identities by positive playback duration inside each detected segment (not necessarily the most representative semantic genres). Aggregation uses monthly identity maps only for era results. Gradual drift requires three consecutive qualified months, both adjacent total-variation distances in [0.30,0.60), and first-to-last distance >=0.60. A signal is not a causal claim; gaps never bridge. Snapshot retention counts distinct identities once per version: present in every recorded snapshot, absent in the latest, or observed again after absence in an intermediate snapshot. The counts cannot establish uninterrupted retention, and snapshots with unknown dates are still ordered by version. No pairwise track matching or persistence changes.

## Streamed production research (0.7.24)

The NDJSON child feeds records into the same reducers as DEV for quality, collection listening, time machine, profiles and, for explicitly ordered SQLite input, archaeology and listening transitions. No full event array is retained by these reducers. State is proportional to the distinct identities/periods required by each calculation, rather than a universal fixed memory cap. The legacy input path remains available and chronological order is verified in streaming mode. Production benchmarks exercise the actual HTTP endpoints.

## Owner annotations (0.7.25)

Labels are keyed by exact IANA timezone string and start/end months; they are user-supplied names, not inferred genres. Pair reviews are unordered exact identity keys with four explicit owner statuses (same recording, different recording, related version, uncertain). The judgment is not a verified audio fingerprint and never merges identities or changes statistics. Only members displayed in a candidate group can be reviewed there. Old annotations survive changes to observed data and can be exported/imported; they are not silently remapped. In PROD the owner must explicitly import the notes JSON offline and all stored annotations are readable publicly; never include private text. Maximum 2,000 records and 1 MiB serialized data. No automatic storage in DEV.

## Explicit classifications (0.7.26)

Each classification maps one exact identity and dimension (genre, subgenre, language) to one label and source supplied by the owner. No inference, artist-level propagation, taxonomy enforcement, or automatic source verification. Playlist weights are entries; listening weights are positive-duration milliseconds. Coverage is known weight / total weight, with both known-only and all-weight shares shown. The annual view uses local calendar years; no unobserved year reconstruction. Change rate divides changes by eligible pairs with both labels known; chronological exclusions are shared with Musical Chaos. Unknown pairs are excluded from the denominator, not treated as stable. A local URI and a Spotify URI remain independent even when an owner reviews them as the same recording. The annotation limits remain 2,000 records combined and 1 MiB. The owner may explicitly import/export all records; the UI displays the first 100 provenance rows for a dimension and up to 100 latest annual profiles. Publication makes annotations and sources public.

## Listening lifecycle (0.7.27)

Track or artist identity is observed from positive-duration events. A return requires a strictly later playback-end timestamp; simultaneous observations do not establish ordering or a later return. Delay buckets use elapsed UTC duration. For each first-observed local year cohort and horizon (7, 30, 90, 365 days), eligibility requires at least that much elapsed time from first observation to the archive's last positive music event. The rate is the number of eligible identities with a later observed play within the horizon divided by eligible identities; ineligible identities are explicitly censored, even if already replayed. A zero rate is not proof of no actual return. Annual profile counts distinct observed identities, identities first observed in that calendar year and older returning identities; first-year listening share is listening duration for identities first observed that year / known-identity duration. Unknown artist records are counted separately. No actual discovery dates or continuous coverage are claimed. State scales with distinct identities and year memberships; SQL-ordered PROD records stream without full history arrays.

## High-cardinality tests (0.7.28)

A single reusable DEV order index avoids repeated full reference arrays across chronology-based research. Journal keeps its descending timestamp/ascending ID rule; switching ordering drops the previous index. Chronological reducers still ignore zero-duration observations where specified. Scale workflow verifies 5M synthetic events with 100k track and 10k artist identities, while regular CI retains its 2M baseline. Collection benchmark imports 240k CSV memberships and tests actual genealogy, identity candidates, adjacency and snapshot retention. These are controlled fixtures, not user data or device-specific capacity guarantees.

## Packed subprocess transport (0.7.29)

The trusted Python bridge sends up to 256 normalized eight-column tuples per line, with an explicit rows-v1 header. The shared Node engine validates row shape and chronological monotonicity before feeding the existing reducers. No new public endpoint or schema migration; legacy object NDJSON remains available for tests and compatibility. This targets serialization and pipe overhead, not a change to statistical definitions.

## Large classification catalogs (0.7.32)

The 0.7.26 annotation ceiling is superseded by 2,000 era/review records plus 60,000 classifications, subject to a shared 16 MiB UTF-8 JSON limit. Public read-only section projections return counts and the requested records only, without hiding anything from the full explicitly published annotation endpoint. The server still validates the bounded whole notes document. All labels retain their source and exact identity. The scale workflow now includes compressed backup fresh restore at five million events; atomic replacement of a populated five-million-event session is not implied.

## Research pagination (0.7.33)

Collection listening, archaeology, musical profiles, classifications, lifecycle and time machine use bounded 200-row cached blocks for 50-row public pages. A request that crosses a block boundary uses an exact 50-row calculation. No change in sort order, totals, filter semantics, or published page size. The server cache still enforces its byte budget; very large results may not be cached. DEV retains its bounded entry count and clears cache on mutation. Candidate groups remain fixed at 50 because of nested members.

## Bulk classification CSV (0.7.35)

An explicit owner-provided UTF-8 CSV may merge classification rows keyed by exact identity and dimension. The required columns are identity, dimension, label and source; duplicate keys, unknown dimensions, missing provenance, malformed CSV or limit violations reject the batch before any mutation. Existing matching records are replaced, unrelated annotations remain, no labels are inferred or propagated. Export the complete notes JSON for offline production publication if intended.

## Listening concentration (0.7.36)

Weights are positive playback milliseconds or counts of positive music observations. Artist mode excludes unknown artists from distribution denominators but reports coverage as known / total weight. Track mode uses exact URI or metadata fallback. For n observed identities sorted by descending weight, top p% includes ceil(n*p/100) identities. The half/eighty thresholds are the minimum identity count reaching 50/80% of known weight. With shares q_i, effective identities = 1/sum(q_i²); entropy evenness = -sum(q_i ln q_i)/ln(n) (defined as 1 for a single identity); descending-rank Gini = (n+1)/n - 2 sum((i+1)q_i)/n for zero-based rank i. Empty distributions return null, no unknown labels are inferred. Local-year summaries include observed years only. These metrics reflect recorded behavior rather than intrinsic genre diversity or global popularity. Memory scales with distinct identity/year memberships, sorting O(k log k) per summary, no pairwise track comparisons.

## Legacy streaming (0.7.37)

All seven legacy history analyses (entity, ranking comparison, ranking history, multi-artists, search, recap, decades) now consume NDJSON via shared synchronous generator reducers. Input ordering and preexisting coverage definitions remain unchanged; no full parsed history array is required. Rank/catalog state remains proportional to observed identity/year memberships, and ranking summary generation can still be expensive for broad year ranges. Production benchmark now includes ranking history and recap at the configured synthetic event count.

## Playlist diversity comparison (0.7.38)

Each collection is evaluated independently using current music entries. Distinct identity uses URI or metadata fallback; duplicate entries are entry count minus distinct identities within the same collection (not across collections). Artist credits remain exact exported strings, weighted by entries including repetitions. Known-credit coverage is known-credit entries / music entries. Effective credits use reciprocal Simpson concentration; evenness uses normalized Shannon entropy (one known credit = 1, none = null). Release decade coverage uses strict valid album-release metadata, not recording origin. No synthetic genres or popularity estimates. Search applies to displayed playlist names; totals cover matching collections. One scan per collection and sort of summary rows, no pairwise collection comparisons.

## Collection source scoping (0.7.39)

The production adapter restricts SQL playlist/entry reads only for analyses whose inputs are independently scoped. Genealogy, similarity, broad library and listening-mode release mapping retain full inputs. Playlist-only search receives names and no entries; empty search receives no source data. Invalid library selection retains its historical all-collections fallback; explicit invalid candidate/collection IDs retain existing errors. No changes to public statistics.
