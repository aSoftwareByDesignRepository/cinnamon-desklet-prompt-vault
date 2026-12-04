"use strict";
const test = require("node:test");
const assert = require("node:assert");
const core = require("../../prompt-vault@alex/pv_core.js");

function p(id, extra) {
  return Object.assign({ id, title: "T" + id, useCount: 0 }, extra || {});
}

test("count-bump write preserves externally added disk entries", () => {
  const mem = [p("a"), p("b")];
  const disk = [p("a"), p("b"), p("c", { title: "Book — externally added" })];
  const out = core.mergeForWrite(mem, disk, [], false);
  assert.strictEqual(out.length, 3);
  assert.ok(out.some((x) => x.id === "c"), "external addition must survive");
});

test("count-bump write: disk content wins, counts merge to max", () => {
  const mem = [p("a", { title: "STALE title", useCount: 5 })];
  const disk = [p("a", { title: "fresh external title", useCount: 2 })];
  const out = core.mergeForWrite(mem, disk, [], false);
  assert.strictEqual(out[0].title, "fresh external title");
  assert.strictEqual(out[0].useCount, 5);
});

test("structural write: memory content wins, external additions survive", () => {
  const mem = [p("a", { title: "edited in desklet" })];
  const disk = [p("a", { title: "old" }), p("z", { title: "external" })];
  const out = core.mergeForWrite(mem, disk, [], true);
  assert.strictEqual(out.find((x) => x.id === "a").title, "edited in desklet");
  assert.ok(out.some((x) => x.id === "z"));
});

test("deleted ids stay deleted even if still on disk", () => {
  const mem = [p("a")];
  const disk = [p("a"), p("b")];
  const out = core.mergeForWrite(mem, disk, ["b"], true);
  assert.ok(!out.some((x) => x.id === "b"), "deleted id must not resurrect");
});

test("the Book-prompt clobber scenario cannot recur", () => {
  // desklet holds 43 stale prompts, vault externally grew to 53
  const stale = Array.from({ length: 43 }, (_, i) => p("s" + i));
  const fresh = stale.map((x) => Object.assign({}, x))
    .concat(Array.from({ length: 10 }, (_, i) => p("book" + i, { title: "Book — " + i })));
  const out = core.mergeForWrite(stale, fresh, [], false);
  assert.strictEqual(out.length, 53);
});
