"""Families, by this linkage rule.

Two events are linked when their network correlation coefficient, the mean over the reference stations both have
(at least min_stations of them), is at least cc_threshold. A family is a connected component of the graph of links
with two or more events: single linkage, an equivalence class. An event joins a family when it is linked to any
member, and an event linked to members of two families merges them. The components do not depend on the order the
events arrived in, so processing the same events again gives the same families.

Family ids last across recomputations. A component keeps the id of the existing family it shares the most members
with (the older one on a tie); the other families it took in are recorded as merged into it. A family that a raised
threshold splits keeps its id on its largest part, and the other parts become new families.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable


def components(links: Iterable[tuple[str, str]]) -> list[set[str]]:
    """The connected components (two or more events) of the graph with these links, largest first."""
    parent: dict[str, str] = {}

    def find(x: str) -> str:
        parent.setdefault(x, x)
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for a, b in links:
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[max(ra, rb)] = min(ra, rb)
    groups: dict[str, set[str]] = {}
    for x in parent:
        groups.setdefault(find(x), set()).add(x)
    return sorted((g for g in groups.values() if len(g) > 1), key=lambda g: (-len(g), min(g)))


def reconcile(
    old: dict[str, set[str]],
    age: dict[str, int],
    comps: list[set[str]],
    new_id: Callable[[], str],
) -> tuple[dict[str, set[str]], dict[str, str | None]]:
    """Ids for the new components given the existing families (id -> members; age: smaller is older). Returns the
    families (id -> members) and what became of each existing family that is gone: the id it merged into, or None
    when none of its members is in a family any more."""
    out: dict[str, set[str]] = {}
    used: set[str] = set()
    for comp in sorted(comps, key=lambda g: (-len(g), min(g))):
        cands = sorted(
            ((len(comp & members), fid) for fid, members in old.items() if fid not in used and comp & members),
            key=lambda c: (-c[0], age.get(c[1], 0), c[1]),
        )
        fid = cands[0][1] if cands else new_id()
        used.add(fid)
        out[fid] = set(comp)
    gone: dict[str, str | None] = {}
    for fid, members in old.items():
        if fid in out:
            continue
        best = max(((len(members & m), k) for k, m in out.items() if members & m), default=None)
        gone[fid] = best[1] if best else None
    return out, gone


def master(ids: list[str], cc: dict[tuple[str, str], float]) -> str:
    """The member with the highest mean CC to the others (missing pairs count as 0): the family's reference."""

    def score(a: str) -> float:
        return sum(cc.get((a, b), cc.get((b, a), 0.0)) for b in ids if b != a) / max(len(ids) - 1, 1)

    return max(sorted(ids), key=score)
