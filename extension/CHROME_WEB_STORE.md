# Chrome Web Store — Submission Guide (TrapGuard)

Phase 7 produces a **ready-to-submit** package. This file is the checklist for
finishing the listing. **Nothing here is submitted automatically** — the owner
must complete the developer-console steps.

## What the build produces

```
pnpm zip      # builds .output/chrome-mv3 + zips it
→ .output/trapguard-extension-<version>-chrome.zip   ← upload THIS
```

The zip is the packaged `.output/chrome-mv3` directory. It already contains:

- `manifest.json` — MV3, valid metadata:
  - **name:** `TrapGuard`
  - **description:** Hebrew, < 132 chars
  - **version:** taken from `extension/package.json` (1.1.0 for this release)
  - **minimum_chrome_version:** `119` (pdf.js needs `Promise.withResolvers`; users on an older Chrome keep the previous version)
  - **icons:** 16 / 32 / 48 / **128** (128×128 present — required for the store tile)
  - **host_permissions:** 9 enumerated AI-assistant patterns (see justifications)
- Self-hosted fonts (`fonts/*.woff2`) for the extension pages (settings, popup) — no font is fetched from the internet. The card on AI sites uses fonts already installed on the computer (Chrome ignores `@font-face` inside a shadow root).
- Engine, gate, bridge, popup, options, background. (There is no standalone
  onboarding page — the guide renders inline on the options page on request.)

## What the OWNER must supply (not in the repo)

| Item | Notes |
|---|---|
| **Developer account** | One-time US$5 registration at the Chrome Web Store developer console. |
| **Privacy policy URL** | **Required.** The extension reads file *content* locally (sensitive). State plainly: the scan is local, the file itself never goes to a TrapGuard server (there is none) and is not stored, scan history (file name, result, time and where it was hidden; never the text, a trap's included) stays on the device, settings sync through `chrome.storage.sync`, and the one request of its own (custom-site check) carries no file content. The text is in `docs/privacy-policy.html`. Host it (e.g. a GitHub Pages page on `oribitan258/TrapGuard`). |
| **Store listing copy** | Title, short (≤132) + detailed description. Hebrew to match the product; English optional for reach. |
| **Screenshots** | 1280×800 or 640×400, at least one. Suggest: the Alert & Reveal overlay on ChatGPT, the options page, the scan-history view. (The `e2e/screens.spec.ts` harness can produce candidates.) |
| **Promo tile (optional)** | 440×280 small promo tile improves placement. |
| **Category & language** | Category: *Productivity* (or *Developer Tools*). Primary language: Hebrew. |
| **Single-purpose statement** | "Detects text hidden inside academic files, including hidden instructions to AI assistants, and shows it to the user before the file is uploaded to an AI assistant." (One purpose, applied uniformly across the supported assistants — see the permission justification below for why the host list is what it is.) |
| **Permission justifications** | Reviewers WILL ask. Pre-written below. |

## Permission justifications (paste into the review form)

- **`host_permissions` — the 9 AI-assistant match patterns** (`chatgpt.com`,
  `chat.openai.com`, `claude.ai`, `gemini.google.com`, `copilot.microsoft.com`,
  `perplexity.ai`, `www.perplexity.ai`, `grok.com`, `chat.deepseek.com`): the gate
  must run at `document_start` on each supported AI surface to intercept a file
  upload *before* it leaves the browser — the extension's entire purpose. This is
  an explicit, enumerated list of AI assistants, **not** a broad `https://*/*`
  install grant. Each site also has a user-facing on/off toggle in settings.
  *(If a reviewer asks why so many: the product protects students at the moment
  they upload an assignment to an AI assistant; covering only some assistants
  would leave the others silently unprotected.)*
- **`optional_host_permissions: https://*/*`:** NOT requested at install. Only
  used if the user explicitly adds a custom AI site in settings, or enables one of
  the opt-in "recommended" sites (Le Chat, Meta AI, Qwen); the host is then
  requested at runtime via `chrome.permissions.request` behind a user gesture.
- **`scripting`:** registers the gate/bridge content scripts on the opt-in and
  user-added AI sites (dynamic `chrome.scripting.registerContentScripts`).
- **`storage`:** settings (sync) + scan history & pause flag (local, metadata-only).
- **Network:** the extension has no server. Its only request of its own is a one-time empty `no-cors` request
  to the home page of a site the user adds in settings, to check that the address exists (`src/registration.ts`).
- **`web_accessible_resources` (`engine.js`, `fonts/*.woff2`, matches `https://*/*`,
  `use_dynamic_url`):** `engine.js` is the scan engine; the in-page Worker is created
  from the content script and needs it. The `fonts/*.woff2` entry is declared for the
  extension's own UI fonts; the card on AI sites does not load them (Chrome ignores
  `@font-face` in a shadow root), so say only that they are glyph files with no user
  data (it is a leftover in the 1.1.0 manifest and can be dropped in 1.1.1). The rotating
  dynamic URL prevents fingerprinting. No secrets or user data in these resources.
  *(On sites whose CSP forbids `blob:` workers — e.g. Google properties — the same
  engine runs in the extension's background service worker instead; still 100%
  local, still no network.)*

## Data-use disclosures (developer console)

- Field-by-field guidance and the open questions: `release/1.1.0/CONSOLE-GUIDE.md`.
- Does the extension handle user data? **The extension processes file content
  locally and does NOT transmit the file or store it; the local history never keeps the text of a finding.** Scan history stays on the device: file name,
  result, time, and how and where hidden text was found, never the text (a trap's included)
  and never the file bytes. Reading starts only after the user agrees on the in-product consent screen.
- Tick: *not sold to third parties*, *not used for unrelated purposes*, *not used
  for creditworthiness/lending*.

## Pre-submit sanity

- [ ] Bump `version` in `extension/package.json` if re-uploading (WXT derives `manifest.version` from it — there is NO version field in `wxt.config.ts`).
- [ ] `pnpm compile && pnpm lint && pnpm test` all green.
- [ ] `pnpm zip` → upload the chrome zip.
- [ ] Load-unpacked `.output/chrome-mv3` once in Chrome to smoke-test the overlay.
- [ ] An update goes to the EXISTING item (Package → Upload new package), never a new item: the item id
      `ghfjnblecjdpjopogpjegpgbcpeopdmh` is the extension's identity. The manifest has no `key`; do not add one.

Developed by Ori Bitan (credit shown in the options page, the privacy policy, the listing and the README).
