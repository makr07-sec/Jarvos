"""Tests for scripts/msstore.py: run with `python -m unittest discover -s scripts -p "test_*.py"`."""

from __future__ import annotations

import copy
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import msstore

ROOT = Path(__file__).resolve().parent.parent
LISTING = (ROOT / "docs/STORE_LISTING.md").read_text(encoding="utf-8")
NOTES = (ROOT / "docs/RELEASE_NOTES.md").read_text(encoding="utf-8")

# A small listing in this layout: a block per language, URLs shared at the end.
PER_LANGUAGE = """# Microsoft Store listing — App

Intro that is not a field.

## English (en-us)

### Product name

App

### Description

First line of a paragraph
that wraps.

Five things:
• one
• two

### What's new in this version

Blank in the first submission.

### Product features (one per line)

Feature one
Feature two

### Short description

Short
text.

### Screenshot captions (in order)

1. First
2. Second

### Additional license terms

Free for noncommercial use.

### Search terms (7 keyword fields, one each)

voice, local AI

### Category

Productivity

## German (de-de)

*Not yet submitted.*

### Produktname

App

### Beschreibung

Erste Zeile.

### Neuerungen in dieser Version

Anleitung, die nicht in den Store geht.

Für 2.0.0:

Neu auf Deutsch.

### Produktfunktionen (eine pro Zeile)

Funktion eins

### Kurzbeschreibung (Short description)

Kurz.

### Screenshot-Untertitel (in dieser Reihenfolge)

1. Erstes
2. Zweites

### Zusätzliche Lizenzbedingungen (Additional license terms)

Gratis.

### Suchbegriffe (7 Felder, je einer)

Sprache, lokale KI

## URLs and contact (both languages)

- Copyright and trademark info: © HelveticLabs
- Developed by: HelveticLabs
- Additional license terms: the sentence in each language above

## Pricing and availability

Free.
"""


def _store_dir(tmp: Path, de_own: bool) -> Path:
    store = tmp / "store"
    store.mkdir()
    for name in ("01.png", "02.png"):
        (store / name).write_bytes(b"png")
    if de_own:
        (store / "de").mkdir()
        for name in ("01.png", "02.png"):
            (store / "de" / name).write_bytes(b"png")
    return store


def _msix(tmp: Path, version: str) -> Path:
    path = tmp / f"App_{version}_x64.msix"
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("AppxManifest.xml", f'<Package><Identity Name="A" Version="{version}" /></Package>')
    return path


def _published(listings: dict[str, msstore.Listing]) -> dict:
    """A last published submission that already matches the English listing, version 1.0.0."""
    en = listings["en-us"]
    base = dict(en.fields, releaseNotes="", images=[
        {"fileName": f"en-us/{n + 1:02}.png", "fileStatus": "Uploaded", "imageType": "Screenshot",
         "description": c}
        for n, c in enumerate(en.captions)])
    return {"id": "1", "listings": {"en-us": {"baseListing": base, "platformOverrides": {}}},
            "applicationPackages": [{"fileName": "old.msix", "fileStatus": "Uploaded", "version": "1.0.0.0"}]}


class ParseTest(unittest.TestCase):
    def test_jarvos_listing_has_both_languages(self) -> None:
        listings = msstore.parse_listing(LISTING)
        self.assertEqual(set(listings), {"en-us", "de-de"})
        en, de = listings["en-us"], listings["de-de"]
        self.assertEqual(en.fields["title"], "JarvOS")
        self.assertEqual(de.fields["title"], "JarvOS")
        self.assertEqual(len(en.captions), 5)
        self.assertEqual(len(de.captions), 5)
        self.assertEqual(len(en.fields["keywords"]), 7)
        self.assertEqual(en.fields["devStudio"], "HelveticLabs")
        self.assertIn("jarvos.app/eula", en.fields["licenseTerms"])
        self.assertIn("jarvos.app/eula", de.fields["licenseTerms"])
        self.assertIn("1.16.0", de.notes_by_version)
        self.assertEqual(en.notes_by_version, {})
        # Prose is unwrapped: no hard line breaks inside a sentence.
        self.assertNotIn("one\nliving", en.fields["description"])

    def test_jarvos_listing_is_valid(self) -> None:
        listings = msstore.parse_listing(LISTING)
        self.assertEqual(msstore.validate(listings, ROOT / "docs/store"), [])

    def test_per_language_layout(self) -> None:
        listings = msstore.parse_listing(PER_LANGUAGE)
        en, de = listings["en-us"], listings["de-de"]
        self.assertEqual(en.fields["description"], "First line of a paragraph that wraps.\n\nFive things:\n• one\n• two")
        self.assertEqual(en.fields["shortDescription"], "Short text.")
        self.assertEqual(en.fields["features"], ["Feature one", "Feature two"])
        self.assertEqual(en.fields["keywords"], ["voice", "local AI"])
        self.assertEqual(en.fields["licenseTerms"], "Free for noncommercial use.")
        self.assertEqual(en.captions, ["First", "Second"])
        self.assertEqual(en.fields["copyrightAndTrademarkInfo"], "© HelveticLabs")
        self.assertEqual(de.fields["licenseTerms"], "Gratis.")
        self.assertEqual(de.fields["devStudio"], "HelveticLabs")
        self.assertEqual(de.notes_by_version, {"2.0.0": "Neu auf Deutsch."})
        self.assertEqual(en.notes_by_version, {})

    def test_release_notes_as_plain_text(self) -> None:
        text = "## 2.0.0 (2026-12-20)\n\n### New\n\n- A thing\n  that wraps.\n\n### Changed\n\n- Other\n\n## 1.0.0\n\n- old\n"
        self.assertEqual(msstore.release_notes(text, "2.0.0"), "New:\n• A thing that wraps.\n\nChanged:\n• Other")
        self.assertEqual(msstore.release_notes(text, "1.0.0"), "• old")
        self.assertEqual(msstore.release_notes(text, "3.0.0"), "")
        self.assertTrue(msstore.release_notes(NOTES, "1.16.0").startswith("New:\n• jarvos.app speaks German"))

    def test_validate_reports_store_limits(self) -> None:
        listings = msstore.parse_listing(PER_LANGUAGE)
        listings["en-us"].fields["keywords"] = [f"k{n}" for n in range(8)]
        listings["en-us"].fields["features"] = ["x" * 201]
        with tempfile.TemporaryDirectory() as tmp:
            problems = msstore.validate(listings, _store_dir(Path(tmp), de_own=False))
        self.assertTrue(any("8 search terms" in p for p in problems))
        self.assertTrue(any("feature over 200" in p for p in problems))


class SubmissionTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.listings = msstore.parse_listing(PER_LANGUAGE)
        self.store_dir = _store_dir(self.tmp, de_own=True)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def want(self, msix: Path | None = None) -> msstore.Want:
        return msstore.Want(self.listings, self.store_dir, {"1.0.0": "", "2.0.0": "New:\n• It works."}, msix)

    def test_new_release_and_new_language(self) -> None:
        msix = _msix(self.tmp, "2.0.0.0")
        published = _published(self.listings)
        changes = msstore.plan(published, self.want(msix))
        self.assertIn("package 1.0.0 -> 2.0.0", changes)
        self.assertIn("en-us: releaseNotes", changes)
        self.assertTrue(any(c.startswith("de-de: new listing") for c in changes))

        sub = copy.deepcopy(published)
        files = msstore.apply(sub, self.want(msix))
        names = [name for name, _ in files]
        self.assertEqual(names, [msix.name, "de-de/01.png", "de-de/02.png"])
        packages = {p["fileName"]: p["fileStatus"] for p in sub["applicationPackages"]}
        self.assertEqual(packages, {"old.msix": "PendingDelete", msix.name: "PendingUpload"})
        en = sub["listings"]["en-us"]["baseListing"]
        de = sub["listings"]["de-de"]["baseListing"]
        self.assertEqual(en["releaseNotes"], "New:\n• It works.")
        self.assertEqual(de["releaseNotes"], "Neu auf Deutsch.")
        self.assertEqual([i["description"] for i in de["images"]], ["Erstes", "Zweites"])
        self.assertTrue(all(i["fileStatus"] == "Uploaded" for i in en["images"]))
        self.assertEqual(de["title"], "App")

        blob = msstore.zip_files(files)
        with zipfile.ZipFile(__import__("io").BytesIO(blob)) as z:
            self.assertEqual(sorted(z.namelist()), sorted(names))

    def test_nothing_to_do_when_the_store_matches(self) -> None:
        published = _published(self.listings)
        sub = copy.deepcopy(published)
        msstore.apply(sub, self.want())
        self.assertEqual(msstore.plan(sub | {"applicationPackages": published["applicationPackages"]},
                                      self.want()), [])

    def test_older_or_same_package_is_not_uploaded(self) -> None:
        published = _published(self.listings)
        for version in ("1.0.0.0", "0.9.0.0"):
            files = msstore.apply(copy.deepcopy(published), self.want(_msix(self.tmp, version)))
            self.assertNotIn(f"App_{version}_x64.msix", [name for name, _ in files])

    def test_text_change_only(self) -> None:
        published = _published(self.listings)
        self.listings["en-us"].fields["description"] = "New words."
        changes = msstore.plan(published, self.want())
        self.assertIn("en-us: description", changes)
        self.assertFalse(any(c.startswith("package") for c in changes))

    def test_captions_follow_the_repo(self) -> None:
        published = _published(self.listings)
        self.listings["en-us"].captions = ["One", "Two"]
        self.assertIn("en-us: screenshot captions", msstore.plan(published, self.want()))
        sub = copy.deepcopy(published)
        files = msstore.apply(sub, self.want())
        self.assertEqual([i["description"] for i in sub["listings"]["en-us"]["baseListing"]["images"]], ["One", "Two"])
        self.assertFalse(any(name.startswith("en-us/") for name, _ in files))

    def test_new_language_starts_from_the_english_listing(self) -> None:
        published = _published(self.listings)
        published["listings"]["en-us"]["baseListing"]["websiteUrl"] = "https://example.org"
        published["listings"]["en-us"]["baseListing"]["supportContact"] = "help@example.org"
        sub = copy.deepcopy(published)
        msstore.apply(sub, self.want())
        de = sub["listings"]["de-de"]["baseListing"]
        self.assertEqual(de["websiteUrl"], "https://example.org")
        self.assertEqual(de["supportContact"], "help@example.org")
        self.assertEqual(de["description"], "Erste Zeile.")
        self.assertEqual([i["fileName"] for i in de["images"]], ["de-de/01.png", "de-de/02.png"])
        # The English listing in the submission keeps its own pictures.
        self.assertEqual(len(sub["listings"]["en-us"]["baseListing"]["images"]), 2)

    def test_store_line_endings_are_not_a_change(self) -> None:
        del self.listings["de-de"]
        published = _published(self.listings)
        base = published["listings"]["en-us"]["baseListing"]
        base["description"] = base["description"].replace("\n", "\r\n") + "  \r\n"
        base["features"] = [f"{x} " for x in base["features"]]
        self.assertEqual(msstore.plan(published, self.want()), [])

    def test_another_screenshot_replaces_the_set(self) -> None:
        published = _published(self.listings)
        (self.store_dir / "03.png").write_bytes(b"png")
        self.listings["en-us"].captions.append("Third")
        self.assertIn("en-us: screenshots (3 new)", msstore.plan(published, self.want()))
        sub = copy.deepcopy(published)
        files = msstore.apply(sub, self.want())
        self.assertEqual([n for n, _ in files if n.startswith("en-us/")],
                         ["en-us/01.png", "en-us/02.png", "en-us/03.png"])
        images = sub["listings"]["en-us"]["baseListing"]["images"]
        self.assertEqual([i["fileStatus"] for i in images],
                         ["PendingDelete", "PendingDelete", "PendingUpload", "PendingUpload", "PendingUpload"])

    def test_an_empty_repo_field_never_blanks_the_store(self) -> None:
        published = _published(self.listings)
        self.listings["en-us"].fields["licenseTerms"] = ""
        self.listings["en-us"].fields["keywords"] = []
        self.assertEqual([c for c in msstore.plan(published, self.want()) if c.startswith("en-us")], [])
        sub = copy.deepcopy(published)
        msstore.apply(sub, self.want())
        en = sub["listings"]["en-us"]["baseListing"]
        self.assertEqual(en["licenseTerms"], "Free for noncommercial use.")
        self.assertEqual(en["keywords"], ["voice", "local AI"])

    def test_captions_follow_file_names_not_the_api_order(self) -> None:
        published = _published(self.listings)
        published["listings"]["en-us"]["baseListing"]["images"].reverse()
        self.assertNotIn("en-us: screenshot captions", msstore.plan(published, self.want()))
        self.listings["en-us"].captions = ["One", "Two"]
        sub = copy.deepcopy(published)
        msstore.apply(sub, self.want())
        by_name = {i["fileName"]: i["description"] for i in sub["listings"]["en-us"]["baseListing"]["images"]}
        self.assertEqual(by_name, {"en-us/01.png": "One", "en-us/02.png": "Two"})

    def test_pictures_uploaded_by_hand_keep_the_api_order(self) -> None:
        published = _published(self.listings)
        images = published["listings"]["en-us"]["baseListing"]["images"]
        for image, name in zip(images, ("shot-b.png", "shot-a.png"), strict=True):
            image["fileName"] = name
        self.assertNotIn("en-us: screenshot captions", msstore.plan(published, self.want()))

    def test_msix_version(self) -> None:
        self.assertEqual(msstore.msix_version(_msix(self.tmp, "1.8.0.0")), "1.8.0")

    def test_submit_waits_until_the_owners_date(self) -> None:
        self.assertEqual(msstore.SUBMIT_FROM.isoformat(), "2026-12-19")


class GateTest(unittest.TestCase):
    """A release tag's listing in an older layout waits for the next release instead of failing."""

    def _root(self, tmp: Path, listing: str) -> Path:
        (tmp / "docs").mkdir()
        (tmp / "docs/STORE_LISTING.md").write_text(listing, encoding="utf-8")
        (tmp / "docs/RELEASE_NOTES.md").write_text("# Notes\n", encoding="utf-8")
        _store_dir(tmp / "docs", de_own=False)
        return tmp

    def test_old_listing_of_a_release_waits(self) -> None:
        old = PER_LANGUAGE.replace("### Short description\n\nShort\ntext.\n", "")
        with tempfile.TemporaryDirectory() as tmp:
            root = self._root(Path(tmp), old)
            base = ["--root", str(root), "submit", "--app-id", "APP"]
            self.assertEqual(msstore.main([*base, "--from-release", "v1.0.0"]), 0)
            self.assertEqual(msstore.main(base), 1)


class FakeStore:
    """The submission API as far as run() uses it; records every call."""

    def __init__(self, published: dict, pending: dict | None = None, pending_status: str = "",
                 statuses: tuple[str, ...] = ("PreProcessing",)) -> None:
        self.published, self.pending, self.pending_status = published, pending, pending_status
        self.statuses = list(statuses)
        self.calls: list[tuple[str, str]] = []
        self.uploaded: bytes | None = None

    def api(self, method: str, path: str = "", _data: object = None) -> object:
        self.calls.append((method, path))
        if method == "GET" and path == "":
            return {"lastPublishedApplicationSubmission": {"id": "1"},
                    "pendingApplicationSubmission": self.pending}
        if method == "GET" and path == "/submissions/1":
            return copy.deepcopy(self.published)
        if method == "GET" and self.pending and path == f"/submissions/{self.pending['id']}/status":
            return {"status": self.pending_status, "statusDetails": {"errors": [{"code": "X", "details": "y"}]}}
        if method == "POST" and path == "/submissions":
            return copy.deepcopy(self.published) | {"id": "2", "fileUploadUrl": "https://blob/sas"}
        if method == "GET" and path == "/submissions/2/status":
            return {"status": self.statuses.pop(0) if len(self.statuses) > 1 else self.statuses[0]}
        return None

    def upload(self, _sas_url: str, blob: bytes) -> None:
        self.uploaded = blob

    def sent(self) -> list[tuple[str, str]]:
        return [c for c in self.calls if c[0] != "GET"]


class FailingPut(FakeStore):
    """The Store refuses the updated submission."""

    def api(self, method: str, path: str = "", _data: object = None) -> object:
        if method == "PUT":
            self.calls.append((method, path))
            raise msstore.StoreError("PUT refused")
        return super().api(method, path, _data)


class FailingCommit(FakeStore):
    """The commit call times out; the status tells whether Microsoft took it."""

    def api(self, method: str, path: str = "", _data: object = None) -> object:
        if method == "POST" and path.endswith("/commit"):
            self.calls.append((method, path))
            raise msstore.StoreError("POST commit: timed out")
        return super().api(method, path, _data)


class RunTest(unittest.TestCase):
    AFTER = msstore.SUBMIT_FROM
    BEFORE = msstore.SUBMIT_FROM - __import__("datetime").timedelta(days=1)

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.listings = msstore.parse_listing(PER_LANGUAGE)
        self.want = msstore.Want(self.listings, _store_dir(self.tmp, de_own=True), {}, None)
        self.published = _published(self.listings)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def run_store(self, store: FakeStore, today, submit: bool = True) -> tuple[int, list[str]]:
        return msstore.run(store, "APP", self.want, submit, today, sleep=lambda _: None)

    def test_nothing_is_sent_before_the_owners_date(self) -> None:
        store = FakeStore(self.published)
        code, lines = self.run_store(store, self.BEFORE)
        self.assertEqual(code, 0)
        self.assertEqual(store.sent(), [])
        self.assertTrue(any("Not submitted" in line for line in lines))

    def test_plan_never_sends(self) -> None:
        store = FakeStore(self.published)
        self.assertEqual(self.run_store(store, self.AFTER, submit=False)[0], 0)
        self.assertEqual(store.sent(), [])

    def test_an_open_draft_is_never_deleted(self) -> None:
        for status in ("PendingCommit", "CommitFailed"):
            store = FakeStore(self.published, {"id": "9"}, status)
            code, lines = self.run_store(store, self.AFTER)
            self.assertEqual(code, 1)
            self.assertEqual(store.sent(), [])
            self.assertTrue(any("Submit or delete it there" in line for line in lines))
            self.assertIn("- X: y", lines)

    def test_an_unknown_state_is_waited_for(self) -> None:
        for status in ("", "SomethingNew"):
            store = FakeStore(self.published, {"id": "9"}, status)
            code, lines = self.run_store(store, self.AFTER)
            self.assertEqual(code, 0)
            self.assertEqual(store.sent(), [])
            self.assertTrue(any(line.startswith("Waiting") for line in lines))

    def test_a_failed_submission_needs_a_look(self) -> None:
        for status in ("CertificationFailed", "Canceled"):
            store = FakeStore(self.published, {"id": "9"}, status)
            code, lines = self.run_store(store, self.AFTER)
            self.assertEqual(code, 1)
            self.assertEqual(store.sent(), [])
            self.assertTrue(any("See Partner Center" in line for line in lines))

    def test_an_own_submission_is_taken_back_when_it_cannot_be_sent(self) -> None:
        store = FailingPut(self.published)
        with self.assertRaises(msstore.StoreError):
            self.run_store(store, self.AFTER)
        self.assertEqual(store.sent(), [("POST", "/submissions"), ("PUT", "/submissions/2"),
                                         ("DELETE", "/submissions/2")])

    def test_texts_wait_for_the_release_package(self) -> None:
        self.want.release = "2.0.0"  # the Store has 1.0.0 and no package of 2.0.0 was found
        store = FakeStore(self.published)
        code, lines = self.run_store(store, self.AFTER)
        self.assertEqual(code, 1)
        self.assertEqual(store.sent(), [])
        self.assertTrue(any("package of 2.0.0 was not found" in line for line in lines))
        self.want.release = "1.0.0"  # the Store already has it: texts go on as usual
        store = FakeStore(self.published)
        code, lines = self.run_store(store, self.AFTER)
        self.assertEqual(code, 0)
        self.assertIn(("POST", "/submissions"), store.sent())
        self.assertFalse(any("was not found" in line for line in lines))

    def test_a_missing_package_waits_quietly_before_the_owners_date(self) -> None:
        self.want.release = "2.0.0"
        store = FakeStore(self.published)
        code, _lines = self.run_store(store, self.BEFORE)
        self.assertEqual(code, 0)
        self.assertEqual(store.sent(), [])

    def test_a_missing_package_waits_for_a_submission_in_certification(self) -> None:
        self.want.release = "2.0.0"  # the release went in and Microsoft is certifying it
        store = FakeStore(self.published, {"id": "9"}, "Certification")
        code, lines = self.run_store(store, self.AFTER)
        self.assertEqual(code, 0)
        self.assertEqual(store.sent(), [])
        self.assertTrue(lines[-1].startswith("Waiting"))

    def test_a_commit_that_may_have_reached_microsoft_is_kept(self) -> None:
        for status, deleted in (("CommitStarted", False), ("PendingCommit", True)):
            store = FailingCommit(self.published, statuses=(status,))
            with self.assertRaises(msstore.StoreError):
                self.run_store(store, self.AFTER)
            self.assertEqual(("DELETE", "/submissions/2") in store.sent(), deleted, status)

    def test_release_version_must_be_plain(self) -> None:
        with self.assertRaises(msstore.StoreError):
            msstore._want(__import__("argparse").Namespace(
                root=str(Path(__file__).resolve().parent.parent), release_version="2.0.0-rc.1"))

    def test_a_submission_in_certification_is_waited_for(self) -> None:
        store = FakeStore(self.published, {"id": "9"}, "Certification")
        self.assertEqual(self.run_store(store, self.AFTER)[0], 0)
        self.assertEqual(store.sent(), [])

    def test_submit_sends_the_difference(self) -> None:
        store = FakeStore(self.published, statuses=("CommitStarted", "PreProcessing"))
        code, lines = self.run_store(store, self.AFTER)
        self.assertEqual(code, 0, lines)
        self.assertEqual(store.sent(), [("POST", "/submissions"), ("PUT", "/submissions/2"),
                                         ("POST", "/submissions/2/commit")])
        self.assertIsNotNone(store.uploaded)
        self.assertTrue(lines[-1].startswith("Submitted 2: PreProcessing"))

    def test_a_slow_commit_is_not_a_failure(self) -> None:
        store = FakeStore(self.published, statuses=("CommitStarted",))
        code, lines = self.run_store(store, self.AFTER)
        self.assertEqual(code, 0)
        self.assertIn("still processing", lines[-1])

    def test_a_failed_commit_fails_the_run(self) -> None:
        store = FakeStore(self.published, statuses=("CommitFailed",))
        code, lines = self.run_store(store, self.AFTER)
        self.assertEqual(code, 1)
        self.assertIn("Submission 2 is CommitFailed.", lines)


if __name__ == "__main__":
    unittest.main()
