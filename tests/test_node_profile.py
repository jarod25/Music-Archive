import json
import os
import subprocess
import sys

import pytest

from scripts.node_profile import node_endpoint_profile


@pytest.mark.skipif(not sys.platform.startswith("linux"), reason="Linux /proc VmHWM")
def test_node_endpoint_profile_actual_executable_and_environment(tmp_path):
    path = tmp_path / "node-profile.jsonl"
    original = {name: os.environ.get(name) for name in ("NODE_OPTIONS", "MUSIC_ARCHIVE_BENCHMARK_NODE_METRICS")}
    with node_endpoint_profile(path) as collect:
        assert collect() == []
        # Allocate memory in the parent to make inherited getrusage peaks
        # distinguishable from the new executable's actual high-water mark.
        memory = bytearray(80 * 1024 * 1024)
        for i in range(0, len(memory), 4096):
            memory[i] = 1
        subprocess.run(["node", "-e", "console.log('ready')"], check=True, capture_output=True)
        records = collect()
        assert len(records) == 1
        assert records[0]["rss_source"] == "linux-vmhwm"
        assert records[0]["exit_code"] == 0 and records[0]["max_rss_kib"] > 0
        assert collect() == []
        subprocess.run(["node", "-e", "0"], check=True, capture_output=True)
        assert len(collect()) == 1
    assert {name: os.environ.get(name) for name in original} == original
