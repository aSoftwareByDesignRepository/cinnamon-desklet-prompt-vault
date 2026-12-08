/*
 * Prompt Vault — a Cinnamon desklet to store, search and copy reusable prompts.
 *
 * Copyright (C) 2026 Alexander Mäule <alex@software-by-design.de>
 * SPDX-License-Identifier: AGPL-3.0-or-later
 * https://software-by-design.de
 * https://www.linkedin.com/in/alexander-m%C3%A4ule-7788a7a/
 *
 * Design notes (verified against Cinnamon 6.0.4 / cjs on Linux Mint):
 *  - Desklet is an ES6 class and is safe to extend.
 *  - Add/edit uses a Cinnamon ModalDialog (proper layout, focus & scroll).
 *  - Template fill and search use inline panels.
 *
 *  KEYBOARD INPUT — the hard part for desklets:
 *  Desklets live on the desktop "stage" window which normally never holds the
 *  window-manager keyboard focus. The old trick of set_stage_input_mode(FOCUSED)
 *  is unreliable: per cinnamon-global.c it silently reverts to NORMAL the moment
 *  the stage loses focus (which is immediately, because clicking a desklet does
 *  NOT focus the overlay window) and it is a complete no-op on Wayland. The
 *  result is the classic "my typing goes to the previously focused window" bug.
 *
 *  The robust fix (used by every Cinnamon modal dialog / popup menu) is a real
 *  compositor grab via Main.pushModal()/Main.popModal(), which performs
 *  global.begin_modal() and routes ALL keyboard + pointer input to the stage.
 *  We acquire that grab while a text field needs the keyboard (including for the
 *  whole add/edit session) and release it on Escape, on a click outside the
 *  desklet, after a copy, and on teardown. Focus always goes to ClutterText
 *  (entry.clutter_text), never the St.Entry shell or an inner scroll container.
 *
 *  - ModalDialog handles add/edit; ConfirmDialog for delete/import only.
 */

const Desklet = imports.ui.desklet;
const St = imports.gi.St;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Clutter = imports.gi.Clutter;
const Pango = imports.gi.Pango;
const Cinnamon = imports.gi.Cinnamon;
const Mainloop = imports.mainloop;
const Settings = imports.ui.settings;
const ModalDialog = imports.ui.modalDialog;
const PopupMenu = imports.ui.popupMenu;
const Tooltips = imports.ui.tooltips;
const Main = imports.ui.main;
const CinnamonEntry = imports.ui.cinnamonEntry;

const UUID = "prompt-vault@alex";
const DEFAULT_DATA_SUBDIR = ["prompt-vault@alex"];
// Must match prompt-vault-setup-shortcuts default (Super+Ctrl avoids Super+1–9 app-switch conflicts).
const HOTKEY_COMBO_LABEL = _("Super") + "+Ctrl+";

// ---------------------------------------------------------------------------
// Domain core (pv_core.js) — loaded before construction via metadata.path.
// ---------------------------------------------------------------------------

let PvCore = null;
let DATA_VERSION = 1;
let LIMITS = {
  title: 200,
  category: 60,
  tag: 40,
  tagsCount: 30,
  notes: 2000,
  content: 100000,
  templateVars: 30,
};

function _ensureCore(metadata) {
  if (!metadata || !metadata.path) throw new Error("Prompt Vault: missing metadata.path");

  // CRITICAL: native `imports.pv_core` is cached by GJS forever for a given
  // module name — `delete imports.pv_core` does NOT re-read the file from disk.
  // After an update/ReloadXlet the desklet would keep stale dialog geometry,
  // lock helpers, etc. Cinnamon's requireModule reloads when file size changes
  // and we unload the prior module index so content edits always apply.
  let mod = null;
  const corePath = GLib.build_filenamev([metadata.path, "pv_core.js"]);
  try {
    const fileUtils = imports.misc.fileUtils;
    if (fileUtils && typeof fileUtils.requireModule === "function") {
      try {
        if (typeof fileUtils.findModuleIndex === "function" && typeof fileUtils.unloadModule === "function") {
          const idx = fileUtils.findModuleIndex(corePath);
          if (idx > -1) fileUtils.unloadModule(idx);
        }
      } catch (eUnload) {
        /* ignore */
      }
      mod = fileUtils.requireModule(corePath, metadata.path, metadata, "desklet");
    }
  } catch (eReq) {
    global.logWarning(`[Prompt Vault] requireModule(pv_core) failed: ${eReq}`);
  }

  if (!mod) {
    try {
      delete imports.pv_core;
    } catch (e) {
      /* ignore */
    }
    imports.searchPath.unshift(metadata.path);
    mod = imports.pv_core;
  }

  // requireModule returns module.exports (= PvCore object). Native importer
  // returns the module namespace (same bindings at top level).
  if (mod && mod.PvCore && mod.PvCore.DATA_VERSION != null && mod.DATA_VERSION == null) {
    mod = mod.PvCore;
  }
  if (!mod || mod.DATA_VERSION == null) {
    throw new Error("Prompt Vault: pv_core.js failed to load");
  }

  PvCore = mod;
  DATA_VERSION = PvCore.DATA_VERSION;
  LIMITS = PvCore.LIMITS;
  return PvCore;
}

function _storeTooBig(promptCount, byteLength) {
  if (PvCore && typeof PvCore.exceedsStoreLimits === "function") {
    return PvCore.exceedsStoreLimits(promptCount, byteLength);
  }
  if (Number(promptCount) > 500) return "prompts";
  if (Number(byteLength) > 5 * 1024 * 1024) return "bytes";
  return null;
}

function _nowIso() {
  return new Date().toISOString();
}

function _coreDeps() {
  return {
    uuid: () => GLib.uuid_string_random(),
    now: _nowIso,
  };
}

function _decode(bytes) {
  try {
    return new TextDecoder().decode(bytes);
  } catch (e) {
    return imports.byteArray.toString(bytes);
  }
}

function _asStr(v) {
  return PvCore.asStr(v);
}

function _clampStr(s, max) {
  return PvCore.clampStr(s, max);
}

function _normalizeHotkeySlot(v) {
  return PvCore.normalizeHotkeySlot(v);
}

function _isPlainObject(v) {
  return PvCore.isPlainObject(v);
}

function _tagsToString(tags) {
  return PvCore.tagsToString(tags);
}

function _normalizeTags(raw) {
  return PvCore.normalizeTags(raw);
}

function _extractTemplateVars(content) {
  return PvCore.extractTemplateVars(content);
}

function _applyTemplate(content, values) {
  return PvCore.applyTemplate(content, values);
}

function _sanitizePrompt(raw) {
  return PvCore.sanitizePrompt(raw, _coreDeps());
}

function _formatHotkeyBadge(slot) {
  return PvCore.formatHotkeyLabel(slot, _("Super"));
}

function _samplePrompts() {
  const now = _nowIso();
  const mk = (o) => Object.assign(
    {
      tags: [],
      notes: "",
      favorite: false,
      hotkeySlot: 0,
      createdAt: now,
      updatedAt: now,
      lastUsedAt: null,
      useCount: 0,
    },
    o,
    { id: GLib.uuid_string_random() }
  );
  return [
    mk({
      title: "Hephaestus — Desklet code review",
      category: "Desklet dev",
      content:
        "Review this Cinnamon desklet for correctness, Cinnamon/GJS API usage and UX.\n" +
        "List concrete issues by severity, then propose the smallest safe fix for each.",
      tags: ["cinnamon", "gjs", "review"],
      favorite: true,
      hotkeySlot: 1,
    }),
    mk({
      title: "Hermes — Explain like I'm busy",
      category: "Writing",
      content:
        "Explain {{topic}} in plain language.\n" +
        "Lead with the answer, then give 3-5 key bullet points. Keep it under 200 words.",
      tags: ["summary", "communication"],
      notes: "Uses a {{topic}} placeholder (fill-in only if Always copy raw is off).",
    }),
    mk({
      title: "Janus — Git commit message",
      category: "Dev workflow",
      content:
        "Write a concise git commit message (imperative mood, 1-2 sentences) for these changes.\n" +
        "Focus on why, not what:\n\n{{diff}}",
      tags: ["git"],
    }),
  ];
}

// ---------------------------------------------------------------------------
// Add / edit dialog — Cinnamon ModalDialog (reliable layout, focus & scroll)
// ---------------------------------------------------------------------------

class PromptEditDialog {
  constructor(desklet, existing) {
    this._desklet = desklet;
    this._existing = existing || null;
    // Dialog width follows desklet width but stays in a readable range.
    // Content viewport is NOT tied to list_height (that caused a huge empty textarea).
    const seedCtx = PvCore.responsiveDialogLayout
      ? PvCore.responsiveDialogLayout(1920, 1080, {
          panelWidth: Number(desklet.panel_width) || 0,
        })
      : PvCore.dialogLayoutContext(1920, 1080, {
          panelWidth: Number(desklet.panel_width) || 0,
        });
    const seed = PvCore.dialogContentMetrics(0, {
      dialogWidth: seedCtx.dialogWidth,
      maxViewport: seedCtx.maxViewport,
      isEmpty: true,
    });
    this._innerW = seed.innerWidth;
    this._viewportH = seed.viewportHeight;
    this._moreOpen = false;

    this._dialog = new ModalDialog.ModalDialog({ styleClass: "prompt-vault-edit-dialog" });
    this._alive = true;
    desklet._trackDialog(this._dialog);
    this._dialog.connect("destroy", () => {
      this._alive = false;
      desklet._editDialog = null;
    });
    this._build();
  }

  _build() {
    const layout = this._dialog.contentLayout;
    layout.style = `width: ${this._innerW + 48}px;`;

    // Body scroll: all fields here. Cancel/Save stay on ModalDialog buttonLayout.
    this._bodyScroll = new St.ScrollView({
      style_class: "prompt-vault-dialog-body-scroll",
      clip_to_allocation: true,
    });
    this._bodyScroll.set_policy(St.PolicyType.NEVER, St.PolicyType.AUTOMATIC);
    this._bodyInner = new St.BoxLayout({
      vertical: true,
      style_class: "prompt-vault-dialog-body",
    });
    this._bodyScroll.add_actor(this._bodyInner);
    layout.add(this._bodyScroll, { x_fill: true, expand: true });

    const add = (actor, opts) => {
      this._bodyInner.add(actor, opts || { x_fill: true });
      return actor;
    };

    add(
      new St.Label({
        text: this._existing ? _("Edit prompt") : _("New prompt"),
        style_class: "prompt-vault-dialog-title",
      })
    );

    const mkField = (labelText, hintText) => {
      const box = new St.BoxLayout({ vertical: true, style_class: "prompt-vault-field" });
      box.add(new St.Label({ text: labelText, style_class: "prompt-vault-field-label" }), {
        x_fill: true,
      });
      const entry = new St.Entry({
        style_class: "prompt-vault-input",
        can_focus: true,
        hint_text: hintText || "",
      });
      try {
        CinnamonEntry.addContextMenu(entry);
      } catch (e) {
        /* ignore */
      }
      box.add(entry, { x_fill: true });
      add(box);
      return entry;
    };

    this._titleEntry = mkField(_("Title"), _("Short name"));
    this._categoryEntry = mkField(_("Category"), _("e.g. Writing, Dev"));
    this._tagsEntry = mkField(_("Tags"), _("Comma-separated"));
    this._notesEntry = mkField(_("Notes"), _("Optional — not copied"));

    add(
      new St.Label({
        text: _("Shortcut"),
        style_class: "prompt-vault-section-title prompt-vault-dialog-slot-title",
      })
    );

    this._selectedSlot = 0;
    this._slotChips = [];
    const mkSlotChip = (parent, label, value) => {
      const chip = new St.Button({
        label,
        can_focus: true,
        style_class: "prompt-vault-slot-chip prompt-vault-dialog-slot-chip",
      });
      chip._pvSlotValue = value;
      try {
        chip.set_style(
            "min-width: 44px; min-height: 44px; padding: 8px 12px; " +
              "color: #ffffff; background-color: #2a303c; " +
              "border: 2px solid #8b93a7; border-radius: 10px; font-weight: bold;"
          );
      } catch (eStyle) {
        /* ignore */
      }
      const tip =
        value === 0
          ? _("No global shortcut")
          : HOTKEY_COMBO_LABEL + value;
      new Tooltips.Tooltip(chip, tip);
      chip.connect("clicked", () => {
        this._selectedSlot = value;
        this._updateSlotChips();
      });
      parent.add(chip, { expand: false, x_fill: false, y_fill: false });
      this._slotChips.push(chip);
      return chip;
    };
    const slotGrid = new St.BoxLayout({
      vertical: true,
      style_class: "prompt-vault-dialog-slot-grid",
    });
    const slotRowA = new St.BoxLayout({
      vertical: false,
      style_class: "prompt-vault-dialog-slot-row",
    });
    const slotRowB = new St.BoxLayout({
      vertical: false,
      style_class: "prompt-vault-dialog-slot-row",
    });
    mkSlotChip(slotRowA, _("None"), 0);
    for (let s = 1; s <= 5; s++) mkSlotChip(slotRowA, String(s), s);
    for (let s = 6; s <= 9; s++) mkSlotChip(slotRowB, String(s), s);
    slotGrid.add(slotRowA, { x_fill: false });
    slotGrid.add(slotRowB, { x_fill: false });
    add(slotGrid);

    const labelRow = new St.BoxLayout({
      vertical: false,
      style_class: "prompt-vault-prompt-label-row",
    });
    labelRow.add(
      new St.Label({ text: _("Prompt"), style_class: "prompt-vault-section-title" }),
      { expand: true, x_fill: true }
    );
    this._charCount = new St.Label({ text: "", style_class: "prompt-vault-charcount" });
    labelRow.add(this._charCount, { expand: false, y_align: St.Align.END });
    add(labelRow);

    this._scroll = new St.ScrollView({
      style_class: "prompt-vault-dialog-scroll",
      clip_to_allocation: true,
    });
    this._scroll.set_policy(St.PolicyType.NEVER, St.PolicyType.AUTOMATIC);
    this._scroll.style =
      `height: ${this._viewportH}px; max-height: ${this._viewportH}px; min-height: ${this._viewportH}px;`;
    this._scrollInner = new St.BoxLayout({ vertical: true });
    this._scroll.add_actor(this._scrollInner);
    this._scroll.connect("scroll-event", (_a, event) => this._onContentScroll(event));
    add(this._scroll, { x_fill: true, expand: false });

    this._scrollHint = new St.Label({
      text: "",
      style_class: "prompt-vault-scroll-hint",
    });
    this._scrollHint.hide();
    add(this._scrollHint);

    this._contentEntry = new St.Entry({
      style_class: "prompt-vault-input prompt-vault-textarea",
      can_focus: true,
      hint_text: _("Write the prompt here"),
      clip_to_allocation: false,
    });
    _configureMultilineEntry(this._contentEntry);
    try {
      CinnamonEntry.addContextMenu(this._contentEntry);
    } catch (e) {
      /* ignore */
    }
    this._scrollInner.add(this._contentEntry, { x_fill: true });
    this._contentEntry.clutter_text.connect("text-changed", () => {
      this._charCount.set_text(`${this._contentEntry.get_text().length} ${_("chars")}`);
      this._syncContentLayout();
    });
    this._contentEntry.connect("scroll-event", (_a, event) => this._onContentScroll(event));
    this._contentEntry.clutter_text.connect("scroll-event", (_a, event) =>
      this._onContentScroll(event)
    );

    this._errorLabel = new St.Label({ text: "", style_class: "prompt-vault-panel-error" });
    this._errorLabel.clutter_text.line_wrap = true;
    this._errorLabel.hide();
    add(this._errorLabel);

    // No More-options hiding — all fields stay visible; body scrolls on short screens.
    this._moreOpen = false;
    this._moreBtn = null;
    this._moreBox = null;

    const entries = [
      this._titleEntry,
      this._categoryEntry,
      this._tagsEntry,
      this._notesEntry,
      this._contentEntry,
    ];
    for (const entry of entries) {
      entry.clutter_text.connect("text-changed", () => {
        if (this._errorLabel.visible) this._setError("");
      });
      entry.clutter_text.connect("key-press-event", (actor, event) => {
        const clipHandled = _handleClipboardKeyPress(entry, event);
        if (clipHandled === Clutter.EVENT_STOP) return clipHandled;
        const mods = Cinnamon.get_event_state(event);
        if (
          (mods & Clutter.ModifierType.CONTROL_MASK) &&
          (event.get_key_symbol() === Clutter.KEY_Return ||
            event.get_key_symbol() === Clutter.KEY_KP_Enter)
        ) {
          this._save();
          return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
      });
      const onMiddlePaste = (_a, event) => {
        if (event && event.get_button() === 2) {
          _pasteIntoEntry(entry, St.ClipboardType.PRIMARY);
          return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
      };
      entry.connect("button-press-event", onMiddlePaste);
      entry.clutter_text.connect("button-press-event", onMiddlePaste);
    }

    this._dialog.setButtons([
      {
        label: _("Cancel"),
        action: () => this.close(),
        key: Clutter.KEY_Escape,
      },
      {
        label: _("Save"),
        action: () => this._save(),
      },
    ]);

    this._dialog.connect("opened", () => {
      this._scheduleContentLayoutSync();
      this._updateSlotChips();
      const focusEntry = this._existing ? this._contentEntry : this._titleEntry;
      this._dialog.setInitialKeyFocus(focusEntry);
      focusEntry.clutter_text.grab_key_focus();
    });
  }

  _shouldAutoOpenMore(_ex) {
    return false;
  }

  _toggleMoreOptions() {
    /* removed — fields always visible */
  }

  _setMoreOptionsOpen(_open) {
    this._moreOpen = false;
  }

  _scheduleContentLayoutSync() {
    const run = () => {
      if (!this._alive || !this._contentEntry) return GLib.SOURCE_REMOVE;
      this._syncContentLayout();
      return GLib.SOURCE_REMOVE;
    };
    this._syncContentLayout();
    Mainloop.timeout_add(0, run);
    Mainloop.timeout_add(80, run);
  }

  _updateSlotChips() {
    for (const chip of this._slotChips || []) {
      const active = chip._pvSlotValue === this._selectedSlot;
      if (active) {
        chip.add_style_class_name("prompt-vault-slot-chip-active");
        try {
          chip.set_style(
            "min-width: 44px; min-height: 44px; padding: 8px 12px; " +
              "color: #ffffff; background-color: #2f62c4; " +
              "border: 2px solid #2f62c4; border-radius: 10px; font-weight: bold;"
          );
        } catch (eA) {
          /* ignore */
        }
      } else {
        chip.remove_style_class_name("prompt-vault-slot-chip-active");
        try {
          chip.set_style(
            "min-width: 44px; min-height: 44px; padding: 8px 12px; " +
              "color: #ffffff; background-color: #2a303c; " +
              "border: 2px solid #8b93a7; border-radius: 10px; font-weight: bold;"
          );
        } catch (eI) {
          /* ignore */
        }
      }
    }
  }

  _onContentScroll(event) {
    if (!this._scroll) return Clutter.EVENT_PROPAGATE;
    // Body-scroll fallback: never steal the wheel — outer body must move.
    if (this._contentBodyFallback) return Clutter.EVENT_PROPAGATE;
    try {
      const adj = this._scroll.vscroll.adjustment;
      // If layout left upper/page at 0, repair before handling the wheel.
      if (
        (!Number(adj.upper) || !Number(adj.page_size)) &&
        this._viewportH &&
        this._contentEntry
      ) {
        this._finalizeScrollAdjustment({
          viewportHeight: this._viewportH,
          entryHeight: Math.max(
            this._viewportH,
            Number(this._wantedEntryHeight) || 0,
            Number(this._contentEntry.height) || this._viewportH
          ),
        });
      }
      let direction = "";
      let smoothDy = 0;
      const dir = event.get_scroll_direction();
      if (dir === Clutter.ScrollDirection.UP) direction = "up";
      else if (dir === Clutter.ScrollDirection.DOWN) direction = "down";
      else if (dir === Clutter.ScrollDirection.SMOOTH) {
        direction = "smooth";
        const deltas = event.get_scroll_delta();
        smoothDy = deltas[1];
      } else {
        return Clutter.EVENT_PROPAGATE;
      }
      const delta = PvCore.dialogScrollDelta(direction, adj.step_increment, smoothDy);
      if (!delta) return Clutter.EVENT_PROPAGATE;
      const moves =
        typeof PvCore.scrollDeltaMoves === "function"
          ? PvCore.scrollDeltaMoves(adj.value, delta, adj.lower, adj.upper, adj.page_size)
          : true;
      // At the end/start — do not swallow the event; let the body ScrollView move.
      if (!moves) return Clutter.EVENT_PROPAGATE;
      adj.value = PvCore.clampScrollValue(
        adj.value + delta,
        adj.lower,
        adj.upper,
        adj.page_size
      );
      return Clutter.EVENT_STOP;
    } catch (e) {
      return Clutter.EVENT_PROPAGATE;
    }
  }

  _finalizeScrollAdjustment(m) {
    if (!this._scroll || !this._scroll.vscroll || !m) return;
    try {
      const adj = this._scroll.vscroll.adjustment;
      const entryH = Math.max(
        Number(m.entryHeight) || 0,
        Number(this._contentEntry && this._contentEntry.height) || 0,
        Number(this._scrollInner && this._scrollInner.height) || 0
      );
      const viewH = Math.max(1, Number(m.viewportHeight) || this._viewportH || 1);
      const cfg =
        typeof PvCore.scrollAdjustmentConfig === "function"
          ? PvCore.scrollAdjustmentConfig(entryH, viewH, adj.value)
          : {
              lower: 0,
              upper: Math.max(viewH, entryH),
              page_size: viewH,
              step_increment: 24,
              page_increment: Math.max(24, viewH - 24),
              value: 0,
              maxValue: Math.max(0, Math.max(viewH, entryH) - viewH),
            };

      // Prefer GObject set_values when available (survives some St allocate passes).
      try {
        if (typeof adj.set_values === "function") {
          adj.set_values(
            cfg.value,
            cfg.lower,
            cfg.upper,
            cfg.step_increment,
            cfg.page_increment,
            cfg.page_size
          );
        } else {
          adj.lower = cfg.lower;
          adj.upper = cfg.upper;
          adj.page_size = cfg.page_size;
          adj.step_increment = cfg.step_increment;
          adj.page_increment = cfg.page_increment;
          adj.value = cfg.value;
        }
      } catch (eSet) {
        adj.upper = cfg.upper;
        adj.page_size = cfg.page_size;
        adj.step_increment = cfg.step_increment;
        adj.value = cfg.value;
      }

      this._wantedScroll = cfg;

      // Inner adj is unreliable on St.ScrollView (upper often collapses to
      // page_size). Long prompts always use body-scroll fallback.
      if (m.needsScroll || this._contentBodyFallback) {
        this._enableBodyScrollContentFallback(
          Math.max(Number(m.entryHeight) || 0, entryH)
        );
      } else {
        this._contentBodyFallback = false;
      }
    } catch (e) {
      /* ignore */
    }
  }

  _enableBodyScrollContentFallback(entryHeight) {
    if (!this._scroll) return;
    const h = Math.max(Number(entryHeight) || 0, Number(this._viewportH) || 0);
    if (h < 1) return;
    this._contentBodyFallback = true;
    this._wantedEntryHeight = h;
    try {
      // Un-cap: full text height so the outer body ScrollView can reach the end.
      this._scroll.style = `height: ${h}px; max-height: ${h}px; min-height: ${h}px;`;
      try {
        this._scroll.set_height(h);
      } catch (eH) {
        /* ignore */
      }
      this._scrollInner.style =
        `width: ${this._innerW || 480}px; min-width: ${this._innerW || 480}px; ` +
        `min-height: ${h}px; height: ${h}px;`;
      try {
        this._scrollInner.set_height(h);
      } catch (eI) {
        /* ignore */
      }
      try {
        this._contentEntry.set_height(h);
      } catch (eC) {
        /* ignore */
      }
      this._scroll.set_policy(St.PolicyType.NEVER, St.PolicyType.NEVER);
      if (this._scrollHint) {
        const chars =
          (this._contentEntry && this._contentEntry.get_text
            ? this._contentEntry.get_text().length
            : 0) || 0;
        this._scrollHint.set_text(
          _("Scroll the form to see the full prompt — Save stays at the bottom.") +
            (chars ? ` · ${chars} ${_("chars")}` : "")
        );
        this._scrollHint.show();
      }
      this._syncBodyScrollAdjustment();
    } catch (e) {
      /* ignore */
    }
  }

  _syncBodyScrollAdjustment() {
    if (!this._bodyScroll || !this._bodyInner || !this._bodyScroll.vscroll) return;
    try {
      const adj = this._bodyScroll.vscroll.adjustment;
      let contentH = 0;
      try {
        const [, pref] = this._bodyInner.get_preferred_height(this._innerW || -1);
        contentH = Number(pref) || 0;
      } catch (e0) {
        /* ignore */
      }
      // Prefer explicit entry height when St preferred-height collapses to the
      // clipped viewport (common with nested ScrollViews).
      const entryH = Math.max(
        Number(this._wantedEntryHeight) || 0,
        Number(this._scroll && this._scroll.height) || 0,
        Number(this._contentEntry && this._contentEntry.height) || 0
      );
      // Chrome above the prompt box (title, details, shortcut, labels, hint).
      const chromeH = Math.max(
        180,
        (Number(this._bodyInner.height) || 0) - (Number(this._scroll && this._scroll.height) || 0)
      );
      contentH = Math.max(
        contentH,
        Number(this._bodyInner.height) || 0,
        entryH > 0 ? entryH + chromeH : 0
      );
      // Cap the body viewport to bodyMax so content taller than the dialog scrolls.
      let viewH = Number(this._bodyMaxH) || 0;
      if (viewH < 1) viewH = Number(this._bodyScroll.height) || contentH || 1;
      try {
        this._bodyScroll.style = `max-height: ${viewH}px; height: ${Math.min(viewH, Math.max(contentH, 1))}px;`;
        this._bodyScroll.set_height(Math.min(viewH, Math.max(contentH, 1)));
      } catch (eView) {
        /* ignore */
      }
      try {
        this._bodyInner.set_height(contentH);
      } catch (eInner) {
        /* ignore */
      }
      // When content exceeds the body viewport, page_size must be the viewport,
      // not the full content height (St often reports height == content).
      const pageH = Math.min(viewH, Math.max(contentH, 1));
      const cfg =
        typeof PvCore.scrollAdjustmentConfig === "function"
          ? PvCore.scrollAdjustmentConfig(contentH, pageH, adj.value)
          : null;
      if (!cfg) return;
      this._wantedBodyScroll = cfg;
      if (typeof adj.set_values === "function") {
        adj.set_values(
          cfg.value,
          cfg.lower,
          cfg.upper,
          cfg.step_increment,
          cfg.page_increment,
          cfg.page_size
        );
      } else {
        adj.lower = cfg.lower;
        adj.upper = cfg.upper;
        adj.page_size = cfg.page_size;
        adj.step_increment = cfg.step_increment;
        adj.page_increment = cfg.page_increment;
        adj.value = cfg.value;
      }
      try {
        this._bodyScroll.set_policy(
          St.PolicyType.NEVER,
          cfg.maxValue > 0 ? St.PolicyType.ALWAYS : St.PolicyType.AUTOMATIC
        );
      } catch (ePol) {
        /* ignore */
      }
    } catch (e) {
      /* ignore */
    }
  }

  /**
   * Monitor that hosts the desklet (not always primary). Using primary height
   * on a shorter secondary screen pushes Cancel/Save below the visible edge.
   */
  _layoutMonitor() {
    try {
      const lm = Main.layoutManager;
      const mons = lm.monitors || [];
      let point = { x: 0, y: 0 };
      try {
        const [dx, dy] = this._desklet.actor.get_transformed_position();
        point = { x: dx, y: dy };
      } catch (ePos) {
        try {
          const [px, py] = global.get_pointer();
          point = { x: px, y: py };
        } catch (ePtr) {
          /* ignore */
        }
      }
      if (typeof PvCore.monitorForPoint === "function") {
        const hit = PvCore.monitorForPoint(mons, point, lm.primaryMonitor);
        if (hit) return hit;
      }
      if (typeof lm.findMonitorForActor === "function" && this._desklet.actor) {
        const m = lm.findMonitorForActor(this._desklet.actor);
        if (m) return m;
      }
      return lm.primaryMonitor || mons[0];
    } catch (e) {
      try {
        return Main.layoutManager.primaryMonitor;
      } catch (e2) {
        return { x: 0, y: 0, width: 1920, height: 1080 };
      }
    }
  }

  _layoutMonitorIndex() {
    try {
      const mon = this._layoutMonitor();
      const mons = Main.layoutManager.monitors || [];
      for (let i = 0; i < mons.length; i++) {
        if (mons[i] === mon) return i;
      }
      for (let j = 0; j < mons.length; j++) {
        const m = mons[j];
        if (m && m.x === mon.x && m.y === mon.y && m.width === mon.width && m.height === mon.height) {
          return j;
        }
      }
    } catch (e) {
      /* ignore */
    }
    try {
      return global.display.get_current_monitor();
    } catch (e2) {
      return 0;
    }
  }

  _pinDialogToLayoutMonitor() {
    try {
      const idx = this._layoutMonitorIndex();
      if (this._dialog && this._dialog._monitorConstraint) {
        this._dialog._monitorConstraint.index = idx;
      }
    } catch (e) {
      /* ignore */
    }
  }

  _dialogLayoutOpts() {
    let screenW = 1920;
    let screenH = 1080;
    try {
      // CRITICAL: use the desklet's monitor, not primary — second screens are
      // often shorter (e.g. 1080 vs primary 1600) and Save falls off-screen.
      const mon = this._layoutMonitor();
      screenW = mon.width;
      screenH = mon.height;
      this._layoutScreenH = screenH;
      this._layoutScreenW = screenW;
    } catch (e) {
      /* ignore */
    }
    const ctx = PvCore.responsiveDialogLayout
      ? PvCore.responsiveDialogLayout(screenW, screenH, {
          panelWidth: Number(this._desklet.panel_width) || 0,
        })
      : PvCore.dialogLayoutContext(screenW, screenH, {
          panelWidth: Number(this._desklet.panel_width) || 0,
        });
    this._innerW = ctx.dialogWidth;
    this._bodyMaxH = ctx.bodyMaxHeight;
    this._emptyViewport = ctx.emptyViewport || PvCore.DIALOG_CONTENT.emptyViewport;
    try {
      this._dialog.contentLayout.style = `width: ${this._innerW + 48}px;`;
    } catch (e2) {
      /* ignore */
    }
    try {
      if (this._bodyScroll) {
        // Cap to host-monitor budget — never use primary height on a shorter screen.
        this._bodyScroll.style = `max-height: ${ctx.bodyMaxHeight}px;`;
      }
      if (this._bodyInner) {
        this._bodyInner.style = `width: ${this._innerW}px; max-width: ${this._innerW}px;`;
      }
    } catch (e3) {
      /* ignore */
    }
    return ctx;
  }

  _syncContentLayout() {
    if (!this._scrollInner || !this._contentEntry) return;
    const ct = this._contentEntry.clutter_text;
    const text = this._contentEntry.get_text() || "";
    try {
      const ctx = this._dialogLayoutOpts();
      const probe = PvCore.dialogContentMetrics(0, {
        dialogWidth: this._innerW,
        maxViewport: ctx.maxViewport,
        minViewport: ctx.minViewport,
        emptyViewport: this._emptyViewport || ctx.emptyViewport,
        isEmpty: true,
      });
      try {
        ct.set_height(-1);
      } catch (e0) {
        /* ignore */
      }
      try {
        this._contentEntry.set_height(-1);
      } catch (e1) {
        /* ignore */
      }
      try {
        this._scrollInner.set_height(-1);
      } catch (e1b) {
        /* ignore */
      }
      ct.set_line_wrap(true);
      // ClutterText dropped set_line_wrap_width; wrap width follows actor width.
      try {
        if (typeof ct.set_line_wrap_width === "function") {
          ct.set_line_wrap_width(probe.textWidth * Pango.SCALE);
        }
      } catch (eWrap) {
        /* ignore */
      }
      try {
        this._contentEntry.set_width(probe.textWidth);
      } catch (eW) {
        /* ignore */
      }
      try {
        ct.set_width(probe.textWidth);
      } catch (eCw) {
        /* ignore */
      }
      let prefH = 0;
      try {
        const [, h] = ct.get_preferred_height(probe.textWidth);
        prefH = h;
      } catch (e2) {
        /* ignore */
      }
      const m = PvCore.dialogContentMetrics(prefH, {
        dialogWidth: this._innerW,
        maxViewport: ctx.maxViewport,
        minViewport: ctx.minViewport,
        emptyViewport: this._emptyViewport || ctx.emptyViewport,
        text: text,
        isEmpty: text.length === 0,
      });
      this._viewportH = m.viewportHeight;
      // Long prompts: skip the broken inner St.ScrollView range entirely.
      // Grow the prompt box to full text height and scroll via the outer body
      // ScrollView so the end of the prompt (and Save outside the body) stay reachable.
      if (m.needsScroll) {
        this._enableBodyScrollContentFallback(m.entryHeight);
      } else {
        this._contentBodyFallback = false;
        // No fake tall textarea: hug the natural entry height and drop scroll
        // chrome so the field looks/works like Title/Category (fully writable).
        try {
          this._contentEntry.set_height(-1);
        } catch (eEnt0) {
          /* ignore */
        }
        try {
          this._scrollInner.set_height(-1);
        } catch (eIn0) {
          /* ignore */
        }
        let natH = 0;
        try {
          const [, pref] = this._contentEntry.get_preferred_height(m.innerWidth || -1);
          natH = Number(pref) || 0;
        } catch (ePref) {
          /* ignore */
        }
        if (natH < 1) natH = Number(this._contentEntry.height) || PvCore.DIALOG_CONTENT.minEntry;
        // Hug natural text height — do not force minEntry here (that recreates a dead band).
        const scrollH = Math.max(
          36,
          Math.min(natH, Number(ctx.maxViewport) || natH)
        );
        this._viewportH = scrollH;
        this._scroll.style =
          `height: ${scrollH}px; max-height: ${scrollH}px; min-height: ${scrollH}px; ` +
          `border: none; background-color: transparent; padding: 0;`;
        try {
          this._scroll.set_height(scrollH);
        } catch (eH) {
          /* ignore */
        }
        this._scrollInner.style =
          `width: ${m.innerWidth}px; min-width: ${m.innerWidth}px;`;
        try {
          this._scroll.set_policy(St.PolicyType.NEVER, St.PolicyType.NEVER);
        } catch (e3) {
          /* ignore */
        }
        if (this._scrollHint) {
          this._scrollHint.set_text("");
          this._scrollHint.hide();
        }
      }
      this._scrollInner.queue_relayout();
      this._scroll.queue_relayout();
      if (this._bodyScroll) this._bodyScroll.queue_relayout();
      this._finalizeScrollAdjustment(m);
      this._syncBodyScrollAdjustment();
      Mainloop.timeout_add(50, () => {
        if (!this._alive) return GLib.SOURCE_REMOVE;
        if (m.needsScroll) this._enableBodyScrollContentFallback(m.entryHeight);
        this._finalizeScrollAdjustment(m);
        this._syncBodyScrollAdjustment();
        return GLib.SOURCE_REMOVE;
      });
      Mainloop.timeout_add(120, () => {
        if (!this._alive) return GLib.SOURCE_REMOVE;
        if (m.needsScroll) this._enableBodyScrollContentFallback(m.entryHeight);
        this._finalizeScrollAdjustment(m);
        this._syncBodyScrollAdjustment();
        return GLib.SOURCE_REMOVE;
      });
      Mainloop.timeout_add(250, () => {
        if (!this._alive) return GLib.SOURCE_REMOVE;
        if (m.needsScroll) this._enableBodyScrollContentFallback(m.entryHeight);
        this._finalizeScrollAdjustment(m);
        this._syncBodyScrollAdjustment();
        return GLib.SOURCE_REMOVE;
      });
    } catch (e) {
      this._syncLayoutError = String(e);
      try {
        global.logError(`[Prompt Vault] _syncContentLayout: ${e}`);
      } catch (eLog) {
        /* ignore */
      }
    }
  }

  _setError(message) {
    if (message) {
      this._errorLabel.text = message;
      this._errorLabel.show();
    } else {
      this._errorLabel.text = "";
      this._errorLabel.hide();
    }
  }

  _save() {
    const title = this._titleEntry.get_text().trim();
    const contentRaw = this._contentEntry.get_text();
    if (!title) {
      this._setError(_("Please enter a title."));
      this._titleEntry.clutter_text.grab_key_focus();
      return;
    }
    if (!contentRaw.trim()) {
      this._setError(_("Please enter the prompt text."));
      this._contentEntry.clutter_text.grab_key_focus();
      return;
    }
    this._setError("");
    if (
      this._desklet._commitPrompt(this._existing, {
        title: _clampStr(title, LIMITS.title),
        category: _clampStr(this._categoryEntry.get_text().trim() || "General", LIMITS.category),
        content: _clampStr(contentRaw, LIMITS.content),
        tags: _normalizeTags(this._tagsEntry.get_text()),
        notes: _clampStr(this._notesEntry.get_text(), LIMITS.notes),
        hotkeySlot: this._selectedSlot,
      })
    ) {
      this.close();
    } else {
      this._setError(
        _("Could not save — the vault may be locked or unwritable. Try again in a moment.")
      );
    }
  }

  open() {
    const ex = this._existing;
    this._selectedSlot = ex ? _normalizeHotkeySlot(ex.hotkeySlot) : 0;
    this._titleEntry.set_text(ex ? ex.title : "");
    this._categoryEntry.set_text(ex ? ex.category : "General");
    this._tagsEntry.set_text(ex ? _tagsToString(ex.tags) : "");
    this._notesEntry.set_text(ex ? ex.notes || "" : "");
    this._contentEntry.set_text(ex ? ex.content : "");
    this._charCount.set_text(`${this._contentEntry.get_text().length} ${_("chars")}`);
    this._setError("");
    // Pin before open; ModalDialog._fadeOpen also sets current monitor — we
    // re-pin on opened so the desklet's shorter secondary screen wins.
    this._pinDialogToLayoutMonitor();
    this._dialogLayoutOpts();
    try {
      this._openedId = this._dialog.connect("opened", () => {
        try {
          this._dialog.disconnect(this._openedId);
        } catch (eD) {
          /* ignore */
        }
        this._openedId = 0;
        this._pinDialogToLayoutMonitor();
        this._syncContentLayout();
      });
    } catch (eConn) {
      /* ignore */
    }
    this._dialog.open();
    this._scheduleContentLayoutSync();
  }

  close() {
    this._dialog.destroy();
  }
}

// ---------------------------------------------------------------------------
// Desklet
// ---------------------------------------------------------------------------

function _configureMultilineEntry(entry) {
  const ct = entry.clutter_text;
  ct.set_single_line_mode(false);
  ct.set_activatable(false);
  ct.set_editable(true);
  ct.set_selectable(true);
  ct.set_line_wrap(true);
  ct.set_line_wrap_mode(Pango.WrapMode.WORD_CHAR);
  ct.set_reactive(true);
  entry.set_reactive(true);
  entry.set_can_focus(true);
}

function _entryTextLength(entry) {
  return (entry.get_text() || "").length;
}

function _getEntrySelection(entry) {
  const ct = entry.clutter_text;
  try {
    const sel = ct.get_selection();
    if (sel) return sel;
  } catch (e) {
    /* older Clutter may lack get_selection() */
  }
  const pos = ct.get_cursor_position();
  const bound = ct.get_selection_bound();
  if (pos === bound) return "";
  const text = entry.get_text() || "";
  const start = Math.min(pos, bound);
  const end = Math.max(pos, bound);
  return text.slice(start, end);
}

function _insertTextAtCursor(entry, insert) {
  const ct = entry.clutter_text;
  const text = entry.get_text() || "";
  const pos = ct.get_cursor_position();
  const bound = ct.get_selection_bound();
  const start = Math.min(pos, bound);
  const end = Math.max(pos, bound);
  const next = text.slice(0, start) + insert + text.slice(end);
  entry.set_text(next);
  const newPos = start + insert.length;
  ct.set_cursor_position(newPos);
  ct.set_selection_bound(newPos);
}

function _deleteEntrySelection(entry) {
  const ct = entry.clutter_text;
  const pos = ct.get_cursor_position();
  const bound = ct.get_selection_bound();
  if (pos === bound) return;
  const text = entry.get_text() || "";
  const start = Math.min(pos, bound);
  const end = Math.max(pos, bound);
  entry.set_text(text.slice(0, start) + text.slice(end));
  ct.set_cursor_position(start);
  ct.set_selection_bound(start);
}

function _eventHasCtrl(event) {
  try {
    if (Cinnamon.get_event_state(event) & Clutter.ModifierType.CONTROL_MASK) return true;
  } catch (e) {
    /* ignore */
  }
  try {
    if (typeof event.has_control_modifier === "function" && event.has_control_modifier()) return true;
  } catch (e2) {
    /* ignore */
  }
  return false;
}

function _eventHasShift(event) {
  try {
    if (Cinnamon.get_event_state(event) & Clutter.ModifierType.SHIFT_MASK) return true;
  } catch (e) {
    /* ignore */
  }
  try {
    if (typeof event.has_shift_modifier === "function" && event.has_shift_modifier()) return true;
  } catch (e2) {
    /* ignore */
  }
  return false;
}

function _isLetterKey(symbol, letter) {
  const lower = letter.toLowerCase();
  const upper = lower.toUpperCase();
  const keyLower = Clutter[`KEY_${lower}`];
  const keyUpper = Clutter[`KEY_${upper}`];
  if (symbol === keyLower || symbol === keyUpper) return true;
  // Some X11/Clutter paths report Ctrl+letter as ASCII 1–26.
  return symbol === lower.charCodeAt(0) - 96;
}

function _setClipboardText(text) {
  const clip = St.Clipboard.get_default();
  const value = text == null ? "" : String(text);
  clip.set_text(St.ClipboardType.CLIPBOARD, value);
  try {
    clip.set_text(St.ClipboardType.PRIMARY, value);
  } catch (e) {
    /* PRIMARY is X11-only */
  }
}

function _pasteIntoEntry(entry, type) {
  const clip = St.Clipboard.get_default();
  clip.get_text(type, (_c, text) => {
    try {
      if (text) {
        _insertTextAtCursor(entry, text);
        return;
      }
      if (type === St.ClipboardType.CLIPBOARD) {
        clip.get_text(St.ClipboardType.PRIMARY, (_c2, text2) => {
          try {
            if (text2) _insertTextAtCursor(entry, text2);
          } catch (e) {
            /* entry destroyed */
          }
        });
      }
    } catch (e) {
      /* entry destroyed */
    }
  });
}

function _handleClipboardKeyPress(entry, event) {
  const symbol = event.get_key_symbol();
  const shift = _eventHasShift(event);
  // ASCII 1–26 means Ctrl+letter even when CONTROL_MASK is missing.
  const ctrl = _eventHasCtrl(event) || (symbol >= 1 && symbol <= 26);

  if (shift && symbol === Clutter.KEY_Insert) {
    _pasteIntoEntry(entry, St.ClipboardType.CLIPBOARD);
    return Clutter.EVENT_STOP;
  }

  if (!ctrl) return Clutter.EVENT_PROPAGATE;

  const ct = entry.clutter_text;
  const len = _entryTextLength(entry);

  if (_isLetterKey(symbol, "a")) {
    if (len > 0) {
      ct.set_selection(0, len);
      ct.set_cursor_position(len);
    }
    return Clutter.EVENT_STOP;
  }

  if (_isLetterKey(symbol, "c") || symbol === Clutter.KEY_Insert) {
    const sel = _getEntrySelection(entry);
    if (sel) {
      _setClipboardText(sel);
      return Clutter.EVENT_STOP;
    }
    return Clutter.EVENT_PROPAGATE;
  }

  if (_isLetterKey(symbol, "x")) {
    const sel = _getEntrySelection(entry);
    if (sel) {
      _setClipboardText(sel);
      _deleteEntrySelection(entry);
      return Clutter.EVENT_STOP;
    }
    return Clutter.EVENT_PROPAGATE;
  }

  if (_isLetterKey(symbol, "v")) {
    _pasteIntoEntry(entry, St.ClipboardType.CLIPBOARD);
    return Clutter.EVENT_STOP;
  }

  return Clutter.EVENT_PROPAGATE;
}

class PromptVaultDesklet extends Desklet.Desklet {
  constructor(metadata, deskletId) {
    super(metadata, deskletId);
    _ensureCore(metadata);

    this._destroyed = false;
    this._prompts = [];
    this._searchQuery = "";
    this._searchDebounceId = 0;
    this._categoryFilter = "all";
    this._tagFilter = "";
    this._favoritesOnly = false;
    this._archivedOnly = false;
    this._statusTimeoutId = 0;
    this._flashTimeouts = new Set();
    this._timeouts = new Set();
    this._openDialogs = new Set();
    this._editDialog = null;
    this._viewMode = "list";
    this._rowMenu = null;
    this._rowMenuManager = null;

    // Keyboard-grab state (see "KEYBOARD INPUT" notes at the top of this file).
    this._grabbed = false;
    this._stageCaptureId = 0;
    this._lastFocusedEntry = null;
    this._templateFocusChain = [];

    this._settings = new Settings.DeskletSettings(this, metadata.uuid, deskletId);
    this._settings.bind("data_dir", "data_dir", this._onDataDirChanged.bind(this));
    this._settings.bind("sort_mode", "sort_mode", this._renderList.bind(this));
    this._settings.bind("default_filter", "default_filter", this._onDefaultFilterChanged.bind(this));
    this._settings.bind("default_category", "default_category", this._onDefaultFilterChanged.bind(this));
    this._settings.bind("show_tags", "show_tags", this._renderList.bind(this));
    this._settings.bind("show_usage", "show_usage", this._renderList.bind(this));
    this._settings.bind("confirm_delete", "confirm_delete", null);
    this._settings.bind("auto_backup", "auto_backup", null);
    this._settings.bind("always_copy_raw", "always_copy_raw", null);
    this._settings.bind("panel_width", "panel_width", this._onDimensionsChanged.bind(this));
    this._settings.bind("list_height", "list_height", this._onDimensionsChanged.bind(this));

    this.setHeader(_("Prompt Vault"));

    this._loadData();
    this._watchVaultFile();
    this._applyDefaultFilter();
    this._buildUi();
    this._buildContextMenu();
    this._applyDimensions();
    this._renderList();
  }

  _applyDefaultFilter() {
    const resolved = PvCore.resolveDefaultFilter(
      this.default_filter,
      this.default_category,
      PvCore.uniqueCategories(this._prompts)
    );
    this._favoritesOnly = resolved.favoritesOnly;
    this._archivedOnly = !!resolved.archivedOnly;
    this._categoryFilter = resolved.categoryFilter;
  }

  _onDefaultFilterChanged() {
    this._applyDefaultFilter();
    if (this._viewMode === "list") this._renderList();
  }

  _onDimensionsChanged() {
    this._applyDimensions();
    // Row title wrap widths depend on panel width — rebuild list when it changes.
    if (this._viewMode === "list") this._renderList();
  }

  // -- Paths & storage ------------------------------------------------------

  _getDataDir() {
    const fallback = GLib.build_filenamev([GLib.get_home_dir(), ".local", "share", ...DEFAULT_DATA_SUBDIR]);
    const custom = _asStr(this.data_dir).trim();
    if (!custom) return fallback;
    if (typeof PvCore.isUsableDataDirPath === "function" && !PvCore.isUsableDataDirPath(custom)) {
      return fallback;
    }
    if (custom === "~") return GLib.get_home_dir();
    if (custom.startsWith("~/")) {
      const expanded = GLib.build_filenamev([GLib.get_home_dir(), custom.slice(2)]);
      if (typeof PvCore.isUsableDataDirPath === "function" && !PvCore.isUsableDataDirPath(expanded)) {
        return fallback;
      }
      return expanded;
    }
    return custom;
  }

  _getPromptsPath() {
    return GLib.build_filenamev([this._getDataDir(), "prompts.json"]);
  }

  _getRollingBackupPath() {
    return GLib.build_filenamev([this._getDataDir(), "prompts.auto-backup.json"]);
  }

  _getImportPath() {
    return GLib.build_filenamev([this._getDataDir(), "import.json"]);
  }

  _getTimestampBackupPath() {
    const stamp = GLib.DateTime.new_now_local().format("%Y-%m-%d_%H%M%S");
    return GLib.build_filenamev([this._getDataDir(), `prompts-backup-${stamp}.json`]);
  }

  _getDefaultDataDir() {
    return GLib.build_filenamev([GLib.get_home_dir(), ".local", "share", ...DEFAULT_DATA_SUBDIR]);
  }

  _resolveBinScript(name) {
    const local = GLib.build_filenamev([GLib.get_home_dir(), ".local", "bin", name]);
    if (GLib.file_test(local, GLib.FileTest.IS_EXECUTABLE)) return local;
    try {
      const dev = GLib.build_filenamev([this.metadata.path, "..", "..", "bin", name]);
      const resolved = GLib.canonicalize_filename(dev, null);
      if (GLib.file_test(resolved, GLib.FileTest.IS_EXECUTABLE)) return resolved;
    } catch (e) {
      /* ignore */
    }
    return null;
  }

  _dedupeHotkeySlots() {
    PvCore.dedupeHotkeySlots(this._prompts, _nowIso);
  }

  _setMode(file, mode) {
    // Best-effort hardening; never fatal if the filesystem can't store modes.
    try {
      file.set_attribute_uint32(
        "unix::mode",
        mode,
        Gio.FileQueryInfoFlags.NONE,
        null
      );
    } catch (e) {
      /* ignore (e.g. non-POSIX filesystems) */
    }
  }

  _ensureDataDir() {
    const dir = this._getDataDir();
    GLib.mkdir_with_parents(dir, 0o700);
    const file = Gio.File.new_for_path(dir);
    this._setMode(file, 0o700);
    try {
      const info = file.query_info("access::can-write", Gio.FileQueryInfoFlags.NONE, null);
      if (!info.get_attribute_boolean("access::can-write")) {
        global.logWarning(`[Prompt Vault] Data directory is not writable: ${dir}`);
        this._setStatus(_("Data folder is not writable — saves will fail."), true);
      }
    } catch (e) {
      /* ignore on exotic filesystems */
    }
    return dir;
  }

  _serialize() {
    return JSON.stringify(
      { version: DATA_VERSION, exportedAt: _nowIso(), prompts: this._prompts },
      null,
      2
    );
  }

  _writeFile(path, contents, secure) {
    const file = Gio.File.new_for_path(path);
    let flags = Gio.FileCreateFlags.REPLACE_DESTINATION;
    try {
      if (Gio.FileCreateFlags.PRIVATE) flags |= Gio.FileCreateFlags.PRIVATE;
    } catch (e) {
      /* older Gio */
    }
    file.replace_contents(contents, null, false, flags, null);
    if (secure) this._setMode(file, 0o600);
    return file;
  }

  _queryRegularFile(path) {
    const file = Gio.File.new_for_path(path);
    if (!file.query_exists(null)) return null;
    const info = file.query_info(
      "standard::type,standard::size",
      Gio.FileQueryInfoFlags.NONE,
      null
    );
    if (info.get_file_type() !== Gio.FileType.REGULAR) return null;
    return { file, size: info.get_size() };
  }

  _readJsonFile(path) {
    const meta = this._queryRegularFile(path);
    if (!meta) throw new Error("not a regular file");
    if (_storeTooBig(0, meta.size)) throw new Error("file too large");
    const [ok, contents] = meta.file.load_contents(null);
    if (!ok) throw new Error("file could not be read");
    if (_storeTooBig(0, contents.length)) throw new Error("file too large");
    return JSON.parse(_decode(contents));
  }

  _loadData() {
    this._ensureDataDir();
    const path = this._getPromptsPath();
    const file = Gio.File.new_for_path(path);

    if (!file.query_exists(null)) {
      const names = this._listJsonCandidates().map((f) => f.name);
      const siblingCount =
        typeof PvCore.countRecoverableVaultJson === "function"
          ? PvCore.countRecoverableVaultJson(names)
          : names.filter((n) => n && n !== "prompts.json").length;
      const seed =
        typeof PvCore.shouldSeedSamples === "function"
          ? PvCore.shouldSeedSamples(false, siblingCount)
          : siblingCount === 0;
      if (!seed) {
        this._prompts = [];
        this._setStatus(
          _("prompts.json is missing. Use Import to restore a backup — sample prompts were not loaded.")
        );
        return;
      }
      this._prompts = _samplePrompts();
      this._saveData({ backup: false });
      return;
    }

    try {
      const parsed = this._readJsonFile(path);
      const list = PvCore.parsePromptsPayload(parsed);
      if (!list) throw new Error("unexpected data format");
      if (_storeTooBig(list.length, 0)) throw new Error("too many prompts");
      this._prompts =
        typeof PvCore.sanitizePromptList === "function"
          ? PvCore.sanitizePromptList(list, _coreDeps())
          : list.map(_sanitizePrompt);
      this._dedupeHotkeySlots();
    } catch (e) {
      const quarantined = this._quarantineFile(path, e);
      this._prompts = [];
      if (quarantined) {
        Main.notifyError(
          _("Prompt Vault"),
          _("Your prompts file was unreadable and has been set aside. Nothing was overwritten.")
        );
      } else {
        this._setStatus(_("Could not read prompts.json — the file was not overwritten."), true);
      }
    }
  }

  _quarantineFile(path, error) {
    try {
      const stamp = GLib.DateTime.new_now_local().format("%Y-%m-%d_%H%M%S");
      const dest = GLib.build_filenamev([this._getDataDir(), `prompts.corrupt-${stamp}.json`]);
      Gio.File.new_for_path(path).move(
        Gio.File.new_for_path(dest),
        Gio.FileCopyFlags.OVERWRITE,
        null,
        null
      );
      global.logWarning(`[Prompt Vault] Unreadable data file moved to ${dest}: ${error}`);
      return dest;
    } catch (e) {
      global.logError(`[Prompt Vault] Could not quarantine corrupt file: ${e}`);
      return null;
    }
  }

  _lockOwnerPid() {
    try {
      if (typeof GLib.get_pid === "function") {
        return Number(GLib.get_pid());
      }
    } catch (e) {
      /* fall through */
    }
    try {
      const [, bytes] = GLib.file_get_contents("/proc/self/stat");
      return Number(String(_decode(bytes)).split(" ")[0]) || 0;
    } catch (e) {
      return 0;
    }
  }

  _pidIsAlive(pid) {
    const n = Number(pid);
    if (!Number.isFinite(n) || n <= 0) return false;
    try {
      return Gio.File.new_for_path("/proc/" + String(n)).query_exists(null);
    } catch (e) {
      return false;
    }
  }

  _writeLockOwner(dir, token) {
    const path = GLib.build_filenamev([dir, "owner"]);
    const pid = this._lockOwnerPid();
    const body =
      "prompt-vault-lock 1\npid=" + pid + "\ntoken=" + token + "\n";
    const file = Gio.File.new_for_path(path);
    file.replace_contents(body, null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
  }

  _readLockOwner(dir) {
    const path = GLib.build_filenamev([dir, "owner"]);
    const file = Gio.File.new_for_path(path);
    if (!file.query_exists(null)) return { pid: null, token: null };
    try {
      const [, bytes] = file.load_contents(null);
      const text = _decode(bytes);
      let pid = null;
      let token = null;
      String(text)
        .split("\n")
        .forEach((line) => {
          if (line.indexOf("pid=") === 0) {
            const n = Number(line.slice(4).trim());
            pid = Number.isFinite(n) ? n : null;
          } else if (line.indexOf("token=") === 0) {
            token = line.slice(6).trim() || null;
          }
        });
      return { pid, token };
    } catch (e) {
      return { pid: null, token: null };
    }
  }

  _newLockToken() {
    return (
      String(this._lockOwnerPid()) +
      "-" +
      String(GLib.random_int_range(100000, 999999)) +
      "-" +
      String(GLib.get_monotonic_time())
    );
  }

  _tryStealDataLock(file, dir, staleSec) {
    const owner = this._readLockOwner(dir);
    if (owner.pid !== null && this._pidIsAlive(owner.pid)) {
      return false;
    }
    let age = NaN;
    try {
      const info = file.query_info("time::modified", Gio.FileQueryInfoFlags.NONE, null);
      const mtime = info.get_attribute_uint64("time::modified");
      age = Math.floor(Date.now() / 1000) - Number(mtime);
    } catch (e) {
      age = NaN;
    }
    // Dead owner → reclaim. Legacy empty lockdir → age-based only.
    if (owner.pid === null) {
      const steal =
        typeof PvCore.shouldStealStaleLock === "function"
          ? PvCore.shouldStealStaleLock(age, staleSec)
          : age > staleSec;
      if (!steal) return false;
    }
    try {
      this._rmTree(dir);
    } catch (e) {
      return false;
    }
    return !file.query_exists(null);
  }

  _rmTree(dirPath) {
    const file = Gio.File.new_for_path(dirPath);
    if (!file.query_exists(null)) return;
    const enumerator = file.enumerate_children(
      "standard::name,standard::type",
      Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
      null
    );
    let info;
    while ((info = enumerator.next_file(null)) !== null) {
      const child = file.get_child(info.get_name());
      if (info.get_file_type() === Gio.FileType.DIRECTORY) {
        this._rmTree(child.get_path());
      } else {
        try {
          child.delete(null);
        } catch (e) {
          /* busy */
        }
      }
    }
    enumerator.close(null);
    file.delete(null);
  }

  _acquireDataLock() {
    const dir = GLib.build_filenamev([this._getDataDir(), "prompts.json.lockdir"]);
    const file = Gio.File.new_for_path(dir);
    const waitSec =
      PvCore && PvCore.LOCK && Number.isFinite(Number(PvCore.LOCK.waitSeconds))
        ? Number(PvCore.LOCK.waitSeconds)
        : 5;
    const staleSec =
      PvCore && PvCore.LOCK && Number.isFinite(Number(PvCore.LOCK.staleSeconds))
        ? Number(PvCore.LOCK.staleSeconds)
        : 10;
    const deadline = GLib.get_monotonic_time() + waitSec * 1000 * 1000;
    const token = this._newLockToken();
    while (GLib.get_monotonic_time() < deadline) {
      try {
        file.make_directory(null);
        try {
          this._writeLockOwner(dir, token);
          return { dir, token };
        } catch (e) {
          try {
            this._rmTree(dir);
          } catch (e2) {
            /* ignore */
          }
          throw e;
        }
      } catch (e) {
        GLib.usleep(25000);
      }
    }
    // Reclaim only when owner PID is dead, or legacy lockdir is clearly stale.
    try {
      if (file.query_exists(null) && this._tryStealDataLock(file, dir, staleSec)) {
        try {
          file.make_directory(null);
          this._writeLockOwner(dir, token);
          global.logWarning("[Prompt Vault] Reclaimed stale/dead data lock");
          return { dir, token };
        } catch (e) {
          /* peer re-acquired */
        }
      }
    } catch (e) {
      /* query failed — fall through to refuse */
    }
    return null;
  }

  _releaseDataLock(lock) {
    if (!lock || !lock.dir) return;
    const dir = lock.dir;
    const token = lock.token;
    const owner = this._readLockOwner(dir);
    if (owner.token !== null && token && owner.token !== token) {
      return; // peer stole — never delete their lock
    }
    const releasing = dir + ".release." + String(token || "x").slice(0, 12);
    try {
      Gio.File.new_for_path(dir).move(
        Gio.File.new_for_path(releasing),
        Gio.FileCopyFlags.NONE,
        null,
        null
      );
      this._rmTree(releasing);
    } catch (e) {
      try {
        // Fallback: only delete if token still matches
        const again = this._readLockOwner(dir);
        if (!token || again.token === token || again.token === null) {
          this._rmTree(dir);
        }
      } catch (e2) {
        /* already gone */
      }
    }
  }

  _saveData({ backup = false } = {}) {
    this._lastSelfSave = Date.now();
    const lock = this._acquireDataLock();
    const mayWrite =
      typeof PvCore.shouldWriteAfterLockAttempt === "function"
        ? PvCore.shouldWriteAfterLockAttempt(!!lock)
        : !!lock;
    if (!mayWrite) {
      global.logWarning("[Prompt Vault] Could not acquire data lock; refusing save");
      this._setStatus(_("Could not lock the vault — try again in a moment."), true);
      return false;
    }
    try {
      this._ensureDataDir();
      const path = this._getPromptsPath();
      const file = Gio.File.new_for_path(path);

      if (backup && this.auto_backup && file.query_exists(null)) {
        try {
          file.copy(
            Gio.File.new_for_path(this._getRollingBackupPath()),
            Gio.FileCopyFlags.OVERWRITE,
            null,
            null
          );
          this._setMode(Gio.File.new_for_path(this._getRollingBackupPath()), 0o600);
        } catch (e) {
          global.logWarning(`[Prompt Vault] Auto-backup failed: ${e}`);
        }
      }

      this._mergeForWriteFromDiskFile(path, backup);
      this._writeFile(path, this._serialize(), true);
      if (this._deletedVaultIds) this._deletedVaultIds.clear();
      return true;
    } catch (e) {
      global.logError(`[Prompt Vault] Save failed: ${e}`);
      this._setStatus(_("Could not save changes."), true);
      Main.notifyError(_("Prompt Vault"), _("Failed to save prompts: ") + e.message);
      return false;
    } finally {
      this._releaseDataLock(lock);
    }
  }

  _mergeForWriteFromDiskFile(path, memoryWins) {
    try {
      if (!GLib.file_test(path, GLib.FileTest.IS_REGULAR)) return;
      const parsed = this._readJsonFile(path);
      const list = PvCore.parsePromptsPayload(parsed);
      if (!list) return;
      if (typeof PvCore.mergeForWrite === "function") {
        const diskPrompts =
          typeof PvCore.sanitizePromptList === "function"
            ? PvCore.sanitizePromptList(list, _coreDeps())
            : list.map(_sanitizePrompt);
        this._prompts = PvCore.mergeForWrite(
          this._prompts,
          diskPrompts,
          this._deletedVaultIds ? Array.from(this._deletedVaultIds) : [],
          !!memoryWins
        );
        return;
      }
    } catch (e) {
      /* disk unreadable or raced — fall back to usage merge */
    }
    this._mergeUsageFromDiskFile(path);
  }

  _mergeUsageFromDiskFile(path) {
    try {
      if (!GLib.file_test(path, GLib.FileTest.IS_REGULAR)) return;
      const parsed = this._readJsonFile(path);
      const list = PvCore.parsePromptsPayload(parsed);
      if (!list) return;
      if (typeof PvCore.mergeUsageFromDisk === "function") {
        const diskPrompts =
          typeof PvCore.sanitizePromptList === "function"
            ? PvCore.sanitizePromptList(list, _coreDeps())
            : list.map(_sanitizePrompt);
        this._prompts = PvCore.mergeUsageFromDisk(this._prompts, diskPrompts);
      }
    } catch (e) {
      /* disk unreadable or raced — keep in-memory state */
    }
  }

  _onDataDirChanged() {
    if (this._editDialog) this._editDialog.close();
    if (this._viewMode !== "list") this._showListView();
    this._loadData();
    this._applyDefaultFilter();
    this._renderList();
    this._setStatus(_("Loaded prompts from the configured folder."));
  }

  // -- UI construction ------------------------------------------------------

  _buildUi() {
    this._root = new St.BoxLayout({ vertical: true, style_class: "prompt-vault-root" });
    this.setContent(this._root);

    this._headerRow = new St.BoxLayout({ vertical: false, style_class: "prompt-vault-header" });
    this._backBtn = this._mkIconBtn("go-previous-symbolic", _("Back to list"), () => this._showListView());
    this._backBtn.hide();
    this._headerRow.add(this._backBtn, { expand: false, y_align: St.Align.MIDDLE, y_fill: false });
    this._headerLabel = new St.Label({ text: _("Prompt Vault"), style_class: "prompt-vault-title" });
    this._headerRow.add(this._headerLabel, { expand: true, x_fill: true, y_fill: false, y_align: St.Align.MIDDLE });
    this._countBadge = new St.Label({ text: "", style_class: "prompt-vault-count-badge" });
    this._headerRow.add(this._countBadge, { expand: false, y_fill: false, y_align: St.Align.MIDDLE });
    this._root.add(this._headerRow, { x_fill: true });


    // ---- List view --------------------------------------------------------
    this._listPanel = new St.BoxLayout({ vertical: true, style_class: "prompt-vault-list-panel" });

    const searchRow = new St.BoxLayout({ vertical: false, style_class: "prompt-vault-search-row" });
    this._searchEntry = new St.Entry({
      hint_text: _("Search title, category, tags, text…"),
      style_class: "prompt-vault-search",
      can_focus: true,
    });
    this._searchEntry.clutter_text.connect("text-changed", () => {
      const raw = this._searchEntry.get_text();
      if (this._searchDebounceId) {
        Mainloop.source_remove(this._searchDebounceId);
        this._timeouts.delete(this._searchDebounceId);
        this._searchDebounceId = 0;
      }
      this._searchDebounceId = this._addTimeout(70, () => {
        this._searchDebounceId = 0;
        this._searchQuery = (raw || "").trim().toLowerCase();
        this._renderList();
        return GLib.SOURCE_REMOVE;
      });
    });
    this._wireDeskletEntry(this._searchEntry);
    searchRow.add(this._searchEntry, { expand: true, x_fill: true });
    this._clearBtn = this._mkIconBtn("edit-clear-symbolic", _("Clear search"), () => {
      this._searchEntry.set_text("");
      this._focusEntry(this._searchEntry);
    });
    searchRow.add(this._clearBtn, { expand: false });
    this._listPanel.add(searchRow, { x_fill: true });

    // Fixed chip strip: All · Favorites · up to 3 categories · ⋯ (overflow menu).
    // No horizontal ScrollView — avoids hit-testing bugs with the list below.
    this._filterRow = new St.BoxLayout({
      vertical: false,
      style_class: "prompt-vault-filters",
      reactive: true,
    });
    this._filterCatsKey = "";
    this._listPanel.add(this._filterRow, { x_fill: true, expand: false });

    // Tag strip: cross-cutting platform/domain filter, independent of category.
    this._tagRow = new St.BoxLayout({
      vertical: false,
      style_class: "prompt-vault-filters",
      reactive: true,
    });
    this._listPanel.add(this._tagRow, { x_fill: true, expand: false });

    this._scrollView = new St.ScrollView({ style_class: "prompt-vault-scroll" });
    this._scrollView.set_policy(St.PolicyType.NEVER, St.PolicyType.AUTOMATIC);
    try {
      // Prevent list content from receiving clicks outside its allocated box
      // (common after scrolling — hits land on chips visually but miss them).
      this._scrollView.clip_to_allocation = true;
    } catch (e) {
      /* older St */
    }
    this._listBox = new St.BoxLayout({ vertical: true, style_class: "prompt-vault-list" });
    this._scrollView.add_actor(this._listBox);
    // Never expand:true here — St.BoxLayout would steal height from the footer
    // toolbar and make the action buttons disappear or clip to 0.
    this._listPanel.add(this._scrollView, { expand: false, x_fill: true, y_fill: false });

    this._root.add(this._listPanel, { expand: false, x_fill: true, y_fill: false });

    // Footer toolbar is a root sibling (not inside listPanel) so list reflows
    // and template view cannot crush or orphan its actors.
    this._buildStableToolbar();
    this._root.add(this._toolbar, { x_fill: true, expand: false, y_fill: false });

    this._buildTemplatePanel();

    // Status line: an icon carries the meaning too, so success/error is never
    // signalled by color alone (WCAG 1.4.1 Use of Color).
    this._statusRow = new St.BoxLayout({ vertical: false, style_class: "prompt-vault-status-row" });
    this._statusIcon = new St.Icon({
      icon_name: "dialog-information-symbolic",
      icon_type: St.IconType.SYMBOLIC,
      icon_size: 14,
      style_class: "prompt-vault-status-icon",
    });
    this._statusIcon.hide();
    this._statusRow.add(this._statusIcon, { y_align: St.Align.MIDDLE, y_fill: false });
    this._status = new St.Label({ text: "", style_class: "prompt-vault-status" });
    this._status.clutter_text.line_wrap = true;
    this._statusRow.add(this._status, { expand: true, x_fill: true, y_align: St.Align.MIDDLE });
    this._root.add(this._statusRow, { x_fill: true });
  }

  /**
   * Footer toolbar: readable labels at every width.
   * Packing changes use destroy-and-recreate (never reparent live buttons).
   */
  _buildStableToolbar() {
    this._toolbar = new St.BoxLayout({
      vertical: true,
      style_class: "prompt-vault-toolbar",
      reactive: true,
    });
    this._toolbarMode = null;
    this._toolbarById = Object.create(null);
    this._toolbarLabels = {
      add: _("Add prompt"),
      shortcuts: _("Shortcuts"),
      export: _("Export"),
      import: _("Import"),
      folder: _("Data folder"),
    };
    this._toolbarTips = {
      add: _("Create a new prompt"),
      shortcuts: _("Turn on Super+Ctrl+1–9 to paste into any app"),
      export: _("Save a backup copy of all prompts"),
      import: _("Add prompts from a backup file"),
      folder: _("Open the folder where prompts are stored"),
    };
    this._toolbarHandlers = {
      add: () => this._openEditor(null),
      shortcuts: () => this._setupKeyboardShortcuts(),
      export: () => this._exportBackup(),
      import: () => this._importBackup(false),
      folder: () => this._openDataFolder(),
    };
    this._remountToolbar(true);
  }

  _clearToolbarActors() {
    if (!this._toolbar) return;
    while (this._toolbar.get_n_children() > 0) {
      const child = this._toolbar.get_child_at_index(0);
      this._toolbar.remove_actor(child);
      try {
        child.destroy();
      } catch (e) {
        /* ignore */
      }
    }
    this._toolbarById = Object.create(null);
  }

  _remountToolbar(force) {
    if (!this._toolbar) return;
    const mode = PvCore.toolbarLayoutMode(this._getPanelWidth());
    const plan = PvCore.toolbarMountPlan({
      existingRowCount: this._toolbar.get_n_children(),
      currentMode: this._toolbarMode,
      nextMode: mode,
    });
    if (!force && plan.op === "noop") {
      this._applyToolbarDensity(mode);
      return;
    }
    if (!plan.rows || !plan.rows.length) {
      global.logError("[Prompt Vault] toolbar mount plan missing rows");
      return;
    }

    // Destroy previous rows+buttons, then create fresh actors for this mode.
    // Never reparent surviving button refs — that was the vanish bug.
    this._clearToolbarActors();

    const styleClass = {
      primary: "prompt-vault-btn-primary",
      shortcuts: "prompt-vault-btn-shortcuts",
      "": null,
    };

    for (const rowSpec of plan.rows) {
      const row = new St.BoxLayout({
        vertical: false,
        style_class: "prompt-vault-toolbar-row",
      });
      for (const btnSpec of rowSpec.buttons) {
        const extra = styleClass[btnSpec.style] || null;
        const btn = this._mkTextBtn(
          row,
          btnSpec.icon,
          this._toolbarLabels[btnSpec.id] || btnSpec.id,
          this._toolbarHandlers[btnSpec.id] || (() => {}),
          extra,
          this._toolbarTips[btnSpec.id] || this._toolbarLabels[btnSpec.id]
        );
        this._toolbarById[btnSpec.id] = btn;
      }
      this._toolbar.add(row, { x_fill: true, expand: false });
    }

    this._toolbarMode = plan.mode || mode;
    this._applyToolbarDensity(this._toolbarMode);
    this._toolbar.queue_relayout();
  }

  _applyToolbarDensity(mode) {
    if (!this._toolbar) return;
    if (mode === "stack") this._toolbar.add_style_class_name("prompt-vault-toolbar-compact");
    else this._toolbar.remove_style_class_name("prompt-vault-toolbar-compact");
  }

  /** Called from dimension changes — remount only when packing mode changes. */
  _updateToolbarChrome() {
    this._remountToolbar(false);
  }

  _buildTemplatePanel() {
    this._templatePanel = new St.BoxLayout({ vertical: true, style_class: "prompt-vault-panel" });
    this._templatePanel.hide();

    this._templateSubtitle = new St.Label({ text: "", style_class: "prompt-vault-panel-subtitle" });
    this._templateSubtitle.clutter_text.line_wrap = true;
    this._templatePanel.add(this._templateSubtitle, { x_fill: true });

    this._templateScroll = new St.ScrollView({ style_class: "prompt-vault-edit-scroll" });
    this._templateScroll.set_policy(St.PolicyType.NEVER, St.PolicyType.AUTOMATIC);
    this._templateFieldsBox = new St.BoxLayout({ vertical: true, style_class: "prompt-vault-edit-form" });
    this._templateScroll.add_actor(this._templateFieldsBox);
    this._templatePanel.add(this._templateScroll, { expand: true, x_fill: true, y_fill: true });

    this._templatePanel.add(
      new St.Label({
        text: _("Tab moves between fields · Esc cancels"),
        style_class: "prompt-vault-kbd-hint",
      }),
      { x_fill: true }
    );

    const actions = new St.BoxLayout({ vertical: false, style_class: "prompt-vault-panel-actions" });
    this._mkPanelBtn(actions, _("Cancel"), () => this._showListView());
    this._mkPanelBtn(actions, _("Copy raw"), () => this._finishTemplateCopy(true), null, "edit-copy-symbolic");
    this._mkPanelBtn(actions, _("Copy filled"), () => this._finishTemplateCopy(false), "prompt-vault-btn-primary", "edit-copy-symbolic");
    this._templatePanel.add(actions, { x_fill: true });

    this._root.add(this._templatePanel, { expand: true, x_fill: true, y_fill: true });
  }

  _mkPanelBtn(parent, label, onClick, extraClass, iconName) {
    const box = new St.BoxLayout({ vertical: false, style_class: "prompt-vault-panel-btn-inner" });
    if (iconName) {
      box.add(
        new St.Icon({ icon_name: iconName, icon_type: St.IconType.SYMBOLIC, icon_size: 15 }),
        { y_align: St.Align.MIDDLE, y_fill: false }
      );
    }
    box.add(
      new St.Label({ text: label, style_class: "prompt-vault-panel-btn-label" }),
      { y_align: St.Align.MIDDLE, y_fill: false }
    );
    const btn = new St.Button({
      style_class: "prompt-vault-panel-btn" + (extraClass ? " " + extraClass : ""),
      can_focus: true,
      child: box,
    });
    this._a11y(btn, label);
    btn.connect("clicked", () => onClick());
    parent.add(btn, { expand: true, x_fill: true });
    return btn;
  }

  _showListView() {
    this._releaseGrab();
    this._lastFocusedEntry = null;
    this._viewMode = "list";
    this._templatePrompt = null;
    this._templateRow = null;
    this._templateEntries = null;
    this._templateFocusChain = [];

    this._listPanel.show();
    if (this._toolbar) this._toolbar.show();
    if (this._howto) this._howto.show();
    this._templatePanel.hide();
    this._backBtn.hide();
    this._headerLabel.text = _("Prompt Vault");
    this._countBadge.show();
    this._renderList();
  }

  _showTemplatePanel(prompt, vars, row) {
    this._viewMode = "template";
    this._templatePrompt = prompt;
    this._templateRow = row;

    this._listPanel.hide();
    if (this._toolbar) this._toolbar.hide();
    if (this._howto) this._howto.hide();
    this._templatePanel.show();
    this._backBtn.show();
    this._headerLabel.text = _("Fill placeholders");
    this._countBadge.hide();

    this._templateSubtitle.text = "“" + prompt.title + "”";
    this._templateFieldsBox.destroy_all_children();
    this._templateEntries = {};
    this._templateFocusChain = [];

    for (const v of vars) {
      const box = new St.BoxLayout({ vertical: true, style_class: "prompt-vault-field" });
      box.add(
        new St.Label({ text: _("Value for") + " {{" + v + "}}", style_class: "prompt-vault-field-label" }),
        { x_fill: true }
      );
      const entry = new St.Entry({
        style_class: "prompt-vault-input",
        can_focus: true,
        hint_text: _("Enter a value for {{") + v + "}}",
      });
      entry.x_expand = true;
      this._a11y(entry, v);
      this._wireDeskletEntry(entry);
      box.add(entry, { x_fill: true });
      this._templateFieldsBox.add(box, { x_fill: true });
      this._templateEntries[v] = entry;
      this._templateFocusChain.push(entry);
    }

    this._layoutScrollContent(this._templateScroll, this._templateFieldsBox);

    const first = vars[0];
    const focusTarget = first && this._templateEntries ? this._templateEntries[first] : null;
    this._finalizeFormPanel(focusTarget);
  }

  _finishTemplateCopy(raw) {
    const prompt = this._templatePrompt;
    const row = this._templateRow;
    if (!prompt) {
      this._showListView();
      return;
    }
    let values = null;
    if (!raw && this._templateEntries) {
      values = {};
      for (const [k, e] of Object.entries(this._templateEntries)) values[k] = e.get_text();
    }
    const text = PvCore.materializeCopyText(prompt.content, values, !!raw);
    this._showListView();
    this._doCopy(text, prompt, row);
  }

  _openEditor(existing) {
    // Editing lives in the standalone app — a real toolkit where paste,
    // multiline editing and scrolling actually work. The desklet is the
    // retrieval surface (search, click, paste); the app is the writing desk.
    // The vault file monitor keeps both views in sync automatically.
    const appPath = this._resolveBinScript("prompt-vault");
    if (!appPath) {
      this._setStatus(_("Standalone app not found — run ./install.sh first."), true);
      return;
    }
    try {
      const launcher = Gio.SubprocessLauncher.new(Gio.SubprocessFlags.NONE);
      const dataDir = this._getDataDir();
      if (dataDir !== this._getDefaultDataDir()) {
        launcher.setenv("PROMPT_VAULT_DATA_DIR", dataDir, true);
      }
      launcher.spawnv([appPath]);
      this._setStatus(
        existing
          ? _("Edit in the Prompt Vault window — changes appear here automatically.")
          : _("Write your prompt in the Prompt Vault window — it appears here automatically.")
      );
    } catch (e) {
      global.logError(`[Prompt Vault] Could not launch app: ${e}`);
      this._setStatus(_("Could not open the Prompt Vault app."), true);
    }
  }

  // Watch prompts.json for external writes (standalone app, CLI, imports) and
  // reload so the desklet never shows a stale vault. Own writes (e.g. usage
  // counting on copy) are suppressed via _lastSelfSave.
  _watchVaultFile() {
    try {
      const file = Gio.File.new_for_path(this._getPromptsPath());
      this._vaultMonitor = file.monitor_file(Gio.FileMonitorFlags.NONE, null);
      this._vaultMonitor.connect("changed", (_m, _f, _o, eventType) => {
        if (this._destroyed) return;
        if (
          eventType !== Gio.FileMonitorEvent.CHANGES_DONE_HINT &&
          eventType !== Gio.FileMonitorEvent.CREATED
        ) {
          return;
        }
        if (this._lastSelfSave && Date.now() - this._lastSelfSave < 1500) return;
        if (this._vaultReloadPending) return;
        this._vaultReloadPending = true;
        this._addTimeout(400, () => {
          this._vaultReloadPending = false;
          if (this._destroyed) return GLib.SOURCE_REMOVE;
          if (this._lastSelfSave && Date.now() - this._lastSelfSave < 1500) {
            return GLib.SOURCE_REMOVE;
          }
          try {
            this._loadData();
            this._renderList();
          } catch (e) {
            global.logError(`[Prompt Vault] Vault reload failed: ${e}`);
          }
          return GLib.SOURCE_REMOVE;
        });
      });
    } catch (e) {
      global.logWarning(`[Prompt Vault] Could not watch vault file: ${e}`);
    }
  }

  _getPanelWidth() {
    return PvCore.clampPanelWidth(this.panel_width);
  }

  _getInnerContentWidth(panelWidth) {
    return PvCore.innerContentWidth(panelWidth || this._getPanelWidth());
  }

  // St.ScrollView does not propagate parent width to its child. Without an
  // explicit width the inner form stays at 0px wide — labels and entries vanish.
  // IMPORTANT: only use this for form panels. Never force the prompt list box
  // wider than the scroll viewport — that clips the row action buttons.
  _layoutScrollContent(scrollView, innerBox, panelWidth) {
    if (!innerBox) return;
    const innerW = this._getInnerContentWidth(panelWidth);
    try {
      innerBox.set_width(innerW);
    } catch (e) {
      /* older St */
    }
    innerBox.style = `width: ${innerW}px; min-width: ${innerW}px; max-width: ${innerW}px;`;
    if (scrollView) scrollView.queue_relayout();
    innerBox.queue_relayout();
  }

  _refreshFormPanelLayout() {
    const w = this._getPanelWidth();
    if (this._root) {
      this._root.style = `width: ${w}px; max-width: ${w}px; min-width: ${w}px;`;
    }
    this._layoutScrollContent(this._templateScroll, this._templateFieldsBox, w);
    if (this._headerRow) this._headerRow.queue_relayout();
    if (this._templatePanel && this._templatePanel.visible) this._templatePanel.queue_relayout();
  }

  _finalizeFormPanel(focusEntry) {
    this._applyDimensions();
    this._refreshFormPanelLayout();

    const activate = () => {
      if (this._destroyed || this._viewMode !== "template") return;
      this._refreshFormPanelLayout();
      this._ensureGrab();
      if (focusEntry) this._focusEntry(focusEntry);
    };

    this._addTimeout(0, () => {
      activate();
      return GLib.SOURCE_REMOVE;
    });
    this._addTimeout(50, () => {
      activate();
      return GLib.SOURCE_REMOVE;
    });
  }

  _applyDimensions() {
    const w = this._getPanelWidth();
    const h = PvCore.clampListHeight(this.list_height);
    const formH = Math.max(200, Math.min(520, h + 80));
    if (this._root) {
      this._root.style = `width: ${w}px; max-width: ${w}px; min-width: ${w}px;`;
    }
    // Fixed list height keeps the footer toolbar + status pinned below the scroll area.
    if (this._scrollView) this._scrollView.style = `height: ${h}px; max-height: ${h}px; min-height: ${h}px;`;
    if (this._templateScroll) this._templateScroll.style = `height: ${formH}px; min-height: ${formH}px;`;
    this._layoutScrollContent(this._templateScroll, this._templateFieldsBox, w);
    this._updateToolbarChrome();
  }

  // Tracked timeout so nothing fires after the desklet is removed.
  _addTimeout(ms, fn) {
    const id = Mainloop.timeout_add(ms, () => {
      this._timeouts.delete(id);
      if (this._destroyed) return GLib.SOURCE_REMOVE;
      return fn();
    });
    this._timeouts.add(id);
    return id;
  }

  // -- Keyboard grab --------------------------------------------------------
  // A real compositor grab is the only reliable way to receive keyboard input
  // on the desktop stage (set_stage_input_mode is unreliable on X11 and a no-op
  // on Wayland). We hold the grab only while a text field needs the keyboard.

  _ensureGrab() {
    if (this._destroyed) return false;
    if (this._grabbed) return true;

    let ok = false;
    try {
      // Use the desklet actor (same pattern as deskletManager.setModal) — not the
      // inner content box, which is not a valid keyboard-focus target.
      ok = Main.pushModal(this.actor);
    } catch (e) {
      global.logWarning(`[Prompt Vault] pushModal failed: ${e}`);
      ok = false;
    }

    if (ok) {
      this._grabbed = true;
      // Click outside the desklet dismisses the grab (proven popup pattern).
      this._stageCaptureId = global.stage.connect(
        "captured-event",
        (actor, event) => this._onStageCapture(event)
      );
      // pushModal() focuses the modal actor; restore the active text field.
      if (this._lastFocusedEntry) {
        this._refocusLastEntry();
      }
    } else {
      // Best-effort fallback for the rare case where a modal grab is refused.
      try {
        if (global.stage_input_mode !== Cinnamon.StageInputMode.FULLSCREEN) {
          global.set_stage_input_mode(Cinnamon.StageInputMode.FOCUSED);
        }
      } catch (e) {
        /* ignore */
      }
    }
    return this._grabbed;
  }

  _refocusLastEntry() {
    const entry = this._lastFocusedEntry;
    if (!entry || this._destroyed) return;
    try {
      const ct = entry.clutter_text;
      ct.set_editable(true);
      ct.set_selectable(true);
      ct.grab_key_focus();
    } catch (e) {
      /* entry may have been destroyed */
    }
  }

  _releaseGrab() {
    if (this._stageCaptureId) {
      try {
        global.stage.disconnect(this._stageCaptureId);
      } catch (e) {
        /* ignore */
      }
      this._stageCaptureId = 0;
    }

    if (this._grabbed) {
      this._grabbed = false;
      try {
        Main.popModal(this.actor);
      } catch (e) {
        /* modal may have been auto-popped on destroy */
      }
    } else {
      try {
        if (global.stage_input_mode === Cinnamon.StageInputMode.FOCUSED) {
          global.set_stage_input_mode(Cinnamon.StageInputMode.NORMAL);
        }
      } catch (e) {
        /* ignore */
      }
    }

    try {
      global.stage.set_key_focus(null);
    } catch (e) {
      /* ignore */
    }
  }

  _isEntryContextMenuOpen() {
    const entries = [];
    if (this._searchEntry) entries.push(this._searchEntry);
    if (this._templateFocusChain) entries.push(...this._templateFocusChain);
    for (const e of entries) {
      try {
        if (e && e._menu && e._menu.isOpen) return true;
      } catch (err) {
        /* ignore */
      }
    }
    return false;
  }

  _onStageCapture(event) {
    if (!this._grabbed || this._destroyed) return Clutter.EVENT_PROPAGATE;

    // Defer entirely while a menu or confirmation dialog is open: they install
    // their own input handling on top of our grab.
    if (this._menu && this._menu.isOpen) return Clutter.EVENT_PROPAGATE;
    if (this._isEntryContextMenuOpen()) return Clutter.EVENT_PROPAGATE;
    if (this._openDialogs && this._openDialogs.size > 0) return Clutter.EVENT_PROPAGATE;

    let type;
    try {
      type = event.type();
    } catch (e) {
      return Clutter.EVENT_PROPAGATE;
    }
    if (type !== Clutter.EventType.BUTTON_PRESS) return Clutter.EVENT_PROPAGATE;

    const src = event.get_source();
    if (
      src &&
      (typeof src.is_finalized !== "function" || !src.is_finalized()) &&
      this._root &&
      this._root.contains(src)
    ) {
      // Click landed inside the desklet — let it through normally.
      return Clutter.EVENT_PROPAGATE;
    }

    // Click outside the desklet: drop the keyboard grab so the rest of the
    // desktop stays usable. We never discard unsaved edits here.
    this._releaseGrab();
    return Clutter.EVENT_STOP;
  }

  // Acquire the grab (if needed) and move keyboard focus to `entry`.
  _focusEntry(entry) {
    if (!entry || this._destroyed) return;
    this._lastFocusedEntry = entry;
    this._ensureGrab();
    try {
      const ct = entry.clutter_text;
      ct.set_editable(true);
      ct.set_selectable(true);
      if (global.stage.get_key_focus() !== ct) {
        ct.grab_key_focus();
      }
    } catch (e) {
      global.logWarning(`[Prompt Vault] Could not focus entry: ${e}`);
    }
  }

  _focusChain() {
    if (this._viewMode === "template") return this._templateFocusChain || [];
    return [];
  }

  // Move focus to the next/previous field (Tab / Shift+Tab) so keyboard users
  // are never trapped in a single field (WCAG 2.1.2 No Keyboard Trap, 2.4.3).
  _moveFieldFocus(entry, dir) {
    const chain = this._focusChain();
    if (!chain.length) return;
    let i = chain.indexOf(entry);
    if (i < 0) i = dir > 0 ? -1 : 0;
    const next = chain[(i + dir + chain.length) % chain.length];
    if (next) this._focusEntry(next);
  }

  _onEscape(entry) {
    if (this._viewMode === "template") {
      this._showListView();
      return;
    }
    // List view: first Escape clears a non-empty search, second drops the grab.
    if (entry === this._searchEntry && this._searchEntry && this._searchEntry.get_text()) {
      this._searchEntry.set_text("");
      return;
    }
    this._releaseGrab();
  }

  _handleEntryKeyPress(entry, event) {
    const symbol = event.get_key_symbol();
    const shift = _eventHasShift(event);

    if (symbol === Clutter.KEY_Escape) {
      this._onEscape(entry);
      return Clutter.EVENT_STOP;
    }

    // Tab navigation between fields (multiline content included — accessibility
    // beats inserting a literal tab character here).
    if (symbol === Clutter.KEY_Tab || symbol === Clutter.KEY_ISO_Left_Tab) {
      const chain = this._focusChain();
      const trap =
        typeof PvCore.shouldTrapTab === "function"
          ? PvCore.shouldTrapTab(chain.length)
          : chain.length > 0;
      if (!trap) return Clutter.EVENT_PROPAGATE;
      this._moveFieldFocus(entry, shift || symbol === Clutter.KEY_ISO_Left_Tab ? -1 : 1);
      return Clutter.EVENT_STOP;
    }

    return _handleClipboardKeyPress(entry, event);
  }

  _pasteClipboard(entry, target) {
    _pasteIntoEntry(entry, target);
  }

  _wireDeskletEntry(entry) {
    const ct = entry.clutter_text;
    ct.set_editable(true);
    ct.set_selectable(true);
    entry.set_can_focus(true);

    // Right-click context menu (Copy / Paste) — same as Cinnamon's own dialogs.
    try {
      CinnamonEntry.addContextMenu(entry);
    } catch (e) {
      global.logWarning(`[Prompt Vault] Could not add entry context menu: ${e}`);
    }

    const onPress = (actor, event) => {
      if (event) {
        const button = event.get_button();
        // Middle-click paste (primary selection on X11).
        if (button === 2) {
          this._focusEntry(entry);
          this._pasteClipboard(entry, St.ClipboardType.PRIMARY);
          return Clutter.EVENT_STOP;
        }
        // Right-click: context menu handler owns this event.
        if (button === 3) return Clutter.EVENT_PROPAGATE;
      }

      this._lastFocusedEntry = entry;
      this._ensureGrab();
      if (global.stage.get_key_focus() !== ct) {
        try {
          ct.grab_key_focus();
        } catch (e) {
          /* ignore */
        }
      }
      return Clutter.EVENT_PROPAGATE;
    };

    entry.connect("button-press-event", onPress);
    ct.connect("button-press-event", onPress);

    ct.connect("key-focus-in", () => {
      this._lastFocusedEntry = entry;
    });

    ct.connect("key-press-event", (actor, event) => this._handleEntryKeyPress(entry, event));
  }

  _a11y(actor, name) {
    // set_accessible_name is not guaranteed across Clutter/St versions; use it
    // when present, otherwise rely on tooltips and visible labels.
    try {
      if (actor && typeof actor.set_accessible_name === "function") {
        actor.set_accessible_name(name);
      }
    } catch (e) {
      /* ignore */
    }
  }

  _mkIconBtn(iconName, tooltip, onClick, extraClass) {
    const btn = new St.Button({
      style_class: "prompt-vault-icon-btn" + (extraClass ? " " + extraClass : ""),
      can_focus: true,
      child: new St.Icon({
        icon_name: iconName,
        icon_type: St.IconType.SYMBOLIC,
        icon_size: 18,
      }),
    });
    if (tooltip) {
      new Tooltips.Tooltip(btn, tooltip);
      this._a11y(btn, tooltip);
    }
    btn.connect("clicked", () => onClick());
    return btn;
  }

  _mkTextBtn(parent, iconName, label, onClick, extraClass, tooltip) {
    const box = new St.BoxLayout({ vertical: false, style_class: "prompt-vault-toolbar-btn-inner" });
    box.add(
      new St.Icon({ icon_name: iconName, icon_type: St.IconType.SYMBOLIC, icon_size: 16 }),
      { y_align: St.Align.MIDDLE, y_fill: false }
    );
    const text = new St.Label({ text: label, style_class: "prompt-vault-toolbar-label" });
    try {
      text.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
    } catch (e) {
      /* ignore */
    }
    box.add(text, { y_align: St.Align.MIDDLE, y_fill: false, expand: true });
    const btn = new St.Button({
      style_class: "prompt-vault-toolbar-btn" + (extraClass ? " " + extraClass : ""),
      can_focus: true,
      child: box,
      x_expand: true,
    });
    const tip = tooltip || label;
    this._a11y(btn, tip);
    new Tooltips.Tooltip(btn, tip);
    btn.connect("clicked", () => onClick());
    if (parent) parent.add(btn, { expand: true, x_fill: true });
    return btn;
  }

  // -- Status / feedback ----------------------------------------------------

  _setStatus(message, isError) {
    if (!this._status) return;
    this._status.text = message || "";

    if (isError) this._status.add_style_class_name("prompt-vault-status-error");
    else this._status.remove_style_class_name("prompt-vault-status-error");

    if (this._statusIcon) {
      if (message) {
        this._statusIcon.icon_name = isError
          ? "dialog-warning-symbolic"
          : "emblem-ok-symbolic";
        if (isError) this._statusIcon.add_style_class_name("prompt-vault-status-error");
        else this._statusIcon.remove_style_class_name("prompt-vault-status-error");
        this._statusIcon.show();
      } else {
        this._statusIcon.hide();
      }
    }

    if (this._statusTimeoutId) {
      Mainloop.source_remove(this._statusTimeoutId);
      this._statusTimeoutId = 0;
    }
    if (message) {
      this._statusTimeoutId = Mainloop.timeout_add(4000, () => {
        this._statusTimeoutId = 0;
        if (!this._destroyed && this._status) {
          this._status.text = "";
          this._status.remove_style_class_name("prompt-vault-status-error");
          if (this._statusIcon) this._statusIcon.hide();
        }
        return GLib.SOURCE_REMOVE;
      });
    }
  }

  _flashRow(row) {
    if (!row) return;
    try {
      row.add_style_class_name("prompt-vault-row-copied");
    } catch (e) {
      return;
    }
    const id = Mainloop.timeout_add(750, () => {
      this._flashTimeouts.delete(id);
      try {
        row.remove_style_class_name("prompt-vault-row-copied");
      } catch (e) {
        /* row was destroyed by a re-render — nothing to undo */
      }
      return GLib.SOURCE_REMOVE;
    });
    this._flashTimeouts.add(id);
  }

  // -- Filtering & rendering ------------------------------------------------

  _getCategories() {
    return PvCore.uniqueCategories(this._prompts);
  }

  _currentListFilter() {
    return {
      favoritesOnly: !!this._favoritesOnly,
      archivedOnly: !!this._archivedOnly,
      categoryFilter: this._categoryFilter || "all",
      tagFilter: this._tagFilter || "",
    };
  }

  _filteredPrompts() {
    return PvCore.filterAndSortPrompts(this._prompts, {
      favoritesOnly: this._favoritesOnly,
      archivedOnly: this._archivedOnly,
      categoryFilter: this._categoryFilter,
      tagFilter: this._tagFilter,
      searchQuery: this._searchQuery,
      sortMode: this.sort_mode || "recent",
    });
  }

  /**
   * Apply a chip selection. Uses press (not click) so parent actors cannot
   * reinterpret a tiny move as a drag and swallow the gesture.
   */
  _setListFilter(selection) {
    const next = PvCore.selectListFilter(selection, this._currentListFilter());
    const prev = this._currentListFilter();
    if (PvCore.listFilterEquals(prev, next)) {
      this._syncFilterChipActiveState();
      return;
    }
    this._favoritesOnly = next.favoritesOnly;
    this._archivedOnly = !!next.archivedOnly;
    this._categoryFilter = next.categoryFilter;
    this._tagFilter = next.tagFilter || "";
    this._renderList();
  }

  _chipIsActive(selection) {
    const cur = this._currentListFilter();
    return PvCore.listFilterEquals(cur, PvCore.selectListFilter(selection));
  }

  _wireFilterChip(chip, selection) {
    chip._pvFilterSelection = selection;
    chip.connect("button-press-event", (_actor, event) => {
      if (event.get_button() !== 1) return Clutter.EVENT_PROPAGATE;
      this._setListFilter(selection);
      return Clutter.EVENT_STOP;
    });
    chip.connect("clicked", () => {
      this._setListFilter(selection);
    });
  }

  _mkFilterChip(label, selection, extraClass, row) {
    const isActive = selection ? this._chipIsActive(selection) : false;
    const chip = new St.Button({
      label,
      can_focus: true,
      reactive: true,
      track_hover: true,
      style_class:
        "prompt-vault-chip" +
        (isActive ? " prompt-vault-chip-active" : "") +
        (extraClass ? " " + extraClass : ""),
    });
    try {
      chip.set_style(
        "min-height: 36px; padding: 6px 10px; color: #f4f5f7; " +
          "background-color: rgba(255,255,255,0.14); border: 2px solid rgba(255,255,255,0.22); " +
          "border-radius: 11px;"
      );
    } catch (eSt) {
      /* ignore */
    }
    this._a11y(chip, label);
    try {
      if (chip.label_actor && chip.label_actor.clutter_text) {
        chip.label_actor.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
      }
    } catch (e) {
      /* ignore */
    }
    if (selection) this._wireFilterChip(chip, selection);
    (row || this._filterRow).add(chip, { expand: false, y_fill: false, y_align: St.Align.MIDDLE });
    return chip;
  }

  _syncFilterChipActiveState() {
    if (!this._filterRow) return;
    const n = this._filterRow.get_n_children();
    for (let i = 0; i < n; i++) {
      const chip = this._filterRow.get_child_at_index(i);
      if (!chip) continue;
      let active = false;
      if (chip._pvFilterMore) {
        active = !!chip._pvFilterMoreActive;
      } else if (chip._pvFilterSelection) {
        active = this._chipIsActive(chip._pvFilterSelection);
      }
      if (active) chip.add_style_class_name("prompt-vault-chip-active");
      else chip.remove_style_class_name("prompt-vault-chip-active");
      try {
        if (active) {
          chip.set_style(
            "min-height: 36px; padding: 6px 10px; color: #ffffff; " +
              "background-color: #2f62c4; border: 2px solid #2f62c4; border-radius: 11px; font-weight: bold;"
          );
        } else {
          chip.set_style(
            "min-height: 36px; padding: 6px 10px; color: #f4f5f7; " +
              "background-color: rgba(255,255,255,0.14); border: 2px solid rgba(255,255,255,0.22); " +
              "border-radius: 11px;"
          );
        }
      } catch (eSt) {
        /* ignore */
      }
    }
  }

  _openCategoryOverflowMenu(sourceBtn, overflowCategories, isTag) {
    try {
      this._closeRowMenu();
      const menu = new PopupMenu.PopupMenu(sourceBtn, St.Side.TOP);
      menu.actor.add_style_class_name("prompt-vault-row-menu");
      try {
        Main.uiGroup.add_child(menu.actor);
      } catch (e) {
        Main.uiGroup.add_actor(menu.actor);
      }
      menu.actor.hide();
      this._ensureRowMenuManager().addMenu(menu);

      const selected = isTag ? this._tagFilter || "" : !this._favoritesOnly ? this._categoryFilter : "";
      for (const cat of overflowCategories) {
        const item = new PopupMenu.PopupMenuItem(cat);
        if (cat === selected) {
          try {
            item.setOrnament(PopupMenu.OrnamentType.DOT, true);
          } catch (e) {
            /* older PopupMenu */
          }
        }
        item.connect("activate", () => {
          try {
            menu.close(true);
          } catch (e) {
            /* ignore */
          }
          this._setListFilter(isTag ? { type: "tag", tag: cat } : { type: "category", category: cat });
        });
        menu.addMenuItem(item);
      }

      menu.connect("open-state-changed", (_m, isOpen) => {
        if (!isOpen) {
          this._addTimeout(0, () => {
            this._closeRowMenu();
            return GLib.SOURCE_REMOVE;
          });
        }
      });

      this._rowMenu = menu;
      menu.open(true);
    } catch (e) {
      global.logError(`[Prompt Vault] Category menu failed: ${e}`);
      this._setStatus(_("Could not open the category menu."), true);
    }
  }

  _rebuildFilterChips() {
    if (!this._filterRow) return;
    this._filterRow.destroy_all_children();

    this._mkFilterChip(_("All"), { type: "all" });

    const activePrompts = (this._prompts || []).filter((p) => !p.archived);
    const favCount = activePrompts.filter((p) => p.favorite).length;
    const archivedCount = (this._prompts || []).filter((p) => !!p.archived).length;
    const panelW = this._getPanelWidth();
    // Narrow panels: short labels + fewer category chips so text stays readable.
    const narrow = panelW > 0 && panelW < 400;
    const favLabel = "★" + (favCount ? " " + favCount : "");
    this._mkFilterChip(favLabel, { type: "favorites" }, "prompt-vault-chip-fav");

    const archLabel = _("Archived") + (archivedCount ? " " + archivedCount : "");
    this._mkFilterChip(archLabel, { type: "archived" }, "prompt-vault-chip-archived");

    if (this._archivedOnly) {
      // Keep archive view simple and focused.
      return;
    }

    const cats = this._getCategories();
    const selectedCat =
      !this._favoritesOnly && this._categoryFilter && this._categoryFilter !== "all"
        ? this._categoryFilter
        : "";
    const maxCats = narrow ? 1 : 3;
    const parts = PvCore.partitionCategoryChips(cats, selectedCat, maxCats);

    for (const cat of parts.visible) {
      const chipLabel =
        narrow && cat.length > 10 ? cat.slice(0, 9) + "…" : cat;
      this._mkFilterChip(chipLabel, { type: "category", category: cat });
    }

    if (parts.overflow.length) {
      const moreActive = !!(selectedCat && parts.overflow.indexOf(selectedCat) >= 0);
      const moreBtn = this._mkFilterChip("⋯", null, "prompt-vault-chip-more");
      moreBtn._pvFilterMore = true;
      moreBtn._pvFilterMoreActive = moreActive;
      if (moreActive) moreBtn.add_style_class_name("prompt-vault-chip-active");
      this._a11y(moreBtn, _("More categories"));
      new Tooltips.Tooltip(moreBtn, _("More categories"));
      const openMore = () => this._openCategoryOverflowMenu(moreBtn, parts.overflow);
      moreBtn.connect("button-press-event", (_a, event) => {
        if (event.get_button() !== 1) return Clutter.EVENT_PROPAGATE;
        openMore();
        return Clutter.EVENT_STOP;
      });
      moreBtn.connect("clicked", openMore);
    }
  }

  _rebuildTagChips() {
    if (!this._tagRow) return;
    this._tagRow.destroy_all_children();
    if (this._archivedOnly) return;
    const counts = PvCore.tagCounts(this._prompts);
    const allTags = PvCore.topTags(this._prompts);
    if (!allTags.length) return;
    const panelW = this._getPanelWidth();
    const narrow = panelW > 0 && panelW < 400;
    const maxVisible = narrow ? 1 : 3;
    const cur = (this._tagFilter || "").toLowerCase();
    const parts = PvCore.partitionCategoryChips(allTags, this._tagFilter || "", maxVisible);

    const mkTag = (tag) => {
      const isActive = cur !== "" && tag.toLowerCase() === cur;
      let label = "#" + tag;
      if (label.length > 16) label = label.slice(0, 15) + "…";
      const chip = this._mkFilterChip(label, null, "prompt-vault-chip-tag" + (isActive ? " prompt-vault-chip-active" : ""), this._tagRow);
      if (isActive) {
        try {
          chip.set_style(
            "min-height: 36px; padding: 6px 10px; color: #ffffff; " +
              "background-color: #2f62c4; border: 2px solid #2f62c4; border-radius: 11px; font-weight: bold;"
          );
        } catch (eSt) {
          /* ignore */
        }
      }
      const sel = { type: "tag", tag };
      chip.connect("button-press-event", (_a, event) => {
        if (event.get_button() !== 1) return Clutter.EVENT_PROPAGATE;
        this._setListFilter(sel);
        return Clutter.EVENT_STOP;
      });
      chip.connect("clicked", () => this._setListFilter(sel));
      this._a11y(chip, _("Filter by tag") + ": " + tag + " (" + (counts[tag] || 0) + ")");
      new Tooltips.Tooltip(chip, tag + " — " + (counts[tag] || 0) + " " + _("prompts"));
    };

    for (const tag of parts.visible) mkTag(tag);

    if (parts.overflow.length) {
      const moreActive = !!(cur && parts.overflow.some((t) => t.toLowerCase() === cur));
      const moreBtn = this._mkFilterChip("#⋯", null, "prompt-vault-chip-more" + (moreActive ? " prompt-vault-chip-active" : ""), this._tagRow);
      this._a11y(moreBtn, _("More tags"));
      new Tooltips.Tooltip(moreBtn, _("More tags"));
      const openMore = () => this._openCategoryOverflowMenu(moreBtn, parts.overflow, true);
      moreBtn.connect("button-press-event", (_a, event) => {
        if (event.get_button() !== 1) return Clutter.EVENT_PROPAGATE;
        openMore();
        return Clutter.EVENT_STOP;
      });
      moreBtn.connect("clicked", openMore);
    }
  }

  _renderFilters() {
    if (!this._filterRow) return;
    const cats = this._getCategories();
    const favCount = this._prompts.filter((p) => p.favorite).length;
    const key =
      cats.join("\0") +
      "|" +
      favCount +
      "|" +
      PvCore.topTags(this._prompts).join("\0") +
      "|" +
      PvCore.listFilterSignature(this._currentListFilter());
    // Rebuild when categories or the active filter change (selected overflow
    // category must be promoted into the visible chip slots).
    if (key !== this._filterCatsKey || this._filterRow.get_n_children() === 0) {
      this._filterCatsKey = key;
      this._rebuildFilterChips();
      this._rebuildTagChips();
    } else {
      this._syncFilterChipActiveState();
    }
  }

  _renderList() {
    if (!this._listBox) return;
    this._closeRowMenu();
    this._renderFilters();
    this._listBox.destroy_all_children();

    const items = this._filteredPrompts();

    // Update count badge.
    const total = this._prompts.length;
    if (this._countBadge) {
      this._countBadge.text =
        items.length === total
          ? `${total} ${total === 1 ? _("prompt") : _("prompts")}`
          : `${items.length} / ${total}`;
    }

    if (items.length === 0) {
      const empty = new St.Label({
        text:
          total === 0
            ? _("No prompts yet. Click “Add prompt” to create your first one.")
            : _("Nothing matches your search or filter."),
        style_class: "prompt-vault-empty",
      });
      empty.clutter_text.line_wrap = true;
      this._listBox.add(empty, { x_fill: true });
      return;
    }

    for (const prompt of items) {
      try {
        this._listBox.add(this._buildPromptRow(prompt), { x_fill: true });
      } catch (e) {
        global.logError(`[Prompt Vault] Failed to render prompt “${prompt && prompt.title}”: ${e}`);
      }
    }
  }

  _usageText(p) {
    if (!p.useCount) return _("Not copied yet");
    return p.useCount === 1 ? _("Copied once") : `${_("Copied")} ${p.useCount}×`;
  }

  _buildPromptRow(prompt) {
    const row = new St.BoxLayout({ vertical: false, style_class: "prompt-vault-row" });

    const star = this._mkIconBtn(
      prompt.favorite ? "starred-symbolic" : "non-starred-symbolic",
      prompt.favorite ? _("Remove from favorites") : _("Add to favorites"),
      () => this._toggleFavorite(prompt.id),
      prompt.favorite ? "prompt-vault-star-active" : "prompt-vault-star"
    );
    row.add(star, { expand: false, y_align: St.Align.START, y_fill: false });

    // Use a plain box (not St.Button) so content stays left-aligned — St.Button
    // centers its child and caused the large gap after the star.
    const body = new St.BoxLayout({
      vertical: true,
      reactive: true,
      can_focus: true,
      style_class: "prompt-vault-row-body prompt-vault-row-bodybtn",
      track_hover: true,
    });

    // Labels must stay non-reactive so presses hit `body` (not ClutterText).
    // The list ScrollView steals button-release on tiny moves — copy on press.
    const passthroughLabel = (label) => {
      try {
        label.reactive = false;
      } catch (e) {
        /* older St */
      }
      try {
        if (label.clutter_text) label.clutter_text.reactive = false;
      } catch (e2) {
        /* ignore */
      }
      return label;
    };

    const title = passthroughLabel(
      new St.Label({ text: prompt.title, style_class: "prompt-vault-row-title" })
    );
    title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    new Tooltips.Tooltip(title, prompt.title);
    body.add(title, { x_fill: true, expand: false });

    if (prompt.hotkeySlot) {
      const combo = _formatHotkeyBadge(prompt.hotkeySlot);
      const shortcut = passthroughLabel(
        new St.Label({
          text: combo,
          style_class: "prompt-vault-row-shortcut",
        })
      );
      shortcut.clutter_text.ellipsize = Pango.EllipsizeMode.END;
      new Tooltips.Tooltip(shortcut, _("Paste via") + " " + combo);
      body.add(shortcut, { x_fill: true, expand: false });
    }

    const chips = new St.BoxLayout({
      vertical: false,
      reactive: false,
      style_class: "prompt-vault-row-chips",
    });
    const cat = passthroughLabel(
      new St.Label({ text: prompt.category, style_class: "prompt-vault-category" })
    );
    cat.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    new Tooltips.Tooltip(cat, prompt.category);
    chips.add(cat, { expand: false, y_align: St.Align.MIDDLE, y_fill: false });

    if (this.show_tags && prompt.tags.length) {
      const maxTags = 2;
      const shown = prompt.tags.slice(0, maxTags);
      for (const tag of shown) {
        const chip = passthroughLabel(
          new St.Label({
            text: "#" + tag,
            style_class: "prompt-vault-tag-chip",
          })
        );
        chip.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        new Tooltips.Tooltip(chip, "#" + tag);
        chips.add(chip, { expand: false, y_align: St.Align.MIDDLE, y_fill: false });
      }
      if (prompt.tags.length > maxTags) {
        const plusChip = passthroughLabel(
          new St.Label({
            text: "+" + (prompt.tags.length - maxTags),
            style_class: "prompt-vault-tag-chip",
          })
        );
        new Tooltips.Tooltip(plusChip, _("+{count} more tags").replace("{count}", prompt.tags.length - maxTags));
        chips.add(plusChip, { expand: false, y_align: St.Align.MIDDLE, y_fill: false });
      }
    }

    body.add(chips, { x_fill: true, expand: false });

    const copyTip = _("Copy") + ": " + prompt.title;
    this._a11y(body, copyTip);
    new Tooltips.Tooltip(body, prompt.title);
    const doCopy = () => this._copyPrompt(prompt, row);
    body.connect("button-press-event", (_a, event) => {
      if (event.get_button() !== 1) return Clutter.EVENT_PROPAGATE;
      doCopy();
      return Clutter.EVENT_STOP;
    });
    body.connect("key-press-event", (_a, event) => {
      const sym = event.get_key_symbol();
      if (sym === Clutter.KEY_Return || sym === Clutter.KEY_KP_Enter || sym === Clutter.KEY_space) {
        doCopy();
        return Clutter.EVENT_STOP;
      }
      return Clutter.EVENT_PROPAGATE;
    });
    row.add(body, { expand: true, x_fill: true });

    const actions = new St.BoxLayout({ vertical: false, style_class: "prompt-vault-actions" });
    const moreBtn = this._mkIconBtn("open-menu-symbolic", _("More actions"), () => {
      this._openRowMoreMenu(moreBtn, prompt, row);
    });
    actions.add(moreBtn);
    row.add(actions, { expand: false, y_align: St.Align.START, y_fill: false });

    return row;
  }

  // -- Actions --------------------------------------------------------------

  _ensureRowMenuManager() {
    if (!this._rowMenuManager) {
      this._rowMenuManager = new PopupMenu.PopupMenuManager(this);
    }
    return this._rowMenuManager;
  }

  _closeRowMenu() {
    if (!this._rowMenu) return;
    const menu = this._rowMenu;
    this._rowMenu = null;
    try {
      if (menu.isOpen) menu.close(false);
    } catch (e) {
      /* ignore */
    }
    try {
      if (this._rowMenuManager) this._rowMenuManager.removeMenu(menu);
    } catch (e) {
      /* ignore */
    }
    try {
      menu.destroy();
    } catch (e) {
      /* ignore */
    }
  }

  _openRowMoreMenu(sourceBtn, prompt, row) {
    try {
      this._closeRowMenu();

      // Cinnamon PopupMenu(sourceActor, orientation) — NOT (actor, align, side).
      const menu = new PopupMenu.PopupMenu(sourceBtn, St.Side.TOP);
      menu.actor.add_style_class_name("prompt-vault-row-menu");
      try {
        Main.uiGroup.add_child(menu.actor);
      } catch (e) {
        Main.uiGroup.add_actor(menu.actor);
      }
      menu.actor.hide();
      this._ensureRowMenuManager().addMenu(menu);

      const addItem = (label, fn) => {
        const item = new PopupMenu.PopupMenuItem(label);
        item.connect("activate", () => {
          try {
            menu.close(true);
          } catch (e) {
            /* ignore */
          }
          fn();
        });
        menu.addMenuItem(item);
      };

      addItem(_("Edit"), () => this._openEditor(prompt));
      addItem(_("Duplicate"), () => this._duplicatePrompt(prompt));
      menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
      if (prompt.archived) {
        addItem(_("Restore"), () => this._setPromptArchived(prompt, false));
        addItem(_("Delete permanently"), () => this._deletePrompt(prompt, { permanent: true }));
      } else {
        addItem(_("Archive"), () => this._setPromptArchived(prompt, true));
        addItem(_("Delete"), () => this._deletePrompt(prompt));
      }

      menu.connect("open-state-changed", (_m, isOpen) => {
        if (!isOpen) {
          this._addTimeout(0, () => {
            this._closeRowMenu();
            return GLib.SOURCE_REMOVE;
          });
        }
      });

      this._rowMenu = menu;
      menu.open(true);
    } catch (e) {
      global.logError(`[Prompt Vault] More menu failed: ${e}`);
      this._setStatus(_("Could not open the actions menu."), true);
    }
  }

  _copyPrompt(prompt, row) {
    const plan = PvCore.resolveCopyPlan(prompt.content, this.always_copy_raw);
    if (plan.action === "fill") {
      this._showTemplatePanel(prompt, plan.vars, row);
      return;
    }
    this._doCopy(plan.text, prompt, row);
  }

  _doCopy(text, prompt, row) {
    if (!text || !String(text).trim()) {
      this._setStatus(_("This prompt has no text to copy."), true);
      return;
    }
    try {
      _setClipboardText(text);
    } catch (e) {
      this._setStatus(_("Could not access the clipboard."), true);
      return;
    }

    const idx = this._prompts.findIndex((p) => p.id === prompt.id);
    let usageSaved = true;
    if (idx >= 0) {
      this._prompts[idx].lastUsedAt = _nowIso();
      this._prompts[idx].useCount = (this._prompts[idx].useCount || 0) + 1;
      usageSaved = this._saveData({ backup: false });
      if (row && row._pvUsageLabel) {
        try {
          const n = this._prompts[idx].useCount || 0;
          row._pvUsageLabel.set_text(n ? `${n}×` : "");
        } catch (e) {
          /* row gone */
        }
      }
    }

    // The user's next move after a copy is almost always to paste elsewhere, so
    // drop any keyboard grab (e.g. from the search box) to keep the desktop free.
    this._releaseGrab();

    if (usageSaved) {
      this._setStatus(`${_("Copied")} “${prompt.title}”`);
    } else {
      this._setStatus(
        `${_("Copied")} “${prompt.title}”. ${_("Usage was not saved — vault is locked; try again.")}`,
        true
      );
    }
    this._flashRow(row);
  }

  _toggleFavorite(id) {
    const idx = this._prompts.findIndex((p) => p.id === id);
    if (idx < 0) return;
    this._prompts[idx].favorite = !this._prompts[idx].favorite;
    this._prompts[idx].updatedAt = _nowIso();
    this._saveData({ backup: true });
    this._renderList();
  }

  _commitPrompt(existing, values) {
    const plan =
      typeof PvCore.buildPromptCommit === "function"
        ? PvCore.buildPromptCommit(this._prompts, existing, values, _coreDeps())
        : null;

    if (!plan || !plan.ok) {
      this._setStatus(_("That prompt no longer exists."), true);
      return false;
    }

    this._prompts = plan.next;
    if (this._saveData({ backup: true })) {
      if (this._viewMode === "list") this._renderList();
      this._setStatus(existing ? _("Prompt updated.") : _("Prompt added."));
      return true;
    }
    this._prompts = plan.snapshot;
    return false;
  }

  _duplicatePrompt(prompt) {
    const now = _nowIso();
    this._prompts.push(
      Object.assign({}, prompt, {
        id: GLib.uuid_string_random(),
        title: _clampStr(prompt.title + " " + _("(copy)"), LIMITS.title),
        favorite: false,
        hotkeySlot: 0,
        createdAt: now,
        updatedAt: now,
        lastUsedAt: null,
        useCount: 0,
      })
    );
    if (this._saveData({ backup: true })) {
      this._renderList();
      this._setStatus(_("Prompt duplicated."));
    }
  }

  _setPromptArchived(prompt, archived) {
    const idx = this._prompts.findIndex((p) => p.id === prompt.id);
    if (idx < 0) return;
    const next = Object.assign({}, this._prompts[idx], {
      archived: !!archived,
      updatedAt: _nowIso(),
    });
    if (next.archived) next.hotkeySlot = 0;
    this._prompts[idx] = next;
    if (this._saveData({ backup: true })) {
      this._renderList();
      this._setStatus(next.archived ? _("Archived — out of the way. Its paste key was removed.") : _("Restored to your vault."));
    }
  }

  _deletePrompt(prompt, opts) {
    opts = opts || {};
    const permanent = !!opts.permanent || !!prompt.archived;
    const doDelete = () => {
      if (!this._deletedVaultIds) this._deletedVaultIds = new Set();
      this._deletedVaultIds.add(prompt.id);
      this._prompts = this._prompts.filter((p) => p.id !== prompt.id);
      if (this._saveData({ backup: true })) {
        this._renderList();
        this._setStatus(permanent ? _("Prompt deleted permanently.") : _("Prompt deleted."));
      }
    };

    if (this.confirm_delete) {
      const msg = permanent
        ? _("Delete this prompt permanently?") + "\n\n“" + prompt.title + "”\n\n" + _("This cannot be undone.")
        : _("Delete this prompt?") + "\n\n“" + prompt.title + "”\n\n" + _("Tip: use Archive if you might need it later.");
      const dialog = new ModalDialog.ConfirmDialog(msg, () => doDelete());
      this._trackDialog(dialog);
      dialog.open();
    } else {
      doDelete();
    }
  }

  // -- Confirm dialogs (delete / import replace only) -----------------------

  _trackDialog(dialog) {
    this._openDialogs.add(dialog);
    try {
      dialog._group.connect("destroy", () => this._openDialogs.delete(dialog));
    } catch (e) {
      /* ignore */
    }
  }

  // -- Export / import / folder --------------------------------------------

  _exportBackup() {
    try {
      this._ensureDataDir();
      const dest = this._getTimestampBackupPath();
      this._writeFile(dest, this._serialize(), true);
      this._setStatus(`${_("Exported")} ${this._prompts.length} ${_("prompt(s).")}`);
      Main.notify(_("Prompt Vault"), _("Backup saved to:") + "\n" + dest);
    } catch (e) {
      global.logError(`[Prompt Vault] Export failed: ${e}`);
      this._setStatus(_("Export failed."), true);
      Main.notifyError(_("Prompt Vault"), _("Export failed: ") + e.message);
    }
  }

  _listJsonCandidates() {
    const dirPath = this._getDataDir();
    const dir = Gio.File.new_for_path(dirPath);
    const found = [];
    try {
      const enumerator = dir.enumerate_children(
        "standard::name,time::modified",
        Gio.FileQueryInfoFlags.NONE,
        null
      );
      let info;
      while ((info = enumerator.next_file(null))) {
        const name = info.get_name();
        if (!name || !name.toLowerCase().endsWith(".json")) continue;
        if (name === "prompts.json.lock") continue;
        found.push({
          name,
          path: dir.get_child(name).get_path(),
          mtime: info.get_attribute_uint64("time::modified"),
        });
      }
    } catch (e) {
      return [];
    }
    found.sort((a, b) => {
      if (a.name === "import.json" && b.name !== "import.json") return -1;
      if (b.name === "import.json" && a.name !== "import.json") return 1;
      return (b.mtime || 0) - (a.mtime || 0);
    });
    return found;
  }

  _fallbackImportPath() {
    const preferred = this._getImportPath();
    if (GLib.file_test(preferred, GLib.FileTest.IS_REGULAR)) return preferred;
    const files = this._listJsonCandidates();
    if (!files.length) return null;
    return files[0].path;
  }

  _chooseImportFile(callback) {
    const dir = this._ensureDataDir();
    const zenity = GLib.find_program_in_path("zenity");
    if (!zenity) {
      callback(this._fallbackImportPath());
      return;
    }
    try {
      const proc = Gio.Subprocess.new(
        [
          zenity,
          "--file-selection",
          "--title=" + _("Import Prompt Vault JSON"),
          "--filename=" + dir + "/",
          "--file-filter=JSON | *.json",
        ],
        Gio.SubprocessFlags.STDOUT_PIPE
      );
      this._importProc = proc;
      proc.communicate_utf8_async(null, null, (p, res) => {
        this._importProc = null;
        if (this._destroyed) return;
        let path = "";
        try {
          const [, out] = p.communicate_utf8_finish(res);
          path = (out || "").trim();
        } catch (e) {
          path = "";
        }
        if (path.indexOf("\0") !== -1) path = "";
        callback(path || this._fallbackImportPath());
      });
    } catch (e) {
      callback(this._fallbackImportPath());
    }
  }

  _importBackup(replace) {
    this._chooseImportFile((importPath) => this._importFromPath(importPath, replace));
  }

  _importFromPath(importPath, replace) {
    if (this._destroyed) return;
    if (!importPath || String(importPath).indexOf("\0") !== -1) {
      const dir = this._getDataDir();
      this._setStatus(_("No JSON file to import."), true);
      Main.notify(
        _("Prompt Vault"),
        _("Put a backup in the data folder and click Import, then pick the file.") +
          "\n" +
          dir
      );
      return;
    }

    let parsed;
    try {
      if (!GLib.file_test(importPath, GLib.FileTest.IS_REGULAR)) {
        this._setStatus(_("Import file not found."), true);
        return;
      }
      parsed = this._readJsonFile(importPath);
    } catch (e) {
      global.logError(`[Prompt Vault] Import read failed: ${e}`);
      const msg = String(e && e.message ? e.message : e);
      if (msg.indexOf("too large") !== -1) {
        this._setStatus(_("Import failed: file is too large."), true);
        return;
      }
      this._setStatus(_("Import failed: file is not valid JSON."), true);
      return;
    }

    const rawList = PvCore.parsePromptsPayload(parsed);
    if (!rawList) {
      this._setStatus(_("Import failed: no prompts found in the file."), true);
      return;
    }
    if (_storeTooBig(rawList.length, 0)) {
      this._setStatus(_("Import failed: too many prompts in the file."), true);
      return;
    }
    const incoming =
      typeof PvCore.sanitizePromptList === "function"
        ? PvCore.sanitizePromptList(rawList, _coreDeps())
        : rawList.filter(_isPlainObject).map(_sanitizePrompt);
    const fileName = importPath.split("/").pop() || importPath;

    const apply = () => {
      if (this._destroyed) return;
      const next = replace ? incoming : PvCore.mergePromptsById(this._prompts, incoming);
      if (_storeTooBig(next.length, 0)) {
        this._setStatus(_("Import failed: that would exceed the prompt limit."), true);
        return;
      }
      this._prompts = next;
      this._dedupeHotkeySlots();
      if (this._saveData({ backup: true })) {
        this._applyDefaultFilter();
        this._renderList();
        this._setStatus(`${_("Imported")} ${incoming.length} ${_("prompt(s) from")} ${fileName}`);
      }
    };

    if (replace) {
      const dialog = new ModalDialog.ConfirmDialog(
        _("Replace ALL current prompts with this file?") +
          "\n" +
          fileName +
          "\n\n" +
          `${this._prompts.length} → ${incoming.length} ${_("prompt(s).")}`,
        () => apply()
      );
      this._trackDialog(dialog);
      dialog.open();
    } else {
      apply();
    }
  }

  _openDataFolder() {
    try {
      const dir = this._ensureDataDir();
      const uri = Gio.File.new_for_path(dir).get_uri();
      Gio.app_info_launch_default_for_uri(uri, null);
    } catch (e) {
      global.logError(`[Prompt Vault] Open folder failed: ${e}`);
      this._setStatus(_("Could not open the data folder."), true);
    }
  }

  _setupKeyboardShortcuts() {
    const setupPath = this._resolveBinScript("prompt-vault-setup-shortcuts");
    const copyPath = this._resolveBinScript("prompt-vault-copy");
    const hotkeyPath = this._resolveBinScript("prompt-vault-hotkey");
    if (!setupPath || !copyPath || !hotkeyPath) {
      this._setStatus(_("Shortcut tools missing — run ./install.sh from the repo."), true);
      Main.notify(
        _("Prompt Vault"),
        _("Install the shortcut helpers first:\n./install.sh\n\nThen click Shortcuts again.")
      );
      return;
    }

    const envPatch = {
      PROMPT_VAULT_COPY_CMD: copyPath,
      PROMPT_VAULT_HOTKEY_CMD: hotkeyPath,
    };
    const dataDir = this._getDataDir();
    if (dataDir !== this._getDefaultDataDir()) {
      envPatch.PROMPT_VAULT_DATA_DIR = dataDir;
    }

    let launcher;
    let proc;
    try {
      launcher = Gio.SubprocessLauncher.new(
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE
      );
      for (const [key, value] of Object.entries(envPatch)) {
        launcher.setenv(key, value, true);
      }
      proc = launcher.spawnv([setupPath]);
    } catch (e) {
      global.logError(`[Prompt Vault] Shortcut setup failed: ${e}`);
      this._setStatus(_("Could not install keyboard shortcuts."), true);
      return;
    }

    proc.communicate_utf8_async(null, null, (p, res) => {
      if (this._destroyed) return;
      let stdout = "";
      let stderr = "";
      let ok = false;
      try {
        const result = p.communicate_utf8_finish(res);
        if (result.length >= 3) {
          stdout = result[1] || "";
          stderr = result[2] || "";
        } else {
          stdout = result[0] || "";
          stderr = result[1] || "";
        }
        ok = typeof p.get_successful === "function" ? p.get_successful() : p.get_exit_status() === 0;
      } catch (e) {
        global.logError(`[Prompt Vault] Shortcut setup failed: ${e}`);
        this._setStatus(_("Could not install keyboard shortcuts."), true);
        return;
      }
      if (!ok) {
        const detail = (stderr || stdout || "").trim().slice(0, 240);
        global.logError(`[Prompt Vault] Shortcut setup failed: ${detail || "non-zero exit"}`);
        this._setStatus(_("Could not install keyboard shortcuts."), true);
        if (detail) Main.notify(_("Prompt Vault"), detail);
        return;
      }
      const assigned = this._prompts.filter((p) => p.hotkeySlot).length;
      const combo = HOTKEY_COMBO_LABEL + "1–9";
      const hint =
        assigned > 0
          ? combo + _(" pastes assigned slots — focus a text field first.")
          : _("Shortcuts registered. Edit a prompt and pick slot 1–9.");
      this._setStatus(_("Keyboard shortcuts installed.") + " " + hint);
      Main.notify(_("Prompt Vault"), _("Global shortcuts installed:") + " " + combo);
    });
  }

  // -- Context menu ---------------------------------------------------------

  _buildContextMenu() {
    const add = (label, cb) => {
      const item = new PopupMenu.PopupMenuItem(label);
      item.connect("activate", () => cb());
      this._menu.addMenuItem(item);
      return item;
    };

    add(_("Add prompt"), () => this._openEditor(null));
    add(_("Install keyboard shortcuts"), () => this._setupKeyboardShortcuts());
    this._menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
    add(_("Export backup"), () => this._exportBackup());
    add(_("Import (merge)"), () => this._importBackup(false));
    add(_("Import (replace all)"), () => this._importBackup(true));
    add(_("Reload from disk"), () => this._onDataDirChanged());
    add(_("Open data folder"), () => this._openDataFolder());
  }

  // -- Lifecycle ------------------------------------------------------------

  on_desklet_removed() {
    this._destroyed = true;
    this._closeRowMenu();
    this._releaseGrab();

    if (this._vaultMonitor) {
      try {
        this._vaultMonitor.cancel();
      } catch (e) {
        /* ignore */
      }
      this._vaultMonitor = null;
    }

    if (this._importProc) {
      try {
        this._importProc.force_exit();
      } catch (e) {
        /* ignore */
      }
      this._importProc = null;
    }

    if (this._searchDebounceId) {
      try {
        Mainloop.source_remove(this._searchDebounceId);
      } catch (e) {
        /* ignore */
      }
      this._searchDebounceId = 0;
    }

    if (this._statusTimeoutId) {
      Mainloop.source_remove(this._statusTimeoutId);
      this._statusTimeoutId = 0;
    }
    for (const id of this._flashTimeouts) Mainloop.source_remove(id);
    this._flashTimeouts.clear();
    for (const id of this._timeouts) Mainloop.source_remove(id);
    this._timeouts.clear();

    for (const dialog of this._openDialogs) {
      try {
        dialog.destroy();
      } catch (e) {
        /* already gone */
      }
    }
    this._openDialogs.clear();
  }
}

function main(metadata, deskletId) {
  return new PromptVaultDesklet(metadata, deskletId);
}
/* pv-cache-bust: 1.10.0-final */
