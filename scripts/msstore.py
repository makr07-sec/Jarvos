#!/usr/bin/env python3
"""Keep the Microsoft Store listing in line with the repo (owner, 2026-12-15: "Microsoft should
happen automatically").

The repo is the truth:

- docs/STORE_LISTING.md: the texts, English (en-us) and German (de-de)
- docs/store/*.png (or docs/store/<lang>/*.png): the screenshots, in file-name order
- docs/RELEASE_NOTES.md: "What's new" in English, the entry of the version in the Store package;
  German uses the paragraph after "Für <version>:" in the German "What's new" section when there
  is one, otherwise the English text
- the MSIX of the latest published release (the desktop-release run's artifact)

The Store is changed through the Microsoft Store submission API
(https://learn.microsoft.com/windows/uwp/monetize/manage-app-submissions): a new submission is
cloned from the last published one, the differences are applied, new files go up as one ZIP and
the submission is committed. Microsoft then certifies it and, as the app is set up, publishes it.

    msstore.py check                       parse and validate the listing, no network
    msstore.py plan   --app-id ID [--msix-dir D]   read-only: what a submission would change
    msstore.py submit --app-id ID [--msix-dir D]   plan, then submit when something differs

Credentials come from the environment (MSSTORE_TENANT_ID, MSSTORE_CLIENT_ID,
MSSTORE_CLIENT_SECRET: a Partner Center Microsoft Entra application with the Manager role) and are
never printed. `submit` refuses to send anything before SUBMIT_FROM: until 2026-12-18 nothing goes
to a store without the owner's word (owner, 2026-12-06). It never deletes or changes a submission
that is already open in Partner Center: it waits for one in certification and stops at an unsent
one.

Standard library only, so the workflow needs no install step.
"""

from __future__ import annotations

import argparse
import copy
import datetime as dt
import io
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

SUBMIT_FROM = dt.date(2026, 12, 19)
API = "https://manage.devcenter.microsoft.com/v1.0/my/applications"
LANGS = {"en": "en-us", "de": "de-de"}
# Partner Center limits for a listing (create-app-store-listing).
LIMITS = {
    "title": 256,
    "description": 10000,
    "releaseNotes": 1500,
    "shortDescription": 1000,
    "licenseTerms": 10000,
    "devStudio": 255,
    "copyrightAndTrademarkInfo": 200,
}
MAX_FEATURES, MAX_FEATURE = 20, 200
MAX_KEYWORDS, MAX_KEYWORD, MAX_KEYWORD_WORDS = 7, 30, 21
MAX_CAPTION = 200
TEXT_FIELDS = ("title", "description", "releaseNotes", "shortDescription", "licenseTerms", "devStudio",
               "copyrightAndTrademarkInfo")
LIST_FIELDS = ("features", "keywords")
DONE = {"PreProcessing", "Certification", "Release", "Publishing", "Published", "PendingPublication"}
# A submission in one of these was never sent. It may be the owner's own draft in Partner Center,
# so the script never deletes it: it says so and stops.
UNSENT = {"PendingCommit", "CommitFailed"}
POLLS, POLL_SECONDS = 80, 15

# Section headings, English and German, as both apps' STORE_LISTING.md write them.
HEADINGS = (
    ("title", ("product name", "produktname")),
    ("description", ("description", "beschreibung")),
    ("whatsNew", ("what's new", "neu in dieser version", "neuerungen in dieser version")),
    ("features", ("product features", "produktfunktionen")),
    ("shortDescription", ("short description", "kurzbeschreibung")),
    ("keywords", ("search terms", "suchbegriffe")),
    ("licenseTerms", ("additional license terms", "zusätzliche lizenzbedingungen")),
    ("captions", ("screenshot captions", "screenshot-untertitel", "bildunterschriften", "screenshots")),
    ("contact", ("urls and contact",)),
)
HEADING = re.compile(r"^(#{2,3})\s+(.+?)\s*$")
BULLET = re.compile(r"^(?:[•*-]|\d+\.)\s")
NUMBERED = re.compile(r"^\d+\.\s+(.*)$")
VERSION_MARK = re.compile(r"^(?:Für|For)\s+(\d+\.\d+\.\d+):\s*$")
NOTES_HEAD = re.compile(r"^## (\d+\.\d+\.\d+)\b")


class StoreError(Exception):
    """A refusal by the Store or the sign-in, with the service's own words."""


@dataclass
class Listing:
    lang: str
    fields: dict[str, Any] = field(default_factory=dict)
    captions: list[str] = field(default_factory=list)
    notes_by_version: dict[str, str] = field(default_factory=dict)


# --- reading the repo ----------------------------------------------------------------------------


def _key(heading: str) -> str | None:
    low = heading.lower()
    for key, prefixes in HEADINGS:
        if low.startswith(prefixes):
            return key
    return None


def unwrap(lines: list[str]) -> str:
    """Markdown wraps prose at 100 columns; the Store shows line breaks as they are. Join the lines
    of a paragraph, keep bullets on their own line, keep blank lines between paragraphs."""
    paras: list[list[str]] = []
    cur: list[str] = []
    for raw in lines:
        line = raw.strip()
        if not line:
            if cur:
                paras.append(cur)
                cur = []
            continue
        if cur and not BULLET.match(line):
            cur[-1] = f"{cur[-1]} {line}"
        else:
            cur.append(line)
    if cur:
        paras.append(cur)
    return "\n\n".join("\n".join(p) for p in paras)


def _items(lines: list[str]) -> list[str]:
    return [line.strip() for line in lines if line.strip()]


def _numbered(lines: list[str]) -> list[str]:
    out: list[str] = []
    for raw in lines:
        line = raw.strip()
        m = NUMBERED.match(line)
        if m:
            out.append(m.group(1))
        elif out and line and raw.startswith((" ", "\t")):
            out[-1] = f"{out[-1]} {line}"
    return out


def _by_version(lines: list[str]) -> dict[str, str]:
    """Paragraphs after a "Für 1.8.0:" / "For 1.8.0:" line, up to the next such line."""
    out: dict[str, list[str]] = {}
    current: str | None = None
    for raw in lines:
        m = VERSION_MARK.match(raw.strip())
        if m:
            current = str(m.group(1))
            out[current] = []
        elif current:
            out[current].append(raw)
    return {v: unwrap(body) for v, body in out.items() if unwrap(body)}


def _sections(text: str) -> dict[tuple[str, str], list[str]]:
    """(language or "*", key) → body lines. English is either under "## English (en-us)" with
    ### sections, or the ## sections before the German part; "## URLs and contact" is shared."""
    out: dict[tuple[str, str], list[str]] = {}
    lang: str | None = "en"
    explicit = False
    target: tuple[str, str] | None = None
    for line in text.splitlines():
        m = HEADING.match(line)
        if not m:
            if target:
                out.setdefault(target, []).append(line)
            continue
        level, title = len(m.group(1)), m.group(2)
        low, key = title.lower(), _key(title)
        target = None
        if level == 2:
            if "german" in low or "(de-de)" in low:
                lang = "de"
            elif "english" in low or "(en-us)" in low:
                lang, explicit = "en", True
            elif key == "contact":
                target = ("*", "contact")
            elif not explicit and lang == "en" and key:
                target = ("en", key)
            elif explicit or lang == "de":
                lang = None
        elif lang and key:
            target = (lang, key)
    return out


def _contact(lines: list[str]) -> dict[str, str]:
    items: dict[str, str] = {}
    last: str | None = None
    for raw in lines:
        line = raw.strip()
        if line.startswith("- ") and ":" in line:
            name, value = line[2:].split(":", 1)
            last = name.strip().lower()
            items[last] = value.strip()
        elif line and last and raw.startswith((" ", "\t")):
            items[last] = f"{items[last]} {line}"
    return items


def parse_listing(text: str) -> dict[str, Listing]:
    sections = _sections(text)
    contact = _contact(sections.get(("*", "contact"), []))
    # Codescry keeps these under "URLs and contact" in the English part.
    contact.update(_contact(sections.get(("en", "contact"), [])))
    listings: dict[str, Listing] = {}
    for short in ("en", "de"):
        if not any(lang == short for lang, _ in sections):
            continue

        def get(key: str, short: str = short) -> list[str]:
            return sections.get((short, key), [])

        lst = Listing(LANGS[short])
        title = _items(get("title")) or _items(sections.get(("en", "title"), []))
        lst.fields["title"] = title[0] if title else ""
        lst.fields["description"] = unwrap(get("description"))
        lst.fields["shortDescription"] = unwrap(get("shortDescription"))
        lst.fields["features"] = _items(get("features"))
        lst.fields["keywords"] = [k.strip() for k in " ".join(_items(get("keywords"))).split(",") if k.strip()]
        terms = unwrap(get("licenseTerms"))
        if not terms and short == "en":
            terms = contact.get("additional license terms", "")
        lst.fields["licenseTerms"] = terms
        lst.fields["devStudio"] = contact.get("developed by", "")
        lst.fields["copyrightAndTrademarkInfo"] = contact.get("copyright and trademark info", "")
        lst.captions = _numbered(get("captions"))
        lst.notes_by_version = _by_version(get("whatsNew"))
        listings[lst.lang] = lst
    return listings


def release_notes(text: str, version: str) -> str:
    """The RELEASE_NOTES.md entry of a version as plain text: "New" / "Changed" groups, "•" items."""
    lines = text.splitlines()
    body: list[str] = []
    inside = False
    for line in lines:
        m = NOTES_HEAD.match(line)
        if m:
            if inside:
                break
            inside = m.group(1) == version
            continue
        if inside:
            body.append(line)
    out: list[str] = []
    for raw in body:
        line = raw.rstrip()
        if line.startswith("### "):
            out.extend(["", f"{line[4:].strip()}:"])
        elif line.lstrip().startswith("- "):
            out.append(f"• {line.lstrip()[2:].strip()}")
        elif line.strip() and out and out[-1].startswith("•"):
            out[-1] = f"{out[-1]} {line.strip()}"
        elif line.strip():
            out.append(line.strip())
    return "\n".join(out).strip()


def screenshots(store_dir: Path, lang: str) -> list[Path]:
    own = store_dir / lang.split("-")[0]
    folder = own if own.is_dir() else store_dir
    return sorted(folder.glob("*.png"))


def validate(listings: dict[str, Listing], store_dir: Path) -> list[str]:
    problems: list[str] = []
    if "en-us" not in listings:
        problems.append("no English listing found")
    for lang, lst in listings.items():
        f = lst.fields
        for name in ("title", "description", "shortDescription"):
            if not f.get(name):
                problems.append(f"{lang}: {name} is empty")
        for name, limit in LIMITS.items():
            if len(f.get(name) or "") > limit:
                problems.append(f"{lang}: {name} has {len(f[name])} characters, the Store allows {limit}")
        if len(f["features"]) > MAX_FEATURES:
            problems.append(f"{lang}: {len(f['features'])} features, the Store allows {MAX_FEATURES}")
        problems += [f"{lang}: feature over {MAX_FEATURE} characters: {x!r}" for x in f["features"]
                     if len(x) > MAX_FEATURE]
        if len(f["keywords"]) > MAX_KEYWORDS:
            problems.append(f"{lang}: {len(f['keywords'])} search terms, the Store allows {MAX_KEYWORDS}")
        problems += [f"{lang}: search term over {MAX_KEYWORD} characters: {x!r}" for x in f["keywords"]
                     if len(x) > MAX_KEYWORD]
        words = sum(len(k.split()) for k in f["keywords"])
        if words > MAX_KEYWORD_WORDS:
            problems.append(f"{lang}: search terms use {words} words, the Store allows {MAX_KEYWORD_WORDS}")
        shots = screenshots(store_dir, lang)
        if not shots:
            problems.append(f"{lang}: no screenshots in {store_dir}")
        if lst.captions and len(lst.captions) != len(shots):
            problems.append(f"{lang}: {len(lst.captions)} captions for {len(shots)} screenshots")
        problems += [f"{lang}: caption over {MAX_CAPTION} characters: {x!r}" for x in lst.captions
                     if len(x) > MAX_CAPTION]
        for version, notes in lst.notes_by_version.items():
            if len(notes) > LIMITS["releaseNotes"]:
                problems.append(f"{lang}: What's new for {version} has {len(notes)} characters")
    return problems


def msix_version(path: Path) -> str:
    """x.y.z of the package (the Store version is x.y.z.0)."""
    with zipfile.ZipFile(path) as z:
        manifest = z.read("AppxManifest.xml").decode("utf-8")
    m = re.search(r"<Identity\b[^>]*\bVersion=\"(\d+\.\d+\.\d+)\.\d+\"", manifest)
    if not m:
        raise StoreError(f"{path.name}: no Identity Version in AppxManifest.xml")
    return m.group(1)


def _tuple(version: str) -> tuple[int, ...]:
    return tuple(int(p) for p in version.split("."))


# --- comparing and changing a submission ---------------------------------------------------------


@dataclass
class Want:
    listings: dict[str, Listing]
    store_dir: Path
    notes_en: dict[str, str]  # version → English release notes
    msix: Path | None = None
    replace_screenshots: bool = False
    release: str | None = None  # x.y.z of the release the texts belong to


def store_version(submission: dict[str, Any]) -> str | None:
    versions = [p.get("version", "") for p in submission.get("applicationPackages", [])
                if p.get("fileStatus") == "Uploaded" and re.match(r"^\d+\.\d+\.\d+\.\d+$", p.get("version", ""))]
    if not versions:
        return None
    best = max(versions, key=_tuple)
    return ".".join(best.split(".")[:3])


def desired_fields(want: Want, lang: str, version: str | None) -> dict[str, Any]:
    """The Store fields the repo sets for a language. A field the repo leaves empty is not managed:
    the Store keeps what it has, so a missing heading can never blank a field."""
    lst = want.listings[lang]
    fields = dict(lst.fields)
    english = want.notes_en.get(version or "", "")
    fields["releaseNotes"] = lst.notes_by_version.get(version or "", "") or english
    return {name: value for name, value in fields.items() if value}


def _norm(value: Any) -> Any:
    """Text as the Store may hand it back (CRLF, trailing spaces) compared as the repo writes it."""
    if isinstance(value, list):
        return [_norm(v) for v in value]
    if isinstance(value, str):
        lines = value.replace("\r\n", "\n").replace("\r", "\n").split("\n")
        return "\n".join(line.rstrip() for line in lines).strip()
    return value


def _shot_name(image: dict[str, Any]) -> str:
    return Path(str(image.get("fileName", ""))).name


def _live_shots(base: dict[str, Any], repo: list[Path]) -> list[dict[str, Any]]:
    """The listing's screenshots in the order of the repo's files and captions. The API promises
    no order, so the file names decide when they are the repo's (uploaded by this script);
    pictures uploaded by hand under other names keep the order the API lists them in."""
    shots = [i for i in base.get("images") or [] if i.get("imageType") == "Screenshot"
             and i.get("fileStatus") != "PendingDelete"]
    by_name = sorted(shots, key=_shot_name)
    return by_name if [_shot_name(i) for i in by_name] == sorted(p.name for p in repo) else shots


def _new_shots(want: Want, lang: str, shots: list[dict[str, Any]]) -> bool:
    """Upload this language's screenshots again: asked for, or the number differs from the repo.
    A changed picture with the same file count needs the asked-for run (replace_screenshots)."""
    return want.replace_screenshots or len(shots) != len(screenshots(want.store_dir, lang))


def plan(submission: dict[str, Any], want: Want) -> list[str]:
    """What differs between a submission (the last published one) and the repo, in words."""
    changes: list[str] = []
    current = store_version(submission)
    version = current
    if want.msix:
        new = msix_version(want.msix)
        if current is None or _tuple(new) > _tuple(current):
            changes.append(f"package {current or 'none'} -> {new}")
            version = new
    listings = submission.get("listings") or {}
    for lang, lst in want.listings.items():
        base = (listings.get(lang) or {}).get("baseListing")
        if base is None:
            changes.append(f"{lang}: new listing (texts and {len(screenshots(want.store_dir, lang))} screenshots)")
            continue
        for name, value in desired_fields(want, lang, version).items():
            have = base.get(name) or ([] if name in LIST_FIELDS else "")
            if _norm(have) != _norm(value):
                changes.append(f"{lang}: {name}")
        shots = _live_shots(base, screenshots(want.store_dir, lang))
        if _new_shots(want, lang, shots):
            changes.append(f"{lang}: screenshots ({len(screenshots(want.store_dir, lang))} new)")
        elif lst.captions and _norm([i.get("description", "") for i in shots]) != _norm(lst.captions):
            changes.append(f"{lang}: screenshot captions")
    return changes


def apply(submission: dict[str, Any], want: Want) -> list[tuple[str, Path]]:
    """Change a fresh submission (a clone of the last published one) to match the repo. Returns the
    files to upload as (name in the ZIP, path)."""
    files: list[tuple[str, Path]] = []
    version = store_version(submission)
    if want.msix:
        new = msix_version(want.msix)
        if version is None or _tuple(new) > _tuple(version):
            for pkg in submission.get("applicationPackages", []):
                if pkg.get("fileStatus") == "Uploaded":
                    pkg["fileStatus"] = "PendingDelete"
            submission.setdefault("applicationPackages", []).append({
                "fileName": want.msix.name, "fileStatus": "PendingUpload",
                "minimumDirectXVersion": "None", "minimumSystemRam": "None",
            })
            files.append((want.msix.name, want.msix))
            version = new
    listings = submission.setdefault("listings", {})
    for lang, lst in want.listings.items():
        if lang not in listings:
            # A new language starts as a copy of the English listing, so the fields the repo does
            # not hold (website, support contact, privacy policy, hardware) are filled in too.
            seed = copy.deepcopy((listings.get("en-us") or {}).get("baseListing") or {})
            seed["images"] = []
            listings[lang] = {"baseListing": seed, "platformOverrides": {}}
        base = listings[lang].setdefault("baseListing", {})
        for name, value in desired_fields(want, lang, version).items():
            base[name] = value
        images = base.setdefault("images", [])
        shots = _live_shots(base, screenshots(want.store_dir, lang))
        if _new_shots(want, lang, shots):
            for img in shots:
                img["fileStatus"] = "PendingDelete"
            for n, path in enumerate(screenshots(want.store_dir, lang)):
                name = f"{lang}/{path.name}"
                images.append({
                    "fileName": name, "fileStatus": "PendingUpload", "imageType": "Screenshot",
                    "description": lst.captions[n] if n < len(lst.captions) else "",
                })
                files.append((name, path))
        else:
            for img, caption in zip(shots, lst.captions, strict=False):
                img["description"] = caption
    return files


def zip_files(files: list[tuple[str, Path]]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for name, path in files:
            z.write(path, name)
    return buf.getvalue()


# --- the Store -----------------------------------------------------------------------------------


class Store:
    def __init__(self, app_id: str, tenant: str, client: str, secret: str) -> None:
        self.app_id = app_id
        body = urllib.parse.urlencode({
            "grant_type": "client_credentials", "client_id": client, "client_secret": secret,
            "resource": "https://manage.devcenter.microsoft.com",
        }).encode()
        url = f"https://login.microsoftonline.com/{urllib.parse.quote(tenant)}/oauth2/token"
        self.token = self._send("POST", url, body, {"Content-Type": "application/x-www-form-urlencoded"},
                                auth=False)["access_token"]

    def _send(self, method: str, url: str, body: bytes | None = None, headers: dict[str, str] | None = None,
              auth: bool = True) -> Any:
        req = urllib.request.Request(url, data=body, method=method, headers=dict(headers or {}))
        if auth:
            req.add_header("Authorization", f"Bearer {self.token}")
        try:
            with urllib.request.urlopen(req, timeout=120) as res:
                raw = res.read()
        except urllib.error.HTTPError as err:
            detail = err.read().decode("utf-8", "replace")[:2000]
            where = url.split("?")[0] if auth else "sign-in (login.microsoftonline.com)"
            raise StoreError(f"{method} {where}: HTTP {err.code} {detail}") from None
        except (urllib.error.URLError, TimeoutError) as err:
            where = url.split("?")[0] if auth else "sign-in (login.microsoftonline.com)"
            raise StoreError(f"{method} {where}: {err}") from None
        return json.loads(raw) if raw else None

    def api(self, method: str, path: str = "", data: Any = None) -> Any:
        body = json.dumps(data).encode() if data is not None else None
        headers = {"Content-Type": "application/json"} if body is not None else {}
        return self._send(method, f"{API}/{urllib.parse.quote(self.app_id)}{path}", body, headers)

    def upload(self, sas_url: str, blob: bytes) -> None:
        req = urllib.request.Request(sas_url, data=blob, method="PUT", headers={
            "x-ms-blob-type": "BlockBlob", "x-ms-version": "2020-04-08",
            "Content-Type": "application/zip"})
        try:
            with urllib.request.urlopen(req, timeout=600):
                pass
        except urllib.error.HTTPError as err:
            raise StoreError(f"upload: HTTP {err.code} {err.read().decode('utf-8', 'replace')[:500]}") from None
        except (urllib.error.URLError, TimeoutError) as err:
            raise StoreError(f"upload: {err}") from None


def _report(lines: list[str]) -> None:
    for line in lines:
        print(line)
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a", encoding="utf-8") as out:
            out.write("\n".join(lines) + "\n")


def _want(args: argparse.Namespace) -> Want:
    root = Path(args.root)
    listings = parse_listing((root / "docs/STORE_LISTING.md").read_text(encoding="utf-8"))
    notes_text = (root / "docs/RELEASE_NOTES.md").read_text(encoding="utf-8")
    versions = {m.group(1) for line in notes_text.splitlines() if (m := NOTES_HEAD.match(line))}
    msix = None
    if getattr(args, "msix_dir", None):
        found = sorted(Path(args.msix_dir).glob("*.msix"))
        msix = found[-1] if found else None
    release = getattr(args, "release_version", None) or None
    if release and not re.fullmatch(r"\d+\.\d+\.\d+", release):
        raise StoreError(f"--release-version {release!r} is not x.y.z (a pre-release is not for the Store)")
    return Want(listings, root / "docs/store", {v: release_notes(notes_text, v) for v in versions}, msix,
                getattr(args, "replace_screenshots", False), release)


def cmd_check(args: argparse.Namespace) -> int:
    want = _want(args)
    problems = validate(want.listings, want.store_dir)
    newest = max(want.notes_en, key=_tuple, default=None)
    if newest and len(want.notes_en[newest]) > LIMITS["releaseNotes"]:
        problems.append(f"What's new for {newest} (RELEASE_NOTES.md) has {len(want.notes_en[newest])} characters")
    for lang, lst in want.listings.items():
        print(f"{lang}: {len(lst.fields['description'])} characters of description, "
              f"{len(lst.fields['features'])} features, {len(lst.fields['keywords'])} search terms, "
              f"{len(screenshots(want.store_dir, lang))} screenshots")
    for p in problems:
        print(f"::error::{p}")
    return 1 if problems else 0


def _credentials() -> tuple[str, str, str]:
    names = ("MSSTORE_TENANT_ID", "MSSTORE_CLIENT_ID", "MSSTORE_CLIENT_SECRET")
    values = tuple(os.environ.get(n, "").strip() for n in names)
    missing = [n for n, v in zip(names, values, strict=True) if not v]
    if missing:
        raise StoreError(f"missing {', '.join(missing)}")
    return values  # type: ignore[return-value]


def _open_submission(store: Any, pending: dict[str, Any], lines: list[str]) -> int:
    """Report the submission already open in Partner Center, which a run never touches: it may be
    a draft made by hand. Returns the exit code: 0 while Microsoft works on it, 1 when it needs a
    look."""
    res = store.api("GET", f"/submissions/{pending['id']}/status") or {}
    status = res.get("status") or "unknown"
    errors = [f"- {e.get('code')}: {e.get('details')}"
              for e in (res.get("statusDetails") or {}).get("errors") or []]
    if status in UNSENT:
        lines.append(f"Not submitted: Partner Center holds an unsent submission {pending['id']} ({status}). "
                     "Submit or delete it there; the next run then sends the changes above.")
        lines += errors
        return 1
    if status == "Canceled" or status.endswith("Failed"):
        lines.append(f"Not submitted: submission {pending['id']} is {status}. See Partner Center; "
                     "once it is fixed or deleted there, the next run sends the changes above.")
        lines += errors
        return 1
    lines.append(f"Waiting: submission {pending['id']} is {status}; the next run tries again.")
    return 0


def _take_back(store: Any, sub_id: str) -> None:
    """Delete a submission this run made and never sent, so the next run is not stopped by it."""
    try:
        store.api("DELETE", f"/submissions/{sub_id}")
    except Exception as err:  # noqa: BLE001 - the first error is the one to report
        print(f"Could not delete the unsent submission {sub_id}: {err}", file=sys.stderr)


def run(store: Any, app_id: str, want: Want, submit: bool, today: dt.date,
        sleep: Any = time.sleep) -> tuple[int, list[str]]:
    """Compare the Store with the repo and, when asked and allowed, submit the difference.
    Returns the exit code and the lines for the log."""
    app = store.api("GET")
    published = (app.get("lastPublishedApplicationSubmission") or {}).get("id")
    if not published:
        return 1, ["The app has no published submission; the first one is made in Partner Center."]
    last = store.api("GET", f"/submissions/{published}")
    current = store_version(last)
    lines = [f"Microsoft Store {app_id}: published version {current or '?'}"]
    pending = app.get("pendingApplicationSubmission")
    # Without the release's package the texts would describe an app the Store does not ship.
    no_package = bool(want.release and not want.msix
                      and (current is None or _tuple(want.release) > _tuple(current)))
    changes: list[str] = []
    if no_package:
        lines.append(f"Not compared: the package of {want.release} was not found (the desktop-release "
                     "artifact); its texts wait for it.")
    else:
        changes = plan(last, want)
        if want.msix:
            lines.append(f"Package from the release: {want.msix.name}")
        lines += [f"- {c}" for c in changes] or ["Store and repo match; nothing to submit."]
    if not submit or not (changes or no_package):
        if pending:
            lines.append(f"A submission is in progress ({pending.get('id')}).")
        return 0, lines
    if today < SUBMIT_FROM:
        lines.append(f"Not submitted: nothing goes to the Store before {SUBMIT_FROM} (owner's rule).")
        return 0, lines
    if pending:
        return _open_submission(store, pending, lines), lines
    if no_package:
        lines.append("Rerun the Windows leg of that release, or ship the next one.")
        return 1, lines
    sub = store.api("POST", "/submissions")
    try:
        files = apply(sub, want)
        sas = sub.pop("fileUploadUrl", None)
        store.api("PUT", f"/submissions/{sub['id']}", sub)
        if files:
            if not sas:
                raise StoreError("the new submission has no upload address")
            store.upload(sas, zip_files(files))
    except Exception:
        _take_back(store, sub["id"])
        raise
    try:
        store.api("POST", f"/submissions/{sub['id']}/commit")
    except Exception:
        # A timeout can hide a commit Microsoft took: take the submission back only while it is
        # certainly unsent.
        try:
            unsent = (store.api("GET", f"/submissions/{sub['id']}/status") or {}).get("status") == "PendingCommit"
        except Exception:  # noqa: BLE001 - the commit error is the one to report
            unsent = False
        if unsent:
            _take_back(store, sub["id"])
        raise
    status, details = "CommitStarted", dict[str, Any]()
    for _ in range(POLLS):
        sleep(POLL_SECONDS)
        res = store.api("GET", f"/submissions/{sub['id']}/status")
        status, details = res.get("status", ""), res.get("statusDetails") or {}
        if status != "CommitStarted":
            break
    if status == "CommitStarted":
        lines.append(f"Submitted {sub['id']}: Microsoft is still processing the upload; the next run "
                     "reports how it went.")
        return 0, lines
    if status in DONE:
        lines.append(f"Submitted {sub['id']}: {status}. Microsoft certifies it, then it goes live.")
        return 0, lines
    errors = [f"{e.get('code')}: {e.get('details')}" for e in details.get("errors") or []]
    lines.append(f"Submission {sub['id']} is {status}.")
    lines += [f"- {e}" for e in errors]
    return 1, lines


def cmd_plan(args: argparse.Namespace, submit: bool = False) -> int:
    want = _want(args)
    problems = validate(want.listings, want.store_dir)
    if problems and args.from_release:
        # The listing of a release tag made before this script read it (another layout): wait for
        # the next release instead of failing every run until then.
        _report([(f"Texts of {args.from_release} used (main holds unreleased changes), but they do not "
                  "fit the Store or this script; nothing compared until the next release:")]
                + [f"- {p}" for p in problems])
        return 0
    if problems:
        _report([f"Listing problem: {p}" for p in problems])
        return 1
    store = Store(args.app_id, *_credentials())
    code, lines = run(store, args.app_id, want, submit, dt.datetime.now(dt.UTC).date())
    _report(lines)
    return code


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Keep the Microsoft Store listing in line with the repo.")
    parser.add_argument("--root", default=str(Path(__file__).resolve().parent.parent))
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("check")
    for name in ("plan", "submit"):
        p = sub.add_parser(name)
        p.add_argument("--app-id", required=True)
        p.add_argument("--msix-dir")
        p.add_argument("--replace-screenshots", action="store_true")
        p.add_argument("--release-version", default="",
                       help="x.y.z of the published release the texts belong to")
        p.add_argument("--from-release", default="",
                       help="the listing is that release tag's (the workflow's release gate)")
    args = parser.parse_args(argv)
    try:
        if args.command == "check":
            return cmd_check(args)
        return cmd_plan(args, submit=args.command == "submit")
    except StoreError as err:
        _report([f"Microsoft Store: {err}"])
        return 1


if __name__ == "__main__":
    sys.exit(main())
