# Atlas — Master Production-Readiness Report

**Product:** Prompt Vault (`prompt-vault@alex` **1.9.9**)  
**Repo:** `/home/alex/Development/desklets/prompt-vault`  
**Auditor:** Aristoteles  
**Round:** 6 (2026-09-07) — restore full form + kill empty textarea cavern  
**Prior:** 5 Bachus over-simplified; 4 multi-monitor; 3 scroll-end

---

## Scope Manifest

| Dimension | Reality |
|-----------|---------|
| **Docker Compose** | **NOT APPLICABLE** — no `docker-compose.yml` in this repo. Native host Node/Python/Cinnamon. |
| **Product** | Linux Mint / Cinnamon **desklet** + CLI (`prompt-vault-copy`, hotkey, setup-shortcuts). Local JSON vault. |
| **Roles** | One: local desktop user. No HTTP multi-user auth. |
| **Platforms** | Cinnamon desktop (X11). Web N/A. |
| **Mobile** | **NOT RUN — ENVIRONMENT GAP (product N/A).** Host has Android AVDs; iOS impossible on Linux. |
| **Locales** | **English only** (confirmed by product owner). `_()` wrappers present; no `.po` ships. |
| **Design system** | Self-contained high-contrast CSS (wallpaper-independent). No Cinnamon theme tokens. |
| **Lenses** | All six apply with adaptations (no Playwright DOM / no axe; geometry + contrast unit gates + live Clutter metrics). |

---

## Master Verdict Register — Round 6

| Lens | Must-Fix Open | Must-Fix Verified | Absolute No-Go Open | Should-Fix (backlog) | Self-Critique Status |
|---|---|---|---|---|---|
| 3. Visual | 0 | 6 | 0 | 1 | ✅ empty cavern fixed |
| 4. UX | 0 | 7 | 0 | 0 | ✅ full form restored |
| 6. E2E | 0 | 6 | 0 | 1 | ✅ 155 + live 1080 |

### UX-CAVERN — Empty textarea was maxViewport (520px) — 🟢 VERIFIED fixed
Empty now `emptyViewport=200`. Live: viewport=entryH=200, Save on secondary 1080.

### UX-FIELDS — Category/Tags/Notes/Shortcut restored — 🟢 VERIFIED
“More options” removed. All fields always visible; body scrolls on short monitors.

---

## Master Verdict Register — Round 5

| Lens | Must-Fix Open | Must-Fix Verified | Absolute No-Go Open | Should-Fix (backlog) | Self-Critique Status |
|---|---|---|---|---|---|
| 1. Architecture | 0 | 5 | 0 | 2 | ✅ carried |
| 2. Security | 0 | 4 | 0 | 2 | ✅ carried |
| 3. Visual/Theme | 0 | 5 | 0 | 1 | ✅ verified (responsive 768–1600) |
| 4. UX Simplicity | 0 | 6 | 0 | 0 | ✅ verified (Bachus compact flow) |
| 5. Translations | 0 | 1 | 0 | 1 | ✅ carried |
| 6. E2E Proof | 0 | 5 | 0 | 1 | ✅ 155 Node + live 1080 |

### UX-BACHUS — Essential add/edit + responsive budgets — 🟢 VERIFIED

**Friction removed:** Details/Prompt/Content/kbd/footer walls; Category/Tags/Notes/Shortcut off critical path behind **More options**.

**Responsive:** `responsiveDialogLayout` — Save fits at 768/900/1080/1200/1440/1600; desklet monitor sizing retained.

**Live (1080 secondary, compact):** `moreOpen=false`, `viewport=520`, `saveBottom=1058≤1080`, More toggle still `saveOnScreen`.

---

## Master Verdict Register — Round 4

| Lens | Must-Fix Open | Must-Fix Verified | Absolute No-Go Open | Should-Fix (backlog) | Self-Critique Status |
|---|---|---|---|---|---|
| 1. Architecture | 0 | 5 | 0 | 2 | ✅ carried |
| 2. Security | 0 | 4 | 0 | 2 | ✅ carried |
| 3. Visual/Theme | 0 | 4 | 0 | 1 | ✅ verified fresh (multi-monitor) |
| 4. UX Simplicity | 0 | 5 | 0 | 1 | ✅ verified fresh (Save on 1080) |
| 5. Translations | 0 | 1 | 0 | 1 | ✅ carried |
| 6. E2E Proof | 0 | 4 | 0 | 1 | ✅ 152 Node + live Eval on secondary |

---

## Round 4 critical finding (Must-Fix) — 🟢 VERIFIED

### UX-MULTIMON — Dialog sized for primary, opened on shorter secondary

**What was wrong:** Desklet lives on monitor `1920×1080` (x=2560). Layout used `primaryMonitor` (`2560×1600`) → `bodyMax=1444`. Dialog + Save taller than the second screen; Cancel/Save unreachable.

**Fix (1.9.7):** `monitorForPoint` + `_layoutMonitor()` size/pin the dialog to the desklet’s monitor. On 1080: `bodyMax=924`.

**Proof (this session):**
```
layoutH=1080 bodyMax=924 bodyH=924
saveBottom=1068 <= monBottom=1080  saveOnScreen=true
dialogOnDeskMon=true  Node 152 pass
```
Shot: `screenshots/desktop/dialog-secondary-1080-save-visible.png`

---

## Master Verdict Register — Round 3

| Lens | Must-Fix Open | Must-Fix Verified | Absolute No-Go Open | Should-Fix (backlog) | Self-Critique Status |
|---|---|---|---|---|---|
| 1. Architecture | 0 | 5 | 0 | 2 | ✅ verified fresh |
| 2. Security | 0 | 4 | 0 | 2 | ✅ carried (Round 2) |
| 3. Visual/Theme | 0 | 3 | 0 | 1 | ✅ carried (Round 2) |
| 4. UX Simplicity | 0 | 4 | 0 | 1 | ✅ verified fresh (scroll-to-end LIVE) |
| 5. Translations | 0 | 1 | 0 | 1 | ✅ carried (en-only) |
| 6. E2E Proof | 0 | 3 | 0 | 1 | ✅ 150 Node + live Eval |

**Exit condition:** Met for declared scope after Round 3 scroll-to-end fix.

---

## Round 3 critical finding (Must-Fix) — 🟢 VERIFIED

### UX-SCROLL-END — Long prompts could not scroll to the last lines

**What was wrong:**
1. `ClutterText.set_line_wrap_width` is **gone** on this Cinnamon/Clutter → `_syncContentLayout` threw; the empty `catch` aborted layout, leaving a fixed ~420px box.
2. Even when adjustment was forced, **St.ScrollView** often collapses `upper` to `page_size`/`0`, so the wheel clamped and never reached the end.

**Fix (1.9.6):** Guard wrap-width; when `needsScroll`, grow the prompt box to full `entryHeight` and scroll via the **outer body** ScrollView (Cancel/Save stay on ModalDialog button bar). Propagate wheel in body-fallback mode. Unload `desklet.js` module on reload (size-cache).

**Proof (this session, Cinnamon.Eval):**
```
fallback=true  scrollH=entryH=4044  bodyMax=2780  bodyVal=2780  atEnd=true
saveBottom≈1588 <= monitorH=1600  saveOnScreen=true
Node: 150 pass / 0 fail
```
Evidence: `documentation/prompt-vault/qa-report/screenshots/desktop/live-dialog-e2e.json`, `dialog-long-scroll-end.png`

---

## Master Verdict Register — Round 2

| Lens | Must-Fix Open | Must-Fix Verified | Absolute No-Go Open | Should-Fix (backlog) | Self-Critique Status |
|---|---|---|---|---|---|
| 1. Architecture | 0 | 4 | 0 | 2 | ✅ verified fresh |
| 2. Security | 0 | 4 | 0 | 2 | ✅ verified fresh |
| 3. Visual/Theme | 0 | 3 | 0 | 1 | ✅ verified fresh |
| 4. UX Simplicity | 0 | 3 | 0 | 1 | ✅ verified fresh (LIVE dialog) |
| 5. Translations | 0 | 1 | 0 | 1 | ✅ verified fresh (en-only) |
| 6. E2E Proof | 0 | 2 | 0 | 1 | ✅ full suite + live Eval |

**Exit condition:** Met for declared scope. Zero open Conflicts. Zero unanswered Blocking Questions (English confirmed).

---

## Round 2 critical finding (Must-Fix) — 🟢 VERIFIED

### ARCH/UX-CACHE — Stale GJS `imports.pv_core` after ReloadXlet

**What was wrong:** `delete imports.pv_core` does **not** re-read the file. Live desklet kept **old** `DIALOG_CONTENT.maxViewport: 520` / `dialogChromeHeight: 380` while disk had `420` + body-scroll helpers. Body-scroll + Save-bar math never reached the running process.

**Proof (before fix):** Eval `imports.pv_core` → `maxViewport: 520` while `rg` on disk → `420`.

**Fix:** `_ensureCore` now loads via Cinnamon `fileUtils.requireModule` + `unloadModule` (size/content aware), falling back to native import only if required.

**Proof (after fix, this session):**
```
viewportH=420  bodyMaxH=1444  bodyScroll=true
empty:  contentH+buttonH=1230 <= monitorH=1600  fits=true
long:   entryH=1636 > scrollH=430 (content scrolls)  total=1230 fits=true
```

---

## Lens 1 — Architecture & Concurrency

| ID | Tier | Status |
|----|------|--------|
| ARCH-01 Lock fail-closed | Absolute No-Go | 🟢 VERIFIED — desklet refuses save without lock; CLI TimeoutError on fresh lockdir |
| ARCH-02 Stale lock steal | Must-Fix | 🟢 VERIFIED — Python `test_stale_lockdir_is_stolen` |
| ARCH-03 Transactional commit | Must-Fix | 🟢 VERIFIED — `buildPromptCommit` + rollback on save failure |
| ARCH-04 Module cache | Must-Fix | 🟢 VERIFIED — requireModule load (this round) |
| ARCH-05 mergeUsage memory-SoT | Should-Fix | Backlog — owner: product |
| ARCH-06 Mutation survivors | Should-Fix | Backlog — gate ≥85 |

**Self-critique:** Concurrent two-thread usage → `useCount==2`; fresh lockdir refuse → `TimeoutError`. Fresh this session.

---

## Lens 2 — Security

| ID | Tier | Status |
|----|------|--------|
| SEC modes 0600/0700 | Must-Fix | 🟢 Live vault `0o600`, 22 prompts |
| SEC import sanitize | Must-Fix | 🟢 Unit/integration suite |
| SEC no secrets in tree | Must-Fix | 🟢 Grep clean (shipping paths) |
| SEC commit rollback | Must-Fix | 🟢 No half-applied memory on lock fail |
| SEC notify titles | Should-Fix | Backlog |
| SEC legacy 0755 backups | Should-Fix | Backlog |

IDOR/CSRF/rate-limit: N/A (no multi-user HTTP).

---

## Lens 3 — Visual / WCAG 2.1 AA

| ID | Tier | Status |
|----|------|--------|
| VIS white-on-fill ≥4.5 | Must-Fix | 🟢 `#2f62c4` + `contrast_aa.test.js` |
| VIS targets ≥44px | Must-Fix | 🟢 CSS + unit gate |
| VIS theme tokens | Should-Fix / Accepted | Self-contained surface by design |

axe-core: **NOT RUN — no HTML DOM** (Cinnamon St).

---

## Lens 4 — UX Simplicity

| ID | Tier | Status |
|----|------|--------|
| UX Save off-screen | Must-Fix | 🟢 LIVE: body scroll + fits monitor with long multiline content |
| UX sections / footer hint | Must-Fix | 🟢 Details / Shortcut / Prompt text + footer copy |
| UX save error in dialog | Must-Fix | 🟢 Lock/unwritable message on failed commit |
| UX confirm delete | OK | Setting preserved (security friction) |

**Live E2E artifact:** `documentation/prompt-vault/qa-report/screenshots/desktop/live-dialog-e2e.json`

---

## Lens 5 — Translations

English-only (owner confirmed). Completeness vs that set: OK.  
Should-Fix: English plural branches if locales added later.

---

## Lens 6 — End-to-End Proof (this session)

| Check | Result |
|-------|--------|
| Node unit+integration+e2e | **141 pass / 0 fail / 0 skip** |
| c8 `pv_core.js` | **100%** lines/stmts/fns, **94.07%** branches |
| Python CLI | **19 pass** |
| Mutation | **85.12%** ≥ 85 (1166 killed, 18 timeout, 207 survived) |
| Live dialog empty | fits=true, viewportH=420 |
| Live dialog long multiline | overflow scroll + fits=true |
| Vault intact after close | 22 prompts |
| Screenshots | `screenshots/desktop/dialog-*.png`, `desklet-list.png` |

Android/iOS/Playwright: **NOT RUN — ENVIRONMENT GAP / N/A**.

---

## Open Conflicts

None.

---

## Residual risk

1. `desklet.js` UI wiring is not under c8/Stryker — covered by live Eval geometry + Node domain tests.  
2. Nested scroll (body + textarea) can still confuse trackpads; footer hint documents Save position.  
3. Single-line mega-strings may under-report Clutter preferred height (estimate path); multiline user prompts — the real failure mode — overflow correctly.  
4. Mutation survivors remain above the kill ideal; gate is the contract.  
5. AT-SPI `Action` on St.Button reports `n_actions=0` — live UI clicks used Cinnamon.Eval instead (valid for this stack).

---

## Artifact index

| Artifact | Path |
|----------|------|
| Master report | `documentation/prompt-vault/qa-report/ATLAS-MASTER-REPORT.md` |
| Live E2E JSON | `documentation/prompt-vault/qa-report/screenshots/desktop/live-dialog-e2e.json` |
| Screenshots | `documentation/prompt-vault/qa-report/screenshots/desktop/` |
| Contrast gate | `test/unit/contrast_aa.test.js` |
| Mutation HTML | `reports/mutation/index.html` |

**Mutation (final this session):** 85.12% — PASS ≥85; HTML `reports/mutation/index.html`.
