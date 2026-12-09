"""Small LRU aggregate cache with atomic publication and duplicate-miss protection."""
from collections import OrderedDict
from functools import wraps
from threading import Lock
from sys import getsizeof
from itertools import chain
import json

from fastapi import HTTPException


def retained_size(value, limit):
    """Estimate retained built-in object bytes, counting shared references once.

    Iterator stack avoids allocating a second flat list of all children. Stop
    as soon as the budget is exceeded. This is not process RSS accounting.
    """
    seen = set()
    stack = [iter((value,))]
    size = 0
    while stack:
        try:
            item = next(stack[-1])
        except StopIteration:
            stack.pop()
            continue
        identity = id(item)
        if identity in seen:
            continue
        seen.add(identity)
        size += getsizeof(item)
        if size > limit:
            return size
        if isinstance(item, dict):
            stack.append(chain(item.keys(), item.values()))
        elif isinstance(item, (list, tuple)):
            stack.append(iter(item))
    return size


def bounded_result_cache(maxsize, maxbytes, *, maxheapbytes=None, compact_json=False):
    def decorate(fn):
        lock = Lock()
        values = OrderedDict()
        active = set()
        total = heap_total = 0

        def unpack(entry):
            value, _, _, encoded = entry
            return json.loads(value) if encoded else value

        @wraps(fn)
        def cached(*args):
            nonlocal total, heap_total
            with lock:
                if args in values:
                    values.move_to_end(args)
                    entry = values[args]
                else:
                    entry = None
                    if args in active:
                        raise HTTPException(503, "Identical analysis is already running. Try again.", headers={"Retry-After": "1"})
                    active.add(args)
            if entry is not None:
                return unpack(entry)
            try:
                result = fn(*args)
                # Account for both serialized output and retained Python objects.
                # Shared references across cache entries may be counted twice;
                # conservatively charge key objects as well as result objects.
                heap = retained_size((args, result), maxheapbytes) if maxheapbytes is not None else 0
                oversized = maxheapbytes is not None and heap > maxheapbytes
                # Opt-in for JSON-only dashboard results: retain the wire
                # representation when the expanded object graph is too large.
                # Small results retain the ordinary zero-decode fast path.
                if not oversized or compact_json:
                    raw = json.dumps(result, ensure_ascii=True, separators=(",", ":"))
                    size = len(raw)
                    if size <= maxbytes:
                        value = result
                        if oversized:
                            value = raw.encode("ascii")
                            heap = retained_size((args, value), maxheapbytes)
                        if maxheapbytes is None or heap <= maxheapbytes:
                            with lock:
                                values[args] = (value, size, heap, oversized)
                                total += size
                                heap_total += heap
                                while (len(values) > maxsize or total > maxbytes or
                                       (maxheapbytes is not None and heap_total > maxheapbytes)):
                                    _, (_, removed, removed_heap, _) = values.popitem(last=False)
                                    total -= removed
                                    heap_total -= removed_heap
                return result
            finally:
                with lock:
                    active.discard(args)
        def peek(*args):
            """Read only an already-published result; never compute or wait."""
            with lock:
                value = values.get(args)
                if value is None:
                    return None
                values.move_to_end(args)
            return unpack(value)
        cached.peek = peek
        return cached
    return decorate
