/*
 * Prompt Vault — pure domain logic (no Cinnamon / GJS UI).
 *
 * Shared by the desklet (via imports.pv_core) and Node test runners
 * (via module.exports). Keep this file free of imports.gi / St / Main.
 *
 * Copyright (C) 2026 Alexander Mäule <alex@software-by-design.de>
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

var DATA_VERSION = 1;

var LIMITS = {
  title: 200,
  category: 60,
  tag: 40,
  tagsCount: 30,
  notes: 2000,
  content: 100000,
  templateVars: 30,
};

/** Horizontal chrome reserved inside a prompt row (star + actions + padding). */
var ROW_CHROME_PX = {
  star: 36,
  /** Labeled Copy + ⋯ more menu. */
  actions: 108,
  rowPadding: 16,
  bodyPadding: 12,
  gaps: 10,
};

/** Hard caps so a hostile JSON file cannot freeze Cinnamon or exhaust RAM. */
var STORE_LIMITS = {
  maxBytes: 5 * 1024 * 1024,
  maxPrompts: 500,
  maxIdLen: 80,
};

var PANEL = {
  minWidth: 260,
  maxWidth: 640,
  defaultWidth: 400,
  minListHeight: 140,
  maxListHeight: 720,
  defaultListHeight: 300,
  rootPadX: 32,
};

/**
 * Edit-dialog geometry — independent of desklet list_height.
 *
 * Critical invariant (Save must stay on-screen):
 *   dialogBodyMaxHeight(screen) + buttonBarHeight + dialogMargin <= screenHeight
 * Meta fields live inside the body scroll; the content textarea viewport is
 * budgeted from whatever remains after metaChromeHeight.
 */
var DIALOG_CONTENT = {
  minViewport: 140,
  /** Cap for the content textarea viewport when text is long. */
  maxViewport: 360,
  /**
   * Empty / nearly-empty prompts: comfortable starter height — NOT maxViewport.
   * Using maxViewport here created a huge unwritable cavern above the caret.
   */
  emptyViewport: 100,
  minEntry: 88,
  pad: 16,
  /** Horizontal chrome inside the content scroll (padding + border). */
  textChromeX: 34,
  minTextWidth: 180,
  minDialogWidth: 400,
  maxDialogWidth: 680,
  /**
   * Full form chrome: title + title/category/tags/notes + shortcut block + prompt label.
   * Body ScrollView scrolls meta when the host monitor is short; Save stays fixed.
   */
  metaChromeHeight: 340,
  metaChromeEssential: 340,
  metaChromeExpanded: 340,
  /** ModalDialog button row (Cancel / Save) — must never scroll away. */
  buttonBarHeight: 72,
  /** Stage margins + dialog padding around the modal. */
  dialogMargin: 48,
  footerHintHeight: 0,
  minBodyHeight: 220,
  dialogChromeHeight: 340 + 72 + 48,
};

/**
 * Meta chrome height for the dialog form (all fields visible).
 * @param {object} [opts]
 * @returns {number}
 */
function dialogMetaChromeHeight(opts) {
  opts = opts || {};
  var meta = Number(opts.metaChromeHeight);
  if (!Number.isFinite(meta)) meta = DIALOG_CONTENT.metaChromeHeight;
  return Math.max(120, Math.floor(meta));
}

/**
 * Full responsive dialog budget for any host monitor size.
 * Guarantees body + buttons fit on screenHeight when using returned bodyMaxHeight.
 *
 * @param {number} screenWidthPx
 * @param {number} screenHeightPx
 * @param {object} [opts]
 */
function responsiveDialogLayout(screenWidthPx, screenHeightPx, opts) {
  opts = opts || {};
  var meta = dialogMetaChromeHeight(opts);
  var merged = Object.assign({}, opts, { metaChromeHeight: meta });
  var ctx = dialogLayoutContext(screenWidthPx, screenHeightPx, merged);
  var saveFits = dialogSaveBarFitsOnScreen(screenHeightPx, ctx.bodyMaxHeight, merged);
  return {
    dialogWidth: ctx.dialogWidth,
    maxViewport: ctx.maxViewport,
    minViewport: ctx.minViewport,
    bodyMaxHeight: ctx.bodyMaxHeight,
    metaChromeHeight: meta,
    emptyViewport: DIALOG_CONTENT.emptyViewport,
    moreOptionsOpen: false,
    compact: false,
    saveFits: saveFits,
    screenHeight: ctx.screenHeight,
    screenWidth: ctx.screenWidth,
  };
}

var TEMPLATE_RE_SOURCE = "\\{\\{\\s*([^{}]+?)\\s*\\}\\}";

function _templateRe() {
  // Always a fresh /g regex. Reusing one global instance leaks lastIndex
  // (extractTemplateVars can break early at LIMITS.templateVars).
  return new RegExp(TEMPLATE_RE_SOURCE, "g");
}

function isReservedKey(name) {
  return name === "__proto__" || name === "constructor" || name === "prototype";
}

function isSafePromptId(id) {
  if (typeof id !== "string" || !id) return false;
  if (id.length > STORE_LIMITS.maxIdLen) return false;
  if (isReservedKey(id)) return false;
  if (/[\x00-\x1f\x7f\/\\]/.test(id)) return false;
  return true;
}

function isSafeTemplateVar(name) {
  name = asStr(name).trim();
  if (!name || name.length > 60) return false;
  if (isReservedKey(name)) return false;
  return /^[A-Za-z][A-Za-z0-9._-]*$/.test(name);
}

function isUsableDataDirPath(p) {
  p = asStr(p);
  if (!p || p.indexOf("\0") !== -1) return false;
  if (p.length > 4096) return false;
  return true;
}

function exceedsStoreLimits(promptCount, byteLength) {
  if (Number(promptCount) > STORE_LIMITS.maxPrompts) return "prompts";
  if (Number(byteLength) > STORE_LIMITS.maxBytes) return "bytes";
  return null;
}

function asStr(v) {
  if (typeof v === "string") return v;
  if (v === null || v === undefined) return "";
  return String(v);
}

function clampStr(s, max) {
  s = asStr(s);
  return s.length > max ? s.slice(0, max) : s;
}

function asIso(v) {
  if (typeof v !== "string" || !v) return null;
  var t = Date.parse(v);
  return Number.isFinite(t) ? v : null;
}

function asCount(v) {
  var n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

function normalizeHotkeySlot(v) {
  var n = Number(v);
  if (!Number.isFinite(n) || n < 1 || n > 9) return 0;
  return Math.floor(n);
}

function isPlainObject(v) {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function normalizeTags(raw) {
  var arr;
  if (Array.isArray(raw)) arr = raw;
  else if (typeof raw === "string") arr = raw.split(",");
  else return [];

  var out = [];
  var seen = Object.create(null);
  for (var i = 0; i < arr.length; i++) {
    var t = clampStr(String(arr[i]).trim(), LIMITS.tag);
    var key = t.toLowerCase();
    if (t && !seen[key]) {
      seen[key] = true;
      out.push(t);
      if (out.length >= LIMITS.tagsCount) break;
    }
  }
  return out;
}

function tagsToString(tags) {
  return normalizeTags(tags).join(", ");
}

function extractTemplateVars(content) {
  var re = _templateRe();
  var seen = Object.create(null);
  var out = [];
  var m;
  while ((m = re.exec(content)) !== null) {
    var name = m[1].trim();
    if (!isSafeTemplateVar(name) || seen[name]) continue;
    seen[name] = true;
    out.push(name);
    if (out.length >= LIMITS.templateVars) break;
  }
  return out;
}

function applyTemplate(content, values) {
  values = values && typeof values === "object" ? values : {};
  return asStr(content).replace(_templateRe(), function (match, rawName) {
    var key = rawName.trim();
    if (!isSafeTemplateVar(key)) return match;
    return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : match;
  });
}

/**
 * @param {object} raw
 * @param {{ uuid: function(): string, now: function(): string }} deps
 */
function sanitizePrompt(raw, deps) {
  if (!deps || typeof deps.uuid !== "function" || typeof deps.now !== "function") {
    throw new Error("sanitizePrompt requires deps.uuid and deps.now");
  }
  var p = isPlainObject(raw) ? raw : {};
  var now = deps.now();
  var archived = !!p.archived;
  return {
    id: isSafePromptId(p.id) ? p.id : deps.uuid(),
    title: clampStr(asStr(p.title).trim() || "Untitled", LIMITS.title),
    category: clampStr(asStr(p.category).trim() || "General", LIMITS.category),
    content: clampStr(asStr(p.content), LIMITS.content),
    tags: normalizeTags(p.tags),
    notes: clampStr(asStr(p.notes), LIMITS.notes),
    favorite: !!p.favorite,
    archived: archived,
    // Archived prompts must not keep a global paste-key slot.
    hotkeySlot: archived ? 0 : normalizeHotkeySlot(p.hotkeySlot),
    createdAt: asIso(p.createdAt) || now,
    updatedAt: asIso(p.updatedAt) || asIso(p.createdAt) || now,
    lastUsedAt: asIso(p.lastUsedAt),
    useCount: asCount(p.useCount),
  };
}

/**
 * Later duplicate ids get a new uuid so delete-by-id / findIndex cannot
 * hit two rows at once. First claim keeps the original id.
 */
function uniquifyPromptIds(prompts, uuidFn) {
  if (typeof uuidFn !== "function") {
    throw new Error("uniquifyPromptIds requires uuidFn");
  }
  var seen = Object.create(null);
  var list = Array.isArray(prompts) ? prompts : [];
  var out = [];
  for (var i = 0; i < list.length; i++) {
    var p = list[i];
    if (!p || typeof p !== "object") continue;
    var id = p.id;
    if (!isSafePromptId(id) || seen[id]) {
      var nextId = uuidFn();
      var guard = 0;
      while ((!isSafePromptId(nextId) || seen[nextId]) && guard < 32) {
        nextId = uuidFn();
        guard++;
      }
      p = Object.assign({}, p, { id: nextId });
    }
    seen[p.id] = true;
    out.push(p);
  }
  return out;
}

function sanitizePromptList(rawList, deps) {
  if (!deps || typeof deps.uuid !== "function" || typeof deps.now !== "function") {
    throw new Error("sanitizePromptList requires deps.uuid and deps.now");
  }
  if (!Array.isArray(rawList)) return [];
  var objects = [];
  var i;
  for (i = 0; i < rawList.length; i++) {
    if (isPlainObject(rawList[i])) objects.push(rawList[i]);
  }
  var sanitized = [];
  for (i = 0; i < objects.length; i++) {
    sanitized.push(sanitizePrompt(objects[i], deps));
  }
  return uniquifyPromptIds(sanitized, deps.uuid);
}

/**
 * After quarantine, prompts.json is gone but backups remain. Seeding samples
 * would hide the user's real data behind tutorial prompts.
 * Fail closed: unknown / hostile sibling counts never seed.
 */
function shouldSeedSamples(promptsFileExists, siblingJsonCount) {
  if (promptsFileExists !== false) return false;
  if (typeof siblingJsonCount !== "number" || !Number.isFinite(siblingJsonCount)) return false;
  if (siblingJsonCount < 0) return false;
  return siblingJsonCount === 0;
}

function countRecoverableVaultJson(fileNames, liveName) {
  liveName = asStr(liveName) || "prompts.json";
  if (!Array.isArray(fileNames)) return 0;
  var n = 0;
  for (var i = 0; i < fileNames.length; i++) {
    var name = asStr(fileNames[i]);
    if (!name || name === liveName || name === "prompts.json.lock") continue;
    var lower = name.toLowerCase();
    if (lower.length < 5 || lower.slice(-5) !== ".json") continue;
    n++;
  }
  return n;
}

/** Tab must propagate in list view (empty chain) — WCAG 2.1.2. */
function shouldTrapTab(focusChainLength) {
  var n = Number(focusChainLength);
  return Number.isFinite(n) && n > 0;
}

/** First claim wins; later duplicates are cleared. Mutates prompts in place. */
function dedupeHotkeySlots(prompts, nowFn) {
  var seen = {};
  var list = Array.isArray(prompts) ? prompts : [];
  for (var i = 0; i < list.length; i++) {
    var p = list[i];
    var slot = normalizeHotkeySlot(p.hotkeySlot);
    p.hotkeySlot = slot;
    if (!slot) continue;
    if (seen[slot]) {
      p.hotkeySlot = 0;
      if (typeof nowFn === "function") p.updatedAt = nowFn();
    } else {
      seen[slot] = true;
    }
  }
  return list;
}

/**
 * Assign a slot to one prompt and clear it from others.
 * @returns {object[]} new prompts array (shallow-copied entries that change)
 */
function assignHotkeySlot(prompts, promptId, slot, nowFn) {
  slot = normalizeHotkeySlot(slot);
  var now = typeof nowFn === "function" ? nowFn() : null;
  return (prompts || []).map(function (p) {
    if (p.id === promptId) {
      var next = Object.assign({}, p, { hotkeySlot: slot });
      if (now) next.updatedAt = now;
      return next;
    }
    if (slot && p.hotkeySlot === slot) {
      var cleared = Object.assign({}, p, { hotkeySlot: 0 });
      if (now) cleared.updatedAt = now;
      return cleared;
    }
    return p;
  });
}

/**
 * Pure add/edit commit planner — no I/O. Caller snapshots, applies `next`,
 * saves, and rolls back to `snapshot` on failure.
 *
 * @param {object[]} prompts
 * @param {object|null} existing - current prompt or null for create
 * @param {object} values - title/category/content/tags/notes/hotkeySlot
 * @param {{ uuid: function(): string, now: function(): string }} deps
 * @returns {{ ok: true, snapshot: object[], next: object[] } | { ok: false, error: string }}
 */
function buildPromptCommit(prompts, existing, values, deps) {
  if (!deps || typeof deps.uuid !== "function" || typeof deps.now !== "function") {
    throw new Error("buildPromptCommit requires deps.uuid and deps.now");
  }
  values = isPlainObject(values) ? values : {};
  var list = Array.isArray(prompts) ? prompts : [];
  var archived = !!(existing && existing.archived) || !!values.archived;
  var slot = archived ? 0 : normalizeHotkeySlot(values.hotkeySlot);
  var keepId = existing && isSafePromptId(existing.id) ? existing.id : null;
  var now = deps.now();

  if (existing) {
    if (!keepId) return { ok: false, error: "missing" };
    var found = false;
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].id === keepId) {
        found = true;
        break;
      }
    }
    if (!found) return { ok: false, error: "missing" };
  }

  var snapshot = list.map(function (p) {
    return Object.assign({}, p);
  });
  var next = snapshot.map(function (p) {
    if (slot && p.hotkeySlot === slot && p.id !== keepId) {
      return Object.assign({}, p, { hotkeySlot: 0, updatedAt: now });
    }
    return p;
  });

  if (existing) {
    for (var j = 0; j < next.length; j++) {
      if (next[j].id === keepId) {
        next[j] = Object.assign({}, next[j], values, {
          hotkeySlot: slot,
          updatedAt: now,
        });
        break;
      }
    }
  } else {
    next.push(
      Object.assign(
        {
          id: deps.uuid(),
          favorite: false,
          createdAt: now,
          updatedAt: now,
          lastUsedAt: null,
          useCount: 0,
        },
        values,
        { hotkeySlot: slot }
      )
    );
  }

  return { ok: true, snapshot: snapshot, next: next };
}

function parsePromptsPayload(parsed) {
  if (isPlainObject(parsed) && Array.isArray(parsed.prompts)) return parsed.prompts;
  if (Array.isArray(parsed)) return parsed;
  return null;
}

function mergePromptsById(existing, incoming) {
  var byId = Object.create(null);
  var i;
  var list = existing || [];
  for (i = 0; i < list.length; i++) {
    if (list[i] && isSafePromptId(list[i].id)) byId[list[i].id] = list[i];
  }
  list = incoming || [];
  for (i = 0; i < list.length; i++) {
    if (list[i] && isSafePromptId(list[i].id)) byId[list[i].id] = list[i];
  }
  return Object.keys(byId).map(function (k) {
    return byId[k];
  });
}

/**
 * Keep desklet field edits, but never lose a higher useCount written by the
 * hotkey CLI in the same file.
 */
// Read-merge-write primitive: disk is the base so external edits/additions
// survive; memory overlays what it owns. memoryWins=true for structural edits
// (user edited in this UI), false for count bumps (disk content wins).
// deletedIds stay deleted even if still present on disk.
function mergeForWrite(memory, disk, deletedIds, memoryWins) {
  var deleted = Object.create(null);
  (deletedIds || []).forEach(function (id) { if (id) deleted[id] = true; });
  var memById = Object.create(null);
  var i;
  var mem = memory || [];
  for (i = 0; i < mem.length; i++) {
    if (mem[i] && isSafePromptId(mem[i].id)) memById[mem[i].id] = mem[i];
  }
  var diskById = Object.create(null);
  var dlist = disk || [];
  for (i = 0; i < dlist.length; i++) {
    if (dlist[i] && isSafePromptId(dlist[i].id)) diskById[dlist[i].id] = dlist[i];
  }
  function mergePair(m, d) {
    var base = memoryWins ? Object.assign({}, d, m) : Object.assign({}, m, d);
    base.useCount = Math.max(asCount(m.useCount), asCount(d.useCount));
    var mt = asIso(m.lastUsedAt);
    var dt = asIso(d.lastUsedAt);
    if (dt && (!mt || dt > mt)) base.lastUsedAt = d.lastUsedAt;
    else if (mt) base.lastUsedAt = m.lastUsedAt;
    return base;
  }
  var out = [];
  var seen = Object.create(null);
  // memory order is the user's arrangement; overlay onto disk content
  for (i = 0; i < mem.length; i++) {
    var m = mem[i];
    if (!m || !isSafePromptId(m.id) || deleted[m.id]) continue;
    var d = diskById[m.id];
    out.push(d ? mergePair(m, d) : m);
    seen[m.id] = true;
  }
  // disk-only entries survive (external additions) unless explicitly deleted
  for (i = 0; i < dlist.length; i++) {
    var dp = dlist[i];
    if (!dp || !isSafePromptId(dp.id) || seen[dp.id] || deleted[dp.id]) continue;
    out.push(dp);
  }
  return out;
}

function mergeUsageFromDisk(memory, disk) {
  var byId = Object.create(null);
  var i;
  var dlist = disk || [];
  for (i = 0; i < dlist.length; i++) {
    if (dlist[i] && isSafePromptId(dlist[i].id)) byId[dlist[i].id] = dlist[i];
  }
  return (memory || []).map(function (p) {
    var d = p && byId[p.id];
    if (!d) return p;
    var next = Object.assign({}, p);
    var mu = asCount(p.useCount);
    var du = asCount(d.useCount);
    next.useCount = mu > du ? mu : du;
    var mt = asIso(p.lastUsedAt);
    var dt = asIso(d.lastUsedAt);
    if (dt && (!mt || dt > mt)) next.lastUsedAt = d.lastUsedAt;
    return next;
  });
}

/**
 * Shared lock policy for desklet (GJS mkdir) and CLI/app (Python mkdir).
 * Wait this long for the peer; reclaim only when owner PID is dead, or when a
 * legacy empty lockdir is clearly stale (crash before owner files existed).
 */
var LOCK = {
  waitSeconds: 5,
  staleSeconds: 10,
};

/**
 * Absolute No-Go: never write prompts.json without holding the shared lock.
 * (Previously the desklet logged "saving anyway" and raced the CLI.)
 */
function shouldWriteAfterLockAttempt(lockAcquired) {
  return lockAcquired === true;
}

/**
 * Match CLI: steal a leftover lockdir only when its age clearly exceeds the
 * stale threshold (crash / killed process). Unknown ages never steal.
 */
function shouldStealStaleLock(ageSeconds, staleThresholdSeconds) {
  var age = Number(ageSeconds);
  var thr =
    staleThresholdSeconds === undefined || staleThresholdSeconds === null
      ? LOCK.staleSeconds
      : Number(staleThresholdSeconds);
  if (!Number.isFinite(age) || !Number.isFinite(thr)) return false;
  if (age < 0 || thr < 0) return false;
  return age > thr;
}

function clampPanelWidth(w) {
  var n = Number(w);
  if (!Number.isFinite(n)) n = PANEL.defaultWidth;
  return Math.max(PANEL.minWidth, Math.min(PANEL.maxWidth, n));
}

function clampListHeight(h) {
  var n = Number(h);
  if (!Number.isFinite(n)) n = PANEL.defaultListHeight;
  return Math.max(PANEL.minListHeight, Math.min(PANEL.maxListHeight, n));
}

/** Inner content width inside the root surface (accounts for root padding). */
function innerContentWidth(panelWidth) {
  return Math.max(200, clampPanelWidth(panelWidth) - PANEL.rootPadX - 4);
}

/**
 * Max pixel width available for the title text inside a row.
 * Must stay below viewport so the action column is never clipped.
 */
function titleWrapWidth(panelWidth) {
  var chrome =
    ROW_CHROME_PX.star +
    ROW_CHROME_PX.actions +
    ROW_CHROME_PX.rowPadding +
    ROW_CHROME_PX.bodyPadding +
    ROW_CHROME_PX.gaps;
  // Never invent a title width larger than (inner - chrome) — that clips actions.
  return Math.max(64, innerContentWidth(panelWidth) - chrome);
}

/**
 * Rough text block height when ClutterText.get_preferred_height under-reports
 * (common for 10k+ char prompts in Cinnamon St.Entry).
 *
 * @param {string} text
 * @param {number} textWidthPx
 * @param {object} [opts]
 * @returns {number}
 */
function estimateTextHeight(text, textWidthPx, opts) {
  opts = opts || {};
  var lineHeight = Number(opts.lineHeight);
  if (!Number.isFinite(lineHeight) || lineHeight <= 0) lineHeight = 20;
  var avgCharPx = Number(opts.avgCharPx);
  if (!Number.isFinite(avgCharPx) || avgCharPx <= 0) avgCharPx = 7.2;
  text = asStr(text);
  if (!text) return 0;
  var width = Number(textWidthPx);
  if (!Number.isFinite(width) || width <= 0) width = 400;
  var charsPerLine = Math.max(16, Math.floor(width / avgCharPx));
  var lines = text.split("\n");
  var totalLines = 0;
  for (var i = 0; i < lines.length; i++) {
    var len = lines[i].length;
    totalLines += Math.max(1, Math.ceil(len / charsPerLine));
  }
  return totalLines * lineHeight;
}

/**
 * Max height for the scrollable dialog *body* (everything except Cancel/Save).
 * Keeps the ModalDialog button bar on-screen on short monitors.
 *
 * @param {number} screenHeightPx
 * @param {object} [opts]
 * @returns {number}
 */
function dialogBodyMaxHeight(screenHeightPx, opts) {
  opts = opts || {};
  var button = Number(opts.buttonBarHeight);
  if (!Number.isFinite(button)) button = DIALOG_CONTENT.buttonBarHeight;
  var margin = Number(opts.dialogMargin);
  if (!Number.isFinite(margin)) margin = DIALOG_CONTENT.dialogMargin;
  var footer = Number(opts.footerHintHeight);
  if (!Number.isFinite(footer)) footer = DIALOG_CONTENT.footerHintHeight;
  var minBody = Number(opts.minBodyHeight);
  if (!Number.isFinite(minBody)) minBody = DIALOG_CONTENT.minBodyHeight;
  var h = Number(screenHeightPx);
  if (!Number.isFinite(h) || h <= 0) h = 900;
  var max = Math.floor(h - button - margin - footer);
  return Math.max(minBody, max);
}

/**
 * Content-textarea viewport budget: body max minus meta fields.
 * @param {number} screenHeightPx
 * @param {object} [opts]
 * @returns {number}
 */
function dialogViewportBudget(screenHeightPx, opts) {
  opts = opts || {};
  var minView = Number(opts.minViewport);
  if (!Number.isFinite(minView)) minView = DIALOG_CONTENT.minViewport;
  var absMax = Number(opts.absMaxViewport);
  if (!Number.isFinite(absMax)) absMax = DIALOG_CONTENT.maxViewport;
  var meta = Number(opts.metaChromeHeight);
  if (!Number.isFinite(meta)) {
    // Back-compat: chromeHeight meant "everything except content viewport".
    var legacy = Number(opts.chromeHeight);
    if (Number.isFinite(legacy)) {
      meta = Math.max(
        0,
        legacy - DIALOG_CONTENT.buttonBarHeight - DIALOG_CONTENT.dialogMargin
      );
    } else {
      meta = DIALOG_CONTENT.metaChromeHeight;
    }
  }
  var bodyMax = dialogBodyMaxHeight(screenHeightPx, opts);
  var budget = Math.floor(bodyMax - meta);
  return Math.max(minView, Math.min(absMax, budget));
}

/**
 * True when body + buttons + margin fit on the monitor (Save reachable).
 * @param {number} screenHeightPx
 * @param {number} [bodyHeightPx] - defaults to dialogBodyMaxHeight(screen)
 * @param {object} [opts]
 * @returns {boolean}
 */
function dialogSaveBarFitsOnScreen(screenHeightPx, bodyHeightPx, opts) {
  opts = opts || {};
  var h = Number(screenHeightPx);
  if (!Number.isFinite(h) || h <= 0) h = 900;
  var body = Number(bodyHeightPx);
  if (!Number.isFinite(body)) body = dialogBodyMaxHeight(h, opts);
  var button = Number(opts.buttonBarHeight);
  if (!Number.isFinite(button)) button = DIALOG_CONTENT.buttonBarHeight;
  var margin = Number(opts.dialogMargin);
  if (!Number.isFinite(margin)) margin = DIALOG_CONTENT.dialogMargin;
  var footer = Number(opts.footerHintHeight);
  if (!Number.isFinite(footer)) footer = DIALOG_CONTENT.footerHintHeight;
  return body + button + margin + footer <= h + 0.5;
}

/**
 * Dialog width + viewport budget from screen / desklet panel width.
 * @param {number} screenWidthPx
 * @param {number} screenHeightPx
 * @param {object} [opts]
 * @returns {{ dialogWidth: number, maxViewport: number, minViewport: number }}
 */
/**
 * Pick the monitor that should drive dialog geometry.
 * Prefer the desklet's monitor (multi-monitor: primary height must NOT win).
 *
 * @param {{x:number,y:number,width:number,height:number}[]} monitors
 * @param {{x:number,y:number}} point - desklet (or pointer) position
 * @param {{x:number,y:number,width:number,height:number}|null} [primary]
 * @returns {{x:number,y:number,width:number,height:number}|null}
 */
function monitorForPoint(monitors, point, primary) {
  var list = Array.isArray(monitors) ? monitors : [];
  var px = Number(point && point.x);
  var py = Number(point && point.y);
  if (Number.isFinite(px) && Number.isFinite(py)) {
    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      if (!m) continue;
      var mx = Number(m.x);
      var my = Number(m.y);
      var mw = Number(m.width);
      var mh = Number(m.height);
      if (![mx, my, mw, mh].every(Number.isFinite) || mw <= 0 || mh <= 0) continue;
      if (px >= mx && px < mx + mw && py >= my && py < my + mh) return m;
    }
  }
  if (primary && Number.isFinite(Number(primary.width)) && Number.isFinite(Number(primary.height))) {
    return primary;
  }
  return list.length ? list[0] : null;
}

function dialogLayoutContext(screenWidthPx, screenHeightPx, opts) {
  opts = opts || {};
  var panelW = Number(opts.panelWidth);
  var screenW = Number(screenWidthPx);
  if (!Number.isFinite(screenW) || screenW <= 0) screenW = 1920;
  var fromPanel = Number.isFinite(panelW) && panelW > 0 ? panelW : 0;
  var fromScreen = Math.floor(screenW * 0.42);
  var targetW = Math.max(fromPanel, fromScreen, DIALOG_CONTENT.minDialogWidth);
  var dialogWidth = Math.max(
    DIALOG_CONTENT.minDialogWidth,
    Math.min(DIALOG_CONTENT.maxDialogWidth, Math.floor(targetW))
  );
  return {
    dialogWidth: dialogWidth,
    maxViewport: dialogViewportBudget(screenHeightPx, opts),
    minViewport: DIALOG_CONTENT.minViewport,
    bodyMaxHeight: dialogBodyMaxHeight(screenHeightPx, opts),
    screenHeight: Number(screenHeightPx) || 0,
    screenWidth: screenW,
  };
}

/**
 * Dialog content textarea metrics.
 * Empty prompts get a modest starter height (emptyViewport) — never a maxViewport cavern.
 * Short prompts shrink-wrap. Long prompts grow entry to full text; viewport caps for scroll.
 *
 * CRITICAL: never couple this to desklet list_height, and never feed Pango.SCALE
 * into ClutterActor.set_size (pixels only).
 *
 * @param {number} preferredTextHeightPx - from ClutterText.get_preferred_height
 * @param {object} [opts]
 * @returns {{ viewportHeight: number, entryHeight: number, textWidth: number, innerWidth: number, needsScroll: boolean }}
 */
function dialogContentMetrics(preferredTextHeightPx, opts) {
  opts = opts || {};
  var minView = Number(opts.minViewport);
  var maxView = Number(opts.maxViewport);
  var minEntry = Number(opts.minEntry);
  var pad = Number(opts.pad);
  var dialogW = Number(opts.dialogWidth);
  var emptyView = Number(opts.emptyViewport);
  if (!Number.isFinite(minView)) minView = DIALOG_CONTENT.minViewport;
  if (!Number.isFinite(maxView)) maxView = DIALOG_CONTENT.maxViewport;
  if (!Number.isFinite(minEntry)) minEntry = DIALOG_CONTENT.minEntry;
  if (!Number.isFinite(pad)) pad = DIALOG_CONTENT.pad;
  if (!Number.isFinite(dialogW)) dialogW = DIALOG_CONTENT.minDialogWidth;
  if (!Number.isFinite(emptyView)) emptyView = DIALOG_CONTENT.emptyViewport;

  minView = Math.max(80, Math.floor(minView));
  maxView = Math.max(minView, Math.floor(maxView));
  minEntry = Math.max(40, Math.floor(minEntry));
  pad = Math.max(0, Math.floor(pad));
  emptyView = Math.max(minEntry, Math.min(maxView, Math.floor(emptyView)));

  var innerWidth = Math.max(
    DIALOG_CONTENT.minDialogWidth,
    Math.min(DIALOG_CONTENT.maxDialogWidth, Math.floor(dialogW))
  );
  var textWidth = Math.max(DIALOG_CONTENT.minTextWidth, innerWidth - DIALOG_CONTENT.textChromeX);

  var text = asStr(opts.text);
  var isEmpty = opts.isEmpty === true || text.length === 0;

  if (isEmpty) {
    // Match viewport to entry starter height — a taller ScrollView around a
    // short ClutterText looks like a huge unwritable textarea.
    var starter = Math.max(minEntry, Math.min(emptyView, maxView));
    return {
      viewportHeight: starter,
      entryHeight: starter,
      textWidth: textWidth,
      innerWidth: innerWidth,
      needsScroll: false,
    };
  }

  var pref = Number(preferredTextHeightPx);
  if (!Number.isFinite(pref) || pref < 0) pref = 0;
  pref = Math.floor(pref);
  var estimated = estimateTextHeight(text, textWidth, opts);
  var contentH = Math.max(pref, estimated);

  // Entry ALWAYS fits the full text. Never clamp to viewport (that clips content).
  var entryHeight = Math.max(minEntry, contentH + pad);
  var viewportHeight = Math.max(minView, Math.min(maxView, entryHeight));
  var needsScroll = entryHeight > viewportHeight + 1;

  return {
    viewportHeight: viewportHeight,
    entryHeight: entryHeight,
    textWidth: textWidth,
    innerWidth: innerWidth,
    needsScroll: needsScroll,
  };
}

/**
 * Pixel delta for forwarding wheel/touchpad scroll onto a ScrollView adjustment.
 * Pure helper so Clutter scroll-event wiring stays testable.
 *
 * @param {string} direction - "up"|"down"|"smooth"|"left"|"right"|other
 * @param {number} stepIncrement - adjustment.step_increment
 * @param {number} [smoothDy=0] - dy from SMOOTH scroll events
 * @returns {number} delta to add to adjustment.value (0 = ignore)
 */
function dialogScrollDelta(direction, stepIncrement, smoothDy) {
  var step = Number(stepIncrement);
  if (!Number.isFinite(step) || step <= 0) step = 40;
  var dir = asStr(direction).toLowerCase();
  if (dir === "up") return -step * 3;
  if (dir === "down") return step * 3;
  if (dir === "smooth") {
    var dy = Number(smoothDy);
    if (!Number.isFinite(dy) || dy === 0) return 0;
    return dy * step;
  }
  return 0;
}

/**
 * Clamp a scroll adjustment value into a valid range.
 * @param {number} value
 * @param {number} lower
 * @param {number} upper
 * @param {number} pageSize
 */
function clampScrollValue(value, lower, upper, pageSize) {
  var v = Number(value);
  var lo = Number(lower);
  var up = Number(upper);
  var page = Number(pageSize);
  if (!Number.isFinite(v)) v = 0;
  if (!Number.isFinite(lo)) lo = 0;
  if (!Number.isFinite(up)) up = 0;
  if (!Number.isFinite(page) || page < 0) page = 0;
  var max = Math.max(lo, up - page);
  if (v < lo) return lo;
  if (v > max) return max;
  return v;
}

/**
 * Explicit St.Adjustment config for the content ScrollView.
 * St.ScrollView sometimes leaves upper/page_size at 0 after we set child
 * heights via style — without upper, wheel handlers clamp to 0 and the
 * user can never reach the end of a long prompt.
 *
 * @param {number} entryHeightPx - full content height
 * @param {number} viewportHeightPx - visible viewport height
 * @param {number} [currentValue=0]
 * @returns {{ lower: number, upper: number, page_size: number, step_increment: number, page_increment: number, value: number, maxValue: number }}
 */
function scrollAdjustmentConfig(entryHeightPx, viewportHeightPx, currentValue) {
  var entry = Number(entryHeightPx);
  var view = Number(viewportHeightPx);
  if (!Number.isFinite(entry) || entry < 0) entry = 0;
  if (!Number.isFinite(view) || view <= 0) view = 1;
  entry = Math.floor(entry);
  view = Math.floor(view);
  var upper = Math.max(view, entry);
  var page = Math.min(view, upper);
  var maxValue = Math.max(0, upper - page);
  var value = clampScrollValue(currentValue, 0, upper, page);
  return {
    lower: 0,
    upper: upper,
    page_size: page,
    step_increment: 24,
    page_increment: Math.max(24, page - 24),
    value: value,
    maxValue: maxValue,
  };
}

/**
 * True when a scroll delta would move the adjustment (else propagate to parent).
 */
function scrollDeltaMoves(value, delta, lower, upper, pageSize) {
  var next = clampScrollValue(Number(value) + Number(delta), lower, upper, pageSize);
  return next !== clampScrollValue(value, lower, upper, pageSize);
}

/**
 * Responsive toolbar packing — same breakpoints as the original readable layout.
 * @returns {"one-row"|"two-row"|"stack"}
 */
function toolbarLayoutMode(panelWidth) {
  var w = clampPanelWidth(panelWidth);
  if (w >= 520) return "one-row";
  if (w >= 300) return "two-row";
  return "stack";
}

/** Canonical footer actions (order matters for packing). */
function toolbarButtons() {
  return [
    { id: "add", icon: "list-add-symbolic", style: "primary" },
    { id: "shortcuts", icon: "input-keyboard-symbolic", style: "shortcuts" },
    { id: "export", icon: "document-save-symbolic", style: "" },
    { id: "import", icon: "document-open-symbolic", style: "" },
    { id: "folder", icon: "folder-symbolic", style: "" },
  ];
}

/**
 * Pack buttons into rows so every label stays fully readable.
 * - one-row: all five across (wide desklets)
 * - two-row: Add+Shortcuts, then Export+Import+Folder
 * - stack: one full-width button per row (narrow)
 *
 * @param {string} mode
 * @returns {Array<{ id: string, buttons: Array }>}
 */
function toolbarRowsForMode(mode) {
  var btns = toolbarButtons();
  var m = asStr(mode).trim().toLowerCase();
  if (m === "one-row") {
    return [{ id: "all", buttons: btns.slice() }];
  }
  if (m === "stack") {
    return btns.map(function (b) {
      return { id: "row-" + b.id, buttons: [b] };
    });
  }
  // two-row (default / unknown)
  return [
    { id: "primary", buttons: [btns[0], btns[1]] },
    { id: "secondary", buttons: [btns[2], btns[3], btns[4]] },
  ];
}

/**
 * Blueprint for the current width. Remount destroys+recreates — never reparents.
 * @param {number} [panelWidth]
 */
function toolbarStructure(panelWidth) {
  var mode = toolbarLayoutMode(panelWidth);
  return {
    reparentSafe: true,
    remountStrategy: "destroy-and-recreate",
    mode: mode,
    rows: toolbarRowsForMode(mode),
  };
}

/**
 * Mount / remount plan. Same mode + existing rows ⇒ noop (no flicker).
 * Mode change ⇒ remount with fresh rows (caller destroys children first).
 *
 * @param {number|object} existingRowCountOrOpts
 * @param {string} [currentMode]
 * @param {string} [nextMode]
 */
function toolbarMountPlan(existingRowCountOrOpts, currentMode, nextMode) {
  var existing;
  var cur;
  var next;
  if (existingRowCountOrOpts && typeof existingRowCountOrOpts === "object") {
    existing = existingRowCountOrOpts.existingRowCount;
    cur = existingRowCountOrOpts.currentMode;
    next = existingRowCountOrOpts.nextMode;
  } else {
    existing = existingRowCountOrOpts;
    cur = currentMode;
    next = nextMode;
  }

  var n = Number(existing);
  if (!Number.isFinite(n) || n < 0) n = 0;
  n = Math.floor(n);

  var mode = asStr(next).trim().toLowerCase();
  if (mode !== "one-row" && mode !== "two-row" && mode !== "stack") {
    mode = "two-row";
  }
  var prev = asStr(cur).trim().toLowerCase();

  if (n > 0 && prev === mode) {
    return { op: "noop", reason: "mode-unchanged", mode: mode };
  }
  if (n > 0) {
    return {
      op: "remount",
      reason: "mode-changed",
      mode: mode,
      rows: toolbarRowsForMode(mode),
    };
  }
  return {
    op: "mount",
    reason: "initial-build",
    mode: mode,
    rows: toolbarRowsForMode(mode),
  };
}

/**
 * Max buttons allowed on any single toolbar row for a mode (readability guard).
 * @param {string} mode
 */
function toolbarMaxButtonsPerRow(mode) {
  var m = asStr(mode).trim().toLowerCase();
  if (m === "one-row") return 5;
  if (m === "stack") return 1;
  return 3; // two-row
}

/**
 * Decide whether a click copies immediately or opens the fill panel.
 * Default / undefined alwaysCopyRaw ⇒ copy raw (never trap the user in a form).
 * @param {string} content
 * @param {boolean} [alwaysCopyRaw]
 * @returns {{ action: "copy"|"fill", text: string|null, vars: string[] }}
 */
function resolveCopyPlan(content, alwaysCopyRaw) {
  var text = asStr(content);
  if (alwaysCopyRaw !== false) {
    return { action: "copy", text: text, vars: [] };
  }
  var vars = extractTemplateVars(text);
  if (!vars.length) {
    return { action: "copy", text: text, vars: [] };
  }
  return { action: "fill", text: null, vars: vars };
}

/**
 * Produce clipboard text after an optional fill-in step.
 * @param {string} content
 * @param {Object<string,string>|null} values
 * @param {boolean} raw
 */
function materializeCopyText(content, values, raw) {
  if (raw) return asStr(content);
  return applyTemplate(asStr(content), values || {});
}

function formatHotkeyLabel(slot, superLabel) {
  slot = normalizeHotkeySlot(slot);
  if (!slot) return "";
  var head = superLabel || "Super";
  return head + "+Ctrl+" + slot;
}

/** Short overview badge; full combo belongs in a tooltip via formatHotkeyLabel. */
function formatHotkeyCompact(slot) {
  slot = normalizeHotkeySlot(slot);
  if (!slot) return "";
  return "#" + slot;
}

function filterAndSortPrompts(prompts, opts) {
  opts = opts || {};
  var items = (prompts || []).slice();
  var favoritesOnly = !!opts.favoritesOnly;
  var archivedOnly = !!opts.archivedOnly;
  var categoryFilter = opts.categoryFilter || "all";
  var searchQuery = asStr(opts.searchQuery).trim().toLowerCase();
  var mode = opts.sortMode || "recent";

  items = items.filter(function (p) {
    return archivedOnly ? !!p.archived : !p.archived;
  });

  if (favoritesOnly) {
    items = items.filter(function (p) {
      return p.favorite;
    });
  } else if (categoryFilter !== "all") {
    items = items.filter(function (p) {
      return p.category === categoryFilter;
    });
  }

  var tagFilter = asStr(opts.tagFilter).trim().toLowerCase();
  if (tagFilter) {
    items = items.filter(function (p) {
      var ts = Array.isArray(p.tags) ? p.tags : [];
      for (var ti = 0; ti < ts.length; ti++) {
        if (asStr(ts[ti]).trim().toLowerCase() === tagFilter) return true;
      }
      return false;
    });
  }

  if (searchQuery) {
    items = items.filter(function (p) {
      return [p.title, p.category, p.content, p.notes, tagsToString(p.tags)]
        .join(" ")
        .toLowerCase()
        .indexOf(searchQuery) !== -1;
    });
  }

  items.sort(function (a, b) {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (mode === "title") return asStr(a.title).localeCompare(asStr(b.title));
    if (mode === "category") {
      var c = asStr(a.category).localeCompare(asStr(b.category));
      return c !== 0 ? c : asStr(a.title).localeCompare(asStr(b.title));
    }
    if (mode === "uses") {
      var d = (b.useCount || 0) - (a.useCount || 0);
      return d !== 0 ? d : asStr(a.title).localeCompare(asStr(b.title));
    }
    var at = a.lastUsedAt || a.updatedAt || a.createdAt || "";
    var bt = b.lastUsedAt || b.updatedAt || b.createdAt || "";
    return bt.localeCompare(at);
  });

  return items;
}

function uniqueCategories(prompts, opts) {
  opts = opts || {};
  var includeArchived = !!opts.includeArchived;
  var set = {};
  var list = prompts || [];
  for (var i = 0; i < list.length; i++) {
    var p = list[i];
    if (!p) continue;
    if (!includeArchived && p.archived) continue;
    if (p.category) set[p.category] = true;
  }
  return Object.keys(set).sort(function (a, b) {
    return a.localeCompare(b);
  });
}

/**
 * Split categories into a short visible chip list and an overflow list for a ⋯ menu.
 * Keeps the selected category among the visible chips when possible.
 * @param {string[]} categories
 * @param {string} selectedCategory - current category filter, or "" / "all"
 * @param {number} maxVisible
 * @returns {{ visible: string[], overflow: string[] }}
 */
function partitionCategoryChips(categories, selectedCategory, maxVisible) {
  var max = Number(maxVisible);
  if (!Number.isFinite(max) || max < 0) max = 3;
  max = Math.floor(max);

  var cats = Array.isArray(categories) ? categories.slice() : [];
  var selected = asStr(selectedCategory).trim();
  if (!selected || selected === "all") selected = "";

  var visible = [];
  var used = {};

  if (selected) {
    for (var i = 0; i < cats.length; i++) {
      if (cats[i] === selected) {
        visible.push(selected);
        used[selected] = true;
        break;
      }
    }
  }

  for (var j = 0; j < cats.length; j++) {
    var c = cats[j];
    if (used[c]) continue;
    if (visible.length < max) {
      visible.push(c);
      used[c] = true;
    }
  }

  var overflow = [];
  for (var k = 0; k < cats.length; k++) {
    if (!used[cats[k]]) overflow.push(cats[k]);
  }

  return { visible: visible, overflow: overflow };
}

/**
 * Resolve the configured startup filter.
 * @param {string} mode - "all" | "favorites" | "category"
 * @param {string} categoryName - used when mode === "category"
 * @param {string[]} [knownCategories] - for case-insensitive match
 * @returns {{ favoritesOnly: boolean, categoryFilter: string }}
 */
function resolveDefaultFilter(mode, categoryName, knownCategories) {
  var m = asStr(mode).trim().toLowerCase();
  if (m === "favorites" || m === "favourite" || m === "favourites" || m === "fav") {
    return { favoritesOnly: true, categoryFilter: "all" };
  }
  if (m === "category") {
    var wanted = asStr(categoryName).trim();
    if (!wanted) return { favoritesOnly: false, categoryFilter: "all" };
    var cats = knownCategories || [];
    for (var i = 0; i < cats.length; i++) {
      if (cats[i].toLowerCase() === wanted.toLowerCase()) {
        return { favoritesOnly: false, categoryFilter: cats[i] };
      }
    }
    return { favoritesOnly: false, categoryFilter: wanted };
  }
  return { favoritesOnly: false, categoryFilter: "all" };
}

/**
 * Count tag occurrences across prompts (exact, case-sensitive tags as stored).
 */
function tagCounts(prompts, opts) {
  opts = opts || {};
  var includeArchived = !!opts.includeArchived;
  var counts = {};
  var list = prompts || [];
  for (var i = 0; i < list.length; i++) {
    var p = list[i];
    if (!p) continue;
    if (!includeArchived && p.archived) continue;
    var ts = Array.isArray(p.tags) ? p.tags : [];
    for (var j = 0; j < ts.length; j++) {
      var t = asStr(ts[j]).trim();
      if (!t) continue;
      counts[t] = (counts[t] || 0) + 1;
    }
  }
  return counts;
}

/**
 * Tags sorted by frequency (desc), ties alphabetical. Optional max truncation.
 */
function topTags(prompts, max, opts) {
  // Back-compat: (prompts, max) or (prompts, max, opts)
  var counts = tagCounts(prompts, opts || {});
  var tags = Object.keys(counts);
  tags.sort(function (a, b) {
    var d = counts[b] - counts[a];
    return d !== 0 ? d : a.localeCompare(b);
  });
  var m = Number(max);
  if (Number.isFinite(m) && m >= 0) return tags.slice(0, Math.floor(m));
  return tags;
}

/**
 * Apply a list-filter chip selection.
 * @param {{ type: string, category?: string }} selection
 * @returns {{ favoritesOnly: boolean, categoryFilter: string, archivedOnly?: boolean }}
 */
function selectListFilter(selection, currentState) {
  var sel = selection && typeof selection === "object" ? selection : {};
  var cur = currentState && typeof currentState === "object" ? currentState : {};
  var curTag = asStr(cur.tagFilter).trim();
  var type = asStr(sel.type).trim().toLowerCase();
  if (type === "archived") {
    // Toggle back to All when already in archived view.
    if (cur.archivedOnly) return { favoritesOnly: false, categoryFilter: "all" };
    return { favoritesOnly: false, categoryFilter: "all", archivedOnly: true };
  }
  if (type === "tag") {
    var t = asStr(sel.tag).trim();
    var nextTag = t && t.toLowerCase() !== curTag.toLowerCase() ? t : "";
    var out = {
      favoritesOnly: !!cur.favoritesOnly && !cur.archivedOnly,
      categoryFilter: asStr(cur.categoryFilter) || "all",
      archivedOnly: !!cur.archivedOnly,
    };
    if (nextTag) out.tagFilter = nextTag;
    return out;
  }
  if (type === "favorites" || type === "favourite" || type === "favourites") {
    var fav = { favoritesOnly: true, categoryFilter: "all" };
    if (curTag) fav.tagFilter = curTag;
    return fav;
  }
  if (type === "category") {
    var cat = asStr(sel.category).trim();
    if (!cat) return { favoritesOnly: false, categoryFilter: "all" };
    var c = { favoritesOnly: false, categoryFilter: cat };
    if (curTag) c.tagFilter = curTag;
    return c;
  }
  return { favoritesOnly: false, categoryFilter: "all" };
}

function listFilterEquals(a, b) {
  a = a || {};
  b = b || {};
  return (
    !!a.favoritesOnly === !!b.favoritesOnly &&
    !!a.archivedOnly === !!b.archivedOnly &&
    asStr(a.categoryFilter) === asStr(b.categoryFilter) &&
    asStr(a.tagFilter) === asStr(b.tagFilter)
  );
}

function listFilterSignature(state) {
  state = state || {};
  var base;
  if (state.archivedOnly) {
    base = "archived";
  } else if (state.favoritesOnly) {
    base = "favorites";
  } else {
    var cat = asStr(state.categoryFilter);
    base = !cat || cat === "all" ? "all" : "category:" + cat;
  }
  var tag = asStr(state.tagFilter).trim();
  return tag ? base + "|tag:" + tag.toLowerCase() : base;
}

function previewText(content, maxLen) {
  maxLen = maxLen || 160;
  var s = asStr(content).replace(/\s+/g, " ").trim();
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

// GJS exports every top-level binding. Node gets an explicit surface.
var PvCore = {
  DATA_VERSION: DATA_VERSION,
  LIMITS: LIMITS,
  STORE_LIMITS: STORE_LIMITS,
  ROW_CHROME_PX: ROW_CHROME_PX,
  PANEL: PANEL,
  DIALOG_CONTENT: DIALOG_CONTENT,
  asStr: asStr,
  clampStr: clampStr,
  asIso: asIso,
  asCount: asCount,
  normalizeHotkeySlot: normalizeHotkeySlot,
  isPlainObject: isPlainObject,
  normalizeTags: normalizeTags,
  tagsToString: tagsToString,
  extractTemplateVars: extractTemplateVars,
  applyTemplate: applyTemplate,
  sanitizePrompt: sanitizePrompt,
  uniquifyPromptIds: uniquifyPromptIds,
  sanitizePromptList: sanitizePromptList,
  shouldSeedSamples: shouldSeedSamples,
  countRecoverableVaultJson: countRecoverableVaultJson,
  shouldTrapTab: shouldTrapTab,
  dedupeHotkeySlots: dedupeHotkeySlots,
  assignHotkeySlot: assignHotkeySlot,
  buildPromptCommit: buildPromptCommit,
  parsePromptsPayload: parsePromptsPayload,
  mergePromptsById: mergePromptsById,
  mergeUsageFromDisk: mergeUsageFromDisk,
  mergeForWrite: mergeForWrite,
  LOCK: LOCK,
  shouldWriteAfterLockAttempt: shouldWriteAfterLockAttempt,
  shouldStealStaleLock: shouldStealStaleLock,
  isSafePromptId: isSafePromptId,
  isSafeTemplateVar: isSafeTemplateVar,
  isUsableDataDirPath: isUsableDataDirPath,
  exceedsStoreLimits: exceedsStoreLimits,
  clampPanelWidth: clampPanelWidth,
  clampListHeight: clampListHeight,
  innerContentWidth: innerContentWidth,
  titleWrapWidth: titleWrapWidth,
  estimateTextHeight: estimateTextHeight,
  dialogViewportBudget: dialogViewportBudget,
  dialogBodyMaxHeight: dialogBodyMaxHeight,
  dialogSaveBarFitsOnScreen: dialogSaveBarFitsOnScreen,
  dialogMetaChromeHeight: dialogMetaChromeHeight,
  responsiveDialogLayout: responsiveDialogLayout,
  monitorForPoint: monitorForPoint,
  dialogLayoutContext: dialogLayoutContext,
  dialogContentMetrics: dialogContentMetrics,
  dialogScrollDelta: dialogScrollDelta,
  clampScrollValue: clampScrollValue,
  scrollAdjustmentConfig: scrollAdjustmentConfig,
  scrollDeltaMoves: scrollDeltaMoves,
  toolbarLayoutMode: toolbarLayoutMode,
  toolbarButtons: toolbarButtons,
  toolbarRowsForMode: toolbarRowsForMode,
  toolbarStructure: toolbarStructure,
  toolbarMountPlan: toolbarMountPlan,
  toolbarMaxButtonsPerRow: toolbarMaxButtonsPerRow,
  resolveCopyPlan: resolveCopyPlan,
  materializeCopyText: materializeCopyText,
  formatHotkeyLabel: formatHotkeyLabel,
  formatHotkeyCompact: formatHotkeyCompact,
  filterAndSortPrompts: filterAndSortPrompts,
  uniqueCategories: uniqueCategories,
  partitionCategoryChips: partitionCategoryChips,
  resolveDefaultFilter: resolveDefaultFilter,
  selectListFilter: selectListFilter,
  listFilterEquals: listFilterEquals,
  listFilterSignature: listFilterSignature,
  tagCounts: tagCounts,
  topTags: topTags,
  previewText: previewText,
};

/* Stryker disable all: Node/CJS export shim — not domain logic */
if (typeof module !== "undefined" && module.exports) {
  module.exports = PvCore;
}
/* Stryker restore all */
/* pv-cache-bust: 1.10.0-hug-entry */
