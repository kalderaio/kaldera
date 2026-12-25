"""The worker: claims queued runs one at a time, inverts, posts the moment tensor to the event and records the
outcome with its fits."""

from __future__ import annotations

import logging
import threading
from collections.abc import Callable
from typing import Any

from kaldera import PlatformError

from .runner import RunError, Runner
from .settings import Tuning
from .store import Run, Store

LOG = logging.getLogger("momenttensor.worker")


class Worker:
    """Runs queued inversions."""

    def __init__(
        self,
        store: Store,
        client: Any,  # noqa: ANN401 (kaldera.Client)
        runner: Runner,
        tunings: Callable[[], dict[str, Tuning]],
    ) -> None:
        self.store = store
        self.client = client
        self.runner = runner
        self.tunings = tunings

    def drain(self, stop: threading.Event) -> int:
        """Run queued runs until none is left or stop is set; how many ran."""
        n = 0
        while not stop.is_set():
            run = self.store.claim_run()
            if run is None:
                return n
            self.execute(run)
            n += 1
        return n

    def execute(self, run: Run) -> Run:
        """One run, to done or failed."""
        self.runner.touch = lambda: self.store.touch(run.id)
        try:
            tune = self.tunings().get(run.volcano)
            if tune is None:
                raise RunError(f"volcano {run.volcano} has no usable moment tensor settings")
            try:
                ev = self.client.get_event(run.event_id)
            except PlatformError as e:
                raise RunError("the event is gone" if e.status == 404 else f"events service: {e}") from e
            if run.origin_id and (ev.get("origin") or {}).get("id") != run.origin_id:
                chosen = next((o for o in ev.get("origins") or [] if o.get("id") == run.origin_id), None)
                if chosen is None:
                    raise RunError("the run's origin is no longer on the event")
                ev = {**ev, "origin": chosen}
            out = self.runner.run(run, ev, tune)
            try:
                posted = self.client.put_moment_tensor(run.event_id, out.body)
            except PlatformError as e:
                raise RunError(f"the moment tensor was not saved: {e}") from e
            mt_id = next(
                (str(m.get("id")) for m in posted.get("moment_tensors") or [] if m.get("run_id") == run.id), ""
            )
            result = {**out.body, "id": mt_id} if mt_id else out.body
            done = self.store.finish(
                run.id,
                out.fits,
                status="done",
                error="",
                moment_tensor_id=mt_id,
                result=result,
                benchmark={"seconds": round(out.seconds, 3)},
                origin_id=out.origin_id,
            )
            LOG.info(
                "run %s done: Mw %.2f, DC %.0f%%, VR %.0f%% in %.1f s",
                run.id,
                out.body["mw"],
                out.body["double_couple"] * 100,
                out.body["variance_reduction"],
                out.seconds,
            )
            return done
        except RunError as e:
            LOG.info("run %s failed: %s", run.id, e)
            return self.store.finish(run.id, [], status="failed", error=str(e))
        except Exception as e:  # a failed run is recorded; the worker carries on with the next
            LOG.exception("run %s failed", run.id)
            return self.store.finish(run.id, [], status="failed", error=f"internal error: {type(e).__name__}")
