#!/usr/bin/env python3
"""Sign a development account in through IAM's two steps and print the token grant (JSON), as POST /auth/login does.

    scripts/local/mfa-signin.py IAM_BASE -d '{"email": "...", "password": "..."}'
    scripts/local/mfa-signin.py IAM_BASE EMAIL PASSWORD [--password-only]
    scripts/local/mfa-signin.py --code EMAIL     the authenticator code to type in the console now

IAM_BASE is IAM's API root, such as http://localhost:8091 or http://localhost:5173/api/iam. Each account gets an
authenticator-app factor the first time (its secret and recovery codes are kept in .state/mfa, never in the
repository), so the token always carries a second factor and passes the step-up of critical actions for ten
minutes. --password-only prints the first step's answer instead. For scripts against the local demo only.
"""

import base64
import hashlib
import hmac
import json
import os
import pathlib
import struct
import sys
import time
import urllib.error
import urllib.request

STATE = pathlib.Path(os.environ.get("MFA_STATE_DIR", pathlib.Path(__file__).resolve().parents[2] / ".state" / "mfa"))
PERIOD = 30


def call(base, path, body=None, token=None, method="POST"):
    data = json.dumps(body).encode() if body is not None else None
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    req = urllib.request.Request(base.rstrip("/") + path, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return r.status, json.load(r)
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.load(e)
        except ValueError:
            return e.code, {}


def code_at(secret, step):
    key = base64.b32decode(secret + "=" * (-len(secret) % 8))
    h = hmac.new(key, struct.pack(">Q", step), hashlib.sha1).digest()
    o = h[-1] & 0x0F
    return "%06d" % ((struct.unpack(">I", h[o:o + 4])[0] & 0x7FFFFFFF) % 1000000)


class Account:
    def __init__(self, email):
        STATE.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.path = STATE / (email.replace("/", "_") + ".json")
        self.data = json.loads(self.path.read_text()) if self.path.exists() else {}

    def save(self):
        fd = os.open(self.path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as f:
            json.dump(self.data, f)

    def next_code(self):
        """A code IAM accepts now: steps are used once, and one step either side is allowed."""
        while True:
            cur = int(time.time()) // PERIOD
            step = max(cur - 1, self.data.get("last_step", 0) + 1)
            if step <= cur + 1:
                self.data["last_step"] = step
                self.save()
                return code_at(self.data["secret"], step)
            time.sleep(PERIOD - time.time() % PERIOD + 0.5)


def fail(msg):
    print("mfa-signin: " + msg, file=sys.stderr)
    sys.exit(1)


def enrol(base, acct, ticket=None, token=None):
    body = {"ticket": ticket} if ticket else None
    status, setup = call(base, "/v1/me/mfa/totp/options", body, token)
    if status != 200:
        fail("authenticator set-up refused: %s %s" % (status, setup.get("error", "")))
    acct.data = {"secret": setup["secret"], "last_step": 0}
    body = {"challenge_id": setup["challenge_id"], "code": acct.next_code()}
    if ticket:
        body["ticket"] = ticket
    status, out = call(base, "/v1/me/mfa/totp", body, token)
    if status != 201:
        fail("authenticator set-up refused: %s %s" % (status, out.get("error", "")))
    acct.data["recovery_codes"] = out.get("recovery_codes", [])
    acct.save()
    return out.get("grant")


def verify(base, acct, ticket=None, token=None):
    if "secret" not in acct.data:
        fail("this account has a second factor this script did not set up; reset it in the Access app")
    for _ in range(2):
        body = {"method": "totp", "code": acct.next_code()}
        if ticket:
            body["ticket"] = ticket
        status, out = call(base, "/v1/auth/mfa/verify", body, token)
        if status == 200:
            return out
    fail("second factor refused: %s %s" % (status, out.get("error", "")))


def main(argv):
    if len(argv) == 2 and argv[0] == "--code":
        acct = Account(argv[1].strip().lower())
        if "secret" not in acct.data:
            fail("no authenticator set up by this script for " + argv[1])
        print(acct.next_code())
        return 0
    args = [a for a in argv if a != "--password-only"]
    if len(args) == 3 and args[1] == "-d":
        cred = json.loads(args[2])
    elif len(args) == 3:
        cred = {"email": args[1], "password": args[2]}
    else:
        fail("usage: mfa-signin.py IAM_BASE -d JSON | IAM_BASE EMAIL PASSWORD [--password-only]")
    base = args[0]
    status, out = call(base, "/v1/auth/login", cred)
    if status != 200 or "--password-only" in argv:
        print(json.dumps(out, separators=(",", ":")))
        return 0 if status == 200 else 1
    acct = Account(cred["email"].strip().lower())
    if out.get("mfa") == "enrol":
        grant = enrol(base, acct, ticket=out["ticket"])
    elif out.get("mfa") == "verify":
        grant = verify(base, acct, ticket=out["ticket"])
    else:
        # No factor yet and none required: set one up, then step up, so critical actions pass too.
        enrol(base, acct, token=out["token"])
        grant = verify(base, acct, token=out["token"])
    print(json.dumps(grant, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
