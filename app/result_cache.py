"""Small LRU aggregate cache with atomic publication and duplicate-miss protection."""
from collections import OrderedDict
from functools import wraps
from threading import Lock
import json

from fastapi import HTTPException


def bounded_result_cache(maxsize, maxbytes):
    def decorate(fn):
        lock = Lock()
        values = OrderedDict()
        active = set()
        total = 0

        @wraps(fn)
        def cached(*args):
            nonlocal total
            with lock:
                if args in values:
                    values.move_to_end(args)
                    return values[args][0]
                if args in active:
                    raise HTTPException(503, "Identical analysis is already running. Try again.", headers={"Retry-After": "1"})
                active.add(args)
            try:
                result = fn(*args)
                # ASCII serialization size is a conservative proxy, not Python heap size.
                size = len(json.dumps(result, ensure_ascii=True, separators=(",", ":")))
                if size <= maxbytes:
                    with lock:
                        values[args] = (result, size)
                        total += size
                        while len(values) > maxsize or total > maxbytes:
                            _, (_, removed) = values.popitem(last=False)
                            total -= removed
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
                return value[0]
        cached.peek = peek
        return cached
    return decorate
