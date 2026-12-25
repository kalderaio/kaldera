"""Run inside the hub image: docker run --rm -v "$PWD/deploy/notebooks/hub:/t:ro" -w /t <hub image> python -m unittest"""

import json
import unittest
from datetime import datetime, timedelta, timezone

from kaldera_hub import TokenRefused, identity, script_json


def me(**over):
    base = {
        "kind": "exchange",
        "audience": "notebooks",
        "subject": "Researcher@Partner.Example",
        "groups": ["ext-researchers"],
        "expires_at": (datetime.now(timezone.utc) + timedelta(minutes=30)).isoformat(),
    }
    return {**base, **over}


class Identity(unittest.TestCase):
    def test_a_notebooks_token_names_the_person_by_email(self):
        who = identity(me())
        self.assertEqual(who["name"], "researcher@partner.example")
        self.assertEqual(who["groups"], ["ext-researchers"])

    def test_other_tokens_are_refused(self):
        for over in (
            {"kind": "user"},
            {"kind": "service"},
            {"audience": "picker"},
            {"audience": None},
            {"subject": "service:rsam"},
            {"subject": ""},
            {"expires_at": (datetime.now(timezone.utc) - timedelta(seconds=1)).isoformat()},
            {"expires_at": None},
        ):
            with self.subTest(over=over), self.assertRaises(TokenRefused):
                identity(me(**over))


class ScriptJson(unittest.TestCase):
    def test_values_cannot_close_the_script_element(self):
        out = script_json("/hub/spawn</script><script>alert(1)</script>")
        self.assertNotIn("<", out)
        self.assertNotIn(">", out)
        self.assertEqual(json.loads(out), "/hub/spawn</script><script>alert(1)</script>")


if __name__ == "__main__":
    unittest.main()
