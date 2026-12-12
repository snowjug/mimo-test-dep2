/**
 * Physical sheets a print job puts in the tray. Order creation stores `pricing.totalPages` per job: sheets per copy
 * after the page range, the photo layout and double-sided printing (order.service.js). Older jobs fall back to
 * the same rule the Pi uses (pi_scripts sheets_for): pages, halved and rounded up when double-sided.
 */
function physicalSheets(job) {
  const d = job || {};
  const copies = Math.max(1, Number(d.printOptions?.copies || d.copies) || 1);
  const perCopy = Number(d.pricing?.totalPages) || Number(d.printOptions?.totalPages);
  if (Number.isFinite(perCopy) && perCopy > 0) return Math.round(perCopy) * copies;
  const pages = Math.max(1, Number(d.pageCount) || 1);
  const duplex = d.duplex === true || d.printOptions?.doubleSided === "double";
  return (duplex ? Math.ceil(pages / 2) : pages) * copies;
}

module.exports = { physicalSheets };
