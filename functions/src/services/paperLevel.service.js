// Paper left in a tray, shared by the admin dashboard and the paper alert emails so both read the same number.
const { toMillis } = require("./analytics.service");

/**
 * Some Pis decrement paperLevel themselves (stamping lastPaperDeduction), so that value is already current.
 * Otherwise (B&W) the stored value is the level at the last refill and the sheets printed since, taken from the
 * printer's page counter, have to be subtracted. A deduction stamp older than the last refill is a leftover.
 */
function trackPaper(printer = {}) {
  const stored = printer.paperLevel === undefined || printer.paperLevel === null ? NaN : Number(printer.paperLevel);
  const lastDeductionMs = toMillis(printer.lastPaperDeduction);
  const refilledMs = toMillis(printer.paperRefilledAt);
  const stale = Number.isFinite(lastDeductionMs) && Number.isFinite(refilledMs) && lastDeductionMs < refilledMs;
  const selfReporting = printer.lastPaperDeduction !== undefined && printer.lastPaperDeduction !== null && !stale;
  const tracked = !selfReporting && Number.isFinite(stored)
    && Number.isFinite(printer.pageCount) && Number.isFinite(printer.paperRefillPageCount);
  // The counter counts printed pages. The Pi records how many of them shared a sheet (double-sided).
  const duplexSaved = Math.max(0, (Number(printer.duplexSheetsSaved) || 0) - (Number(printer.paperRefillDuplexSheetsSaved) || 0));
  const level = tracked
    ? stored - Math.max(0, printer.pageCount - printer.paperRefillPageCount - duplexSaved)
    : stored;
  return { level: Number.isFinite(level) ? Math.max(0, level) : null, tracked, selfReporting };
}

module.exports = { trackPaper };
