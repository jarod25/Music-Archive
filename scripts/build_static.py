"""Build a public static edition without embedding any personal data."""
from pathlib import Path
import re
import shutil

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "app/static"
DIST = ROOT / "dist"

# The explicit asset allowlist avoids publishing arbitrary local files. Check
# the single-line local import/export declarations used by these ES modules.
_LOCAL_MODULE = re.compile(r"""(?m)^[ \t]*(?:import[ \t]*(?:[^;\r\n]*?\bfrom[ \t]*)?|export[ \t]+[^;\r\n]*?\bfrom[ \t]*)[\x22\x27](\./[^\x22\x27\r\n]+)[\x22\x27]""")


def validate_local_imports(assets):
    root = assets.resolve()
    for module in assets.glob("*.js"):
        for relative in _LOCAL_MODULE.findall(module.read_text(encoding="utf-8")):
            target = (module.parent / relative).resolve()
            if not target.is_relative_to(root) or not target.is_file():
                raise ValueError(f"Missing local module in static build: {module.name} -> {relative}")


def build():
    if DIST.exists():
        shutil.rmtree(DIST)
    assets = DIST / "assets"
    assets.mkdir(parents=True)
    for name in ("app.js", "style.css", "memory-api.js", "playlist-name.js", "local-core.js", "local-zip.js", "i18n.js", "analytics.js", "backup.js", "data-worker.js", "worker-client.js", "extras.js", "recap-card.js", "favicon.svg", "snapshots.js", "platform.js", "wrapped.js", "report.js", "calendar.js", "backup-reader.js", "clock.js", "research.js", "musical-profile.js", "research-notes.js", "observed-order.js", "classifications.js", "lifecycle.js", "research-paging.js", "bounded-cache.js", "concentration.js", "playlist-diversity.js", "prefetch.js", "event-store.js", "best-rows.js", "ordered-year.js", "packed-annual.js", "loading.js", "spotify-identities.js", "identity-resolution.js", "account-data.js"):
        shutil.copyfile(SRC / name, assets / name)
    validate_local_imports(assets)
    html = (SRC / "index.html").read_text(encoding="utf-8")
    html = html.replace('<html lang="en">', '<html lang="en" data-mode="dev">')
    html = html.replace("Single-user preview", "Temporary demo")
    html = html.replace("Keep this preview private", "Imported data is discarded when you leave or reload.")
    (DIST / "index.html").write_text(html, encoding="utf-8")
    print(f"Built static site at {DIST}")

if __name__ == "__main__":
    build()
