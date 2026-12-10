"""Find My Record: archive search before an online request is sent.

Fictional archive entries only. Answers are found / multiple / none; no
record contents ever leave the server, and searches are limited per account.
"""
import json
import os
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace as Doc

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "church_backend"))

from archive_matching import FOUND, MULTIPLE, NONE, date_score, find_record, name_score  # noqa: E402
from test_phase8_certificate_access import load_function, status  # noqa: E402
from official_preview import preview_png  # noqa: E402


def baptism(i, name, father=None, mother=None, date=None, on_record=""):
    data = {"child_name": name}
    data.update({k: v for k, v in (("father_name", father), ("mother_name", mother),
                                   ("date_of_baptism", date)) if v})
    return Doc(id=i, person_name=name, date_of_record=on_record, record_data=json.dumps(data))


def wedding(i, husband, wife, date, husband_mother=None):
    def party(full, mother=None):
        first, last = full.split(" ", 1)
        out = {"first_name": first, "last_name": last}
        if mother:
            out.update(mother_first_name=mother.split(" ", 1)[0], mother_last_name=mother.split(" ", 1)[1])
        return out
    return Doc(id=i, person_name=f"{husband} and {wife}", date_of_record="",
               record_data=json.dumps({"date_of_marriage": date, "husband": party(husband, husband_mother),
                                       "wife": party(wife)}))


ARCHIVE = [
    baptism(1, "Maria Santos Halimbawa", "Jose Halimbawa", "Lourdes Sampaguita", "1990-03-12"),
    baptism(2, "Maria Halimbawa", "Pedro Halimbawa", "Rosa Dalisay", "1975-06-01"),
    baptism(3, "Juan Dela Cruz", "Andres Dela Cruz", "Luz Santos", "1960-01-01"),
    baptism(4, "Ana Reyes", on_record="May 3, 1950"),  # OCR only: no parents on file
]


def ask(person, father, mother, date):
    return {"person": person, "father": father, "mother": mother, "date": date}


class MatchingRules(unittest.TestCase):
    def test_tolerates_case_spacing_punctuation_order_middle_names_and_typos(self):
        self.assertEqual(name_score("  maria   HALIMBAWA ", "Maria Halimbawa"), 1.0)
        self.assertEqual(name_score("Halimbawa, Maria", "Maria Halimbawa"), 1.0)
        self.assertEqual(name_score("Maria Halimbawa", "Maria Santos Halimbawa"), 1.0)
        self.assertEqual(name_score("Juan Dela Cruz", "Juan Delacruz"), 1.0)
        self.assertEqual(name_score("Jose Halimbaua", "Jose Halimbawa"), 1.0)
        self.assertEqual(name_score("María Peña", "Maria Pena"), 1.0)
        self.assertLess(name_score("Pedro Halimbawa", "Jose Halimbawa"), 0.8, "same surname, different person")

    def test_approximate_dates(self):
        self.assertEqual(date_score("1990", "1990-03-12"), 1.0)
        self.assertEqual(date_score("1990-03", "March 12, 1990"), 1.0)
        self.assertEqual(date_score("1990-05", "1990-03-12"), 0.75)
        self.assertEqual(date_score("1991", "1990-03-12"), 0.6)
        self.assertEqual(date_score("1995", "1990-03-12"), 0.0)
        self.assertEqual(date_score("1990", ""), 0.5)

    def test_found(self):
        outcome, doc_id, _ = find_record("baptismal", ask("HALIMBAWA, Maria", "Jose Halimbaua",
                                                          "Lourdes Sampaguita", "1990-03"), ARCHIVE)
        self.assertEqual((outcome, doc_id), (FOUND, 1))

    def test_wrong_parents_or_unknown_person_is_not_found(self):
        self.assertEqual(find_record("baptismal", ask("Maria Halimbawa", "Carlos Ramos", "Nena Ramos", "2000"),
                                     ARCHIVE)[0], NONE)
        self.assertEqual(find_record("baptismal", ask("Pedro Penduko", "A Penduko", "B Penduko", "1990"),
                                     ARCHIVE)[0], NONE)

    def test_record_without_parents_needs_staff(self):
        self.assertEqual(find_record("baptismal", ask("Ana Reyes", "Luis Reyes", "Carmen Lim", "1950"),
                                     ARCHIVE)[0], MULTIPLE)

    def test_two_similar_records_are_multiple(self):
        twins = [baptism(7, "Rosa Lim", "Ben Lim", "Ana Uy", "1980-01-01"),
                 baptism(8, "Rosa Lim", "Ben Lim", "Ana Uy", "1980-12-01")]
        self.assertEqual(find_record("baptismal", ask("Rosa Lim", "Ben Lim", "Ana Uy", "1980"), twins)[0], MULTIPLE)

    def test_marriage_in_either_order_and_each_spouse_must_match(self):
        archive = [wedding(10, "Jose Halimbawa", "Lourdes Sampaguita", "1985-05-05", "Rosa Dalisay")]
        for first, second in [("Jose Halimbawa", "Lourdes Sampaguita"), ("Lourdes Sampaguita", "Jose Halimbawa")]:
            with self.subTest(order=first):
                self.assertEqual(find_record("marriage", {"spouse1": first, "spouse2": second, "date": "1985"},
                                             archive)[:2], (FOUND, 10))
        self.assertEqual(find_record("marriage", {"spouse1": "Lourdes Sampaguita", "spouse2": "Pedro Halimbawa",
                                                  "date": "1985"}, archive)[0], NONE)


try:
    import flask_sqlalchemy  # noqa: F401
    HAVE_SQLALCHEMY = True
except ImportError:
    HAVE_SQLALCHEMY = False


@unittest.skipUnless(HAVE_SQLALCHEMY, "Flask-SQLAlchemy runs in CI")
class LookupEndpoint(unittest.TestCase):
    def setUp(self):
        from datetime import datetime, timedelta
        from flask import Flask, g, request
        from sqlalchemy import func
        from church_backend.models import AuditLog, Document, db
        from walk_in import approximate_date, valid_person_name
        self.AuditLog, self.db = AuditLog, db
        self.app = Flask(__name__)
        self.app.config["SQLALCHEMY_DATABASE_URI"] = "sqlite://"
        db.init_app(self.app)
        ctx = self.app.app_context()
        ctx.push()
        self.addCleanup(ctx.pop)
        db.create_all()
        for doc in ARCHIVE:
            db.session.add(Document(id=doc.id, person_name=doc.person_name, date_of_record=doc.date_of_record,
                                    record_data=doc.record_data, sacrament_type="baptismal", active=True,
                                    filename=f"fictional-{doc.id}.pdf", filepath=f"uploads/fictional-{doc.id}.pdf"))
        db.session.commit()
        scope = dict(request=request, g=g, db=db, func=func, app=self.app, datetime=datetime, timedelta=timedelta,
                     AuditLog=AuditLog, Document=Document, find_record=find_record,
                     valid_person_name=valid_person_name, approximate_date=approximate_date,
                     LOOKUP_HOURLY_LIMIT=10, LOOKUP_DAILY_LIMIT=30,
                     official_preview_png=preview_png, base64=__import__("base64"),
                     require_roles=lambda *roles: None if g.user_role in roles else ({"error": "Forbidden"}, 403))
        load_function("_lookup_entry", scope)
        load_function("_run_lookup", scope)
        self.lookup = load_function("api_archive_lookup", scope)

    def call(self, body, role="USER", email="parishioner@example.invalid"):
        with self.app.test_request_context("/lookup", method="POST", json=body):
            from flask import g
            g.user_role, g.user_id, g.user_email = role, 7, email
            return self.lookup()

    BODY = {"sacramentType": "baptismal", "personName": "Maria Halimbawa", "fatherFullName": "Jose Halimbawa",
            "motherFullName": "Lourdes Sampaguita", "date": "1990"}

    def test_found_returns_outcome_and_watermarked_preview_only(self):
        result = self.call(self.BODY)
        self.assertEqual(result[1], 200)
        self.assertEqual(set(result[0]), {"outcome", "preview"})
        self.assertEqual(result[0]["outcome"], "found")
        self.assertTrue(result[0]["preview"].startswith("data:image/png;base64,"))
        text = json.dumps({k: v for k, v in result[0].items() if k != "preview"})
        for private in ("Santos", "1990-03-12", '"id"', "fictional-1"):
            self.assertNotIn(private, text)

    def test_audit_records_outcome_never_names(self):
        self.call(self.BODY)
        action = self.AuditLog.query.one().action
        self.assertEqual(action, "Archive lookup (baptismal): found")
        self.assertNotIn("Halimbawa", action)

    def test_only_parishioners_and_valid_input(self):
        for role in ("STAFF", "ADMIN"):
            self.assertEqual(status(self.call(self.BODY, role=role)), 403)
        for patch in ({"fatherFullName": ""}, {"date": ""}, {"date": "2099"}, {"sacramentType": "funeral"},
                      {"personName": "M4ria"}):
            with self.subTest(patch=patch):
                self.assertEqual(status(self.call({**self.BODY, **patch})), 400)
        self.assertEqual(self.AuditLog.query.count(), 0, "rejected input is not a search")

    def test_hourly_limit_slows_guessing(self):
        for _ in range(10):
            self.assertEqual(status(self.call(self.BODY)), 200)
        self.assertEqual(status(self.call(self.BODY)), 429)
        self.assertEqual(status(self.call(self.BODY, email="other@example.invalid")), 200, "per account")


if __name__ == "__main__":
    unittest.main()
