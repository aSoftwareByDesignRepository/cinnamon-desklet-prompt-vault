"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const Core = require(path.join(__dirname, "..", "..", "prompt-vault@alex", "pv_core.js"));

const P = (id, category, tags, extra = {}) => ({
  id,
  title: id,
  category,
  tags,
  content: "",
  favorite: false,
  useCount: 0,
  ...extra,
});

const sample = [
  P("a", "Development", ["nextcloud", "css"]),
  P("b", "Quality & Audit", ["security", "audit"]),
  P("c", "Development", ["nextcloud", "l10n"]),
  P("d", "Writing", ["copywriting"]),
];

describe("tag filtering", () => {
  it("filters prompts by tag independent of category", () => {
    const out = Core.filterAndSortPrompts(sample, { categoryFilter: "all", tagFilter: "nextcloud" });
    assert.deepEqual(out.map((p) => p.id).sort(), ["a", "c"]);
  });

  it("combines tag and category filters (AND)", () => {
    const out = Core.filterAndSortPrompts(sample, { categoryFilter: "Development", tagFilter: "l10n" });
    assert.deepEqual(out.map((p) => p.id), ["c"]);
  });

  it("tag match is case-insensitive and exact (no substring bleed)", () => {
    const out = Core.filterAndSortPrompts(sample, { categoryFilter: "all", tagFilter: "NEXTcloud" });
    assert.equal(out.length, 2);
    const none = Core.filterAndSortPrompts(sample, { categoryFilter: "all", tagFilter: "next" });
    assert.equal(none.length, 0);
  });

  it("empty tagFilter does not filter anything", () => {
    const out = Core.filterAndSortPrompts(sample, { categoryFilter: "all", tagFilter: "" });
    assert.equal(out.length, 4);
  });

  it("prompts without tags array never match a tag filter", () => {
    const bare = [P("x", "Dev", undefined)];
    const out = Core.filterAndSortPrompts(bare, { categoryFilter: "all", tagFilter: "dev" });
    assert.equal(out.length, 0);
  });
});

describe("selectListFilter tag semantics", () => {
  it("selecting a tag preserves the category dimension", () => {
    const cur = { favoritesOnly: false, categoryFilter: "Development", tagFilter: "" };
    const out = Core.selectListFilter({ type: "tag", tag: "nextcloud" }, cur);
    assert.equal(out.categoryFilter, "Development");
    assert.equal(out.tagFilter, "nextcloud");
    assert.equal(out.favoritesOnly, false);
  });

  it("selecting the active tag again toggles it off", () => {
    const cur = { favoritesOnly: false, categoryFilter: "Development", tagFilter: "nextcloud" };
    const out = Core.selectListFilter({ type: "tag", tag: "nextcloud" }, cur);
    assert.equal(out.tagFilter, undefined);
    assert.equal(out.categoryFilter, "Development");
  });

  it("switching category preserves the active tag", () => {
    const cur = { favoritesOnly: false, categoryFilter: "Development", tagFilter: "nextcloud" };
    const out = Core.selectListFilter({ type: "category", category: "Writing" }, cur);
    assert.equal(out.categoryFilter, "Writing");
    assert.equal(out.tagFilter, "nextcloud");
  });

  it("favorites selection preserves the active tag", () => {
    const cur = { favoritesOnly: false, categoryFilter: "all", tagFilter: "security" };
    const out = Core.selectListFilter({ type: "favorites" }, cur);
    assert.equal(out.favoritesOnly, true);
    assert.equal(out.tagFilter, "security");
  });

  it("All resets everything including the tag", () => {
    const cur = { favoritesOnly: false, categoryFilter: "Development", tagFilter: "nextcloud" };
    const out = Core.selectListFilter({ type: "all" }, cur);
    assert.deepEqual(out, { favoritesOnly: false, categoryFilter: "all" });
  });

  it("backwards compatible: no currentState yields exact legacy shape", () => {
    assert.deepEqual(Core.selectListFilter({ type: "category", category: "X" }), {
      favoritesOnly: false,
      categoryFilter: "X",
    });
    assert.deepEqual(Core.selectListFilter({ type: "favorites" }), {
      favoritesOnly: true,
      categoryFilter: "all",
    });
    assert.deepEqual(Core.selectListFilter({ type: "all" }), {
      favoritesOnly: false,
      categoryFilter: "all",
    });
  });
});

describe("tag filter equality and signature", () => {
  it("equals distinguishes differing tag filters", () => {
    const a = { favoritesOnly: false, categoryFilter: "all", tagFilter: "x" };
    const b = { favoritesOnly: false, categoryFilter: "all", tagFilter: "y" };
    assert.equal(Core.listFilterEquals(a, b), false);
    assert.equal(Core.listFilterEquals(a, { ...a }), true);
  });

  it("undefined tagFilter equals empty string (legacy states)", () => {
    const a = { favoritesOnly: false, categoryFilter: "all" };
    const b = { favoritesOnly: false, categoryFilter: "all", tagFilter: "" };
    assert.equal(Core.listFilterEquals(a, b), true);
  });

  it("signature carries the tag; unchanged shape without one", () => {
    assert.equal(Core.listFilterSignature({ favoritesOnly: false, categoryFilter: "all" }), "all");
    assert.equal(
      Core.listFilterSignature({ favoritesOnly: false, categoryFilter: "Development", tagFilter: "Nextcloud" }),
      "category:Development|tag:nextcloud"
    );
    assert.equal(Core.listFilterSignature({ favoritesOnly: true, tagFilter: "x" }), "favorites|tag:x");
  });
});

describe("tagCounts / topTags", () => {
  it("counts occurrences and sorts by frequency then alphabetically", () => {
    const counts = Core.tagCounts(sample);
    assert.equal(counts["nextcloud"], 2);
    assert.equal(counts["l10n"], 1);
    const top = Core.topTags(sample);
    assert.equal(top[0], "nextcloud");
    assert.equal(top.length, 6);
  });

  it("topTags truncates to max and tolerates empty input", () => {
    assert.deepEqual(Core.topTags(sample, 1), ["nextcloud"]);
    assert.deepEqual(Core.topTags([]), []);
    assert.deepEqual(Core.topTags(null), []);
  });
});
