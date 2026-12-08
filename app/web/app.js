/* Prompt Vault Web UI — talks only to the local Python bridge. */
(function () {
  "use strict";

  const state = {
    query: "",
    favoritesOnly: false,
    archivedOnly: false,
    category: "",
    categories: [],
    archivedTotal: 0,
    keyAssignments: [],
    sortMode: localStorage.getItem("prompt-vault.sortMode") || "recent",
    theme: localStorage.getItem("prompt-vault.theme") || "dark",
    editing: null,
    slot: 0,
    pendingDeleteId: null,
    busy: false,
  };

  const el = {
    list: document.getElementById("list"),
    status: document.getElementById("status"),
    search: document.getElementById("search"),
    filterAll: document.getElementById("filter-all"),
    filterFav: document.getElementById("filter-fav"),
    filterArchived: document.getElementById("filter-archived"),
    archivedCount: document.getElementById("archived-count"),
    filtersCats: document.getElementById("filters-cats"),
    filtersCatsWrap: document.getElementById("filters-cats-wrap"),
    filterHint: document.getElementById("filter-hint"),
    sortMode: document.getElementById("sort-mode"),
    btnNew: document.getElementById("btn-new"),
    btnBackup: document.getElementById("btn-backup"),
    btnImport: document.getElementById("btn-import"),
    btnShortcuts: document.getElementById("btn-shortcuts"),
    btnTheme: document.getElementById("btn-theme"),
    keysBanner: document.getElementById("keys-banner"),
    keysBannerText: document.getElementById("keys-banner-text"),
    btnEnableKeys: document.getElementById("btn-enable-keys"),
    btnDismissKeys: document.getElementById("btn-dismiss-keys"),
    keysSheet: document.getElementById("keys-sheet"),
    keysBackdrop: document.getElementById("keys-backdrop"),
    keysClose: document.getElementById("keys-close"),
    keysDone: document.getElementById("keys-done"),
    keysSetup: document.getElementById("keys-setup"),
    keysList: document.getElementById("keys-list"),
    keysStatus: document.getElementById("keys-status"),
    editor: document.getElementById("editor"),
    editorBackdrop: document.getElementById("editor-backdrop"),
    editorTitle: document.getElementById("editor-title"),
    editorError: document.getElementById("editor-error"),
    fieldContent: document.getElementById("field-content"),
    fieldTitle: document.getElementById("field-title"),
    fieldCategory: document.getElementById("field-category"),
    fieldTags: document.getElementById("field-tags"),
    fieldNotes: document.getElementById("field-notes"),
    slotGroup: document.getElementById("slot-group"),
    editorSave: document.getElementById("editor-save"),
    editorCancel: document.getElementById("editor-cancel"),
    editorClose: document.getElementById("editor-close"),
    confirm: document.getElementById("confirm"),
    confirmBackdrop: document.getElementById("confirm-backdrop"),
    confirmText: document.getElementById("confirm-text"),
    confirmOk: document.getElementById("confirm-ok"),
    confirmCancel: document.getElementById("confirm-cancel"),
  };

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function setStatus(text, kind) {
    el.status.textContent = text || "";
    el.status.classList.remove("ok", "error");
    if (kind) el.status.classList.add(kind);
  }

  function applySortSelect() {
    if (!el.sortMode) return;
    const allowed = { recent: 1, title: 1, category: 1, uses: 1 };
    if (!allowed[state.sortMode]) state.sortMode = "recent";
    el.sortMode.value = state.sortMode;
  }

  function applyTheme() {
    document.documentElement.setAttribute("data-theme", state.theme);
    el.btnTheme.textContent = state.theme === "dark" ? "Light" : "Dark";
    el.btnTheme.setAttribute(
      "aria-label",
      state.theme === "dark" ? "Switch to light appearance" : "Switch to dark appearance"
    );
    localStorage.setItem("prompt-vault.theme", state.theme);
  }

  function callHost(payload) {
    return new Promise(function (resolve, reject) {
      const id = "cb_" + Math.random().toString(36).slice(2);
      const timer = setTimeout(function () {
        delete window[id];
        reject(new Error("Host timed out"));
      }, 20000);
      window[id] = function (result) {
        clearTimeout(timer);
        delete window[id];
        resolve(result);
      };
      const message = Object.assign({ callback: id }, payload);
      if (
        window.webkit &&
        window.webkit.messageHandlers &&
        window.webkit.messageHandlers.vault
      ) {
        window.webkit.messageHandlers.vault.postMessage(message);
      } else if (typeof window.__promptVaultMock === "function") {
        Promise.resolve(window.__promptVaultMock(message)).then(window[id]);
      } else {
        clearTimeout(timer);
        delete window[id];
        reject(new Error("Bridge unavailable"));
      }
    });
  }

  async function api(op, fields) {
    const lightweight = op === "list" || op === "shortcut_status" || op === "ping";
    if (state.busy && !lightweight) return null;
    if (!lightweight) state.busy = true;
    try {
      const result = await callHost(Object.assign({ op: op }, fields || {}));
      if (!result || result.ok === false) {
        if (result && result.code === "cancelled") {
          setStatus((result.error) || "Cancelled.", "");
          return null;
        }
        setStatus((result && result.error) || "Something went wrong.", "error");
        return null;
      }
      return result.data;
    } catch (err) {
      setStatus(String(err.message || err), "error");
      return null;
    } finally {
      if (!lightweight) state.busy = false;
    }
  }

  function hideKeysBanner() {
    if (el.keysBanner) el.keysBanner.hidden = true;
  }

  function showKeysBanner(text, canEnable) {
    if (!el.keysBanner) return;
    if (el.keysBannerText) el.keysBannerText.textContent = text;
    if (el.btnEnableKeys) el.btnEnableKeys.hidden = !canEnable;
    if (el.btnDismissKeys) el.btnDismissKeys.hidden = false;
    el.keysBanner.hidden = false;
  }

  function markPasteKeysReady(message) {
    hideKeysBanner();
    if (el.btnShortcuts) {
      el.btnShortcuts.textContent = "Paste keys ✓";
      el.btnShortcuts.setAttribute(
        "aria-label",
        "Paste keys are on: Super+Ctrl+1 to 9"
      );
      el.btnShortcuts.title = "Paste keys are on (Super+Ctrl+1–9)";
    }
    if (message) setStatus(message, "ok");
  }

  async function syncPasteKeys(opts) {
    opts = opts || {};
    const status = await api("shortcut_status");
    if (!status) return null;
    if (status.ready) {
      markPasteKeysReady(opts.announce ? status.message || "Paste keys are on." : "");
      if (!opts.announce) {
        // Keep status line clean on quiet boot when already configured.
        if (el.btnShortcuts) {
          el.btnShortcuts.textContent = "Paste keys ✓";
          el.btnShortcuts.setAttribute(
            "aria-label",
            "Paste keys are on: Super+Ctrl+1 to 9"
          );
        }
        hideKeysBanner();
      }
      return status;
    }
    if (status.canInstall && opts.auto) {
      const data = await api("ensure_shortcuts");
      if (data && data.ready) {
        markPasteKeysReady(data.message);
        return data;
      }
    }
    if (localStorage.getItem("prompt-vault.keysBannerDismissed") === "1" && !opts.forceBanner) {
      if (el.btnShortcuts) el.btnShortcuts.textContent = "Paste keys";
      return status;
    }
    if (!status.cinnamon) {
      showKeysBanner(
        "Paste keys need Linux Mint with the Cinnamon desktop. This desktop can’t register them.",
        false
      );
    } else if (!status.helpersOk) {
      showKeysBanner("Almost there — run ./install.sh once, then tap Turn on.", true);
    } else {
      showKeysBanner(
        "One tap. Then Super+Ctrl+1–9 pastes a prompt into any app — even when this window is closed.",
        true
      );
    }
    if (el.btnShortcuts) el.btnShortcuts.textContent = "Paste keys";
    return status;
  }

  function renderSlots() {
    el.slotGroup.innerHTML = "";
    const opts = [{ v: 0, label: "Off" }].concat(
      [1, 2, 3, 4, 5, 6, 7, 8, 9].map(function (n) {
        return { v: n, label: String(n) };
      })
    );
    opts.forEach(function (opt) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "slot" + (state.slot === opt.v ? " active" : "");
      btn.textContent = opt.label;
      btn.setAttribute("aria-pressed", state.slot === opt.v ? "true" : "false");
      btn.setAttribute("aria-label", "Paste key " + opt.label);
      btn.addEventListener("click", function () {
        state.slot = opt.v;
        renderSlots();
      });
      el.slotGroup.appendChild(btn);
    });
  }

  function emptyState(hasFilter) {
    const wrap = document.createElement("div");
    wrap.className = "empty";
    if (state.archivedOnly) {
      wrap.innerHTML =
        "<h2>" +
        (state.query.trim() ? "No archived match" : "Archive is empty") +
        "</h2><p>" +
        (state.query.trim()
          ? "Try a different search, or go back to All."
          : "When you archive a prompt, it leaves the main list but stays here so you can bring it back anytime.") +
        '</p><button type="button" class="btn btn-primary" data-action="show-all">Back to All</button>';
      return wrap;
    }
    wrap.innerHTML =
      "<h2>" +
      (hasFilter ? "Nothing matches" : "No prompts yet") +
      "</h2><p>" +
      (hasFilter
        ? "Try All, clear the search, or pick another category."
        : "Tap + New — write a prompt, save, done.") +
      '</p><button type="button" class="btn btn-primary" data-action="new">+ New prompt</button>';
    return wrap;
  }

  function updateFilterHint() {
    if (!el.filterHint) return;
    if (state.archivedOnly) {
      el.filterHint.textContent = "Superseded prompts — out of the way, still kept safe";
    } else if (state.favoritesOnly) {
      el.filterHint.textContent = "Only starred prompts";
    } else if (state.category) {
      el.filterHint.textContent = "Category: " + state.category;
    } else {
      el.filterHint.textContent = "Everything in your vault";
    }
  }

  function syncPrimaryChips() {
    const allOn = !state.favoritesOnly && !state.archivedOnly && !state.category;
    const favOn = state.favoritesOnly && !state.archivedOnly;
    const archOn = state.archivedOnly;
    el.filterAll.classList.toggle("chip-active", allOn);
    el.filterFav.classList.toggle("chip-active", favOn);
    el.filterArchived.classList.toggle("chip-active", archOn);
    el.filterAll.setAttribute("aria-pressed", allOn ? "true" : "false");
    el.filterFav.setAttribute("aria-pressed", favOn ? "true" : "false");
    el.filterArchived.setAttribute("aria-pressed", archOn ? "true" : "false");
    if (el.archivedCount) {
      const n = Number(state.archivedTotal) || 0;
      el.archivedCount.textContent = n ? String(n) : "";
      el.archivedCount.hidden = !n;
    }
    if (el.filtersCatsWrap) {
      el.filtersCatsWrap.hidden = archOn || !state.categories.length;
    }
    updateFilterHint();
  }

  function renderCategoryChips(categories, rows) {
    const list =
      rows && rows.length
        ? rows
        : (categories || []).map(function (name) {
            return { name: name, count: null };
          });
    state.categories = list.map(function (r) {
      return typeof r === "string" ? r : r.name;
    });
    el.filtersCats.innerHTML = "";
    if (!list.length) {
      if (el.filtersCatsWrap) el.filtersCatsWrap.hidden = true;
      el.filtersCats.hidden = true;
      return;
    }
    if (el.filtersCatsWrap) el.filtersCatsWrap.hidden = false;
    el.filtersCats.hidden = false;
    list.forEach(function (row) {
      const cat = typeof row === "string" ? row : row.name;
      const count = typeof row === "string" ? null : row.count;
      const btn = document.createElement("button");
      btn.type = "button";
      const active = !state.favoritesOnly && state.category === cat;
      btn.className = "chip chip-cat" + (active ? " chip-active" : "");
      btn.setAttribute("aria-pressed", active ? "true" : "false");
      btn.setAttribute("aria-label", "Category " + cat + (count != null ? ", " + count + " prompts" : ""));
      const label = document.createElement("span");
      label.textContent = cat;
      btn.appendChild(label);
      if (count != null) {
        const badge = document.createElement("span");
        badge.className = "chip-count";
        badge.textContent = String(count);
        badge.setAttribute("aria-hidden", "true");
        btn.appendChild(badge);
      }
      btn.addEventListener("click", function () {
        // Second tap on the active category returns to All (forgiving).
        if (!state.favoritesOnly && !state.archivedOnly && state.category === cat) {
          setFilterAll();
          return;
        }
        state.favoritesOnly = false;
        state.archivedOnly = false;
        state.category = cat;
        syncPrimaryChips();
        refresh();
      });
      el.filtersCats.appendChild(btn);
    });
  }

  function setFilterAll() {
    state.favoritesOnly = false;
    state.archivedOnly = false;
    state.category = "";
    syncPrimaryChips();
    refresh();
  }

  function setFilterFav() {
    state.favoritesOnly = true;
    state.archivedOnly = false;
    state.category = "";
    syncPrimaryChips();
    refresh();
  }

  function setFilterArchived() {
    state.archivedOnly = true;
    state.favoritesOnly = false;
    state.category = "";
    syncPrimaryChips();
    refresh();
  }

  function cardFor(p) {
    const card = document.createElement("article");
    card.className = "card" + (p.archived ? " card-archived" : "");
    card.dataset.id = p.id;

    const top = document.createElement("div");
    top.className = "card-top";
    const title = document.createElement("h3");
    title.className = "card-title";
    title.innerHTML =
      (p.favorite && !p.archived ? '<span class="star" aria-hidden="true">★</span>' : "") +
      escapeHtml(p.title || "Untitled");
    top.appendChild(title);
    if (p.archived) {
      const badge = document.createElement("span");
      badge.className = "badge badge-archived";
      badge.textContent = "Archived";
      badge.title = "This prompt is archived — out of the main list";
      top.appendChild(badge);
    } else if (p.hotkeySlot) {
      const badge = document.createElement("span");
      badge.className = "badge";
      badge.textContent = "Key " + p.hotkeySlot;
      badge.title = "Paste with Super+Ctrl+" + p.hotkeySlot;
      top.appendChild(badge);
    }
    card.appendChild(top);

    const meta = document.createElement("p");
    meta.className = "card-meta";
    meta.textContent = p.category || "General";
    card.appendChild(meta);

    const preview = (p.content || "").trim().replace(/\s+/g, " ");
    if (preview) {
      const pre = document.createElement("p");
      pre.className = "preview";
      pre.textContent = preview.length > 160 ? preview.slice(0, 159) + "…" : preview;
      card.appendChild(pre);
    }

    const actions = document.createElement("div");
    actions.className = "actions";
    if (p.archived) {
      actions.innerHTML =
        '<button type="button" class="btn btn-copy" data-action="copy" aria-label="Copy ' +
        escapeHtml(p.title || "prompt") +
        '">Copy</button>' +
        '<button type="button" class="btn btn-restore" data-action="restore" aria-label="Restore ' +
        escapeHtml(p.title || "prompt") +
        '">Restore</button>' +
        '<button type="button" class="btn btn-danger" data-action="delete" aria-label="Delete ' +
        escapeHtml(p.title || "prompt") +
        ' permanently">Delete</button>';
    } else {
      actions.innerHTML =
        '<button type="button" class="btn btn-copy" data-action="copy" aria-label="Copy ' +
        escapeHtml(p.title || "prompt") +
        '">Copy</button>' +
        '<button type="button" class="btn" data-action="edit" aria-label="Edit ' +
        escapeHtml(p.title || "prompt") +
        '">Edit</button>' +
        '<button type="button" class="btn btn-fav' +
        (p.favorite ? " on" : "") +
        '" data-action="fav" aria-label="' +
        (p.favorite ? "Remove favorite " : "Star ") +
        escapeHtml(p.title || "prompt") +
        '">' +
        (p.favorite ? "★" : "☆") +
        "</button>" +
        '<button type="button" class="btn btn-archive" data-action="archive" aria-label="Archive ' +
        escapeHtml(p.title || "prompt") +
        '">Archive</button>';
    }
    card.appendChild(actions);
    return card;
  }

  async function refresh() {
    const data = await api("list", {
      query: state.query,
      favoritesOnly: state.favoritesOnly,
      archivedOnly: state.archivedOnly,
      category: state.favoritesOnly || state.archivedOnly ? "" : state.category,
      sortMode: state.sortMode,
    });
    if (!data) return;

    state.archivedTotal = Number(data.archivedTotal) || 0;
    state.keyAssignments = Array.isArray(data.keyAssignments) ? data.keyAssignments : [];
    if (el.keysSheet && !el.keysSheet.hidden) renderKeys();

    // Stale category (last prompt in that category deleted) → fall back to All.
    if (data.categoryMissing && state.category && !state.archivedOnly) {
      state.category = "";
      syncPrimaryChips();
      return refresh();
    }

    renderCategoryChips(data.categories || [], data.categoryRows || null);
    syncPrimaryChips();

    el.list.innerHTML = "";
    const filtered =
      !!state.query.trim() || state.favoritesOnly || !!state.category || state.archivedOnly;
    if (!data.prompts.length) {
      el.list.appendChild(emptyState(filtered));
    } else {
      data.prompts.forEach(function (p) {
        el.list.appendChild(cardFor(p));
      });
    }
    if (!el.status.classList.contains("error") && !el.status.classList.contains("ok")) {
      var bits = [];
      if (state.archivedOnly) bits.push("Archived");
      else if (state.favoritesOnly) bits.push("Favorites");
      else if (state.category) bits.push(state.category);
      if (state.archivedOnly) {
        setStatus(
          state.archivedTotal
            ? data.prompts.length + " archived"
            : "Archive is empty"
        );
      } else {
        setStatus(
          data.total
            ? data.prompts.length +
                " shown · " +
                data.total +
                " total" +
                (bits.length ? " · " + bits.join(" · ") : "")
            : "No prompts yet — tap + New"
        );
      }
    }
  }

  function renderKeys() {
    if (!el.keysList) return;
    el.keysList.innerHTML = "";
    const rows =
      state.keyAssignments && state.keyAssignments.length
        ? state.keyAssignments
        : [1, 2, 3, 4, 5, 6, 7, 8, 9].map(function (n) {
            return { slot: n, id: null, title: null };
          });
    rows.forEach(function (row) {
      const item = document.createElement("div");
      item.className = "key-row" + (row.title ? "" : " is-empty");
      const combo = document.createElement("div");
      combo.className = "key-combo";
      combo.textContent = "Super+Ctrl+" + row.slot;
      const name = document.createElement("div");
      name.className = "key-name";
      name.textContent = row.title || "Not assigned";
      name.title = row.title || "No prompt assigned to this key";
      item.appendChild(combo);
      item.appendChild(name);
      el.keysList.appendChild(item);
    });
  }

  function openKeysSheet() {
    renderKeys();
    if (el.keysStatus) {
      el.keysStatus.textContent = "";
      el.keysStatus.className = "keys-status";
    }
    if (el.keysBackdrop) el.keysBackdrop.hidden = false;
    if (el.keysSheet) el.keysSheet.hidden = false;
    if (el.keysDone) el.keysDone.focus();
    syncPasteKeys({ announce: false }).then(function (status) {
      if (!el.keysStatus) return;
      if (status && status.ready) {
        el.keysStatus.textContent = "Paste keys are on.";
        el.keysStatus.className = "keys-status ok";
        if (el.keysSetup) el.keysSetup.textContent = "Paste keys are on ✓";
      } else if (status && !status.cinnamon) {
        el.keysStatus.textContent = "Needs Linux Mint / Cinnamon.";
        el.keysStatus.className = "keys-status";
        if (el.keysSetup) el.keysSetup.hidden = true;
      } else {
        el.keysStatus.textContent = "Paste keys are not turned on yet.";
        el.keysStatus.className = "keys-status";
        if (el.keysSetup) {
          el.keysSetup.hidden = false;
          el.keysSetup.textContent = "Turn on paste keys";
        }
      }
    });
  }

  function closeKeysSheet() {
    if (el.keysBackdrop) el.keysBackdrop.hidden = true;
    if (el.keysSheet) el.keysSheet.hidden = true;
    if (el.btnShortcuts) el.btnShortcuts.focus();
  }

  function openEditor(prompt) {
    state.editing = prompt || null;
    state.slot = prompt ? prompt.hotkeySlot || 0 : 0;
    el.editorTitle.textContent = prompt ? "Change prompt" : "New prompt";
    el.fieldContent.value = prompt ? prompt.content || "" : "";
    el.fieldTitle.value = prompt ? prompt.title || "" : "";
    el.fieldCategory.value = prompt ? prompt.category || "General" : "General";
    el.fieldTags.value = prompt && prompt.tags ? prompt.tags.join(", ") : "";
    el.fieldNotes.value = prompt ? prompt.notes || "" : "";
    el.editorError.hidden = true;
    renderSlots();
    el.editor.hidden = false;
    el.editorBackdrop.hidden = false;
    el.fieldContent.focus();
  }

  function closeEditor() {
    el.editor.hidden = true;
    el.editorBackdrop.hidden = true;
    state.editing = null;
  }

  function openConfirm(prompt) {
    state.pendingDeleteId = prompt.id;
    const name = "“" + (prompt.title || "Untitled") + "”";
    el.confirmText.textContent = prompt.archived
      ? "Delete " + name + " permanently? This can’t be undone (a Backup can still help)."
      : "Delete " + name + "? If you might need it later, cancel and use Archive instead. You can also restore from Backup.";
    el.confirmOk.textContent = prompt.archived ? "Delete permanently" : "Delete";
    el.confirm.hidden = false;
    el.confirmBackdrop.hidden = false;
    el.confirmOk.focus();
  }

  function closeConfirm() {
    el.confirm.hidden = true;
    el.confirmBackdrop.hidden = true;
    state.pendingDeleteId = null;
  }

  async function saveEditor() {
    const content = el.fieldContent.value;
    if (!content.trim()) {
      el.editorError.textContent = "Type your prompt text first.";
      el.editorError.hidden = false;
      el.fieldContent.focus();
      return;
    }
    el.editorError.hidden = true;
    const values = {
      id: state.editing ? state.editing.id : null,
      title: el.fieldTitle.value,
      content: content,
      category: el.fieldCategory.value || "General",
      tags: el.fieldTags.value,
      notes: el.fieldNotes.value,
      hotkeySlot: state.slot,
      favorite: state.editing ? !!state.editing.favorite : false,
      createdAt: state.editing ? state.editing.createdAt : null,
    };
    const data = await api("upsert", { values: values });
    if (!data) return;
    closeEditor();
    setStatus("Saved “" + (data.prompt && data.prompt.title) + "”.", "ok");
    await refresh();
  }

  el.list.addEventListener("click", async function (ev) {
    const btn = ev.target.closest("[data-action]");
    if (!btn) return;
    const action = btn.getAttribute("data-action");
    if (action === "new") {
      openEditor(null);
      return;
    }
    if (action === "show-all") {
      setFilterAll();
      return;
    }
    const card = btn.closest(".card");
    if (!card) return;
    const id = card.dataset.id;
    if (action === "copy") {
      const data = await api("copy", { id: id });
      if (data) {
        setStatus("Copied! Paste with Ctrl+V — “" + data.title + "”", "ok");
        await refresh();
      }
    } else if (action === "edit") {
      const data = await api("list", {
        query: "",
        favoritesOnly: false,
        archivedOnly: state.archivedOnly,
      });
      const prompt = data && data.prompts.find(function (p) {
        return p.id === id;
      });
      if (prompt) openEditor(prompt);
    } else if (action === "fav") {
      const data = await api("toggle_favorite", { id: id });
      if (data) {
        setStatus(data.prompt && data.prompt.favorite ? "Starred!" : "Unstarred.", "ok");
        await refresh();
      }
    } else if (action === "archive") {
      const data = await api("set_archived", { id: id, archived: true });
      if (data) {
        setStatus("Archived — out of the way. Its paste key was removed.", "ok");
        await refresh();
      }
    } else if (action === "restore") {
      const data = await api("set_archived", { id: id, archived: false });
      if (data) {
        setStatus("Restored to your vault.", "ok");
        await refresh();
      }
    } else if (action === "delete") {
      const title = card.querySelector(".card-title");
      openConfirm({
        id: id,
        title: title ? title.textContent.replace(/^★\s*/, "") : "prompt",
        archived: state.archivedOnly,
      });
    }
  });

  el.btnNew.addEventListener("click", function () {
    openEditor(null);
  });
  el.editorCancel.addEventListener("click", closeEditor);
  el.editorClose.addEventListener("click", closeEditor);
  el.editorBackdrop.addEventListener("click", closeEditor);
  el.editorSave.addEventListener("click", saveEditor);

  el.confirmCancel.addEventListener("click", closeConfirm);
  el.confirmBackdrop.addEventListener("click", closeConfirm);
  el.confirmOk.addEventListener("click", async function () {
    const id = state.pendingDeleteId;
    closeConfirm();
    if (!id) return;
    const data = await api("delete", { id: id });
    if (data) {
      setStatus("Deleted.", "ok");
      await refresh();
    }
  });

  el.filterAll.addEventListener("click", setFilterAll);
  el.filterFav.addEventListener("click", setFilterFav);
  el.filterArchived.addEventListener("click", setFilterArchived);

  if (el.sortMode) {
    el.sortMode.addEventListener("change", function () {
      state.sortMode = el.sortMode.value || "recent";
      localStorage.setItem("prompt-vault.sortMode", state.sortMode);
      refresh();
    });
  }

  let searchTimer = null;
  el.search.addEventListener("input", function () {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(function () {
      state.query = el.search.value;
      refresh();
    }, 120);
  });

  el.btnBackup.addEventListener("click", async function () {
    const data = await api("backup");
    if (data) setStatus("Backup saved: " + data.name, "ok");
  });
  el.btnImport.addEventListener("click", async function () {
    const data = await api("import_merge");
    if (data) {
      setStatus("Imported " + data.imported + " prompts.", "ok");
      await refresh();
    }
  });
  el.btnShortcuts.addEventListener("click", function () {
    openKeysSheet();
  });
  if (el.keysClose) el.keysClose.addEventListener("click", closeKeysSheet);
  if (el.keysDone) el.keysDone.addEventListener("click", closeKeysSheet);
  if (el.keysBackdrop) el.keysBackdrop.addEventListener("click", closeKeysSheet);
  if (el.keysSetup) {
    el.keysSetup.addEventListener("click", async function () {
      localStorage.removeItem("prompt-vault.keysBannerDismissed");
      const data = await api("ensure_shortcuts");
      if (data && data.ready) {
        markPasteKeysReady(data.message || "Paste keys ready.");
        if (el.keysStatus) {
          el.keysStatus.textContent = "Paste keys are on.";
          el.keysStatus.className = "keys-status ok";
        }
        el.keysSetup.textContent = "Paste keys are on ✓";
      } else {
        await syncPasteKeys({ forceBanner: true });
        if (el.keysStatus) {
          el.keysStatus.textContent = "Could not turn on paste keys. Try the button below after install.";
          el.keysStatus.className = "keys-status";
        }
      }
    });
  }
  if (el.btnEnableKeys) {
    el.btnEnableKeys.addEventListener("click", async function () {
      localStorage.removeItem("prompt-vault.keysBannerDismissed");
      const data = await api("ensure_shortcuts");
      if (data && data.ready) {
        markPasteKeysReady(data.message || "Paste keys ready.");
      } else {
        await syncPasteKeys({ forceBanner: true });
      }
    });
  }
  if (el.btnDismissKeys) {
    el.btnDismissKeys.addEventListener("click", function () {
      localStorage.setItem("prompt-vault.keysBannerDismissed", "1");
      hideKeysBanner();
    });
  }
  el.btnTheme.addEventListener("click", function () {
    state.theme = state.theme === "dark" ? "light" : "dark";
    applyTheme();
  });

  document.addEventListener("keydown", function (ev) {
    if (ev.key === "Escape") {
      if (!el.confirm.hidden) closeConfirm();
      else if (el.keysSheet && !el.keysSheet.hidden) closeKeysSheet();
      else if (!el.editor.hidden) closeEditor();
      return;
    }
    if (ev.ctrlKey || ev.metaKey) {
      if (ev.key === "n") {
        ev.preventDefault();
        openEditor(null);
      } else if (ev.key === "f") {
        ev.preventDefault();
        el.search.focus();
      } else if (ev.key === "s") {
        ev.preventDefault();
        el.btnBackup.click();
      }
    }
  });

  applyTheme();
  applySortSelect();
  renderSlots();
  refresh().then(function () {
    return syncPasteKeys({ auto: true });
  });
})();
