# Runtime security and release checks

The container uses the official `node:22-alpine3.24` and `python:3.13-alpine3.24` tags, aligned on the same Alpine/musl ABI. It refreshes inherited APK packages at build time and copies only the Node executable, with `libstdc++` in the final image. Python installs wheel-only dependencies; installers and bundled ensurepip are removed. CI rebuilds with `--pull --no-cache`, prints the installed OpenSSL package versions, and checks the actual built image with Grype. The gate still rejects every critical finding and every high finding with an available fix. The scanner report is time-dependent; a previously green commit can later fail when a fix becomes available. If repositories do not yet provide the indicated fix, leave the gate failing and do not publish. Do not suppress matches. Grype may emit an empty fix state (`""`); CI run [350](https://github.com/jarod25/Music-Archive/actions/runs/50006819170) observed this for BusyBox findings. The validator treats only the exact empty string as `unknown`, retains the findings in the inventory and counts, and still rejects malformed or unrecognized states. All critical findings remain blocking; high findings block if the state is `fixed` or the report lists any fix version, even when the state is empty or inconsistent. A high finding with unknown fix availability and no listed version remains visible as residual risk under the existing policy. A null state is invalid (a null version list is allowed).

Security runs in parallel with application tests and benchmarks; the main-branch static artifact is only produced when both jobs pass. The deployment remains owner-managed: rebuild with `docker compose build --pull --no-cache` after distro security updates, validate the image before deployment, and never expose administration mode. A successful scan is not a security certification. Image tags and APK packages are intentionally refreshed rather than pinned to an outdated vulnerable release; build reproducibility is therefore limited.

## MVP 0 runtime migration

CI run [349](https://github.com/jarod25/Music-Archive/actions/runs/49999474338)
reported two critical, not-fixed findings in the inherited Debian
`perl-base` package (CVE-2026-151128 and CVE-2026-151129), despite a fresh
package upgrade. Music Archive does not use Perl. The runtime moves to
Alpine 3.24 rather than removing an essential package from Debian or
ignoring scanner matches. The scanner, severity rules and report
retention are unchanged. Alpine is a different libc (musl), not an
assumption of zero vulnerabilities or equivalent performance.

The container rehearsal checks absence of Perl packages and executable,
OpenSSL package inventory, Node 22 and Intl locale/timezone support.
It then compares the native CI runner and actual final read-only
container with a 100,000-event synthetic localized archive, exact
artist/album identities, UTC/Paris/Tokyo calendar results, insights and
entity totals. Each cold timing must be within twice the native time
plus one second; Python and child-process high-water RSS must be at
most 1.5 times native plus 64 MiB each (Linux `getrusage`, not a
concurrent total or Node-only heap measurement). These generous
thresholds guard large regressions while tolerating runner variation.
The container probe uses a disposable 256 MiB tmpfs, no network, a
read-only root filesystem, non-root UID/GID and a 1.5 GiB memory limit.
Existing Compose HTTP, browser, security and 5M application-scale
checks still apply. The 100k comparison does not establish 5M/50M
container-scale performance. No production database or host is used.

## Scheduled runtime audit

The reusable `runtime-security.yml` workflow is called by CI and can also run manually or on the default branch every day at 02:17 UTC (11:17 JST). It builds and scans a fresh image, runs the Python audit even if the container severity gate fails, and retains the generated Grype JSON report for seven days when available. It never deploys or changes data. This checks an image rebuilt from current package repositories, not an existing running container; the owner must still rebuild and validate before deployment. Normal CI cancels superseded runs for the same ref to avoid waste, and static artifact generation remains dependent on both application and security jobs.
