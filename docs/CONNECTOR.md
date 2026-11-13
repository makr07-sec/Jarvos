# Custom connection

A developer option (Settings → About → tap the version 7 times → Developer options → Custom
connection). It lets JarvOS talk to your own service: read a briefing, list what waits for
your decision, approve or reject one of those, or pass a task on. Off until you save an
address and a key.

## What you say

| Say | What happens |
| --- | --- |
| "briefing", "what's new at *name*", "was gibt's Neues" | JarvOS reads out the service's briefing |
| "what's waiting for me", "what needs my approval" | It reads out the open decisions, numbered |
| "approve number two", "die erste ablehnen" | It looks the item up, asks "Approve “…”?", and decides only after your yes |
| "tell *name* to check the load test", "tell the team to …", "sag *name*, dass …" | It asks "Pass this on to *name*: “…”?" and sends it after your yes |

*name* is the name you saved for the connection. Reading never asks; anything that changes
something on the service always asks first. Hiding the developer options turns the connection
off (it comes back when you show them again); Settings → Reset to defaults removes it.

## The format your service answers

Four HTTP endpoints under the address you save (`{base}`), each with
`Authorization: Bearer <key>`. `lang` is `en` or `de`, the language of the spoken request; the
service may answer in it. Every answer is JSON with a `speech` string, spoken and shown as it
is (at most 2,000 characters are used).

| Request | Body | Answer |
| --- | --- | --- |
| `GET {base}/jarvos/v1/briefing?lang=de` | — | `{ "speech": "…" }` |
| `GET {base}/jarvos/v1/approvals?lang=de` | — | `{ "speech": "…", "items": [{ "id": "…", "title": "…" }] }` |
| `POST {base}/jarvos/v1/approvals/{id}` | `{ "decision": "approve" \| "reject", "lang": "de" }` | `{ "speech": "…" }` |
| `POST {base}/jarvos/v1/tasks` | `{ "text": "…", "lang": "de" }` | `{ "speech": "…" }` |

- `items` keep their order: "number two" is the second entry of the list the service returns
  at the moment you ask, and the question names its title before anything is decided. At most
  the first 20 entries are read; a title is cut at 300 characters. An entry whose `id` isn't
  1–100 characters of letters, digits, `-`, `_` and `.`, or that has no title, keeps its number
  but can't be decided by voice.
- Errors are HTTP status codes; JarvOS says a fixed sentence for each (401/403: the key was
  rejected; 404: not offered; 409/422: refused; 429: busy; 5xx: a problem) and never reads the
  body out.
- JarvOS follows no redirects, so the key never reaches another host.

## Where the address and key live

Both in one file only your user can read (`connector.json` in the app's data folder), never in
`config.json` or a settings backup. The interface can save or remove them, but never read the
key back. The key is only ever sent to the address saved with it: a new address needs the key
again. The address must be `https://` (plain `http://` only for this computer: `localhost`,
`127.0.0.1`, `[::1]`). See `src-tauri/src/connector.rs`.
