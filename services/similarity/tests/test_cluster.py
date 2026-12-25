"""The linkage rule: components are order-free; ids survive merges and splits."""

from __future__ import annotations

import itertools
import random

from similarity.cluster import components, master, reconcile


def test_components_are_single_linkage_and_order_free() -> None:
    links = [("a", "b"), ("b", "c"), ("d", "e"), ("x", "x")]
    want = [{"a", "b", "c"}, {"d", "e"}]
    assert components(links) == want
    for perm in itertools.permutations(links):
        assert components(perm) == want
    assert components([]) == []


def test_reconcile_keeps_ids_merges_and_splits() -> None:
    n = itertools.count()

    def new() -> str:
        return f"new{next(n)}"

    old = {"F1": {"a", "b"}, "F2": {"c", "d"}}
    age = {"F1": 1, "F2": 2}
    out, gone = reconcile(old, age, [{"a", "b", "e"}, {"c", "d"}], new)
    assert out == {"F1": {"a", "b", "e"}, "F2": {"c", "d"}} and gone == {}
    # e links the two: the older family takes the other in.
    out, gone = reconcile(old, age, [{"a", "b", "c", "d", "e"}], new)
    assert out == {"F1": {"a", "b", "c", "d", "e"}} and gone == {"F2": "F1"}
    # A raised threshold splits F1: its largest part keeps the id.
    old = {"F1": {"a", "b", "c", "x", "y"}}
    out, gone = reconcile(old, {"F1": 1}, [{"a", "b", "c"}, {"x", "y"}], new)
    assert out["F1"] == {"a", "b", "c"} and {"x", "y"} in out.values() and gone == {}
    # Nothing left: the family ends.
    out, gone = reconcile({"F9": {"p", "q"}}, {"F9": 1}, [], new)
    assert out == {} and gone == {"F9": None}


def test_reconcile_is_stable_under_reprocessing() -> None:
    rng = random.Random(3)
    links = [(f"e{rng.randrange(30)}", f"e{rng.randrange(30)}") for _ in range(25)]
    ids = itertools.count()
    first, _ = reconcile({}, {}, components(links), lambda: f"f{next(ids)}")
    rng.shuffle(links)
    again, gone = reconcile(first, {k: i for i, k in enumerate(first)}, components(links), lambda: "unused")
    assert again == first and gone == {}


def test_master_is_the_best_connected() -> None:
    cc = {("a", "b"): 0.9, ("b", "c"): 0.9, ("a", "c"): 0.6}
    assert master(["a", "b", "c"], cc) == "b"
