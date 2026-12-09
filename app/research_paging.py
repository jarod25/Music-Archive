"""Public 50-row pages projected from bounded internal cache blocks."""
KINDS = frozenset(("collection-listening", "genealogy", "track-candidates", "archaeology", "musical-profile", "classifications", "lifecycle", "time-machine", "concentration", "playlist-diversity"))
PUBLIC_SIZE = 50
BLOCK_SIZE = 200


def plan_page(kind, offset):
    if kind not in KINDS:
        return None
    requested = max(0, offset)
    start = requested - requested % BLOCK_SIZE
    if requested - start <= BLOCK_SIZE - PUBLIC_SIZE:
        return requested, start, BLOCK_SIZE
    return requested, requested, PUBLIC_SIZE


def project_page(result, plan):
    requested, start, _ = plan
    relative = requested - start
    return dict(result, rows=result["rows"][relative:relative + PUBLIC_SIZE], offset=requested, page_size=PUBLIC_SIZE)
