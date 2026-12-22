# Changelog

## Unreleased — Spotify Account Data

- Import native account listening, playlists and modification operations, liked tracks, saved albums, followed artists, Wrapped, Sound Capsule and monthly search counts in DEV and owner/CLI.
- Prefer extended history over overlapping minute-precision events; automatically replace provisional rows on later imports without changing extended event fingerprints. Preserve source provenance in SQLite and version 3 portable backups.
- Add Research account data and playlist operation views, explicit import results, privacy allowlisting and synthetic regression/browser fixtures. See [the source contract](docs/spotify-account-data.md).

## Unreleased — MVP 0 identity resolution (phase 1)

- Add a read-only Spotify ID evidence audit and candidate-only artist/album previews in DEV, owner and PROD. Preserve source names, fingerprints and existing analytics until the identity migration is complete.
- Add bounded streamed resolution, synthetic localization/homonym parity tests and an isolated 5M-event reducer benchmark. Document remaining MVP 0 acceptance gates.

## 0.9.3 — Spotify identity resolution (MVP 0 candidate)

- Move the immutable runtime to matched official Alpine 3.24 Python/Node images to remove the unused vulnerable Debian Perl dependency. Preserve the scanner gate, non-root permissions and Compose contract; add actual-container identity/calendar parity and a bounded performance/RSS check.

- Group confirmed artist/album identities using typed Spotify URIs from current
  collection evidence; preserve distinct homonyms, original credits and safe
  fallbacks for ambiguous, local or unlisted tracks.
- Support explicit verified artist aliases in DEV and private administration;
  retain them in existing research notes, backups and publication.
- Share derived keys across dashboard, listening analytics and research;
  keep raw histories, fingerprints, snapshots and evidence audit unchanged.
- Use bounded streaming evidence, indexed entity candidates and revision-aware
  caches; invalidate older prepared statistics.
- Add localized identity, parity, authorization and backup regressions and an
  isolated 5M/50M projection benchmark. See the identity-resolution release gates.

## 0.9.2 — private owner login and revocable sessions

- Replace browser HTTP Basic with an owner-only bilingual login page and opaque, server-revocable sessions; add idle/absolute expiry, bounded credential attempts and explicit logout.
- Require same-origin POSTs, reject legacy Basic credentials, preserve the public read-only allowlist, and cover owner publication operations with session-based tests and a real-browser CI smoke scenario.
- Add an owner-only session status and revoke-other-sessions page; rotate the current token without extending the absolute deadline.
- Preserve the browser Origin header for private native POST forms with a same-origin referrer policy, without accepting null origins.

## 0.9.1 — explicit archive publication and recovery

- Publish a validated working copy atomically, retain the previous public generation, and reject mixed-revision responses.
- Restore the retained public archive without changing working data, and refresh bounded public precomputations in an isolated read-only process.
- Expose the three actions only in the authenticated owner workspace; preserve strict public read-only access.

## 0.9.0 — owner-only browser authentication

- Protect the separate writable administration HTTP service with a generated high-entropy credential, mandatory origin configuration and strict write-origin checks. Public PROD remains read-only; publication workflow is still separate.

## 0.8.11 — performance-phase closure and verification

- Isolate JSON decoder depth failures to the affected archive member, preserving rollback and valid siblings.
- Validate portable backups with both listening history and collections; compare JSON values independently of object property order.
- Report independent full cold-dashboard wall and CPU timing with exact public response parity after normal stress measurements.

## 0.8.10 — reduce cold dashboard work

- Reuse a bounded 24-hour calendar table for audited Tokyo/Paris dates, preserving exact conversion on transition days and unsupported timestamps.
- Reuse verified full-history rankings from another zone's snapshot if the target snapshot is missing.

## 0.8.9 — reuse search pages and reduce playlist import work

- Reuse bounded global search blocks while preserving public 25-row pages.
- Resolve CSV aliases once and compare playlist snapshots without identity-list copies.
- Update only changed playlist entries with NULL-safe SQLite upserts; delete obsolete positions.

## 0.8.8 — reuse annual pages and narrow local quality transport

- Reuse bounded 100-row annual ranking blocks without changing public 25-row pagination.
- Keep full event quality counts in Python, transfer only observed-hour coverage for audited Tokyo/Paris dates, and fall back for unsupported data.

## 0.8.7 — streamline annual ranking summaries

- Avoid temporary per-year summary objects and defer full summaries for alphabetically ordered all-identity pages.

## 0.8.6 — portable offline snapshots and narrow concentration transport

- Verify archive and snapshot bytes offline before rebinding transferred snapshot identities, retaining existing runtime checks.
- Omit unused title and artist names for URI-backed track concentration while preserving URI-less fallback metadata.

## 0.8.5 — compact dashboard cache and history allocation

- Retain large JSON-only dashboard results in serialized form when expanded objects exceed the existing heap estimate; keep both budgets and avoid repeated full scans on metric switches.
- Avoid unnecessary annual history buckets and redundant map writes; preserve discovery context and exact output.

## 0.8.4 — lower collection allocation and reusable research pages

- Copy metadata only on enrichment; bound collection and recording rankings.
- Narrow SQLite projections and preserve legacy optional columns.
- Allocate version-candidate membership maps only on distinct collisions.
- Reuse semantic cache keys and bounded research page blocks.
- Bound estimated retained Python cache objects as well as serialized response sizes; preserve warm-hit and duplicate-miss behavior.

## 0.8.3 — backup validation and bounded playlist comparisons

- Reconcile private portable and SQLite backup roundtrips locally.
- Use identity-only similarity sets and materialize only the requested playlist comparison page.

## 0.8.2 — edition parity

- Align DEV musical profiles with chronological PROD traversal, reusing the existing order index.
- Add optional local-only DEV/PROD API reconciliation over a private Spotify export and synthetic regression tests.

## 0.8.1 — responsive loading states and ranking reconciliation

- Add inline analysis spinners and delayed sticky foreground loading feedback, including report preparation.
- Keep loading ownership with the newest refresh, clear error placeholders and respect reduced-motion preferences.
- Verify loading lifecycle in deterministic unit and delayed-worker browser tests.
- Extend private-export validation to independently sort exact top-100 rankings across identity categories, time zones and metrics.

## 0.8.0 — private real-export validation

- Start the real-export correctness phase after the final 0.7 performance batch.
- Add an offline disposable-database validator for independent Spotify ZIP parsing, exact deduplication and stored row parity, repeat import, SQLite integrity and dashboard reconciliation in three time zones.
- Keep real archives and results private; exercise only a synthetic fixture in public CI.

## 0.7.128 — final performance-phase batch

- Project only the audited collection fields used by each analysis, preserving the full-source endpoint and legacy optional fields.
- Canonicalize nine additional analysis cache keys without discarding consumed parameters or validation semantics.
- Extend optional offline preparation to 21 bounded default analysis responses, including musical eras and DNA.
- Add exact parity tests, cache reuse checks and collection projection measurements.

The next development phase focuses on private real-export validation, correctness and usability rather than additional synthetic-only optimization releases.

## 0.7.127 — sealed rankings and reduced dashboard scans

- Release completed annual ranking hash tables into compact ordinal arrays for bounded top and multi-artist queries, with exact metadata/rank semantics and broad-search fallback.
- Calculate UTC history quality directly from SQLite rows; retain the shared collection reducer and legacy fallback.
- Avoid redundant artist/album metadata checks in dashboard aggregation.
- Reuse cached same-revision full-history rankings when switching between supported dashboard zones; recalculate only local calendar fields.
- Add reference parity tests and paired benchmarks without changing schema, public APIs, or security controls.

## 0.7.126 — bounded musical profile scans

- Finalize safe completed monthly and annual profile buckets during ordered history scans, retaining exact chronological aggregation and drift windows.
- Avoid constructing era aggregates for transition/drift views that only expose era counts. Keep reference fallback for extreme dates and unordered input.
- Add paired RSS/CPU benchmarks and bridge parity tests.

## 0.7.125 — Compact ranking and optional offline analyses

- Pack annual ranking counters in typed arrays and reuse canonical identities for validated history streams.
- Optionally precompute a fixed set of exact analysis responses offline, with strict revision/runtime validation and live fallback.
- Reuse the import JSON encoder and bounded platform classification cache without changing fingerprints.
- Reject nonmatching search metadata before constructing identity JSON when no detail is selected.
- Measure Linux executable peak RSS via VmHWM and profile individual production benchmark endpoints; retain explicitly labeled legacy metrics.
- Add exact parity tests and paired benchmarks for these changes.

## 0.7.124 — bounded annual research state

- Finalize immutable annual buckets during validated ordered history scans for history, lifecycle and concentration; retain exact global aggregates and conservative timezone boundaries.
- Reuse history repeat catalog membership and remove unused lifecycle counters. Add reducer parity tests and isolated per-process CPU/RSS benchmarks.

## 0.7.123 — shared dashboard scans and bounded analysis state

- Share whole-history identity rankings and calendar scans across the three offline dashboard zones.
- Reuse validated timestamp clock paths in the private production bridge while preserving legacy offsets.
- Release immutable Insights monthly maps during ordered scans, retaining exact global counters and results. Add parity tests and paired CPU, RSS and endpoint benchmarks.

## 0.7.122 — initial bulk import and buffer lifetime

- Defer known secondary indexes transactionally for large initial history loads, retaining primary-key deduplication and rollback semantics.
- Avoid the redundant request buffer copy and overlapping decompressed ZIP members. Add full import comparison and rollback/parity tests.

## 0.7.121 — audited history transport contracts

- Group minimal SQLite projections across decades, artist rankings, artist-only research, quality and insights, and filter zero-duration rows only for audited positive-only reducers.
- Preserve old encodings, coverage and legacy metadata fallback; test complete analysis parity and transport cost by family.

## 0.7.120 — index-scope period comparisons and recap

- Read only disjoint date windows and coverage edges for read-only PROD recap and ranking comparison, preserving exact local coverage and positive-event semantics.
- Merge overlapping ranges, keep a single read snapshot and fall back to full scans for unsupported or complete ranges; add API-calculation parity and end-to-end timing tests.

## 0.7.119 — project collection metadata for audited reducers

- Read and serialize only the playlist entry fields needed by search and listening decades, avoiding unused timestamp conversion.
- Preserve raw admin source, legacy artwork fallback and exact analysis output; add API parity and source/serialization benchmarks.

## 0.7.118 — scope ranking comparison identity work to active windows

- Keep full coverage while skipping identity construction for plays outside both requested windows; reuse local-day period membership.
- Preserve overlapping periods, exact complete ranks and stable metadata; add cross-timezone parity and narrow/wide benchmark.

## 0.7.117 — roll up calendar totals from local days

- Update daily listening totals in the hot PROD dashboard loop and derive month, year and ISO-week sums from positive local days after the scan.
- Preserve exact integer totals, records, timezone boundaries and heatmap; compare legacy, reference and rollup paths on the same SQLite fixture.

## 0.7.116 — reuse playlist count and growth summaries

- Cache only revision-scoped aggregate playlist counts and monthly addition counts, with a small separate bounded budget.
- Preserve exact filtered counts, row pagination, admin behavior and read-only protections; add endpoint parity, invalidation and ten-page timing tests.

## 0.7.115 — album-aware production history transport

- Project six fields for search, recap and album ranking/entity analytics instead of reading unused observation metadata.
- Preserve full and core transport compatibility; add exact endpoint/protocol parity and a same-run payload benchmark.

## 0.7.114 — numeric dashboard ranking cutoff

- Select 101 numeric leaders before converting UTF-16 ranking keys; revisit only exact boundary ties when needed.
- Preserve stable Unicode ordering and use the original path for small collections and sampled dense ties; add parity and timing tests.

## 0.7.113 — compact duplicate playlist grouping

- Avoid repeated set copies and named SQLite row lookups in the PROD playlist catalogue.
- Preserve exact nonempty identity sets and catalogue order; add endpoint parity and same-run CPU/allocation benchmark.

## 0.7.112 — revision-scoped snapshot page reuse

- Reuse four-page snapshot blocks in the existing PROD result cache; avoid restarting the analysis subprocess for adjacent pages.
- Keep exact public pagination, revision invalidation, read-only protection and legacy behavior.
- Add API cache/slot/revision tests and JS page projection parity.

## 0.7.111 — compact snapshot version summaries

- Calculate adjacent snapshot change counts without allocating full comparison rows.
- Reuse occurrence keys across adjacent versions and preserve exact duplicate and relative-order semantics.
- Add randomized parity and a 20-version, 20,000-track benchmark.

## 0.7.110 — bounded archive search

- Normalize ranking scores once per matching result and keep only a bounded prefix for shallow search pages.
- Allocate collection membership maps only for results that need them.
- Preserve exact results and details, including Unicode search, ties and deep pages; add parity and broad-search timing benchmarks.

## 0.7.109 — narrow history transport and import normalization

- Extend core history projection to audited reducers without album, shuffle or platform dependencies; preserve full rows for other analyses.
- Use positional SQLite cursors in streamed history and production stats.
- Reuse validated canonical UTC import timestamps without changing stored timestamps or legacy fingerprints.
- Extend projection, timestamp parity and CPU benchmarks.

## 0.7.108 — compact production identity counters

- Store compact positional statistics accumulators and materialize public dictionaries only for top ranking rows.
- Preserve canonical Unicode tie breaks, missing metadata, exact counts and both ranking metrics.
- Add same-database reference parity and CPU/wall-time benchmarks.

## 0.7.107 — timestamp and journal hot paths

- Reuse validated canonical UTC timestamp components for public millisecond formatting; retain exact legacy fallback.
- Count guaranteed local journal interior ranges arithmetically and project only the requested page for unsearched indexed history.
- Add timestamp and timezone/page parity tests plus same-run benchmarks.
- Run JavaScript syntax, static build and unit tests before expensive CI benchmarks; cancel superseded scale runs for the same ref.
- Compact out-of-collection identities in matched/unobserved views and bound shallow annual ranking summary pages; preserve exact totals and deep-page fallback.

## 0.7.106 — adaptive research result paging

- Stream collection and archaeology candidates into bounded stable page selection for shallow pages; retain exact full-sort fallback for deep pages.
- Preserve total matches and all summaries; add exact parity and targeted benchmark.

## 0.7.105 — demand-specific DNA lists

- Avoid constructing and sorting Musical DNA lists that the requested view does not use.
- Preserve shared persistence counts and movement metadata; add complete parity and benchmark tests.

## 0.7.104 — bounded stable research rankings

- Avoid full sorting for fixed-prefix history, entity, insights and recap rankings; keep stable insertion-order ties.
- Find recap peak day in a single pass; add exact stable-sort comparisons and timing diagnostics.

## 0.7.103 — scoped annual ranking aggregates

- Avoid allocating per-year identity counters outside the requested ranking range, retaining global metadata and coverage.
- Preserve exact search, details, selected-artist timelines and full-range results; add parity and same-run timing tests.

## 0.7.102 — optional offline dashboard precalculation

- Prepare full-history UTC/Tokyo/Paris dashboard aggregates during owner administration after checkpointing.
- Read bounded revision/version/timezone-matched sidecars on cold PROD requests; otherwise calculate normally.
- Preserve filtered queries, read-only service and existing public output; no new HTTP endpoint.

## 0.7.101 — production calendar counters

- Reuse direct mutable calendar counters instead of repeated dictionary updates, preserving addition order and output.
- Add complete parity checks and same-database elapsed/CPU comparisons.

## 0.7.100 — shared-server resource budget

- Keep extreme workloads available for manual diagnostics, no longer automatically run above 5M.
- Test PROD with one computation slot and a 1024 MiB Node heap; report separate peak RSS and cumulative CPU usage.
- Add an optional, configurable Compose override for a shared host; leave default deployment behavior unchanged.

## 0.7.99 — scoped history collections

- Avoid loading any playlist catalog for unselected history, and load only the exact selected playlist otherwise in PROD and DEV.
- Preserve unknown-ID and exact matching semantics; test complete results against the full catalog.

## 0.7.98 — semantic production cache keys

- Canonicalize only audited reducer parameters after validation and page planning, so equivalent requests reuse bounded cached results.
- Preserve meaningful query distinctions and unknown analysis keys; verify results and actual calculation counts at HTTP endpoints.

## 0.7.97 — production hour projection reuse

- Reuse request-local runtime-checked date/hour projections for Tokyo and Paris statistics without changing exact scope or heatmap results.
- Preserve general parsing, other zones and historical/future fallback; add endpoint parity and comparative benchmarks.

## 0.7.96 — narrow production event transport

- Project five required fields from SQLite for four research reducers; retain the original protocol elsewhere.
- Add full/projected protocol and endpoint parity checks plus an isolated transport benchmark.

## 0.7.95 — normalized DEV research clocks

- Use the existing trusted normalized clock in history, listening insights, quality, concentration and musical profiles for validated DEV events.
- Match warmed and demanded calculations and retain the general default for other callers.
- Add exact full-result DST, restored-session and fallback parity tests plus same-run analysis benchmarks.

## 0.7.94 — experimental columnar event blocks

- Add opt-in typed numeric columns and metadata dictionary over the segmented digest index; default DEV storage remains unchanged.
- Preserve full identity, insertion order, exact canonical timestamp reconstruction, portable rows and platform enrichment.
- Add parity tests across block boundaries, staged imports, analytics and compressed restore; compare both backends at 1M and attempt a guarded 50M retained import plus stats/concentration stress.

## 0.7.93 — insights hot aggregate reuse

- Reuse the latest day scope and monthly aggregate, skipping redundant calendar and Map/Set operations.
- Preserve historical repeats, exact rankings and public output; add parity tests and a same-run benchmark.

## 0.7.92 — Paris hourly conversion reuse

- Reuse runtime-checked UTC-hour local projections for normalized Europe/Paris events in the documented historical interval.
- Keep the exact general Intl path for other inputs or disagreeing endpoints.
- Add DST parity tests and same-run 250k-event clock benchmark.

## 0.7.91 — experimental segmented archive index

- Add an opt-in full-digest prefix index with bounded leaves and insertion-ordered row blocks; default DEV storage is unchanged.
- Test prefix saturation, block boundaries, replacement, staged import parity, analytics and portable restore.
- Compare both backends at 1M events and attempt a retained 25M-event parser/store/analytics stress test on a guarded runner.

## 0.7.90 — direct calendar counters

- Reuse direct day/week/month/year aggregation references on normalized history instead of repeated calendar map lookups.
- Preserve per-event addition order, exact scopes and legacy fallback.
- Add complete parity tests and same-run calendar counter benchmark.

## 0.7.89 — extreme-scale diagnostics

- Add a separate 10M-event actual DEV import and analysis job with dense synthetic history and RSS/heap checkpoints.
- Exercise real iterable statistics and concentration reducers on 25M and 50M generated events, with exact expected results.
- Preserve existing 5M DEV, PROD and backup gates; do not raise production or portable backup limits.

## 0.7.88 — era track ownership

- Transfer private monthly track maps and new track rows into era summaries instead of cloning them.
- Release track maps for unqualified months immediately during era assembly.
- Preserve exact chronology, representative metadata, sums and ranking; compare full results with the prior implementation.

## 0.7.87 — local journal interior range

- Skip local-day conversion for guaranteed interior UTC dates and nonmatching search text on a trusted journal index.
- Retain exact local filtering at period boundaries and the calendar-extreme fallback.
- Compare complete results against the prior indexed scan and benchmark dense and selective searches.

## 0.7.86 — avoid doomed chronological speculation

- Skip ordered speculative reducers when the DEV store is known unordered and no chronological index exists.
- Keep exact foreground sorting, non-ordered warm tasks and reuse of existing chronological indexes.
- Test out-of-order append, foreground parity, journal index switching and mutation invalidation.

## 0.7.85 — chronological journal construction

- Reverse verified ascending journal reference arrays and sort only equal-timestamp runs by full digest.
- Bound temporary tie slices and retain exact fallback for large runs or unordered stores.
- Test threshold boundaries, original source order and append invalidation; compare same-run index construction.

## 0.7.84 — adaptive speculative resource limits

- Enforce device-aware prefetch limits in the worker; disable speculation on small devices and reduce intermediate-profile slices and scope.
- Preserve exact demanded analyses and existing default profile without hints.
- Test capability decisions, actual cooperative batches and result parity.

## 0.7.83 — collection summary reuse

- Keep the original exact summary algorithm after rejecting a slower single-traversal candidate.
- Reuse a bounded summary across history-only imports; invalidate on labels and collection changes.
- Test exact summaries and mutation boundaries; benchmark actual reuse across a history-only import on 100k memberships.

## 0.7.82 — chronological scope termination

- Compare canonical timestamps directly with coarse scope boundaries and stop early on verified ascending archives.
- Preserve exact local filtering, summary invalidation and unordered fallback without additional indexing.
- Test visit counts, time-zone parity and out-of-order imports; benchmark the early-stop path.

## 0.7.81 — filtered playlist page reuse

- Reuse bounded 500-row playlist search blocks for adjacent pages, without retaining a full filtered index.
- Preserve exact totals, current labels and direct fallback for crossing offsets; invalidate on collection replacement and restore.
- Add response parity, mutation and 100k-entry paging benchmarks.

## 0.7.80 — DEV playlist page reuse

- Reuse bounded monthly growth results across playlist pages and history imports.
- Count filtered matches without allocating a full match array; retain exact page semantics.
- Test search, offsets, replacement and restore; benchmark 20 pages on a 100k-entry playlist.

## 0.7.79 — preproduction deployment rehearsal

- Exercise owner CLI preparation, legacy migration, deduplication and persistent data through the real Compose service.
- Replace the container and compare public responses, assert byte-for-byte DB preservation, blocked writes and missing-DB behavior.
- Run on synthetic fixtures and loopback only; no public deployment or image publication.

## 0.7.78 — local-day selection reuse

- Reuse the exact date/year filter decision across consecutive local-day events.
- Defer hour extraction until a selected positive-duration event contributes to the heatmap.
- Verify full stats parity with ordered/unordered histories and summary reuse; benchmark the combined day-reuse path.

## 0.7.77 — history scope summaries

- Reuse global bounds and available local years across scoped DEV statistics.
- Skip irrelevant UTC candidates before exact local conversion without changing aggregation order.
- Bound summaries to four zones and invalidate on history changes; add boundary and mutation parity tests.

## 0.7.76 — library scalar reuse

- Reuse four library counts across DEV history and scope changes without retaining a URI set.
- Invalidate on playlist import/replacement, demo, clear and restore; preserve independent saved-album and listening aggregates.
- Test mutation boundaries and compare repeated scope computation on 250k entries.

## 0.7.75 — shared library counters

- Count track/local URI identities and playlist memberships in a single DEV traversal.
- Combine PROD membership and distinct-prefix counts into one SQLite aggregate query using FILTER (reject slower CASE variant).
- Add exact count parity tests and 250k-entry same-run benchmarks for both editions.

## 0.7.74 — adaptive import resource budget

- Select bounded native digest batches and JSON thresholds from conservative browser capability hints.
- Disable ZIP lookahead on low-resource profiles; retain the existing default without hints.
- Verify exact IDs, counts, progress and malformed-input rejection across profiles; measure synthetic profile timings.

## 0.7.73 — strict security report validation

- Reject unrecognized scanner severity/fix-state labels and malformed fix-version lists.
- Escape scanner-controlled metadata in audit logs; retain the existing blocking policy and residual inventory.
- Add malformed report, recognized state and log injection regression tests.

## 0.7.72 — adjacent exact identity reuse

- Reuse a full SHA-256 computation only for exactly equal consecutive canonical identities within a bounded batch.
- Preserve event IDs, ordering, duplicate/excluded counts and privacy boundaries.
- Add digest call diagnostics and separate unique/repeated same-run benchmarks.

## 0.7.71 — bounded metadata interning

- Bound retained metadata string payload as well as the number and length of interned entries.
- Preserve every original row value and fingerprint when the pool is full.
- Test independent admission limits, Unicode, reset and normalized import parity.

## 0.7.70 — semantic no-op import cache reuse

- Preserve cached DEV analytics after validated history imports that change neither rows nor metadata.
- Keep invalidation for new rows and legacy platform enrichment; preserve import counts and validation.
- Test byte-different duplicates, excluded-only/empty members, enrichment and new rows; measure cache reuse at scale.

## 0.7.69 — prefetch failure isolation

- Avoid needless key canonicalization when there is no active speculative task.
- Isolate invalid keys and cleanup failures from foreground navigation; detach state first.
- Cover failure recovery and later task promotion; expand scale CI triggers to worker/cache modules.

## 0.7.68 — direct digest decoding

- Decode canonical SHA-256 hexadecimal IDs directly with numeric nibbles.
- Require exactly 64 lowercase hexadecimal characters in compact and plain backup validation.
- Add all-byte parity, malformed-ID tests and same-run conversion timings.

## 0.7.67 — indexed local-date journal

- Narrow non-UTC date filters using the existing UTC index plus a conservative day on either side.
- Retain exact IANA conversion and full scan at calendar extremes.
- Add DST, offset, leap-day and pagination parity tests; compare complete filtered responses.

## 0.7.66 — normalized Tokyo clock

- Reuse the last UTC hour's Tokyo day/hour on validated DEV statistics rows only.
- Preserve the existing verified interval, checked raw-input path and general IANA conversion.
- Add boundary, unordered and full statistics parity tests and clock benchmark.

## 0.7.65 — member-local platform normalization

- Reuse the last short platform classification within one DEV or PROD history member.
- Preserve raw fingerprint inputs, category semantics and privacy; avoid persistent raw metadata caches.
- Add exact identity/category parity tests and same-run DEV normalization timings.

## 0.7.64 — bounded ZIP lookahead

- Overlap hashing with extraction of one small next deflated member; keep large members sequential.
- Preserve CRC validation, member order, failure recovery and extraction bounds.
- Test bounded scheduling and actual decompression; compare full import paths on identical ZIP members.

## 0.7.63 — packed restore insertion

- Convert each validated backup identity once and construct the final compact row directly.
- Preserve duplicate rejection, chronological tracking, public JSON and atomic restore.
- Compare plain and compact restore across all byte values; benchmark direct insertion.

## 0.7.62 — filtered journal page reuse

- Cache bounded 200-row blocks for scanned journal queries, return exact 50-row public pages.
- Keep fast UTC range-only queries on direct index access and preserve cache invalidation.
- Test overlapping rows, arbitrary offsets, query scopes and imports; measure adjacent page latency at 5M events.

## 0.7.61 — indexed UTC journal

- Resolve UTC date and year scopes by binary search on the existing journal index.
- Avoid time-zone conversion in unfiltered text searches; preserve exact non-UTC filtering and pagination.
- Measure filtered journal latency at 5M events; expand scale triggers to analytics and server changes.

## 0.7.60 — accurate finalization progress

- Show real history, validation and insertion progress, phase-local percentages and measured history throughput.
- Keep the elapsed clock through finalization and avoid fake overall percentages or ETA.
- Isolate progress observers from atomic commit and test cached no-op reimports.

## 0.7.59 — backup row reader

- Parse complete in-chunk backup rows without unnecessary async continuations or fragment arrays.
- Retain bounded streaming fallback, strict UTF-8, JSON validation and atomic restore.
- Add arbitrary chunk-boundary and malformed-data parity tests plus same-run reader timings.

## 0.7.58 — PROD shared ranking metrics

- Compute both ranking metrics from one scoped SQLite scan and share the bounded revision-keyed cache.
- Reuse local-day metadata without changing time zones, selection or ranking tie breaks.
- Verify exact ADMIN/PROD response parity, one calculation across metric switches and public validation.

## 0.7.57 — PROD import hot path

- Use bounded native Python JSON parsing for small members, retain strict decoding and large-member scanner.
- Skip redundant SQLite platform updates for wholly new insert batches; preserve mixed-batch enrichment.
- Avoid common timestamp and integer conversion overhead; test parser parity and transactional rollback.

## 0.7.56 — prefetch promotion

- Finish an exactly matching in-progress speculative analysis instead of discarding completed work.
- Preserve canonical cache keys, mutation barriers, cancellation, bounded memory and ordinary-read fallback.
- Add deterministic scheduler and result/invalidation parity tests.

## 0.7.55 — joined digest batches

- Join Web Crypto promises once per owned import batch rather than wrapping each digest in another async function.
- Preserve full SHA-256, event order, exact deduplication and compact serialization.
- Add mixed-length Unicode/scanner parity tests and alternating digest timing trials.

## 0.7.54 — compact staging

- Construct final compact history rows during normalization and transfer ownership after complete member validation.
- Avoid a second event object and adopt the first staging map without rehashing its keys.
- Add atomic validation, chronology, serialized parity and same-run commit benchmarks.

## 0.7.53 — import stage diagnostics

- Measure source, parse, normalize, hash and staging times in opt-in internal benchmarks.
- Compare bounded batch sizes with identical fingerprints and progress; keep the validated production default pending evidence.
- Add native/scanner batch-size parity tests.

## 0.7.52 — CSV row projection

- Project normalized playlists and saved albums directly from each row using resolved column indices.
- Preserve duplicate header, alias, quoting and strict validation semantics.
- Add adversarial CSV parity tests and 100k-entry same-run benchmark.

## 0.7.51 — ZIP streaming

- Stream bounded compressed byte views instead of a new Blob copy; accumulate CRC32 during decompression.
- Preserve extraction limits, length/checksum checks and cancellation on failure; reject unsupported methods.
- Add multi-chunk corruption and parity tests plus same-run ZIP timings.

## 0.7.50 — stats hot path

- Reuse local-day metadata across consecutive events without changing date filters or ranking semantics.
- Avoid unfiltered playlist reference-array copies and redundant rank label comparisons.
- Add ordered/unordered, DST and filter parity tests plus same-run stats timings.

## 0.7.49 — reusable UTF-8 fingerprint buffer

- Reuse a bounded 4 KiB encoding buffer during SHA-256 history import; preserve oversized input and browser compatibility fallbacks.
- Verify concurrent mixed-length input parity with Node SHA-256 and real Chromium; record alternating same-run timings.

## 0.7.48 — import clock and owned history rows

- Show live elapsed time during import and restore, actual progress where known, dashboard refresh phase and final elapsed duration.
- Avoid a second normalized event allocation in the import hash path; preserve caller-owned fingerprint inputs and full SHA-256 identity.
- Add browser slow-worker and error lifecycle coverage plus same-run allocation benchmark.

## 0.7.47 — exact DEV history member reimport

- Skip per-row parsing and hashing for a previously accepted byte-identical history member; retain full SHA-256, strict ZIP validation, exact counts and bounded session-only metadata.
- Preserve the analytics cache on the exact no-op path; clear/restore reset the member cache.
- Optimize the CRC32 byte loop; add cross-format, corruption, eviction, restore and timing tests.

## 0.7.46 — DEV hybrid history parsing

- Use native JSON parsing for bounded-size history members and release processed raw records; preserve the scanner for larger members.
- Avoid object-rest allocation during fingerprinting; preserve SHA-256 and public field order.
- Verify native/scanner parity, invalid input, progress, deduplication and packed IDs; record comparative and full-scale timings.

## 0.7.45 — DEV worker read coalescing

- Share identical concurrent default read requests and avoid redundant worker computations/transfers.
- Preserve synchronous request order and strict import/write/clear barriers; exclude backups and progress-bearing calls.
- Test mutation epochs, failure, retry and session isolation.

## 0.7.44 — chronological DEV streaming and journal paging

- Avoid full chronological reference arrays for ordered imports; reuse verified sorted order otherwise.
- Read unfiltered journal pages directly from the descending index; preserve exact filtered scans and validation.
- Reuse Tokyo calendar-day conversion for canonical timestamps in the established fixed-offset interval.
- Add ordered/unordered/restore parity and far-page benchmarks.

## 0.7.43 — compact DEV event identities

- Retain complete 256-bit digests in compact private event keys; preserve exact external IDs, journal tie order and backup compatibility.
- Restore directly into compact storage while preserving transactional validation.
- Add isolated legacy/compact heap comparison and full scale checks.

## 0.7.42 — DEV import hot path

- Fast canonical UTC validation without allocating two Date objects per event; retain legacy fallback and fingerprint format.
- Reduce transient copies during hashing and repeated duplicate map lookups.
- Compare timestamp normalization on the same runner and test Gregorian/legacy equivalence.
- Verify speculative cache eviction priority and promotion.

## 0.7.41 — cooperative DEV prefetch

- Opportunistically warm likely analysis views after rendering, using bounded reducer slices in the existing worker.
- Cancel speculative work on foreground messages, navigation and hidden pages; no speculative sort or duplicate archive.
- Cache only completed results without evicting demanded entries, normalize analysis query keys and preserve mutation invalidation.
- Cap speculative archive sizes and test cancellation, chronology, cache reuse and invalidation.

## 0.7.40 — DEV-first statistics optimization

- Reuse one statistics scan for both ranking metrics, with normalized cache keys and mutation invalidation.
- Bound top-100 selection and reduce repeated map operations in the hot loop.
- Accelerate documented historical Tokyo conversion, retain Intl fallback and DST behavior elsewhere.
- Add reference ranking, time-zone and cache tests plus Paris and metric-switch benchmarks.

## 0.7.39 — scoped collection loading

- Read only necessary playlist records and entries for explicitly scoped analyses; skip entries for playlist-only search and all source reads for empty search.
- Preserve exact identity matching, legacy library fallback and full-library analyses.
- Move notes validation inside the computation slot and avoid a flattened library reference array.

## 0.7.38 — playlist diversity comparison

- Compare current collections by repetition, exact artist-credit diversity, coverage, release decades and local-file entries.
- Preserve known-only denominators and explicit metadata semantics; sortable/paged bilingual view.
- Add unit/API coverage and actual large CSV collection benchmark.

## 0.7.37 — streamed legacy analytics

- Stream entity details, comparison rankings, annual rankings, multi-artist views, search, recaps and decades in PROD.
- Share the reducer implementation with DEV and preserve existing calculation and public response semantics.
- Extend object/packed/JSON parity, empty and invalid input coverage, plus large SQLite ranking/recap benchmarks.

## 0.7.36 — observed listening concentration

- Add global and annual track/artist weight concentration with top-percent shares, Gini, effective identities, entropy and 50%/80% thresholds.
- Explicit known-weight coverage and positive-only definitions; shared streamed reducer, page cache and bilingual UI.
- Test exact formulas, timezone boundaries, unknown metadata, order independence and large-history benchmarks.

## 0.7.35 — bulk sourced classification import

- Import explicit UTF-8 classification CSV in DEV with exact identities and mandatory provenance.
- Merge atomically by identity/dimension; preserve unrelated owner annotations and report counts.
- Add template, FR/EN controls, strict CSV validation and cache invalidation regression tests.

## 0.7.34 — bounded DEV cache and read reuse

- Bound retained DEV aggregate results by approximate serialized bytes as well as entry count.
- Coalesce identical concurrent immutable PROD reads, without retaining completed promises or errors.
- Remove unnecessary chronological ordering in order-independent SQLite statistics and unpack rows directly.
- Test cache budget, concurrent read recovery and storage-order invariance.

## 0.7.33 — bounded research page-block caching

- Cache up to four adjacent 50-row research pages per internal aggregate calculation in DEV and PROD.
- Keep exact public page size and arbitrary-offset semantics, preserve cache invalidation and byte limits.
- Verify server scan reuse and DEV page parity; exclude nested candidate groups from block expansion.

## 0.7.32 — large classification catalogs and backup stress

- Separate manual annotation and classification limits, up to 60k classifications within 16 MiB total.
- Add public annotation projections for reduced response traffic; retain full owner transfer and old notes format.
- Test 30k annotations and extend high-cardinality CI with a 5M-event compressed fresh-session backup roundtrip.

## 0.7.31 — container security and resource policy

- Block critical and fixable high container vulnerability findings; fail closed on malformed scanner reports and retain residual inventory.
- Configure expensive-analysis concurrency and select one slot in the default Compose setup.
- Disable container HTTP access logs and Server identification header; document reverse-proxy privacy considerations.
- Add security policy and container regression tests.

## 0.7.30 — compressed portable backups

- Optional streamed gzip backup export and magic-byte-based streaming restore.
- Bound compressed and expanded byte counts, keep plain JSON compatibility and atomic validation.
- Prevent simultaneous manual backup operations; test gzip corruption, bounds and large synthetic roundtrip.

## 0.7.29 — packed analysis transport

- Batch fixed-width normalized SQLite event rows over the internal subprocess bridge.
- Preserve legacy object NDJSON, chronological validation, bounded response and public API semantics.
- Add encoding parity and batch-boundary regression tests.

## 0.7.28 — high-cardinality validation and chronological reuse

- Reuse one DEV chronological or journal reference index with stable tie semantics and import/reset invalidation.
- Import and analyze 240k actual CSV rows across large synthetic playlists in normal CI.
- Dedicated five-million-event high-cardinality DEV/PROD stress workflow and configurable fixture identity cardinality.

## 0.7.27 — listening lifecycle and streamed core insights

- Add observed track/artist return cohorts, second-observation delays and annual first-year/returning listening shares with explicit follow-up censoring.
- Stream core history and listening insights over ordered SQLite input and reduce repeated threshold/monthly top allocations.
- Extend actual large-history benchmark and streamed/legacy parity checks.

## 0.7.26 — sourced musical classifications

- Add optional exact-identity genre, subgenre and language labels with mandatory provenance.
- Report observed coverage, distributions, annual profiles and eligible transition rates; never infer unknown labels.
- Share chronological transition exclusions with Musical Chaos and stream classification calculations in PROD.
- Invalidate affected DEV analysis caches and prevent notes-only sessions mixing with fictional demo data.

## 0.7.25 — explicit owner research annotations

- Name exact detected eras and review candidate identity pairs without merging or altering statistics.
- DEV memory-only annotations with explicit JSON transfer and optional backup extension.
- PROD offline owner import and read-only published annotations; bounded validation and backward-compatible additive SQLite table.

## 0.7.24 — streamed research and smaller runtime

- Share synchronous/streaming reducers for six history research analyses; check trusted chronological input.
- Benchmark research HTTP endpoints on large SQLite fixtures and compare legacy JSON/NDJSON outputs.
- Remove the Debian Node package dependency tree from the container, use the official Node 22 binary only.
- Verify offline SQLite publication checkpoint and journal mode.

## 0.7.23 — research refinements and worker isolation

- Representative era tracks and three-month gradual-drift signals.
- Accessible directional overlap and monthly change meters.
- Distinct-identity retention, disappearance and return in observed playlist snapshots.
- Ignore stale worker events after session replacement; expand tests.

## 0.7.22 — artist-based eras, DNA and musical chaos

- Add monthly share-distance segmentation with explicit evidence thresholds and gaps, annual profiles and recurring artists.
- Distinguish playlist adjacency from observed playback-end chronology and exclude ambiguous/overlapping transitions and session boundaries.
- Report known-metadata denominators, effective artist count, and album-decade changes without inferred genres.
- Share strict album release validation; extend parity, browser, unit and large history benchmarks.

## 0.7.21 — music research foundations

- Add shared bilingual research views for quality, collection vs listening, playlist overlap, candidate track identities, archaeology and calendar-day time machine.
- Preserve source identities, provenance and existing snapshots; never infer ancestry or merge candidates.
- Add parity, mobile and large synthetic collection/history tests.

## 0.7.20 — indexed query scopes and reproducible CI

- Use indexed date candidate ranges with exact local-day filters and independent global coverage/year discovery.
- Push selective entity filters into SQLite, add an additive artist/album index, and skip irrelevant history for playlist-only searches.
- Benchmark selected-year/entity requests, pin existing Actions commits and expose optional five-million-event CI stress testing.

## 0.7.19 — large backups, local clocks and container inventory

- Build portable JSON backup blobs in chunks and restore from streamed UTF-8 rows into a staged normalized event map.
- Share a verified Intl local-clock fast path with exact timezone/DST fallback and add a large backup benchmark.
- Improve keyboard access to scrollable tables and translate resource-limit errors.
- Inventory container OS and language packages with a checksum-pinned Grype release in CI.

## 0.7.18 — production capacity and request isolation

- Stream normalized analysis input to Node via bounded NDJSON subprocess bridge; enforce deadline, heap and response-size limits without using a full temporary file.
- Bound cached response sizes and prevent concurrent duplicate misses; return retry hints when busy.
- Enforce received admin JSON body limits and strict official-minute values; retain security headers on generic 500 responses.
- Add actual two-million-event PROD benchmark plus concurrent requests, timeout, output-limit and privacy regression tests.

## 0.7.17 — large-history processing

- Parse history in bounded batches (DEV) or record-by-record (PROD), preserving member atomicity and fingerprints.
- Avoid transient history arrays for single-pass analyses and redundant chronological sorts; cache a lazy journal index and materialize only the requested page.
- Reduce timezone conversion allocations and bound PROD top-100 selection with a heap.
- Expand the actual import/analysis benchmark to two million events and add late-malformed-import and journal regression tests.

## 0.7.16 — bounded imports and hot paths

- Reject oversized ZIP members before allocation in both editions; validate stored member size and direct extraction bounds.
- Promote DEV cache hits, iterate event storage directly for statistics and avoid unused playlist materialization in history-only analyses.
- Optimize unfiltered PROD playlist pagination and avoid persisting CI checkout credentials.
- Add synthetic regression coverage for import limits, cache eviction and pagination.

## 0.7.15 — pre-data hardening

- Bound public computation concurrency and request parameters, harden origin checks and error headers.
- Reduce DEV repeated metadata allocations and PROD history import/analysis intermediate allocations.
- Harden ZIP and backup validation; non-root read-only container and CLI regression coverage.
- Runtime Python dependency audit in existing CI; upgrade FastAPI and pin Starlette to remediate reported advisories.

## 0.7.14 — monthly calendar and final pre-data refinement

- Interactive monthly calendar with daily selection, inclusive coverage boundaries, keyboard navigation and monthly summaries.
- Calendar-spaced timelines with explicit gaps; no interpolation of missing months or years.
- Remove unused legacy IndexedDB adapter and run the complete million-event synthetic import benchmark in CI.

## 0.7.13 — official Wrapped archive and printable reports

- Separate manually transcribed official annual lists from computed metrics, with optional backup details and offline owner import.
- Standalone printable HTML period report with rankings, listening insights, records and separate official annual figures.

## 0.7.12 — artist comparison and listening platforms

- Compare up to six artists across annual full ranks, listening shares and listening time with accessible table and CSV.
- Conservative allowlisted platform categories, legacy import enrichment without duplicate events, and aggregate platform statistics.

## 0.7.11 — playlist history

- Retain changed ordered playlist observations with import timestamps and original source identity.
- Compare any two versions: added, removed, shared and relatively reordered occurrences, with pagination and search.
- Preserve history in explicit DEV backups, migrate PROD additively, and retain unknown-date legacy baselines.

## 0.7.10 — listening exploration

- Inclusive start/end dates, private DEV listening journal, isolated fictional demo.
- Diversity and concentration, monthly summaries, replay gaps and adjacent repeats, cumulative track thresholds, and shuffle statistics.
- Roadmap for historical playlist snapshots, multi-artist comparison, platform metadata, enriched Wrapped and report export.

## 0.7.9 — cross-edition validation

- Compare actual DEV and PROD statistics and analyses against shared exports; align tie-breaking, exposed timestamps, literal playlist search and invalid dates.
- Real JSON import benchmark (100k in CI, configurable up to 1M), dedup and process peak RSS measurements.
- Improve control-border contrast and skip-link behavior; browser contrast regression checks.

## 0.7.8 — import progress and defensive hardening

- Bounded normalization/hash batches preserve existing IDs, stage new events per JSON member, and expose exact record progress and duplicate counts.
- Single-buffer ZIP decompression and stricter server ZIP member limits; unsupported members are reported.
- Loading status, import progress, local favicon, restrictive CSP and production security headers.
- Regression checks for compatibility, partial archives and security headers.

## 0.7.7 — playlist labels and quality improvements

- Custom display names in the temporary DEV session, preserved through re-import and optional backups; offline owner-only labels in PROD.
- Playlist track links to search details and keyboard navigation in the daily calendar.
- One-million-event synthetic recap/search regression and reduced repeated search work.
- Bounded production dashboard cache, reduced SQL row size and repeated per-day/key computations.

## Unreleased — recap rendering synchronization

- Clear the previous recap preview and download controls immediately when generating a new recap.
- Browser tests wait for actual canvas dimensions and verify square and landscape PNG headers, avoiding a stale-render race.

## 0.7.6 — additional verification and refinements

- Synthetic 500k-event search/recap checks, extended mobile/browser flows, literal French dictionary coverage check, CSV safety and explicit coverage warnings.
- Month labels in the daily calendar, keyboard focus on page navigation, accessible recap data, filtered ranking CSVs and bounded production aggregate cache.

## 0.7.5 — global search and metadata

- Search across history and current playlist snapshots with paginated results and detail links.
- Optional explicitly loaded Spotify album artwork from validated imported metadata; no automatic external requests.
- Listening by album release decade with explicit unmatched/conflicting date totals.

## 0.7.4 — customizable music recap

- Custom date ranges, ranking metric and Top 5/10, selectable sections and palette.
- Local PNG story/square/landscape rendering and CSV export, EN/FR interface.

## 0.7.3 — annual ranking history

- Full annual ranks, historical best, top-year counts, verified consecutive streaks, first observed entries and confirmed returns.
- Annual listening-time shares and rank changes; rank/share charts and individual yearly detail.
- Search across all heard entities, sortable paginated summary, explicit missing-year and boundary-year coverage states.
- Shared DEV/PROD analytics, EN/FR labels and regression tests including a 100k-event synthetic calculation.

## 0.7.2 — ranking movements and daily calendar

- Compare any two date ranges, with year presets and Top 10/25/50/100 across artists, tracks and albums.
- Full ranks, entries/exits, signed place changes, coverage and overlap warnings, movement filter and search.
- Daily listening calendar, with click-to-inspect duration and leap-year support.

## 0.7.1 — deployment modes and playlist display

- Dev: ephemeral worker memory, no persistent imported music data; optional manual backup download.
- Prod: read-only SQLite connection and mount, no visitor imports, no raw history endpoint, server-side aggregate analysis.
- Offline owner import CLI and Unicode-aware playlist display cleanup without altering identities.

## 0.7.0 — background processing and backup

- Dedicated Web Worker for local parsing, imports, aggregation and backup operations; bounded revision-aware query caching.
- Versioned JSON backup with validation and transactional restore; faster duplicate insertion without loading all stored event IDs.
- UTC fast path and day-level calculation cache; deterministic 100k-event regression smoke.

## 0.6.0 — advanced listening analytics

- Estimated sessions, active-day streaks, discovery, replayed tracks and annual comparison.
- Per-artist/track/album listening details and exact current-playlist URI matching.
- Definitions displayed in English and French; no attribution of streams to playlist source.

## 0.5.0 — advanced playlist analytics

- Compare distinct current track sets, inspect shared and unique tracks, rank similar playlists.
- ISRC groups, album-release decades, artist credits, known additions and unique library metrics.
- Preserve ISRC and artist/album URIs with additive SQLite migration; new tabs and clearer chart scales.

## 0.4.0 — interface and localization

- Redesigned navigation and overview: separate listening time, library and Wrapped figures.
- Ranked artists, tracks and albums grouped under tabs; listening activity, records and countries/skips in separate views.
- Clear metric definitions, contextual filters, playlist search/filter and guided import screen.
- Authored English/French UI and localized number formatting, with persistent language preference.
- Responsive layout and keyboard focus states; expanded existing browser smoke test.

## v0.4 foundations

- Shared Midnight Blue design tokens with Mint and Copper accent variants.
- Instant theme switch across both editions, persisted in local browser preferences.
- Chart, heatmap and navigation colors use the shared accent token.

## 0.3.0 — browser-local edition

- Static site build with no server-side import or shared data store.
- IndexedDB persistence, event fingerprinting, playlist snapshots and local deletion.
- ZIP extraction with size and checksum validation; CSV and JSON parsers.
- Reused dashboard and filters; lightweight JavaScript tests and browser smoke test.
- Main CI produces a static deployment artifact; live deployment remains manual.

## 0.2.1 — repository bootstrap

- Public-source adaptation of the 0.2 prototype, with no personal data.
- CSV/ZIP and extended-history JSON imports, saved albums and liked collection support.
- Dynamic year filters, timezone-aware records, duplicate playlist sets and Wrapped totals kept separate.
- English dashboard and documentation, local Docker configuration, minimal CI.
- Safer archive transactions, connection cleanup and cross-site write rejection (not authentication).

## 0.2

Local prototype: playlist ZIP import, history deduplication, rankings, records, heatmap and cutoff filters.
