"""Annual rank pages reuse a bounded internal block, not a new archive scan."""
import json
import sqlite3

from fastapi.testclient import TestClient
from app import main
from app.analysis_key import analysis_params


def test_annual_page_blocks_preserve_exact_pages_and_detail(tmp_path, monkeypatch):
    monkeypatch.setattr(main, 'DB', tmp_path / 'annual.sqlite3')
    monkeypatch.setattr(main, 'MODE', 'admin')
    with TestClient(main.app) as client:
        rows = [dict(ts=f'{year}-01-01T00:00:00Z', ms_played=1000+i,
                     master_metadata_track_name=f'Track {i}', master_metadata_album_artist_name=f'Artist {i}',
                     spotify_track_uri=f'spotify:track:{i}')
                for year in (2020, 2022) for i in range(253)]
        assert client.post('/api/import', params={'filename':'history.json'}, content=json.dumps(rows)).status_code == 200
        with sqlite3.connect(main.DB) as c:
            c.execute('PRAGMA journal_mode=DELETE')
        monkeypatch.setattr(main, 'MODE', 'prod')
        original = main._calculate_analysis
        calls = []
        def counted(params):
            calls.append((params['kind'], params['offset'], params.get('_page_size')))
            return original(params)
        monkeypatch.setattr(main, '_calculate_analysis', counted)
        for kind, extra in [('ranking-history', dict(type='tracks', entity='spotify:track:0')),
                            ('ranking-history', dict(type='artists', entity='Artist 0'))]:
            calls.clear()
            base = dict(kind=kind, scope='all', sort='name', tz='Asia/Tokyo', **extra)
            for offset in (0, 25, 50, 75, 76, 100, 125, 250, 5000, -1):
                query = dict(base, offset=offset)
                response = client.get('/api/analysis', params=query)
                assert response.status_code == 200
                expected = original(analysis_params(**query))
                assert response.json() == expected
                assert response.json()['page_size'] == 25
            assert [x[1:] for x in calls if x[0] == kind] == [(0,100),(76,25),(100,100),(200,100),(5000,100)]

        # Multi-artist comparison has a different response schema, not a ranked page.
        query = dict(kind='multi-artists', entity='Artist 0')
        response = client.get('/api/analysis', params=query)
        assert response.status_code == 200
        assert response.json() == original(analysis_params(**query))
