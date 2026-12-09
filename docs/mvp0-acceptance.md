# Music Archive — MVP 0 acceptance checklist

Status: candidate preparation. This document is a test plan, not a claim of completed acceptance.

## Entry gates (developer)

- [ ] Exact candidate SHA passes regular Python/JS tests, browser smoke (DEV, PROD and authenticated owner), security audit and 5M-event DEV/PROD/backup checks.
- [ ] All blocking regressions are corrected and candidate is on main.
- [ ] Local acceptance instructions reviewed; no live deployment or secrets required.

## Rehearsal on a private Linux machine / WSL

Requirements: Python 3.12+ (3.13 used in CI), Node 22, a checkout at the candidate revision, an isolated temporary directory outside the repository. Run the following from the repository. Never copy an actual archive or credential into a public static directory.

```sh
python -m pip install -r requirements.txt
python scripts/build_static.py
export REHEARSAL="$(mktemp -d)"
mkdir -p "$REHEARSAL/work" "$REHEARSAL/public"
python -m app.owner_auth "$REHEARSAL/work/owner.hash"
```

Store the generated rehearsal password privately. Use synthetic data first:

```sh
printf '%s\n' '[{"ts":"2024-01-01T00:00:00Z","ms_played":120000,"master_metadata_track_name":"Synthetic track","master_metadata_album_artist_name":"Synthetic artist","spotify_track_uri":"spotify:track:synthetic"}]' > "$REHEARSAL/history.json"
python -m app.admin --db "$REHEARSAL/public/archive.sqlite3" "$REHEARSAL/history.json"
```

Use three terminals with the same REHEARSAL path. In each terminal set REHEARSAL to the temporary directory created above, not a literal placeholder or an existing private archive.

DEV:
```sh
python -m http.server 8080 --bind 127.0.0.1 --directory dist
```

PROD public:
```sh
MUSIC_ARCHIVE_MODE=prod MUSIC_ARCHIVE_DB="$REHEARSAL/public/archive.sqlite3" \
uvicorn app.main:app --host 127.0.0.1 --port 8000 --no-access-log
```

Owner:
```sh
MUSIC_ARCHIVE_MODE=admin MUSIC_ARCHIVE_DB="$REHEARSAL/work/archive.sqlite3" \
MUSIC_ARCHIVE_ADMIN_ORIGIN=http://127.0.0.1:8001 \
MUSIC_ARCHIVE_ADMIN_HASH_FILE="$REHEARSAL/work/owner.hash" \
MUSIC_ARCHIVE_PUBLICATION_DB="$REHEARSAL/public/archive.sqlite3" \
uvicorn app.main:app --host 127.0.0.1 --port 8001 --no-access-log
```

Open DEV at http://127.0.0.1:8080, public at http://127.0.0.1:8000 and owner at http://127.0.0.1:8001. Use separate browser profiles/contexts for public, DEV and owner: cookies are scoped to hosts, not TCP ports. HTTP is for private loopback rehearsal only. Stop all three processes when done. Keep the temporary data and credentials private; delete the rehearsal directory when no longer needed.

## Manual product acceptance (owner, guided)

Record pass/fail, browser, viewport and a short description. Use synthetic data for screenshots and bug reports; never submit private exports or credentials in public issues.

| ID | Action | Expected |
|---|---|---|
| D01 | Open DEV, load demo, navigate every main section | No blank pages; loading and empty states understandable |
| D02 | Import synthetic history and playlist; reimport | Counts correct, duplicates handled, changed playlist versions retained |
| D03 | Switch timezone, period and metric; compare ranking totals | Consistent values; explicit coverage and units |
| D04 | Search, inspect entity and playlist, export recap | Correct results and usable exports |
| D05 | Download backup, reset, restore, reload | Restored content correct; reload clears temporary archive |
| P01 | Open public site without credentials | Readable public archive, no login/admin/import controls |
| P02 | Attempt direct write and private route | Rejected, no data modification |
| A01 | Open owner URL, wrong then correct password | Wrong password rejected, correct password opens private workspace |
| A02 | Import new synthetic files in owner | Working copy changes, public remains unchanged |
| A03 | Publish, change working data, publish again | Public changes only after explicit confirmation |
| A04 | Restore previous public version | Previous version visible; working data unchanged |
| A05 | Refresh public statistics | Completion/error feedback; public data unchanged |
| A06 | Connect a second private browser, revoke other sessions | Second session and old token rejected; current session survives |
| A07 | Sign out and use browser Back | Login required; no authenticated API access |
| U01 | Try English/French and Mint/Copper | Readable, consistent UI and correct labels |
| U02 | Use keyboard, focus indicators, skip link, forms | Main journeys usable without a mouse |
| U03 | Test desktop and narrow mobile, including admin | No page-wide horizontal overflow; tables scroll locally |
| V01 | Review the owner's real archive privately | Values make sense and all intended public data is acceptable to publish |

A01–A07 require the authenticated owner service, not a static preview. D01–D05 can be reviewed without a VPS. Real archive review is local only.

## Release decision

MVP 0 means a candidate ready for owner acceptance, not production approval. Blockers: data loss, authentication bypass, private-data leakage, incorrect statistics or a broken primary journey. Fix blockers and rerun affected tests before release. Cosmetic preferences are logged separately.

Deployment waits for the purchased VPS, real HTTPS and reverse proxy verification, separate writable and read-only mounts, credential provisioning, shared-resource limits, backups and recovery rehearsal. No change to the infrastructure repository is part of this checklist.
