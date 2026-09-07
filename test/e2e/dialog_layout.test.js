"use strict";

/**
 * E2E model of the edit-dialog content sync.
 * Proves the old list_height + Pango.SCALE path cannot return, and the new
 * path uses screen budget for empty prompts while scrolling long ones.
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const Core = require(path.join(__dirname, "..", "..", "prompt-vault@alex", "pv_core.js"));

const PANGO_SCALE = 1024;

/** Legacy broken sync — documents the vanish/cavern bug. */
function legacySync(preferredTextPx, listHeight) {
  const scrollH = Math.max(280, Math.min(480, listHeight || 300));
  const bottomPad = 40;
  const boxH = Math.max(scrollH - 8, preferredTextPx + bottomPad);
  // Wrong: actor size in Pango units → enormous allocation
  return {
    viewportHeight: scrollH,
    entryHeight: boxH,
    actorHeightIfScaled: boxH * PANGO_SCALE,
  };
}

function modernSync(preferredTextPx, panelWidth, text) {
  const opts = { dialogWidth: panelWidth };
  if (text !== undefined) opts.text = text;
  if (!text || text.length === 0) opts.isEmpty = true;
  return Core.dialogContentMetrics(preferredTextPx, opts);
}

describe("e2e: edit dialog content layout", () => {
  it("legacy path creates huge empty space on new/empty prompts", () => {
    const bad = legacySync(0, 400);
    assert.ok(bad.viewportHeight >= 280);
    assert.ok(bad.entryHeight >= 272);
    assert.ok(bad.actorHeightIfScaled > 200000, "Pango.SCALE misuse inflates actors");
  });

  it("modern path gives empty/new prompts a modest editor (no cavern)", () => {
    const good = modernSync(0, 400);
    assert.equal(good.viewportHeight, Core.DIALOG_CONTENT.emptyViewport);
    assert.equal(good.entryHeight, good.viewportHeight);
    assert.ok(good.viewportHeight <= 120);
    assert.ok(good.viewportHeight < Core.DIALOG_CONTENT.maxViewport);
    assert.equal(good.needsScroll, false);
  });

  it("survives rapid typing reflows without jumping to list_height", () => {
    let last = modernSync(0, 400);
    for (let lines = 1; lines <= 40; lines++) {
      const text = Array.from({ length: lines }, () => "line").join("\n");
      const next = modernSync(lines * 18, 400, text);
      assert.ok(next.viewportHeight <= Core.DIALOG_CONTENT.maxViewport);
      assert.ok(next.viewportHeight >= Core.DIALOG_CONTENT.minViewport);
      assert.ok(next.innerWidth === last.innerWidth);
      if (next.entryHeight > Core.DIALOG_CONTENT.maxViewport + 1) {
        assert.ok(next.entryHeight > next.viewportHeight);
        assert.equal(next.needsScroll, true);
      }
      last = next;
    }
  });

  it("edit existing long prompt: viewport capped, entry scrolls, Save bar still fits", () => {
    const longText = "x".repeat(8000);
    const m = modernSync(200, 520, longText);
    assert.equal(m.viewportHeight, Core.DIALOG_CONTENT.maxViewport);
    assert.ok(m.entryHeight > m.viewportHeight);
    assert.ok(m.entryHeight < 10000, "no Pango-scaled height leak");
    for (const h of [720, 900, 1080]) {
      assert.equal(Core.dialogSaveBarFitsOnScreen(h), true);
    }
    const adj = Core.scrollAdjustmentConfig(m.entryHeight, m.viewportHeight, 0);
    assert.ok(adj.maxValue > 0, "long prompt must have a reachable scroll range");
    assert.equal(adj.upper, Math.max(m.entryHeight, m.viewportHeight));
    assert.equal(
      Core.scrollDeltaMoves(adj.maxValue, 120, adj.lower, adj.upper, adj.page_size),
      false,
      "at end, further down-scroll must not claim the event"
    );
  });

  it("body-scroll fallback: full entry height exceeds body viewport so end is reachable", () => {
    // Live St.ScrollView often collapses the inner adj (upper≈page_size).
    // Product path: grow the prompt box to entryHeight and scroll the outer body.
    const longText = Array.from({ length: 200 }, (_, i) => `LINE ${i}`).join("\n");
    const m = modernSync(3200, 680, longText);
    assert.equal(m.needsScroll, true);
    assert.ok(m.entryHeight > m.viewportHeight);
    const bodyMaxH = Core.dialogBodyMaxHeight(1600);
    const chromeH = 220;
    const contentH = m.entryHeight + chromeH;
    const bodyAdj = Core.scrollAdjustmentConfig(contentH, bodyMaxH, 0);
    assert.ok(bodyAdj.maxValue > 1000, "body scroll must reach past the clipped viewport");
    assert.equal(
      Core.scrollDeltaMoves(bodyAdj.maxValue, 80, bodyAdj.lower, bodyAdj.upper, bodyAdj.page_size),
      false
    );
    assert.equal(Core.dialogSaveBarFitsOnScreen(1600), true);
  });

  it("create→type→save layout session stays within dialog chrome bounds", () => {
    const widths = [260, 400, 640];
    for (const w of widths) {
      const empty = modernSync(0, w);
      const typed = modernSync(90, w, "One line prompt");
      const saved = modernSync(90, w, "One line prompt");
      assert.equal(empty.innerWidth, typed.innerWidth);
      assert.equal(typed.viewportHeight, saved.viewportHeight);
      assert.ok(empty.innerWidth <= Core.DIALOG_CONTENT.maxDialogWidth);
      assert.ok(empty.textWidth < empty.innerWidth);
    }
  });

  it("essential new-prompt journey: empty is modest; long scrolls; Save fits", () => {
    for (const h of [768, 1080, 1600]) {
      const layout = Core.responsiveDialogLayout(1920, h);
      assert.equal(layout.saveFits, true);
      const empty = Core.dialogContentMetrics(0, {
        dialogWidth: layout.dialogWidth,
        maxViewport: layout.maxViewport,
        emptyViewport: layout.emptyViewport,
        isEmpty: true,
      });
      assert.equal(empty.needsScroll, false);
      assert.equal(empty.viewportHeight, layout.emptyViewport);
      const long = Core.dialogContentMetrics(2800, {
        dialogWidth: layout.dialogWidth,
        maxViewport: layout.maxViewport,
        text: "LINE\n".repeat(200),
      });
      assert.equal(long.needsScroll, true);
      assert.ok(long.viewportHeight <= layout.maxViewport);
    }
  });
});
