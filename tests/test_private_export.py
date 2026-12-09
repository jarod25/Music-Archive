import json
import zipfile
from scripts.validate_private_export import validate, reference_rows, expected_rankings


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
    result = validate(path, compare_editions=True)
    assert result["edition_comparisons"] == 44
    assert result["events"] == 3 and result["total_ms"] == 6200
    assert result["duplicates"] == result["excluded"] == 1


def test_private_validation_rank_cutoffs_and_metadata(tmp_path):
    path = tmp_path/"synthetic-rankings.zip"
    events = []
    for i in range(130):
        events.append(dict(ts="2024-01-01T00:00:00Z", ms_played=1000,
                           master_metadata_track_name="Track "+str(i), spotify_track_uri="spotify:track:"+str(i),
                           master_metadata_album_artist_name="Artist "+str(i),
                           master_metadata_album_album_name="Album "+str(i)))
    events.append({**events[-1], "ts":"2024-01-02T00:00:00Z", "master_metadata_track_name":"A renamed track"})
    events.append({**events[-2], "ts":"2024-01-03T00:00:00Z", "spotify_track_uri":None})
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("history.json", json.dumps(events))
    rows, _, _ = reference_rows(path)
    result = expected_rankings(rows.values(), "UTC")
    assert len(result["ms"]["tracks"]) == 100
    assert result["ms"]["tracks"][0]["name"] == "A renamed track"
    assert result["plays"]["tracks"][0]["plays"] == 2
    assert validate(path)["events"] == len(events)
