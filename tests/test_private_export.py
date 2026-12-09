import json
import zipfile
from scripts.validate_private_export import validate, reference_rows


def test_private_validation_synthetic_zip(tmp_path):
    def row(ts, ms, **extra):
        return dict(ts=ts, ms_played=ms, master_metadata_track_name="Synthetic track",
                    master_metadata_album_artist_name="Synthetic artist",
                    spotify_track_uri="spotify:track:synthetic", **extra)
    first = row("2023-12-31T23:30:00Z", 1200, skipped=True, ip_addr="synthetic-private-marker")
    events = [first, row("2024-01-01T00:00:00Z", 0, skipped=False),
              row("2024-03-31T01:00:00Z", 5000, conn_country="FR"),
              dict(ts="2024-01-01T00:00:00Z", ms_played=100, episode_name="Synthetic podcast")]
    path = tmp_path/"synthetic.zip"
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("history-a.json", json.dumps(events))
        z.writestr("history-b.json", json.dumps([first]))
    rows, excluded, duplicates = reference_rows(path)
    assert (len(rows), excluded, duplicates) == (3, 1, 1)
    result = validate(path)
    assert result["events"] == 3 and result["total_ms"] == 6200
    assert result["duplicates"] == result["excluded"] == 1
