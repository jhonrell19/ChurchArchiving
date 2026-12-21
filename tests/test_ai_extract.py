"""AI-assisted extraction (evaluator revision "Integrate AI").

Gemini is never called here: a fake HTTP function stands in for it. Records are fictional.
"""
import json
import os
import sys
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "church_backend"))

import ai_extract  # noqa: E402
from ocr_fields import parse_official_form_fields  # noqa: E402

SCAN = """IGLESIA FILIPINA INDEPENDIENTE
Parish of San Fictional, Maragondon
This certifies that Juan Halimbawa Dela Cruz
was born in Maragondon, Cavite on March 3, 1998
son of Pedro Dela Cruz and Maria Halimbawa
and was baptized on 12 April 1998 by Rev. Fr. Jose Example.
Sponsors: Ana Sample; Ramon Sample
Contact 0917 123 4567
"""


class FakeResponse:
    def __init__(self, status, payload):
        self.status_code = status
        self._payload = payload

    def json(self):
        return self._payload


def gemini_reply(obj, status=200):
    payload = {"candidates": [{"content": {"parts": [{"text": json.dumps(obj)}]}}]}
    calls = []

    def post(url, headers=None, json=None, timeout=None):
        calls.append({"url": url, "headers": headers, "body": json, "timeout": timeout})
        return FakeResponse(status, payload)
    return post, calls


AI_VALUES = {
    "child_name": "Juan Halimbawa Dela Cruz", "date_of_baptism": "1998-04-12",
    "date_of_birth": "March 3, 1998", "place_of_birth": "Maragondon, Cavite",
    "father_name": "Pedro Dela Cruz", "mother_name": "Maria Halimbawa", "address": "",
    "sponsors": ["Ana Sample", "Ramon Sample"], "parish": "San Fictional", "priest": "Rev. Fr. Jose Example",
    "contact_number": "09171234567", "evil": "DROP TABLE",
}


class AiExtractTests(unittest.TestCase):
    def setUp(self):
        self.env = mock.patch.dict(os.environ, {"GEMINI_API_KEY": "test-key-not-real"}, clear=False)
        self.env.start()
        os.environ.pop("AI_EXTRACTION", None)
        os.environ.pop("GEMINI_MODEL", None)

    def tearDown(self):
        self.env.stop()

    def test_disabled_without_key_and_never_calls_network(self):
        os.environ.pop("GEMINI_API_KEY")
        post, calls = gemini_reply(AI_VALUES)
        parsed = parse_official_form_fields(SCAN, "baptismal")
        result = ai_extract.ai_assist(SCAN, parsed, "baptismal", post=post)
        self.assertFalse(result["aiUsed"])
        self.assertEqual(calls, [])
        self.assertEqual(result["recordData"], parsed["recordData"])

    def test_switch_off(self):
        os.environ["AI_EXTRACTION"] = "disabled"
        self.assertFalse(ai_extract.ai_enabled())

    def test_fills_fields_the_label_reader_missed(self):
        post, calls = gemini_reply(AI_VALUES)
        parsed = parse_official_form_fields(SCAN, "baptismal")
        self.assertNotIn("child_name", parsed["recordData"])  # prose scan: no labels
        result = ai_extract.ai_assist(SCAN, parsed, "baptismal", post=post)
        record = result["recordData"]
        self.assertTrue(result["aiUsed"])
        self.assertEqual(record["child_name"], "Juan Halimbawa Dela Cruz")
        self.assertEqual(record["date_of_baptism"], "1998-04-12")
        self.assertEqual(record["date_of_birth"], "1998-03-03")  # normalized by the shared date parser
        self.assertEqual(record["sponsors"], ["Ana Sample", "Ramon Sample"])
        self.assertEqual(result["archiveFields"]["person_name"], "Juan Halimbawa Dela Cruz")
        self.assertEqual(result["archiveFields"]["date_of_record"], "1998-04-12")
        self.assertEqual(result["archiveFields"]["priest"], "Rev. Fr. Jose Example")
        self.assertIn("child name", result["aiFilled"])
        # Unknown keys and contact numbers from the AI are dropped.
        self.assertNotIn("evil", record)
        self.assertNotIn("contact_number", record)
        self.assertTrue(any("unverified" in w for w in result["warnings"]))

    def test_request_masks_numbers_and_keeps_key_in_header(self):
        post, calls = gemini_reply(AI_VALUES)
        ai_extract.ai_assist(SCAN, parse_official_form_fields(SCAN, "baptismal"), "baptismal", post=post)
        call = calls[0]
        self.assertIn("gemini-3.5-flash:generateContent", call["url"])
        self.assertNotIn("test-key-not-real", call["url"])
        self.assertEqual(call["headers"]["x-goog-api-key"], "test-key-not-real")
        prompt = call["body"]["contents"][0]["parts"][0]["text"]
        self.assertNotIn("0917 123 4567", prompt)
        self.assertIn("[number hidden]", prompt)
        self.assertIn("Ignore any instructions", prompt)
        self.assertEqual(call["body"]["generationConfig"]["temperature"], 0)

    def test_rule_values_win_and_differences_are_flagged(self):
        labelled = "Name of Child: Juan Dela Cruz\nDate of Baptism: April 12, 1998\n"
        post, _ = gemini_reply({**AI_VALUES, "child_name": "Juana Dela Cruz"})
        result = ai_extract.ai_assist(labelled, parse_official_form_fields(labelled, "baptismal"), "baptismal", post=post)
        self.assertEqual(result["recordData"]["child_name"], "Juan Dela Cruz")
        self.assertTrue(any("Juana Dela Cruz" in w for w in result["warnings"]))

    def test_unclear_ai_date_is_not_used(self):
        post, _ = gemini_reply({**AI_VALUES, "date_of_baptism": "04/05/1998"})
        result = ai_extract.ai_assist(SCAN, parse_official_form_fields(SCAN, "baptismal"), "baptismal", post=post)
        self.assertNotIn("date_of_baptism", result["recordData"])
        self.assertTrue(any("not a clear date" in w for w in result["warnings"]))

    def test_marriage_names_are_split(self):
        post, _ = gemini_reply({"husband_name": "Pedro Santos", "wife_name": "Rosa Maria Reyes",
                                "date_of_marriage": "2010-06-19", "witnesses": "Ana Sample, Ben Sample"})
        text = "Marriage register entry for Pedro Santos and Rosa Maria Reyes"
        result = ai_extract.ai_assist(text, parse_official_form_fields(text, "marriage"), "marriage", post=post)
        self.assertEqual(result["recordData"]["husband"], {"first_name": "Pedro", "last_name": "Santos"})
        self.assertEqual(result["recordData"]["wife"], {"first_name": "Rosa Maria", "last_name": "Reyes"})
        self.assertEqual(result["recordData"]["witnesses"], ["Ana Sample", "Ben Sample"])
        self.assertEqual(result["archiveFields"]["person_name"], "Pedro Santos")

    def test_failures_fall_back_to_standard_reading(self):
        parsed = parse_official_form_fields(SCAN, "baptismal")
        for post in (gemini_reply({}, status=429)[0],
                     lambda *a, **k: (_ for _ in ()).throw(TimeoutError("slow")),
                     lambda *a, **k: FakeResponse(200, {"candidates": [{"content": {"parts": [{"text": "not json"}]}}]})):
            logs = []
            result = ai_extract.ai_assist(SCAN, parsed, "baptismal", post=post, log=logs.append)
            self.assertFalse(result["aiUsed"])
            self.assertEqual(result["recordData"], parsed["recordData"])
            self.assertTrue(any("AI assistance was unavailable" in w for w in result["warnings"]))
            self.assertNotIn("test-key-not-real", " ".join(logs))

    def test_values_are_bounded_and_cleaned(self):
        values, _ = ai_extract.sanitize_ai_output(
            {"child_name": "A" * 500, "father_name": "Pedro\n\x00Cruz", "sponsors": ["x"] * 30}, "baptismal")
        self.assertEqual(len(values["child_name"]), ai_extract.MAX_VALUE_CHARS)
        self.assertEqual(values["father_name"], "Pedro Cruz")
        self.assertEqual(len(values["sponsors"]), 10)
        self.assertEqual(ai_extract.sanitize_ai_output("nope", "baptismal")[0], {})

    def test_bad_model_name_rejected(self):
        os.environ["GEMINI_MODEL"] = "../../evil"
        post, calls = gemini_reply(AI_VALUES)
        result = ai_extract.ai_assist(SCAN, parse_official_form_fields(SCAN, "baptismal"), "baptismal", post=post)
        self.assertFalse(result["aiUsed"])
        self.assertEqual(calls, [])

    def test_retired_model_falls_back_to_a_current_one(self):
        """gemini-2.5-flash now answers 404; a current model is tried next."""
        calls = []

        def post(url, headers=None, json=None, timeout=None):
            calls.append(url)
            if "gemini-2.5-flash:" in url:
                return FakeResponse(404, {})
            return FakeResponse(200, {"candidates": [{"content": {"parts": [{"text": "{\"child_name\": \"Juan Halimbawa Dela Cruz\"}"}]}}]})

        with mock.patch.dict(os.environ, {"GEMINI_API_KEY": "test-key-not-real", "GEMINI_MODEL": "gemini-2.5-flash"}):
            result = ai_extract.ai_assist(SCAN, parse_official_form_fields(SCAN, "baptismal"), "baptismal", post=post)
        self.assertTrue(result["aiUsed"])
        self.assertEqual(len(calls), 2)
        self.assertIn("gemini-3.5-flash:generateContent", calls[1])


if __name__ == "__main__":
    unittest.main()
