# Imprint / Impressum — draft

> **Jurisdiction-dependent — not legal advice.** Whether an imprint is mandatory, and what
> it must contain, depends on where the download/landing page is hosted, who operates it,
> and whether the offering counts as "commercial" under local law. This draft covers the
> two jurisdictions relevant to JarvOS's likely audience (Switzerland, EU) at a **generic**
> level. Verify against current Swiss UWG / EU rules (or have counsel confirm) before
> publishing — thresholds and exact required fields shift and vary by member state.

## Where this goes

**Not in the app.** JarvOS ships with an in-app privacy statement (Settings → About) and
`PRIVACY.md`/`docs/PRIVACY.md` covering the zero-egress data model — that's a *product*
disclosure. This imprint is an *operator-identity* disclosure and belongs in the **footer
of the public download/landing page** (see `docs/STORE_LISTING.md` → public landing page
item), not inside the desktop app itself. The app has no accounts, no server, and no
persistent UI surface where a statutory imprint would normally live (e.g. no "company"
page) — the download site is the only public-facing surface subject to this duty.

## Why this may apply

- **Switzerland (UWG Art. 3 para. 1 lit. s):** operators of websites offering goods or
  services must make identifiable — name/legal form, address, and an email or other means
  of prompt contact — reachable without disproportionate effort. Historically enforced
  mainly against *commercial* offers; a free, no-account, open-source download page run by
  a private individual sits in a gray zone. If the landing page carries a donate/sponsor
  link, ads, or is operated under a registered business, treat the duty as triggered.
- **Switzerland (DSG):** if the landing page processes any personal data (contact form,
  analytics, cookies), the controller identity + contact must be disclosed — this can
  reuse the same block as below plus a data-protection contact line.
- **EU (e-Commerce Directive Art. 5 / member-state transposition, e.g. German TMG-derived
  "Impressumspflicht"):** near-mandatory for any publicly accessible site with commercial
  character, including free apps distributed for reputation/adoption purposes. Required
  fields are broader than Switzerland's (see table).
- **EU (GDPR Art. 13):** if the page collects personal data (even a "join our mailing
  list" field, or hosting analytics), the controller-identity block below satisfies the
  "identity and contact details of the controller" requirement.

If the landing page is a static, no-analytics, no-forms page with only download links,
the strict legal necessity is thinner (esp. under Swiss law) — but publishing the block
below is close to zero-cost and removes the ambiguity entirely. Recommendation: include it.

## Required fields (union of CH + EU, superset — trim per counsel's read)

| Field | CH (UWG/DSG) | EU (e-Commerce/GDPR) | Notes |
|---|---|---|---|
| Legal name of operator (individual or registered entity) | Required | Required | Use the name matching your commercial register entry, if any. |
| Legal form (e.g. Einzelfirma, GmbH, AG — or "private individual") | If entity | Required | |
| Commercial register no. / UID (CH) or equivalent | If registered | If registered | Swiss UID format `CHE-xxx.xxx.xxx`. |
| Registered / residential address (no PO box) | Required | Required | Street, ZIP, city, country. |
| Email address | Required | Required | Must allow prompt, direct contact — a contact-form-only link is often insufficient. |
| Phone number | Not required | Required (some member states) | Include if targeting EU visitors. |
| Person responsible for content (if entity) | Recommended | Required (some states, e.g. DE §18 MStV for editorial content) | Only relevant if the page carries opinion/editorial content beyond a product page. |
| VAT ID | If VAT-registered | If VAT-registered | Omit if not applicable — JarvOS is free/no billing. |
| Data-protection contact (if different from operator) | If applicable | If applicable | Only needed if the page processes personal data and there's a distinct DPO/contact. |

## Template block

Fill in every `[…]` before publishing. Do not publish with placeholders left in.

```
Imprint / Impressum

Operator: [Full legal name — individual or registered entity]
Legal form: [e.g. "private individual" / GmbH / AG / Einzelfirma]
Address: [Street and number], [ZIP] [City], [Country]
Commercial register no. / UID: [CHE-xxx.xxx.xxx or "not applicable"]
Email: [contact@yourdomain]
Phone: [optional, include for EU visitors]

Responsible for content: [Name, if different from operator]

This page is operated on a non-commercial / [commercial] basis. JarvOS itself is
free, local-only software with no accounts, no telemetry, and no data collection
by the operator — see PRIVACY.md in the repository for the product's data
handling statement. This imprint concerns only the operator of this download
page, not JarvOS's runtime behavior.

Data protection contact (if applicable): [name/email, or omit]
```

## Open items before this can ship

- [ ] Confirm actual legal identity of the JarvOS distributor (individual name vs. an
      entity such as "Helvetic Labs" referenced elsewhere in this repo's template
      scaffolding — `docs/STORE_LISTING.md`, `.env.example`) — do not assume; the OAuth/SSO
      stub references to "HelveticLabs" are unrelated template artifacts and must not be
      copied into a legal document without verifying they're the correct registered name.
- [ ] Confirm the landing page's actual host/domain (`docs/STORE_LISTING.md` currently
      references `helveticlabs.org` as a placeholder for the privacy-policy URL — same
      domain would presumably carry this imprint).
- [ ] Decide commercial vs. non-commercial framing for the CH UWG threshold question above.
- [ ] Have the filled-in block checked by whoever is legally accountable for the release
      before the landing page goes live — this file is a starting draft, not sign-off.
