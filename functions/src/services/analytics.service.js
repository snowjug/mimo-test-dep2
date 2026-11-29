/**
 * Admin analytics: turns raw Firestore documents (orders, payment_transactions, print_jobs, refunds) into the
 * numbers the admin dashboard and finance portal show.
 *
 * Everything here is pure (no Firestore access) except loadWindow(), which takes the db as an argument so the
 * whole module can be unit-tested with plain objects.
 *
 * Data model notes (verified against the code that writes these documents):
 *  - Cashfree payments live in `payment_transactions` (status INITIATED -> PAID, plus paymentMethod);
 *    free / fully-discounted orders are written to `orders` (status PAID, amount 0). Both are merged by orderId.
 *  - A refunded order has refundStatus "SUCCESS" (auto refund) or status "REFUNDED" (admin refund).
 *  - print_jobs carry kioskId, status, pageCount, printOptions {copies, colorMode, doubleSided}, createdAt, orderId.
 */
const { reportingOutcome, summarizeJobOutcomes, buildIssues, countIssues } = require("./issueCategories.service");
const { toPaise, toRupees, allocatePaise, sumPaise, subtractPaise } = require("../utils/money");
const { cachedValue } = require("../utils/scanCache");

// The two production machines. Any other id that reports a heartbeat and looks like a kiosk id is added at runtime.
const KNOWN_KIOSKS = {
  "CV-001": { name: "MIMO 1.0", type: "bw", description: "Black & white" },
  "SV-002": { name: "MIMO 2.0", type: "color", description: "Colour + black & white" },
  "SV-003": { name: "MIMO 3.0", type: "color", description: "Colour + black & white" },
};
const KIOSK_ID_PATTERN = /^[A-Z]{2}-\d{3}$/;

const PAID_STATUSES = new Set(["PAID", "SUCCESS", "REFUNDED"]);
const FAILED_JOB_STATUSES = new Set(["failed", "refunded"]);
const DONE_JOB_STATUSES = new Set(["completed", "printed"]);
const QUEUED_JOB_STATUSES = ["paid", "printing"];

const MAX_DOCS_PER_COLLECTION = 5000;
// A machine needs this many finished jobs (successful + failed) in the range before it is ranked as problematic.
const MIN_ATTEMPTS_TO_RANK = 10;
const MAX_RANGE_DAYS = 400;
const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;

const toMillis = (v) => {
  if (v === null || v === undefined) return NaN;
  if (typeof v.toMillis === "function") return v.toMillis();
  if (typeof v.toDate === "function") return v.toDate().getTime();
  if (v instanceof Date) return v.getTime();
  if (typeof v === "number") return v;
  if (typeof v === "string") return new Date(v).getTime();
  if (typeof v === "object" && typeof v._seconds === "number") return v._seconds * 1000;
  return NaN;
};
const iso = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);
const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const round2 = (n) => Math.round(n * 100) / 100;

// ─────────────────────────────── range handling ───────────────────────────────

/**
 * Parses ?from=&to=&tzOffset= . `tzOffset` is minutes AHEAD of UTC (IST = 330) so "today" and day buckets follow
 * the viewer's calendar. Defaults to today in IST. Throws Error with .status = 400 on invalid input.
 */
function parseRange(query = {}, now = Date.now()) {
  const tzOffset = query.tzOffset === undefined ? 330 : Number(query.tzOffset);
  if (!Number.isFinite(tzOffset) || Math.abs(tzOffset) > 14 * 60) throw httpError(400, "Invalid tzOffset");
  const offsetMs = tzOffset * 60000;

  const startOfLocalDay = (ms) => Math.floor((ms + offsetMs) / DAY_MS) * DAY_MS - offsetMs;
  let from = query.from ? new Date(query.from).getTime() : startOfLocalDay(now);
  let to = query.to ? new Date(query.to).getTime() : from + DAY_MS;
  if (!Number.isFinite(from) || !Number.isFinite(to)) throw httpError(400, "Invalid from/to date");
  if (to <= from) throw httpError(400, "`to` must be after `from`");
  if (to - from > MAX_RANGE_DAYS * DAY_MS) throw httpError(400, `Range cannot exceed ${MAX_RANGE_DAYS} days`);

  const granularity = to - from <= 2 * DAY_MS ? "hour" : "day";
  const dateBasis = query.dateBasis === "payment" ? "payment" : "created";
  return { from, to, tzOffset, offsetMs, granularity, length: to - from, dateBasis };
}

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

// ─────────────────────────────── normalisers ───────────────────────────────

const STATUS_RANK = { REFUNDED: 5, PAID: 4, FAILED: 3, PENDING: 2, INITIATED: 1 };
const normStatus = (raw) => {
  const s = String(raw || "").toUpperCase();
  if (s === "SUCCESS" || s === "COMPLETED") return "PAID";
  if (["PAID", "REFUNDED", "FAILED", "PENDING", "INITIATED"].includes(s)) return s;
  if (s === "CANCELLED" || s === "EXPIRED") return "FAILED";
  return s ? "PENDING" : "INITIATED";
};

const METHOD_LABELS = {
  upi: "UPI",
  credit_card: "Card",
  debit_card: "Card",
  card: "Card",
  net_banking: "Net Banking",
  netbanking: "Net Banking",
  wallet: "Wallet",
  paylater: "Pay Later",
  emi: "EMI",
  free: "Free / Coupon",
};
const methodLabel = (raw, amount) => {
  if (!raw || raw === "unknown") return amount > 0 ? "Other" : "Free / Coupon";
  const key = String(raw).toLowerCase();
  return METHOD_LABELS[key] || key.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
};

/** Merges `orders` and `payment_transactions` documents into one record per orderId. */
function normalizeOrders(orderDocs = [], txnDocs = [], refundDocs = []) {
  const byId = new Map();
  const absorb = (d, source) => {
    const orderId = d.orderId || d.id;
    if (!orderId) return;
    const status = normStatus(d.refundStatus === "SUCCESS" ? "REFUNDED" : d.status || d.orderStatus || d.transactionStatus?.status);
    const rawRefundAmount = d.refundAmount !== undefined && d.refundAmount !== null ? round2(num(d.refundAmount)) : null;
    const rec = {
      orderId,
      userId: d.userId || null,
      amount: round2(num(d.amount ?? d.totals?.totalAmount ?? d.totalCost)),
      status,
      method: d.paymentMethod || null,
      createdAtMs: toMillis(d.createdAt),
      paidAtMs: toMillis(d.paymentDetails?.paidAt ?? d.transactionStatus?.completedAt ?? d.paymentTime),
      refundedAtMs: toMillis(d.refundedAt ?? d.cashfreeRefundResponse?.processed_at ?? d.cashfreeResponse?.processed_at),
      refundAmount: rawRefundAmount,
      gross: d.gross !== undefined && d.gross !== null ? num(d.gross) : (d.originalCost !== undefined && d.originalCost !== null ? num(d.originalCost) : null),
      couponCode: d.couponCode || d.couponUsed || null,
      discountPercentage: num(d.discountPercentage),
      discount: d.discountAmount !== undefined && d.discountAmount !== null ? num(d.discountAmount) : (d.discount !== undefined && d.discount !== null ? num(d.discount) : null),
      coinsUsed: num(d.coinsUsed),
      coinsValue: d.coinsValue !== undefined && d.coinsValue !== null ? num(d.coinsValue) : null,
      refundStatus: d.refundStatus || null,
      gatewayRef: d.cashfreePaymentId || null,
      pages: num(d.totalPages),
      isPriorPeriodRefund: d.isPriorPeriodRefund === true,
      sources: [source],
    };
    const prev = byId.get(orderId);
    if (!prev) return byId.set(orderId, rec);
    // Same order in both collections: keep the strongest status and the richest fields.
    const best = (STATUS_RANK[rec.status] || 0) > (STATUS_RANK[prev.status] || 0) ? rec : prev;
    const other = best === rec ? prev : rec;
    byId.set(orderId, {
      ...other,
      ...Object.fromEntries(Object.entries(best).filter(([, v]) => v !== null && v !== undefined && !(typeof v === "number" && Number.isNaN(v)))),
      method: best.method || other.method,
      gatewayRef: best.gatewayRef || other.gatewayRef,
      couponCode: best.couponCode || other.couponCode,
      paidAtMs: best.paidAtMs || other.paidAtMs,
      refundedAtMs: best.refundedAtMs || other.refundedAtMs,
      refundAmount: best.refundAmount !== null && best.refundAmount !== undefined ? best.refundAmount : other.refundAmount,
      isPriorPeriodRefund: best.isPriorPeriodRefund || other.isPriorPeriodRefund,
      sources: [...prev.sources, source],
    });
  };
  orderDocs.forEach((d) => absorb(d, "orders"));
  txnDocs.forEach((d) => absorb(d, "payment_transactions"));

  if (Array.isArray(refundDocs)) {
    for (const r of refundDocs) {
      if (!r.orderId || r.status === "CASHFREE_FAILED") continue;
      const existing = byId.get(r.orderId);
      if (existing) {
        if (existing.refundAmount === null || existing.refundAmount === undefined) {
          existing.refundAmount = round2(num(r.refundAmount));
        }
        if (!existing.refundedAtMs) {
          existing.refundedAtMs = toMillis(r.initiatedAt);
        }
        if (existing.status !== "REFUNDED") {
          existing.status = "REFUNDED";
        }
      }
    }
  }

  return [...byId.values()].map((o) => ({
    ...o,
    method: methodLabel(o.method, o.amount),
    refundAmount: o.status === "REFUNDED" && (o.refundAmount === null || o.refundAmount === undefined) ? o.amount : o.refundAmount,
  }));
}

function normalizeJobs(jobDocs = []) {
  return jobDocs.map((d) => {
    const opts = d.printOptions || {};
    const copies = Math.max(1, num(opts.copies ?? d.copies) || 1);
    const status = String(d.status || "").toLowerCase();
    const colorMode = String(opts.colorMode || d.colorMode || (d.isColor ? "color" : "bw")).toLowerCase();
    const isDuplex = opts.doubleSided === "double" || opts.duplex === true || d.duplex === true;
    const pageCount = num(d.pageCount) || 1;
    const totalPages = pageCount * copies;
    const sheets = (isDuplex ? Math.ceil(pageCount / 2) : pageCount) * copies;
    return {
      id: d.id,
      userId: d.userId || null,
      orderId: d.orderId || null,
      status,
      kioskId: d.kioskId || d.printDestination || opts.directKioskId || null,
      pages: totalPages,
      sheets,
      copies,
      isColor: colorMode === "color" || colorMode === "colour",
      isDuplex,
      cost: num(d.finalCost ?? d.totalCost),
      originalCost: num(d.originalCost ?? d.grossAmount ?? d.finalCost ?? d.totalCost),
      couponCode: d.couponCode || null,
      discount: num(d.discount ?? d.discountAmount),
      createdAtMs: toMillis(d.createdAt),
      fileName: d.fileName || null,
      printerStatus: d.printerStatus || null,
      isPrinted: d.isPrinted === true,
      refundStatus: d.refundStatus || null,
      // Reporting-only evidence (issueCategories.service.js): never shown as customer data.
      failedAtMs: toMillis(d.failedAt),
      printedAtMs: toMillis(d.printedAt),
      printCode: d.printCode || null,
      printVerified: d.printVerified === true,
      sheetsVerified: d.sheetsVerified ?? null,
      customerIssue: d.customerIssue && typeof d.customerIssue === "object" ? d.customerIssue : null,
    };
  });
}

const isDone = (j) => DONE_JOB_STATUSES.has(j.status) || j.isPrinted;
const isFailed = (j) => FAILED_JOB_STATUSES.has(j.status);

// ─────────────────────────────── aggregation ───────────────────────────────

function summarize({ orders, jobs, newUsers = 0, truncated = false, fromMs, toMs }) {
  const paid = orders.filter((o) => PAID_STATUSES.has(o.status) && !o.isPriorPeriodRefund);
  const refunded = orders.filter((o) => {
    const hasRefund = o.status === "REFUNDED" || (o.refundAmount !== null && o.refundAmount !== undefined && o.refundAmount > 0);
    if (!hasRefund) return false;
    if (Number.isFinite(fromMs) && Number.isFinite(toMs)) {
      const refTime = o.refundedAtMs || o.createdAtMs;
      if (Number.isFinite(refTime)) {
        return refTime >= fromMs && refTime < toMs;
      }
    }
    return true;
  });
  const pending = orders.filter((o) => o.status === "INITIATED" || o.status === "PENDING");
  const failedPay = orders.filter((o) => o.status === "FAILED");
  const grossPaise = paid.reduce((a, o) => a + toPaise(o.amount), 0);
  const refundedPaise = refunded.reduce((a, o) => a + toPaise(o.refundAmount !== null && o.refundAmount !== undefined ? o.refundAmount : o.amount), 0);
  const netPaise = Math.max(0, subtractPaise(grossPaise, refundedPaise));
  const revenue = toRupees(grossPaise);
  const refundedAmount = toRupees(refundedPaise);
  const netRevenue = toRupees(netPaise);
  const done = jobs.filter(isDone);
  const failed = jobs.filter(isFailed);
  const finished = done.length + failed.length;

  const waJobs = jobs.filter((j) => j.orderId && String(j.orderId).startsWith("WA-"));
  const waConfirmed = waJobs.filter((j) => isDone(j) && !String(j.orderId).startsWith("WA-FREE-"));
  const whatsappAudit = {
    totalJobs: waJobs.length,
    confirmedJobs: waConfirmed.length,
    estimatedJobCost: round2(waConfirmed.reduce((a, j) => a + (j.cost || 0), 0)),
    reconciliationStatus: "unreconciled_gateway_records_missing",
    note: "WhatsApp orders currently lack payment_transactions and Cashfree gateway reference records in Firestore. Not included in verified gateway collections.",
  };

  return {
    revenue,
    grossCollections: revenue,
    refundedAmount,
    netRevenue,
    netCollections: netRevenue,
    orders: paid.length,
    paidOrders: paid.filter((o) => o.amount > 0).length,
    freeOrders: paid.filter((o) => o.amount === 0).length,
    refundCount: refunded.length,
    pendingPayments: pending.length,
    pendingAmount: round2(pending.reduce((a, o) => a + o.amount, 0)),
    failedPayments: failedPay.length,
    avgOrderValue: paid.length ? round2(revenue / paid.length) : 0,
    jobs: jobs.length,
    completedJobs: done.length,
    failedJobs: failed.length,
    pages: done.reduce((a, j) => a + j.pages, 0),
    colorPages: done.filter((j) => j.isColor).reduce((a, j) => a + j.pages, 0),
    bwPages: done.filter((j) => !j.isColor).reduce((a, j) => a + j.pages, 0),
    successRate: finished ? round2((done.length / finished) * 100) : null,
    newUsers,
    whatsappAudit,
    completeness: truncated ? "PARTIAL_RECORDS_TRUNCATED" : "COMPLETE",
  };
}

const pad = (n) => String(n).padStart(2, "0");
/** Bucket key in the viewer's local calendar: "YYYY-MM-DD" or "YYYY-MM-DDTHH". */
function bucketKey(ms, offsetMs, granularity) {
  const d = new Date(ms + offsetMs);
  const day = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  return granularity === "hour" ? `${day}T${pad(d.getUTCHours())}` : day;
}

function buildSeries({ orders, jobs }, range, { issues = null } = {}) {
  const step = range.granularity === "hour" ? HOUR_MS : DAY_MS;
  const rows = new Map();
  // Pre-fill every bucket so the chart has no gaps.
  const first = Math.floor((range.from + range.offsetMs) / step) * step - range.offsetMs;
  for (let t = first; t < range.to; t += step) {
    // successful / reportFailed / issues use the reporting outcome (issueCategories.service.js); `failed` keeps its
    // original meaning for the finance portal.
    rows.set(bucketKey(t, range.offsetMs, range.granularity), { key: bucketKey(t, range.offsetMs, range.granularity), start: iso(t), revenue: 0, refunds: 0, orders: 0, jobs: 0, pages: 0, failed: 0, successful: 0, reportFailed: 0, issues: 0 });
  }
  const at = (ms) => rows.get(bucketKey(ms, range.offsetMs, range.granularity));
  for (const o of orders) {
    const revTimeMs = range.dateBasis === "payment" ? (o.paidAtMs || o.createdAtMs) : o.createdAtMs;
    const revRow = Number.isFinite(revTimeMs) && at(revTimeMs);
    if (revRow && PAID_STATUSES.has(o.status) && !o.isPriorPeriodRefund) {
      revRow.revenue = round2(revRow.revenue + o.amount);
      revRow.orders += 1;
    }
    if (o.status === "REFUNDED" || (o.refundAmount !== null && o.refundAmount !== undefined && o.refundAmount > 0)) {
      const refTimeMs = o.refundedAtMs || revTimeMs;
      const refRow = Number.isFinite(refTimeMs) && at(refTimeMs);
      if (refRow) {
        const refAmt = o.refundAmount !== null && o.refundAmount !== undefined ? o.refundAmount : o.amount;
        refRow.refunds = round2(refRow.refunds + refAmt);
      }
    }
  }
  for (const j of jobs) {
    const row = Number.isFinite(j.createdAtMs) && at(j.createdAtMs);
    if (!row) continue;
    row.jobs += 1;
    if (isDone(j)) row.pages += j.pages;
    if (isFailed(j)) row.failed += 1;
    const outcome = reportingOutcome(j);
    if (outcome === "successful") row.successful += 1;
    if (outcome === "failed") row.reportFailed += 1;
  }
  for (const i of issues || []) {
    const row = Number.isFinite(i.rangeMs) && at(i.rangeMs);
    if (row) row.issues += 1;
  }
  return [...rows.values()];
}

const emptyKioskReporting = () => ({ successful: 0, failed: 0, attempts: 0, failureRate: null, issues: 0, rankable: false });

/**
 * Per-machine, payment-method, status, mode and hour breakdowns.
 * `machines` (optional) is the registry map from machineRegistry.service.loadMachinesMap: when given, every
 * non-DECOMMISSIONED machine gets a row (decommissioned ones only when they have jobs in the range) and rows are
 * sorted by id. Without it the rows are seeded from KNOWN_KIOSKS exactly as before.
 * `issues` (optional) are the deduplicated issues of the range, counted per machine.
 */
function breakdowns({ orders, jobs }, range, { machines = null, issues = null } = {}) {
  const paid = orders.filter((o) => PAID_STATUSES.has(o.status));

  const jobsByOrder = new Map();
  for (const j of jobs) {
    if (!j.orderId) continue;
    if (!jobsByOrder.has(j.orderId)) jobsByOrder.set(j.orderId, []);
    jobsByOrder.get(j.orderId).push(j);
  }
  const seed = machines
    ? [...machines.entries()].filter(([, m]) => m.status !== "DECOMMISSIONED").map(([id, m]) => [id, {
      name: m.name || id, type: m.type || "bw", description: m.description || "", shortLabel: m.shortLabel || id.slice(0, 2), lifecycleStatus: m.status || "ACTIVE",
    }])
    : Object.entries(KNOWN_KIOSKS);
  const kiosks = new Map(seed.map(([id, k]) => [id, { kioskId: id, ...k, jobs: 0, completed: 0, failed: 0, pages: 0, revenue: 0, reporting: emptyKioskReporting() }]));
  const kioskRow = (id) => {
    if (!kiosks.has(id)) {
      const m = machines && machines.get(id);
      kiosks.set(id, m
        ? { kioskId: id, name: m.name || id, type: m.type || "bw", description: m.description || "", shortLabel: m.shortLabel || id.slice(0, 2), lifecycleStatus: m.status || "ACTIVE", jobs: 0, completed: 0, failed: 0, pages: 0, revenue: 0, reporting: emptyKioskReporting() }
        : { kioskId: id, name: id, type: "bw", description: "", jobs: 0, completed: 0, failed: 0, pages: 0, revenue: 0, reporting: emptyKioskReporting() });
    }
    return kiosks.get(id);
  };
  let unassignedRevenue = 0;
  for (const j of jobs) {
    if (!j.kioskId) continue;
    const row = kioskRow(j.kioskId);
    row.jobs += 1;
    if (isDone(j)) { row.completed += 1; row.pages += j.pages; }
    if (isFailed(j)) row.failed += 1;
    const outcome = reportingOutcome(j);
    if (outcome === "successful") row.reporting.successful += 1;
    if (outcome === "failed") row.reporting.failed += 1;
  }
  for (const i of issues || []) {
    if (i.kioskId) kioskRow(i.kioskId).reporting.issues += 1;
  }
  for (const row of kiosks.values()) {
    const r = row.reporting;
    r.attempts = r.successful + r.failed;
    r.failureRate = r.attempts ? round2((r.failed / r.attempts) * 100) : null;
    r.rankable = r.attempts >= MIN_ATTEMPTS_TO_RANK;
  }
  for (const o of paid) {
    const orderJobs = jobsByOrder.get(o.orderId) || [];
    if (!orderJobs.length) {
      unassignedRevenue = round2(unassignedRevenue + o.amount);
      continue;
    }
    const orderPaise = toPaise(o.amount);
    if (orderJobs.length === 1) {
      const kid = orderJobs[0].kioskId;
      if (kid) kioskRow(kid).revenue = round2(kioskRow(kid).revenue + o.amount);
      else unassignedRevenue = round2(unassignedRevenue + o.amount);
    } else {
      // Multi-job order: proportional allocation across machines by pages/weight
      const ratios = orderJobs.map((j) => Math.max(1, num(j.pages) || num(j.cost) || 1));
      const allocations = allocatePaise(orderPaise, ratios);
      orderJobs.forEach((j, idx) => {
        const allocatedAmount = toRupees(allocations[idx]);
        if (j.kioskId) {
          kioskRow(j.kioskId).revenue = round2(kioskRow(j.kioskId).revenue + allocatedAmount);
        } else {
          unassignedRevenue = round2(unassignedRevenue + allocatedAmount);
        }
      });
    }
  }

  const methods = new Map();
  for (const o of paid) {
    const m = methods.get(o.method) || { method: o.method, amount: 0, count: 0 };
    m.amount = round2(m.amount + o.amount);
    m.count += 1;
    methods.set(o.method, m);
  }

  const statuses = new Map();
  for (const j of jobs) statuses.set(j.status || "unknown", (statuses.get(j.status || "unknown") || 0) + 1);

  const done = jobs.filter(isDone);
  const modes = {
    color: { jobs: done.filter((j) => j.isColor).length, pages: done.filter((j) => j.isColor).reduce((a, j) => a + j.pages, 0) },
    bw: { jobs: done.filter((j) => !j.isColor).length, pages: done.filter((j) => !j.isColor).reduce((a, j) => a + j.pages, 0) },
    duplex: { jobs: done.filter((j) => j.isDuplex).length, pages: done.filter((j) => j.isDuplex).reduce((a, j) => a + j.pages, 0) },
    simplex: { jobs: done.filter((j) => !j.isDuplex).length, pages: done.filter((j) => !j.isDuplex).reduce((a, j) => a + j.pages, 0) },
  };

  // Jobs per local hour of day (peak-hours chart).
  const byHour = Array.from({ length: 24 }, (_, h) => ({ hour: h, jobs: 0 }));
  for (const j of jobs) {
    if (!Number.isFinite(j.createdAtMs)) continue;
    byHour[new Date(j.createdAtMs + range.offsetMs).getUTCHours()].jobs += 1;
  }

  const byKiosk = [...kiosks.values()];
  if (machines) byKiosk.sort((a, b) => (a.kioskId < b.kioskId ? -1 : a.kioskId > b.kioskId ? 1 : 0));
  // Ranked only with enough attempts, so one failed print on a quiet machine can't top the list.
  const problemMachines = byKiosk
    .filter((k) => k.reporting.rankable)
    .sort((a, b) => b.reporting.failureRate - a.reporting.failureRate || b.reporting.failed - a.reporting.failed || b.reporting.attempts - a.reporting.attempts)
    .map((k) => ({ kioskId: k.kioskId, name: k.name, shortLabel: k.shortLabel || null, attempts: k.reporting.attempts, failed: k.reporting.failed, failureRate: k.reporting.failureRate, issues: k.reporting.issues }));

  return {
    byKiosk,
    problemMachines,
    unassignedRevenue,
    byPaymentMethod: [...methods.values()].sort((a, b) => b.amount - a.amount),
    byStatus: [...statuses.entries()].map(([status, count]) => ({ status, count })),
    modes,
    byHour,
  };
}

// ─────────────────────────────── Firestore loading ───────────────────────────────

// Analytics, transactions, kiosks and the monthly summary all load the same windows; a dashboard load reads
// thousands of documents per window, so identical windows within this TTL share one Firestore read.
const WINDOW_CACHE_MS = 5 * 60 * 1000;

// One dashboard load asks for many different date windows (today, a week, a month, the previous period, ...), and
// each used to be its own read of up to 4 x MAX_DOCS_PER_COLLECTION documents: tens of thousands of reads per page
// open. Instead the last BASE_WINDOW_DAYS days are read ONCE (shared by every caller for WINDOW_CACHE_MS) and each
// requested window is cut out of that in memory. Anything that does not fit inside the base window, or a base read
// that hit the per-collection cap (so it may be missing documents), falls back to the exact per-window read above,
// so a figure can never silently change.
const BASE_WINDOW_DAYS = 45;
const BASE_FIELDS = { orders: "createdAt", txns: "createdAt", jobs: "createdAt", refunds: "initiatedAt" };

/** Milliseconds of a Firestore Timestamp / Date, else null (a Firestore range query would not match anything else either). */
function fieldMs(value) {
  if (value && typeof value.toMillis === "function") return value.toMillis();
  if (value instanceof Date) return value.getTime();
  return null;
}

/** The documents of an already-loaded base window that lie inside [fromMs, toMs): same rule as the range query. */
function sliceWindow(base, fromMs, toMs) {
  const inside = (docs, field) => docs.filter((d) => {
    const ms = fieldMs(d[field]);
    return ms !== null && ms >= fromMs && ms < toMs;
  });
  return {
    orders: inside(base.orders, BASE_FIELDS.orders),
    txns: inside(base.txns, BASE_FIELDS.txns),
    jobs: inside(base.jobs, BASE_FIELDS.jobs),
    refunds: inside(base.refunds, BASE_FIELDS.refunds),
    truncated: false,
  };
}

/** Loads every document created inside [fromMs, toMs). `db` and `Timestamp` are injected. */
function loadWindow(db, Timestamp, fromMs, toMs, now = Date.now()) {
  const direct = () => cachedValue(`window:${fromMs}:${toMs}`, () => loadWindowUncached(db, Timestamp, fromMs, toMs), WINDOW_CACHE_MS);
  const dayStart = Math.floor(now / DAY_MS) * DAY_MS;
  const baseFrom = dayStart - BASE_WINDOW_DAYS * DAY_MS;
  const baseTo = dayStart + 2 * DAY_MS;
  if (fromMs < baseFrom || toMs > baseTo) return direct();
  return cachedValue(`window:base:${baseFrom}`, () => loadWindowUncached(db, Timestamp, baseFrom, baseTo), WINDOW_CACHE_MS)
    .then((base) => (base.truncated ? direct() : sliceWindow(base, fromMs, toMs)));
}

async function loadWindowUncached(db, Timestamp, fromMs, toMs) {
  const lo = Timestamp.fromMillis(fromMs);
  const hi = Timestamp.fromMillis(toMs);
  const q = (collection, field) =>
    db.collection(collection).where(field, ">=", lo).where(field, "<", hi).limit(MAX_DOCS_PER_COLLECTION + 1).get();
  const [orders, txns, jobs, refunds] = await Promise.all([
    q("orders", "createdAt"),
    q("payment_transactions", "createdAt"),
    q("print_jobs", "createdAt"),
    q("refunds", "initiatedAt"),
  ]);
  const data = (snap) => snap.docs.slice(0, MAX_DOCS_PER_COLLECTION).map((d) => ({ id: d.id, ...d.data() }));
  return {
    orders: data(orders),
    txns: data(txns),
    jobs: data(jobs),
    refunds: data(refunds),
    truncated: [orders, txns, jobs, refunds].some((s) => s.docs.length > MAX_DOCS_PER_COLLECTION),
  };
}

/**
 * Refund requests filed inside [fromMs, toMs), read-only, for the Payment issue category. A failure here never
 * breaks the analytics response: the issues are then flagged partial instead.
 */
async function loadRefundRequests(db, Timestamp, fromMs, toMs) {
  try {
    const snap = await db.collection("refund_requests")
      .where("requestedAt", ">=", Timestamp.fromMillis(fromMs))
      .where("requestedAt", "<", Timestamp.fromMillis(toMs))
      .limit(MAX_DOCS_PER_COLLECTION + 1)
      .get();
    return {
      requests: snap.docs.slice(0, MAX_DOCS_PER_COLLECTION).map((d) => ({ id: d.id, ...d.data() })),
      truncated: snap.docs.length > MAX_DOCS_PER_COLLECTION,
      partial: false,
    };
  } catch (err) {
    console.error("[ANALYTICS] refund-request load failed:", err.message);
    return { requests: [], truncated: false, partial: true };
  }
}

/** Issues of a window: deduplicated (issueCategories.service.js) and limited to those that belong to the range. */
function issuesInRange({ jobs, refundRequests, machines }, range) {
  return buildIssues({ jobs, refundRequests, machines: machines || new Map() })
    .filter((i) => Number.isFinite(i.rangeMs) && i.rangeMs >= range.from && i.rangeMs < range.to);
}

/**
 * The admin dashboard's KPIs, all from one consistent definition. Job numbers use the mutually exclusive
 * reporting outcome; revenue is copied from the trusted summary (orders + payment_transactions + refunds), so the
 * money figures are identical to `current`. `current` itself is unchanged for the finance portal.
 */
function buildReporting({ jobs, summary, issues, issuesPartial = false }) {
  return {
    jobs: summarizeJobOutcomes(jobs),
    revenue: { net: summary.netRevenue, gross: summary.revenue, refunded: summary.refundedAmount, refundCount: summary.refundCount },
    issues: { ...countIssues(issues), partial: issuesPartial },
    minAttemptsToRank: MIN_ATTEMPTS_TO_RANK,
  };
}

async function countNewUsers(db, Timestamp, fromMs, toMs) {
  try {
    const snap = await db.collection("users")
      .where("createdAt", ">=", Timestamp.fromMillis(fromMs))
      .where("createdAt", "<", Timestamp.fromMillis(toMs))
      .count().get();
    return snap.data().count;
  } catch (err) {
    console.error("[ANALYTICS] new-user count failed:", err.message);
    return 0;
  }
}

/** Refund documents that are not already reflected on an order (e.g. admin refunds of prior-period orders). */
function refundsAsOrders(refundDocs = [], knownOrderIds = new Set()) {
  return refundDocs
    .filter((r) => r.orderId && !knownOrderIds.has(r.orderId) && r.status !== "CASHFREE_FAILED")
    .map((r) => ({
      orderId: r.orderId,
      userId: r.userId || null,
      amount: 0, // Prior period order: gross customer collections in THIS window is 0
      refundAmount: round2(num(r.refundAmount)),
      status: "REFUNDED",
      createdAt: r.initiatedAt,
      refundedAt: r.initiatedAt,
      paidAtMs: null,
      refundedAtMs: toMillis(r.initiatedAt),
      refundStatus: "SUCCESS",
      isPriorPeriodRefund: true,
    }));
}

/**
 * Full analytics payload for the admin dashboard / finance portal.
 * `machines` (optional): registry map; drives byKiosk instead of KNOWN_KIOSKS when given.
 */
async function getAnalytics(db, Timestamp, range, { compare = true, machines = null } = {}) {
  const [window, refundReqs] = await Promise.all([
    loadWindow(db, Timestamp, range.from, range.to),
    loadRefundRequests(db, Timestamp, range.from, range.to),
  ]);
  const orders = normalizeOrders(window.orders, window.txns, window.refunds);
  orders.push(...normalizeOrders(refundsAsOrders(window.refunds, new Set(orders.map((o) => o.orderId)))));
  const jobs = normalizeJobs(window.jobs);
  const newUsers = await countNewUsers(db, Timestamp, range.from, range.to);
  const issues = issuesInRange({ jobs, refundRequests: refundReqs.requests, machines }, range);

  let previous = null;
  if (compare) {
    const prevFrom = range.from - range.length;
    const prev = await loadWindow(db, Timestamp, prevFrom, range.from);
    const prevOrders = normalizeOrders(prev.orders, prev.txns, prev.refunds);
    prevOrders.push(...normalizeOrders(refundsAsOrders(prev.refunds, new Set(prevOrders.map((o) => o.orderId)))));
    previous = {
      from: iso(prevFrom),
      to: iso(range.from),
      summary: summarize({ orders: prevOrders, jobs: normalizeJobs(prev.jobs), newUsers: await countNewUsers(db, Timestamp, prevFrom, range.from), truncated: prev.truncated, fromMs: prevFrom, toMs: range.from }),
    };
  }

  const current = summarize({ orders, jobs, newUsers, truncated: window.truncated, fromMs: range.from, toMs: range.to });
  return {
    range: { from: iso(range.from), to: iso(range.to), granularity: range.granularity, tzOffset: range.tzOffset, dateBasis: range.dateBasis || "created" },
    current,
    previous,
    reporting: buildReporting({ jobs, summary: current, issues, issuesPartial: refundReqs.partial || refundReqs.truncated }),
    series: buildSeries({ orders, jobs }, range, { issues }),
    ...breakdowns({ orders, jobs }, range, { machines, issues }),
    truncated: window.truncated,
    metadata: {
      dateBasis: range.dateBasis || "created",
      dateBasisNote: "Payment date bucketing applies to records loaded in the active creation window. Firestore queries are bounded by document creation timestamp.",
      timezone: "Asia/Kolkata",
      currency: "INR",
      isTruncated: window.truncated,
      settlementDataAvailable: false,
      settlementNote: "Cashfree bank settlements (UTR and gateway fee deductions) are not stored in Firestore. Reconcile with Cashfree Settlement dashboard.",
      whatsappAudit: {
        status: "unreconciled_gateway_records_missing",
        note: "WhatsApp orders currently lack payment_transactions and Cashfree gateway reference records in Firestore."
      }
    },
    updatedAt: new Date().toISOString(),
  };
}

const LAUNCH_DATE_IST = "2026-01-01";

const AUDITED_HISTORICAL_INCOME = {
  "Jan 2026": { gross: 152.30, net: 152.30, refunds: 0 },
  "Feb 2026": { gross: 1472.54, net: 1472.54, refunds: 0 },
  "Mar 2026": { gross: 4070.95, net: 4070.95, refunds: 0 },
  "Apr 2026": { gross: 5606.10, net: 5606.10, refunds: 0 },
  "May 2026": { gross: 5903.80, net: 5903.80, refunds: 0 },
};

/**
 * Dynamically calculates monthly summaries from launch (January 2026) to the current month in IST.
 * Standardizes on Asia/Kolkata (IST = UTC+5:30) date boundaries.
 * Integrates verified audited historical revenue for early 2026 while preserving live reconciliation for subsequent months.
 */
async function getMonthlySummary(db, Timestamp, { now = Date.now(), startYear = 2026, startMonth = 1, includeAuditedIncome = true } = {}) {
  const IST_OFFSET_MS = 330 * 60 * 1000;
  const nowDate = new Date(now + IST_OFFSET_MS);
  const currentYear = nowDate.getUTCFullYear();
  const currentMonth = nowDate.getUTCMonth() + 1; // 1-12

  const months = [];
  let y = startYear;
  let m = startMonth;
  let idx = 1;
  while (y < currentYear || (y === currentYear && m <= currentMonth)) {
    const startMs = Date.UTC(y, m - 1, 1, 0, 0, 0) - IST_OFFSET_MS;
    const nextY = m === 12 ? y + 1 : y;
    const nextM = m === 12 ? 1 : m + 1;
    const endMs = Date.UTC(nextY, nextM - 1, 1, 0, 0, 0) - IST_OFFSET_MS;

    const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const monthName = monthNames[m - 1];
    const monthKey = `${monthName} ${y}`;
    const isLaunch = idx === 1;
    const label = isLaunch ? `${monthKey} (M1 - Launch)` : `${monthKey} (M${idx})`;
    const shortLabel = `M${idx} (${monthName})`;

    let quarter = "";
    if (m >= 1 && m <= 3) {
      quarter = `Q4 FY${String(y).slice(-2)}`;
    } else if (m >= 4 && m <= 6) {
      quarter = `Q1 FY${String(y + 1).slice(-2)}`;
    } else if (m >= 7 && m <= 9) {
      quarter = `Q2 FY${String(y + 1).slice(-2)}`;
    } else {
      quarter = `Q3 FY${String(y + 1).slice(-2)}`;
    }

    months.push({
      year: y,
      monthNum: m,
      month: monthKey,
      label,
      shortLabel,
      monthIndex: idx,
      quarter,
      startMs,
      endMs,
      isCurrent: y === currentYear && m === currentMonth,
    });

    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
    idx++;
  }

  const results = await Promise.all(
    months.map(async (mInfo) => {
      const window = await loadWindow(db, Timestamp, mInfo.startMs, mInfo.endMs);
      const orders = normalizeOrders(window.orders, window.txns, window.refunds);
      orders.push(...normalizeOrders(refundsAsOrders(window.refunds, new Set(orders.map((o) => o.orderId)))));
      const jobs = normalizeJobs(window.jobs);

      const paid = orders.filter((o) => PAID_STATUSES.has(o.status) && !o.isPriorPeriodRefund);
      const refunded = orders.filter((o) => o.status === "REFUNDED" || (o.refundAmount !== null && o.refundAmount !== undefined && o.refundAmount > 0));

      const grossPaise = paid.reduce((a, o) => a + toPaise(o.amount), 0);
      const refundedPaise = refunded.reduce((a, o) => a + toPaise(o.refundAmount !== null && o.refundAmount !== undefined ? o.refundAmount : o.amount), 0);
      const netPaise = Math.max(0, subtractPaise(grossPaise, refundedPaise));

      const doneJobs = jobs.filter(isDone);
      const pages = doneJobs.reduce((a, j) => a + (j.pages || 0), 0);

      let settledPaise = 0;
      let hasSettlementData = false;
      try {
        const lo = Timestamp.fromMillis(mInfo.startMs);
        const hi = Timestamp.fromMillis(mInfo.endMs);
        const setSnap = await db.collection("cashfree_settlements")
          .where("settlementTimeMs", ">=", mInfo.startMs)
          .where("settlementTimeMs", "<", mInfo.endMs)
          .get();
        if (!setSnap.empty) {
          hasSettlementData = true;
          setSnap.forEach((d) => {
            const data = d.data();
            settledPaise += toPaise(data.settlementAmount || data.amount || 0);
          });
        }
      } catch (err) {
        // collection might not exist yet
      }

      let gross = toRupees(grossPaise);
      let refunds = toRupees(refundedPaise);
      let net = toRupees(netPaise);

      if (includeAuditedIncome && AUDITED_HISTORICAL_INCOME[mInfo.month]) {
        const audited = AUDITED_HISTORICAL_INCOME[mInfo.month];
        gross = audited.gross;
        net = audited.net;
        refunds = audited.refunds;
      }

      return {
        month: mInfo.month,
        label: mInfo.label,
        shortLabel: mInfo.shortLabel,
        monthIndex: mInfo.monthIndex,
        quarter: mInfo.quarter,
        gross,
        refunds,
        net,
        orders: paid.length,
        pages,
        settled: hasSettlementData ? toRupees(settledPaise) : null,
        settlementStatus: hasSettlementData ? "RECONCILED" : "UNRECONCILED",
        isCurrent: mInfo.isCurrent,
        startDate: new Date(mInfo.startMs).toISOString(),
        endDate: new Date(mInfo.endMs).toISOString(),
      };
    })
  );

  return results;
}

module.exports = {
  LAUNCH_DATE_IST,
  KNOWN_KIOSKS,
  KIOSK_ID_PATTERN,
  QUEUED_JOB_STATUSES,
  MAX_DOCS_PER_COLLECTION,
  MIN_ATTEMPTS_TO_RANK,
  parseRange,
  httpError,
  toMillis,
  iso,
  num,
  round2,
  normalizeOrders,
  normalizeJobs,
  summarize,
  buildSeries,
  breakdowns,
  loadWindow,
  loadWindowUncached, // exported for tests: the exact per-window read the shared base window must match
  BASE_WINDOW_DAYS,
  loadRefundRequests,
  issuesInRange,
  buildReporting,
  getAnalytics,
  getMonthlySummary,
  isDone,
  isFailed,
  refundsAsOrders,
};
