const test = require("node:test");
const assert = require("node:assert");
const { physicalSheets } = require("../src/services/sheetCount.service");

test("uses the order's per-copy sheets times copies", () => {
  // priya.pdf on 2026-12-12: 2 pages double-sided -> 1 sheet.
  assert.strictEqual(physicalSheets({ pageCount: 2, duplex: true, pricing: { totalPages: 1 }, printOptions: { copies: 1, doubleSided: "double" } }), 1);
  assert.strictEqual(physicalSheets({ pageCount: 5, pricing: { totalPages: 5 }, printOptions: { copies: 3 } }), 15);
});

test("falls back to the Pi's rule for older jobs", () => {
  assert.strictEqual(physicalSheets({ pageCount: 5, duplex: true, copies: 2 }), 6);
  assert.strictEqual(physicalSheets({ pageCount: 4, printOptions: { doubleSided: "single" } }), 4);
  assert.strictEqual(physicalSheets({}), 1);
});

test("blank-sheet orders count their sheets", () => {
  assert.strictEqual(physicalSheets({ pageCount: 1, printOptions: { totalPages: 1, copies: 1, isBlankSheet: true } }), 1);
});
