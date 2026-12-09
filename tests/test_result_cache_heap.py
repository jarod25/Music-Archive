from sys import getsizeof
from app.result_cache import bounded_result_cache, retained_size


def test_retained_size_shared_objects_and_early_exit():
    shared = [str(i) for i in range(100)]
    once = retained_size([shared], 10**8)
    twice = retained_size([shared, shared], 10**8)
    assert twice - once == getsizeof([shared, shared]) - getsizeof([shared])
    assert retained_size(shared, 10) > 10
    cycle = []
    cycle.append(cycle)
    assert retained_size(cycle, 10**8) == getsizeof(cycle)


def test_heap_budget_evicts_and_rejects_without_displacing_warm_entries():
    def payload(key):
        return [{"id": i, "name": key + str(i)} for i in range(100)]
    charge = retained_size((("a",), payload("a")), 10**8)
    calls = []

    @bounded_result_cache(maxsize=10, maxbytes=10**6, maxheapbytes=charge*2+100)
    def compute(key):
        calls.append(key)
        return payload(key) if key != "oversized" else [str(i) for i in range(10000)]

    compute("a"); compute("b")
    assert compute.peek("a") is not None
    compute("c")
    assert compute.peek("b") is None
    assert compute.peek("a") is not None
    compute("oversized"); compute("oversized")
    assert calls.count("oversized") == 2
    assert compute.peek("a") is not None and compute.peek("c") is not None
    assert compute("a") == payload("a") and calls.count("a") == 1
