/**
 * Regression: white-on-fill control colors must meet WCAG 2.1 AA (≥4.5:1).
 * Desklet has no DOM for axe; this is the automated contrast gate.
 */
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

function relLum([r, g, b]) {
  const f = (c) => {
    c = c / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function contrast(a, b) {
  const L1 = relLum(a);
  const L2 = relLum(b);
  const hi = Math.max(L1, L2);
  const lo = Math.min(L1, L2);
  return (hi + 0.05) / (lo + 0.05);
}

function parseHex(h) {
  h = h.replace("#", "");
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

const PANEL_BG = [24, 26, 33];
const WHITE = [255, 255, 255];

/** Fills that put white (or near-white) text on top — must stay ≥4.5:1. */
const WHITE_ON_FILL = {
  primaryFill: "#2f62c4",
  primaryHover: "#3569cc",
};

describe("WCAG 2.1 AA contrast — white-on-fill controls", () => {
  for (const [name, hex] of Object.entries(WHITE_ON_FILL)) {
    it(`${name} ${hex} has ≥4.5:1 with white`, () => {
      const c = contrast(WHITE, parseHex(hex));
      assert.ok(c >= 4.5, `${name} contrast ${c.toFixed(2)} < 4.5`);
    });
    it(`${name} ${hex} has ≥3:1 with panel background (non-text)`, () => {
      const c = contrast(parseHex(hex), PANEL_BG);
      assert.ok(c >= 3, `${name} on panel contrast ${c.toFixed(2)} < 3`);
    });
  }
});

describe("stylesheet must not reintroduce failing primary blues", () => {
  it("does not use #4c8dff or #3d7ae8 as white-on-fill backgrounds", () => {
    const css = fs.readFileSync(
      path.join(__dirname, "../../prompt-vault@alex/stylesheet.css"),
      "utf8"
    );
    const banned = ["#4c8dff", "#3d7ae8", "#6ba4ff"];
    for (const hex of banned) {
      // Focus rings may still reference lighter blues; ban only as background-color.
      const re = new RegExp(`background-color:\\s*${hex}`, "i");
      assert.equal(re.test(css), false, `banned fill ${hex} found as background-color`);
    }
  });

  it("icon buttons declare ≥30px min target size", () => {
    const css = fs.readFileSync(
      path.join(__dirname, "../../prompt-vault@alex/stylesheet.css"),
      "utf8"
    );
    // Desklets are mouse-operated desktop surfaces: 44px touch targets made
    // list rows unusably tall. Row icon buttons may be compact (≥30px) because
    // the row itself is a large click target; toolbar/dialog primary controls
    // keep the generous ≥40px sizing.
    assert.match(css, /\.prompt-vault-icon-btn\s*\{[^}]*min-width:\s*30px/s);
    assert.match(css, /\.prompt-vault-icon-btn\s*\{[^}]*min-height:\s*30px/s);
    assert.match(css, /\.prompt-vault-toolbar-btn\s*\{[^}]*min-height:\s*40px/s);
  });
});
