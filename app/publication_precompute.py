"""Isolated read-only preparation of public dashboard and analysis sidecars."""
import json
from . import main
from .dashboard_snapshot import prepare_snapshots, _signature
from .analysis_snapshot import prepare_analysis_snapshots


def run():
    if main.MODE != "prod" or main.OWNER_AUTH is not None or not main.DB.is_file():
        raise RuntimeError("Read-only public archive required")
    revision = _signature(main.DB)
    if revision is None:
        raise RuntimeError("Public archive is not ready")
    dashboard = prepare_snapshots(main.DB, main.app.version, main._calculate_stats,
                                  calculate_many=main._calculate_dashboard_stats)
    analysis = prepare_analysis_snapshots(main.DB, main.app.version, main._calculate_analysis)
    if _signature(main.DB) != revision:
        raise RuntimeError("Public archive changed")
    print(json.dumps(dict(dashboard=len(dashboard), analysis=len(analysis))))


if __name__ == "__main__":
    run()
