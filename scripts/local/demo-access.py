#!/usr/bin/env python3
"""The demo's people, groups, catalogues and external app, set up through the platform's own APIs (idempotent).

  analyst@kaldera.local     Analyst preset, and operator of the site-pos-alpha observation post
  viewer@kaldera.local      Viewer preset
  researcher@partner.example  group ext-researchers: External researcher preset on ST01-ST03, analyst in research-swarm
  intern@kaldera.local      group interns-2026 (membership ends in about three months): Intern preset, analyst in
                              training-2026, which starts from copies of the main catalogue's recent events
  guest@kaldera.local       Guest preset: cameras, overview and help

The external app field-notebook is the example app console/dev-apps/hello-iframe registered under another id, with
the permissions it declares approved; the analyst and the viewer may open it.

The catalogues are filled once the main catalogue has events, so this keeps running (as the demo's demo-access
process) until the detector has posted some.
"""

import json
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

IAM = "http://localhost:8091"
EVENTS = "http://localhost:8099"
ADMIN = ("admin@kaldera.local", "dev-admin-password-123")
PLATFORM = "//iam.openkaldera.org/platform"
VOLCANO = "volcano1"

PEOPLE = {
    "analyst@kaldera.local": ("Ana Analyst", "dev-analyst-password-123"),
    "viewer@kaldera.local": ("Vera Viewer", "dev-viewer-password-123"),
    "reviewer@kaldera.local": ("Rina Reviewer", "dev-reviewer-password-123"),
    "researcher@partner.example": ("Rafa Researcher", "dev-researcher-password-123"),
    "intern@kaldera.local": ("Ivan Intern", "dev-intern-password-123"),
    "guest@kaldera.local": ("Gita Guest", "dev-guest-password-123"),
}
APP_ID = "field-notebook"
APP_PERMISSIONS = ["dataapi.observations.read", "registry.network.read", "registry.stations.get"]


class RefusedError(Exception):
    def __init__(self, status: int, body: str) -> None:
        super().__init__(f"HTTP {status}: {body}")
        self.status = status


def call(method: str, url: str, token: str = "", body: Any = None, headers: dict[str, str] | None = None) -> Any:
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            raw = resp.read()
    except urllib.error.HTTPError as e:
        raise RefusedError(e.code, e.read().decode("utf-8", "replace")) from None
    return json.loads(raw) if raw else None


def ok_if(status: int, fn: Any, *args: Any, **kw: Any) -> Any:
    """fn(), treating a refusal with status (such as 409, already there) as done."""
    try:
        return fn(*args, **kw)
    except RefusedError as e:
        if e.status != status:
            raise
        return None


def sign_in(email: str, password: str) -> str:
    """A token with a second factor (set up the first time), as granting roles needs."""
    helper = Path(__file__).with_name("mfa-signin.py")
    out = subprocess.run([sys.executable, str(helper), IAM, email, password], check=True, capture_output=True, text=True)
    token: str = json.loads(out.stdout)["token"]
    return token


def wait_ready() -> None:
    for _ in range(180):
        try:
            urllib.request.urlopen(f"{IAM}/readyz", timeout=2).close()
            urllib.request.urlopen(f"{EVENTS}/readyz", timeout=2).close()
            return
        except (urllib.error.URLError, OSError):
            time.sleep(1)
    sys.exit("demo-access: IAM or the events service never became ready")


def station(code: str) -> str:
    return f"//registry.openkaldera.org/volcanoes/{VOLCANO}/stations/{code}"


def iso(t: datetime) -> str:
    return t.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def people(admin: str) -> None:
    for email, (name, password) in PEOPLE.items():
        made = ok_if(409, call, "POST", f"{IAM}/v1/users", admin, {"email": email, "display_name": name})
        if made:
            step = call("POST", f"{IAM}/v1/auth/login", "", {"email": email, "password": made["password"]})
            call("POST", f"{IAM}/v1/auth/password", "", {"ticket": step["ticket"], "password": password})

    def preset(pid: str, principal: str, resources: dict[str, list[str]] | None = None) -> None:
        body: dict[str, Any] = {"principal": principal}
        if resources:
            body["resources"] = resources
        call("POST", f"{IAM}/v1/presets/{pid}/apply", admin, body)

    preset("analyst", "user:analyst@kaldera.local")
    preset("viewer", "user:viewer@kaldera.local")
    # A seismologist who also reviews platform settings (a reviewer, not an owner).
    preset("seismologist", "user:reviewer@kaldera.local")
    call(
        "PUT",
        f"{IAM}/v1/bindings",
        admin,
        {"bindings": [{"resource": PLATFORM, "role": "reviewer", "principal": "user:reviewer@kaldera.local"}]},
    )
    preset("guest", "user:guest@kaldera.local")
    # An analyst who also looks after one observation post: an operator of that site only.
    call(
        "PUT",
        f"{IAM}/v1/bindings",
        admin,
        {
            "bindings": [
                {
                    "resource": "//registry.openkaldera.org/sites/site-pos-alpha",
                    "role": "operator",
                    "principal": "user:analyst@kaldera.local",
                },
            ]
        },
    )

    until = iso(datetime.now(UTC) + timedelta(days=91))
    groups = [
        (
            "ext-researchers",
            "External researchers",
            "Visiting researchers re-picking the swarm.",
            [{"user": "researcher@partner.example", "expires_at": None}],
        ),
        (
            "interns-2026",
            "Interns 2026",
            "This year's interns, until the end of their term.",
            [{"user": "intern@kaldera.local", "expires_at": until}],
        ),
    ]
    for gid, name, desc, members in groups:
        body = {"id": gid, "display_name": name, "description": desc, "members": members}
        if ok_if(409, call, "POST", f"{IAM}/v1/groups", admin, body) is None:
            call("PUT", f"{IAM}/v1/groups/{gid}", admin, body)
    preset("external-researcher", "group:ext-researchers", {"stations": [station(s) for s in ("ST01", "ST02", "ST03")]})
    preset("intern", "group:interns-2026")


def catalogues(admin: str) -> None:
    owner = {"kind": "user", "id": ADMIN[0], "role": "owner"}
    for body in (
        {
            "id": "research-swarm",
            "display_name": "Swarm re-pick study",
            "kind": "research",
            "volcanoes": [VOLCANO],
            "description": "An external team re-picks the recent swarm for a study.",
            "members": [owner, {"kind": "group", "id": "ext-researchers", "role": "analyst"}],
        },
        {
            "id": "training-2026",
            "display_name": "Training 2026",
            "kind": "training",
            "volcanoes": [VOLCANO],
            "description": "Interns pick real cases copied from the main catalogue; compared with the official picks.",
            "settings": {"automatic": ["measure"]},
            "members": [
                owner,
                {"kind": "group", "id": "interns-2026", "role": "analyst"},
                {"kind": "user", "id": "analyst@kaldera.local", "role": "reviewer"},
            ],
        },
    ):
        ok_if(409, call, "POST", f"{EVENTS}/v1/catalogues", admin, body)


def external_app(admin: str) -> None:
    root = Path(__file__).resolve().parents[2]
    manifest = json.loads((root / "console/dev-apps/hello-iframe/manifest.json").read_text())
    manifest.update(
        id=APP_ID,
        name="Field notebook",
        description="Notes from station visits next to the station's recent data. An example external app.",
        publisher="Example Field Lab",
        entry="dev-apps/hello-iframe/index.html",
        permissions=APP_PERMISSIONS,
        keywords=["example", "field", "notes"],
    )
    ok_if(409, call, "POST", f"{IAM}/v1/apps", admin, {"manifest": manifest, "approved_permissions": APP_PERMISSIONS})
    app = f"//iam.openkaldera.org/apps/{APP_ID}"
    call(
        "PUT",
        f"{IAM}/v1/bindings",
        admin,
        {
            "bindings": [
                {"resource": app, "role": "app_user", "principal": "user:analyst@kaldera.local"},
                {"resource": app, "role": "app_user", "principal": "user:viewer@kaldera.local"},
            ]
        },
    )


def events_in(token: str, catalogue: str, start: datetime, end: datetime) -> list[dict[str, Any]]:
    q = urllib.parse.urlencode({"catalogue": catalogue, "volcano": VOLCANO, "start": iso(start), "end": iso(end)})
    out: dict[str, Any] = call("GET", f"{EVENTS}/v1/events?{q}", token)
    return list(out.get("events") or [])


def fill(catalogue: str, who: str, edit: bool) -> bool:
    """Copies the main catalogue's last two days into catalogue as who (so the copies are theirs to change); with
    edit, changes a few the way a trainee would. False while main has nothing to copy yet."""
    token = sign_in(who, PEOPLE[who][1])
    now = datetime.now(UTC)
    if events_in(token, catalogue, now - timedelta(days=30), now + timedelta(hours=1)):
        return True
    main = events_in(token, "main", now - timedelta(days=2), now)
    if len(main) < 4:
        return False
    flt = {"start": iso(now - timedelta(days=2)), "end": iso(now)}
    created = call("POST", f"{EVENTS}/v1/catalogues/{catalogue}/copy", token, {"from_catalogue": "main", "filter": flt})
    ids: list[str] = created.get("created") or []
    print(f"demo-access: {who} copied {len(ids)} events into {catalogue}", flush=True)
    if edit and len(ids) >= 4:
        trainee_edits(token, ids)
    return True


def trainee_edits(token: str, ids: list[str]) -> None:
    listed = call("GET", f"{EVENTS}/v1/event-types", token).get("types", [])
    types = [t["code"] for t in listed if t.get("active", True)]
    keep = (
        "time",
        "duration_s",
        "type",
        "certainty",
        "evaluation_mode",
        "evaluation_status",
        "first_station",
        "note",
        "method",
    )
    pick_keep = ("sid", "phase", "time", "uncertainty_s", "probability", "polarity", "onset", "mode")

    def put(eid: str, change: Any) -> None:
        ev = call("GET", f"{EVENTS}/v1/events/{eid}", token)
        body = {k: ev[k] for k in keep if ev.get(k) not in (None, "")}
        body["picks"] = [{k: p[k] for k in pick_keep if p.get(k) not in (None, "")} for p in ev.get("picks") or []]
        body["evaluation_mode"] = "manual"
        body["evaluation_status"] = "confirmed"
        change(body)
        call("PUT", f"{EVENTS}/v1/events/{eid}", token, body, {"If-Match": f'"{ev["version"]}"'})

    def retype(body: dict[str, Any]) -> None:
        others = [t for t in types if t != body.get("type")]
        if others:
            body["type"] = others[0]

    def late_p(body: dict[str, Any]) -> None:
        for p in body["picks"]:
            if p["phase"] == "P":
                t = datetime.fromisoformat(p["time"].replace("Z", "+00:00")) + timedelta(milliseconds=350)
                p["time"] = t.isoformat().replace("+00:00", "Z")

    put(ids[0], retype)
    put(ids[1], late_p)
    put(ids[2], lambda b: b.update(note="Emergent onset; S unclear on ST03."))
    ev = call("GET", f"{EVENTS}/v1/events/{ids[3]}", token)
    call("DELETE", f"{EVENTS}/v1/events/{ids[3]}", token, None, {"If-Match": f'"{ev["version"]}"'})


def main() -> None:
    wait_ready()
    admin = sign_in(*ADMIN)
    people(admin)
    catalogues(admin)
    external_app(admin)
    print("demo-access: people, groups, catalogues and the external app are set up", flush=True)
    pending = {
        "training-2026": ("intern@kaldera.local", True),
        "research-swarm": ("researcher@partner.example", False),
    }
    for _ in range(240):
        for cat, (who, edit) in list(pending.items()):
            try:
                if fill(cat, who, edit):
                    del pending[cat]
            except RefusedError as e:
                print(f"demo-access: {cat}: {e}", flush=True)
                del pending[cat]
        if not pending:
            return
        time.sleep(15)
    print("demo-access: the main catalogue had no events to copy; the catalogues stay empty", flush=True)


if __name__ == "__main__":
    main()
