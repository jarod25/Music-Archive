"""Public pages projected from bounded internal cache blocks."""
KINDS = frozenset(("collection-listening", "genealogy", "track-candidates", "archaeology", "musical-profile", "classifications", "lifecycle", "time-machine", "concentration", "playlist-diversity"))
SMALL_PAGE_KINDS = frozenset(("ranking-history", "search"))
PUBLIC_SIZE = 50
BLOCK_SIZE = 200


def plan_page(kind, offset):
    if kind in SMALL_PAGE_KINDS:
        requested = max(0, offset)
        start = requested - requested % 100
        return (requested, start, 100, 25) if requested - start <= 75 else (requested, requested, 25, 25)
    if kind not in KINDS:
        return None
    requested = max(0, offset)
    start = requested - requested % BLOCK_SIZE
    if requested - start <= BLOCK_SIZE - PUBLIC_SIZE:
        return requested, start, BLOCK_SIZE
    return requested, requested, PUBLIC_SIZE


def project_page(result, plan):
    requested, start, _ = plan[:3]
    size = plan[3] if len(plan) == 4 else PUBLIC_SIZE
    relative = requested - start
    return dict(result, rows=result["rows"][relative:relative + size], offset=requested, page_size=size)
