"""Bounded subprocess bridge: stream normalized NDJSON, not a full temporary file."""
import json
from itertools import islice
import os
import subprocess
from threading import Event, Timer

from fastapi import HTTPException

TIMEOUT_SECONDS = 60
MAX_RESULT_BYTES = 32 * 1024 * 1024
NODE_HEAP_MIB = int(os.getenv("MUSIC_ARCHIVE_NODE_HEAP_MIB", "1536"))
if not 256 <= NODE_HEAP_MIB <= 8192:
    raise RuntimeError("MUSIC_ARCHIVE_NODE_HEAP_MIB must be between 256 and 8192")


def run_analysis(script, params, playlists, events=(), snapshots=None, *, ordered=False, packed=False, normalized_timestamps=False, profile_stream_safe=False, ranking_stream_safe=False, identity_wire=None):
    command = ["node", f"--max-old-space-size={NODE_HEAP_MIB}", str(script), "--ndjson"]
    header = dict(params=params, playlists=playlists, ordered=ordered)
    if normalized_timestamps:
        header["normalized_timestamps"] = True
    if profile_stream_safe:
        header["profile_stream_safe"] = True
    if ranking_stream_safe:
        header["ranking_stream_safe"] = True
    if packed:
        header["event_encoding"] = {"core": "rows-core-v1", "album": "rows-album-v1",
                                    "date-uri": "rows-date-uri-v1", "date-artist": "rows-date-artist-v1",
                                    "artist-music": "rows-artist-music-v1", "quality": "rows-quality-v1",
                                    "insights": "rows-insights-v1", "identity-audit": "identity-audit-v1"}.get(packed, "rows-v1")
    if identity_wire and identity_wire["links"]:
        header["identity_catalog"] = identity_wire
    if snapshots is not None:
        header["snapshots"] = snapshots
    process = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    expired = Event()

    def stop():
        expired.set()
        try:
            process.kill()
        except ProcessLookupError:
            pass

    timer = Timer(TIMEOUT_SECONDS, stop)
    timer.daemon = True
    timer.start()

    def close_input():
        try:
            process.stdin.close()
        except BrokenPipeError:
            pass

    def send(value):
        process.stdin.write((json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8"))

    try:
        try:
            send(header)
            if packed:
                # Fixed-width tuples, bounded batches: avoid repeating keys and per-row JSON writes.
                iterator = iter(events)
                while batch := list(islice(iterator, 256)):
                    send(batch)
            else:
                for event in events:
                    send(event)
            process.stdin.flush()
        except BrokenPipeError:
            # The child may have rejected input or reached its heap limit.
            pass
        finally:
            close_input()
        output = process.stdout.read(MAX_RESULT_BYTES + 1)
        if len(output) > MAX_RESULT_BYTES:
            raise HTTPException(503, "Analysis response exceeds the configured resource limit.")
        code = process.wait()
        if expired.is_set():
            raise subprocess.TimeoutExpired(command, TIMEOUT_SECONDS)
        if code == 2:
            raise HTTPException(400, "Unable to calculate analysis.")
        if code != 0:
            raise HTTPException(503, "Analysis engine unavailable or resource limit reached.")
        try:
            return json.loads(output)
        except (ValueError, UnicodeError) as exc:
            raise HTTPException(503, "Invalid response from analysis engine.") from exc
    finally:
        timer.cancel()
        if process.poll() is None:
            process.kill()
        close_input()
        process.stdout.close()
        process.wait()
