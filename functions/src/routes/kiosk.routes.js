/**
 * MIMO 2.0 — DEDICATED KIOSK SYNC ROUTER
 * ==========================================
 * Isolated routing module for MIMO 2.0 (SV-002) and MIMO 1.0 (CV-001) kiosk operations.
 * Enforces contract validation on incoming requests and outgoing status responses.
 * 
 * Routes:
 * - GET  /kiosk/job-status
 * - POST /kiosk/print
 * - POST /kiosk/report-failure
 * - POST /kiosk/report-problem   (customer says the printout was bad)
 */

const express = require("express");
const crypto = require("crypto");
const { createLimiters } = require("../middleware/rateLimit");
const { claimRefund, refundIdFor } = require("../services/refund.service");
const { evaluatePrintingJobTimeout, PRINT_TIMEOUT_MESSAGE } = require("../services/printTimeout.service");
const { unprintableFilesForKiosk, unprintableFilesMessage } = require("../services/printJob.service");
const { sessionStages } = require("../services/printStages.service");
const { getTransporter } = require("../services/email.service");
const { loadMachinesMap, loadMachineTemplatesMap, describeDestination } = require("../services/machineRegistry.service");
// Kiosks with a B&W Brother ("<id>-BW") and a colour Epson ("<id>-COLOR"): MIMO 2.0 and MIMO 3.0.
const DUAL_PRINTER_KIOSKS = new Set(["SV-002", "SV-003"]);

// Constant-time secret comparison: both sides are hashed to a fixed 32-byte digest first, so a length
// mismatch (e.g. missing/wrong-length secret) can never throw or short-circuit the comparison early.
const secretsMatch = (a, b) => {
  const ha = crypto.createHash("sha256").update(String(a || "")).digest();
  const hb = crypto.createHash("sha256").update(String(b || "")).digest();
  return crypto.timingSafeEqual(ha, hb);
};

const REPORTABLE_ISSUES = { blank: "Blank pages", missing: "Pages missing", faint: "Too faint or streaky", other: "Something else" };
const REPORT_WINDOW_MS = 30 * 60 * 1000;
const toMillis = (t) => (t && t.toDate ? t.toDate().getTime() : t ? new Date(t).getTime() : 0);

const HISTORY_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
// A customer who has already reported this many problems in 30 days is still recorded, but no longer emails the team.
const MUTE_AFTER_REPORTS = 3;

/**
 * What the machine itself can say about a complaint. The printer's page counter proves how many sheets came out,
 * so "pages missing" can be confirmed or contradicted; it cannot see ink, so blank/faint pages need the paper itself.
 */
function judgeReport(issue, job) {
  const counted = job.printVerified === true ? Number(job.sheetsVerified) || 0 : null;
  if (job.status === "failed" || job.status === "refunded" || job.refundStatus) {
    return { verdict: "already_failed", note: "The printer had already reported this job as failed, so it was refunded automatically." };
  }
  if (issue === "missing") {
    return counted !== null
      ? { verdict: "contradicted", note: `The printer counted all ${counted} sheet(s) coming out. The claim of missing pages is not supported.` }
      : { verdict: "unverified", note: "The printer could not confirm the sheet count for this job. Treat the claim as possible." };
  }
  return {
    verdict: "needs_proof",
    note: counted !== null
      ? `The printer counted ${counted} sheet(s) coming out but cannot see ink. Ask to see the pages or a photo before refunding.`
      : "The printer could not confirm the sheet count and cannot see ink. Ask to see the pages or a photo before refunding.",
  };
}

async function defaultSendIssueEmail({ printCode, kioskId, issue, jobs, judgement, history }) {
  const lines = jobs.map((j) => {
    const copies = (j.printOptions && j.printOptions.copies) || j.copies || 1;
    const checked = j.printVerified === true ? `printer counted ${j.sheetsVerified} sheet(s)` : "not verified by the printer";
    return `- Job ${j.id}: ${j.pageCount || "?"} page(s) x ${copies} cop(ies), ${j.colorMode || "bw"}, status ${j.status}, ${checked}`;
  });
  const historyLine = history
    ? `Customer history (30 days): ${history.reports} earlier problem report(s) across ${history.prints} print(s).`
    : "Customer history: unknown (guest print).";
  await getTransporter().sendMail({
    from: '"Mimo Printing" <visionprintt@gmail.com>',
    to: "visionprintt@gmail.com",
    subject: `MIMO Customer Reported a Print Problem - ${kioskId || "Unknown Kiosk"}`,
    text:
      "A customer reported a problem with their printout at the kiosk.\n\n" +
      `Printer evidence: ${judgement.note}\n${historyLine}\n\n` +
      `Kiosk: ${kioskId || "Unknown"}\nPrint code: ${printCode}\nProblem: ${issue}\n\n` +
      `${lines.join("\n")}\n\n` +
      "Please check the printer and decide on a refund or reprint.",
  });
}

/** Earlier reports and prints by the same customer in the last 30 days (null for guest jobs). */
async function customerHistory(db, userId, excludeIds) {
  if (!userId) return null;
  const snap = await db.collection("print_jobs").where("userId", "==", userId).limit(300).get();
  const since = Date.now() - HISTORY_WINDOW_MS;
  const recent = snap.docs
    .filter((d) => !excludeIds.has(d.id))
    .map((d) => d.data())
    .filter((j) => toMillis(j.createdAt) >= since);
  return { prints: recent.length, reports: recent.filter((j) => j.customerIssue && toMillis(j.customerIssue.reportedAt) >= since).length };
}
const {
  validateKioskPrintRequest,
  validateKioskPrintResponse,
  validateKioskJobStatusResponse,
  validateReportFailureRequest,
  validateStateTransition,
  PRINT_JOB_STATUS
} = require("../validators/kioskContract");

function createKioskRouter(dependencies) {
  const {
    db,
    admin,
    isColorJob,
    CASHFREE_BASE_URL,
    cashfreeHeaders,
    axios
  } = dependencies;

  const router = express.Router();
  const { codeGuessLimiter, statusLimiter, reportFailureLimiter } = createLimiters(db);

  // ================= 1. KIOSK: POLL JOB STATUS =================
  router.get("/job-status", statusLimiter, async (req, res) => {
    try {
      const { printCode } = req.query;
      if (!printCode) {
        return res.status(400).json({ error: "Print code required" });
      }

      const snapshot = await db.collection("print_jobs").where("printCode", "==", printCode).get();
      if (snapshot.empty) {
        return res.status(404).json({ error: "Job not found" });
      }

      // Sort in memory to get the most recent job to avoid random code collisions with stale jobs
      const docs = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      docs.sort((a, b) => {
        const timeA = a.createdAt ? (a.createdAt.toDate ? a.createdAt.toDate().getTime() : new Date(a.createdAt).getTime()) : 0;
        const timeB = b.createdAt ? (b.createdAt.toDate ? b.createdAt.toDate().getTime() : new Date(b.createdAt).getTime()) : 0;
        return timeB - timeA;
      });

      const latestTime = docs[0].createdAt ? (docs[0].createdAt.toDate ? docs[0].createdAt.toDate().getTime() : new Date(docs[0].createdAt).getTime()) : 0;

      // Get all docs belonging to this latest checkout session (within 5 seconds threshold)
      const currentSessionDocs = docs.filter(d => {
        const t = d.createdAt ? (d.createdAt.toDate ? d.createdAt.toDate().getTime() : new Date(d.createdAt).getTime()) : 0;
        return Math.abs(t - latestTime) < 5000;
      });

      // === 0. CALCULATE AGGREGATE SHEETS TELEMETRY ===
      let totalSheets = 0;
      let sheetsCompleted = 0;
      currentSessionDocs.forEach(d => {
        const pCount = d.pageCount || 1;
        const copies = d.printOptions ? (d.printOptions.copies || 1) : (d.copies || 1);
        const fallbackSheets = pCount * copies;
        const docTotal = (d.totalSheets !== undefined && d.totalSheets !== null) ? Number(d.totalSheets) : fallbackSheets;
        totalSheets += docTotal;

        if (d.status === "completed" || d.status === "printed" || d.isPrinted === true) {
          sheetsCompleted += docTotal;
        } else if (d.sheetsCompleted !== undefined && d.sheetsCompleted !== null) {
          sheetsCompleted += Math.min(docTotal, Number(d.sheetsCompleted));
        }
      });
      totalSheets = Math.max(1, totalSheets);
      sheetsCompleted = Math.min(totalSheets, Math.max(0, sheetsCompleted));

      // === 1. CHECK KIOSK STATUS & PRINTER HEALTH ===
      // Only perform health checks if printing has not started yet.
      // Once a job is already in progress or completed, kiosk status or temporary offline fluctuations should not fail it.
      const isColor = currentSessionDocs.some(d => isColorJob ? isColorJob(d) : (d.colorMode && d.colorMode.toLowerCase() === "color"));
      const hasStarted = currentSessionDocs.some(d =>
        ["printing", "completed", "printed", "failed", "refunded"].includes(d.status) || d.isPrinted === true
      );

      if (!hasStarted) {
        // Job is paid and waiting for user to enter 4-digit code at the kiosk.
        const responsePayload = { status: "paid", isPrinted: false, sheetsCompleted: 0, totalSheets };
        const contractCheck = validateKioskJobStatusResponse(responsePayload);
        if (!contractCheck.valid) {
          console.error("[SYNC CONTRACT ERROR]", contractCheck.error);
        }
        return res.json(responsePayload);
      }

      // === 2. CHECK FOR STUCK JOBS (PI UNREACHABLE 60s & PRINT EXECUTION TIMEOUT) ===
      let totalPageCount = 0;
      let totalFileSizeBytes = 0;
      currentSessionDocs.forEach(d => {
        const pCount = d.pageCount || 1;
        const copies = d.printOptions ? (d.printOptions.copies || 1) : (d.copies || 1);
        totalPageCount += pCount * copies;
        totalFileSizeBytes += d.fileSize || d.fileSizeBytes || 0;
      });

      const nowMs = Date.now();
      let stuckReason = null;
      for (const d of currentSessionDocs) {
        if (d.status !== "printing") continue;
        const timeoutHit = evaluatePrintingJobTimeout({
          job: d,
          sessionDocs: currentSessionDocs,
          isColor,
          totalPageCount,
          totalFileSizeBytes,
          nowMs,
        });
        if (timeoutHit) {
          stuckReason = stuckReason || timeoutHit.reason;
          try {
            validateStateTransition(d.status, PRINT_JOB_STATUS.FAILED);
            await db.collection("print_jobs").doc(d.id).update({
              status: "failed",
              printerStatus: timeoutHit.reason,
              failedAt: admin.firestore.FieldValue.serverTimestamp(),
              updatedAt: admin.firestore.FieldValue.serverTimestamp()
            });
          } catch (err) {
            console.error(`Failed to update stuck job ${d.id}:`, err);
          }
        }
      }

      if (stuckReason) {
        const responsePayload = {
          status: "failed",
          isPrinted: false,
          sheetsCompleted,
          totalSheets,
          printerStatus: stuckReason || PRINT_TIMEOUT_MESSAGE
        };
        const contractCheck = validateKioskJobStatusResponse(responsePayload);
        if (!contractCheck.valid) {
          console.error("[SYNC CONTRACT ERROR]", contractCheck.error);
        }
        return res.json(responsePayload);
      }

      // === 3. STANDARD STATUS RESOLUTION ===
      let allCompleted = true;
      let anyFailed = false;
      let anyPrinting = false;
      let failedDoc = null;

      currentSessionDocs.forEach((data) => {
        // MIMO 1.0 leaves a print it could not confirm as "printing" until the timeout sweep; tell the customer now.
        if (data.status === "failed" || data.status === "refunded" ||
            (data.status === "printing" && data.requiresReconciliation === true)) {
          anyFailed = true;
          failedDoc = data;
        }
        if (data.status === "printing") anyPrinting = true;
        if (!["completed", "printed"].includes(data.status) && data.isPrinted !== true) {
          allCompleted = false;
        }
      });

      if (anyFailed) {
        const responsePayload = {
          status: "failed",
          isPrinted: false,
          sheetsCompleted,
          totalSheets,
          printerStatus: failedDoc ? (failedDoc.printerStatus || failedDoc.error || (failedDoc.status === "refunded" ? "Print refunded" : "Print failed")) : "Print failed"
        };
        return res.json(responsePayload);
      }

      if (allCompleted) {
        const responsePayload = { status: "completed", isPrinted: true, sheetsCompleted: totalSheets, totalSheets };
        const contractCheck = validateKioskJobStatusResponse(responsePayload);
        if (!contractCheck.valid) {
          console.error("[SYNC CONTRACT ERROR]", contractCheck.error);
        }
        return res.json(responsePayload);
      }

      if (anyPrinting) {
        // Additive: older kiosks ignore the two stage fields (null until the Pi has stamped every job).
        const responsePayload = { status: "printing", isPrinted: false, sheetsCompleted, totalSheets, ...sessionStages(currentSessionDocs) };
        const contractCheck = validateKioskJobStatusResponse(responsePayload);
        if (!contractCheck.valid) {
          console.error("[SYNC CONTRACT ERROR]", contractCheck.error);
        }
        return res.json(responsePayload);
      }

      return res.json({ status: "paid", isPrinted: false, sheetsCompleted: 0, totalSheets });

    } catch (err) {
      console.error("❌ KIOSK JOB STATUS ERROR:", err);
      res.status(500).json({ error: "Failed to fetch job status" });
    }
  });

  // ================= 2. KIOSK: TRIGGER PI PRINT =================
  router.post("/print", codeGuessLimiter, async (req, res) => {
    try {
      const validation = validateKioskPrintRequest(req.body);
      if (!validation.valid) {
        return res.status(400).json({ error: validation.error });
      }

      const { printCode, kioskId } = req.body;
      let transactionFailedError = null;
      let updatedJobData = null;

      // Registry lookup outside the transaction: machine/template data isn't part of the job's transactional
      // consistency requirement, and reading it inside db.runTransaction would just be an extra round trip.
      const [registryMachines, registryTemplates] = await Promise.all([loadMachinesMap(db), loadMachineTemplatesMap(db)]);
      const destination = describeDestination(registryMachines, registryTemplates, kioskId);

      let hardwarePrinters = {};
      try {
        const [statusDoc, hwDoc] = await Promise.all([
          db.collection("system_status").doc(kioskId).get().catch(() => null),
          db.collection("hardware").doc("printers").get().catch(() => null),
        ]);
        if (hwDoc && hwDoc.exists) {
          hardwarePrinters = hwDoc.data() || {};
        }
      } catch (statusErr) {
        console.error("⚠️ Pre-flight health check error:", statusErr);
      }

      try {
        await db.runTransaction(async (transaction) => {
          const querySnap = await transaction.get(
            db.collection("print_jobs").where("printCode", "==", printCode)
          );
          if (querySnap.empty) {
            transactionFailedError = { status: 404, message: "No paid job found for this code" };
            throw new Error("TX_ABORT");
          }

          // Sort in memory, most recent first (used below for the "already redeemed" fallback path).
          const sortedDocs = querySnap.docs.sort((a, b) => {
            const timeA = a.data().createdAt?.toDate ? a.data().createdAt.toDate().getTime() : 0;
            const timeB = b.data().createdAt?.toDate ? b.data().createdAt.toDate().getTime() : 0;
            return timeB - timeA;
          });

          // Print-code allocation is now atomic (printCode.service.js) and this should never find more than
          // one "paid" (freshly redeemable) job for the same code -- but this used to silently pick
          // "most recent overall" regardless of status, which is exactly backwards: a genuine collision
          // between an OLD code's stale job (completed/failed/refunded) and a NEW customer's "paid" job
          // would hand the NEW customer's documents to whoever redeems the OLD code's number, and vice
          // versa. A real production incident served one customer's own, correctly-paid code with a
          // DIFFERENT customer's print job this way. If this still ever finds >1 "paid" match (e.g. from
          // data predating the atomic-allocation fix), fail loudly instead of guessing -- handing over the
          // wrong customer's private documents is never an acceptable "best effort".
          let paidDocs = sortedDocs.filter((d) => d.data().status === "paid");
          if (paidDocs.length > 1) {
            // Check if all docs belong to the SAME order (or same user)
            const orderIds = new Set(paidDocs.map((d) => d.data().orderId).filter(Boolean));
            const userIds = new Set(paidDocs.map((d) => d.data().userId).filter(Boolean));
            const isSameOrder = (orderIds.size === 1) || (orderIds.size === 0 && userIds.size === 1);

            if (!isSameOrder) {
              const nowMs = Date.now();
              const VALIDITY_WINDOW_MS = 24 * 60 * 60 * 1000;
              const getDocTime = (doc) => {
                const d = doc.data();
                const ts = d.codeCreatedAt || d.paymentTime || d.createdAt || d.updatedAt || d.uploadedAt;
                if (ts && ts.toDate) return ts.toDate().getTime();
                if (ts && ts instanceof Date) return ts.getTime();
                if (typeof ts === "number") return ts;
                if (typeof ts === "string") {
                  const parsed = Date.parse(ts);
                  if (!isNaN(parsed)) return parsed;
                }
                return 0;
              };

              const freshDocs = paidDocs.filter((d) => {
                const t = getDocTime(d);
                return t > 0 && (nowMs - t) < VALIDITY_WINDOW_MS;
              });

              if (freshDocs.length > 0) {
                const freshOrderIds = new Set(freshDocs.map((d) => d.data().orderId).filter(Boolean));
                const freshUserIds = new Set(freshDocs.map((d) => d.data().userId).filter(Boolean));
                const freshIsSameOrder = (freshOrderIds.size === 1) || (freshOrderIds.size === 0 && freshUserIds.size === 1);

                if (freshIsSameOrder) {
                  paidDocs = freshDocs;
                } else if (kioskId) {
                  // Smart collision disambiguation: if multiple distinct active orders share the same code,
                  // check whether one uniquely matches this kiosk (e.g. CV-001 vs SV-002).
                  const kioskDocs = freshDocs.filter((d) => {
                    const data = d.data();
                    const target = data.kioskId || data.printOptions?.directKioskId || data.settings?.directKioskId;
                    return target === kioskId;
                  });
                  const kOrderIds = new Set(kioskDocs.map((d) => d.data().orderId).filter(Boolean));
                  const kUserIds = new Set(kioskDocs.map((d) => d.data().userId).filter(Boolean));
                  if (kioskDocs.length > 0 && (kOrderIds.size === 1 || (kOrderIds.size === 0 && kUserIds.size === 1))) {
                    console.log(`[PRINT-CODE DISAMBIGUATION] code ${printCode} matched multiple orders, resolved to order on ${kioskId}: ${kioskDocs.map((d) => d.id).join(", ")}`);
                    paidDocs = kioskDocs;
                  } else {
                    console.error(`[PRINT-CODE COLLISION] code ${printCode} matches multiple distinct active orders on ${kioskId}: ${freshDocs.map((d) => d.id).join(", ")}`);
                    transactionFailedError = { status: 409, message: "This code matched more than one order. Please contact support — do not retry." };
                    throw new Error("TX_ABORT");
                  }
                } else {
                  console.error(`[PRINT-CODE COLLISION] code ${printCode} matches ${paidDocs.length} paid jobs: ${paidDocs.map((d) => d.id).join(", ")}`);
                  transactionFailedError = { status: 409, message: "This code matched more than one order. Please contact support — do not retry." };
                  throw new Error("TX_ABORT");
                }
              } else {
                console.error(`[PRINT-CODE COLLISION] code ${printCode} matches ${paidDocs.length} paid jobs: ${paidDocs.map((d) => d.id).join(", ")}`);
                transactionFailedError = { status: 409, message: "This code matched more than one order. Please contact support — do not retry." };
                throw new Error("TX_ABORT");
              }
            }
          }

          const jobDoc = paidDocs[0] || sortedDocs[0];
          const jobData = jobDoc.data();

          // Capability-based routing validation, driven by the machine registry (looked up above, outside
          // this transaction): the destination must be a known, ACTIVE machine, and a colour job needs a
          // machine whose template/override actually supports colour.
          const isColor = isColorJob ? isColorJob(jobData) : (jobData.colorMode === "color");

          if (!destination.known || !destination.active) {
            transactionFailedError = {
              status: 400,
              message: destination.known
                ? "This machine is switched off right now. Please use another MIMO machine."
                : "Invalid printer station. Please use a machine shown on the Find a Kiosk page."
            };
            throw new Error("TX_ABORT");
          }
          if (isColor && !destination.supportsColor) {
            transactionFailedError = {
              status: 400,
              message: "This is a Color print job. This machine can only print black & white. Please use a colour-capable machine."
            };
            throw new Error("TX_ABORT");
          }

          // Hardware supply guard: verify destination printer has not run out of paper, toner, or colour ink
          const targetPrinterKey = isColor
            ? (hardwarePrinters[`${kioskId}-COLOR`] ? `${kioskId}-COLOR` : kioskId)
            : (hardwarePrinters[`${kioskId}-BW`] ? `${kioskId}-BW` : kioskId);
          const printerHardware = hardwarePrinters[targetPrinterKey] || hardwarePrinters[kioskId] || {};
          const paperLevel = printerHardware.paperLevel;
          const tonerLevel = printerHardware.tonerLevel;
          const inkLevel = printerHardware.inkLevel;

          const isPaperOut = Number.isFinite(Number(paperLevel)) && Number(paperLevel) <= 0;
          const isSupplyOut = isColor
            ? ((Number.isFinite(Number(inkLevel)) && Number(inkLevel) <= 0) || (Number.isFinite(Number(tonerLevel)) && Number(tonerLevel) <= 0))
            : (Number.isFinite(Number(tonerLevel)) && Number(tonerLevel) <= 0);

          if (isPaperOut || isSupplyOut) {
            const machineLabel = kioskId === "CV-001" ? "MIMO 1.0" : (kioskId === "SV-002" ? "MIMO 2.0" : (kioskId === "SV-003" ? "MIMO 3.0" : kioskId));
            const altMachine = kioskId === "CV-001" ? "MIMO 2.0" : "MIMO 1.0";
            const problem = isPaperOut ? "Paper is not in" : (isColor ? "Colour ink is exhausted in" : "Toner is exhausted in");

            let message = `${problem} ${machineLabel}. Getting a printout is not possible on this machine.`;
            if (!isColor) {
              message += ` Please go and take your printout in ${altMachine} where paper is available.`;
            }
            transactionFailedError = { status: 400, message };
            throw new Error("TX_ABORT");
          }

          const isExplicitlyRestricted = Boolean(
            jobData.strictKiosk === true ||
            jobData.directKioskRestriction === true ||
            jobData.printOptions?.strictKiosk === true ||
            jobData.printOptions?.directKioskRestriction === true
          );
          const restrictedKiosk = isExplicitlyRestricted
            ? (jobData.printOptions?.directKioskId || jobData.directKioskId || jobData.kioskId)
            : null;
          if (restrictedKiosk && restrictedKiosk !== kioskId) {
            transactionFailedError = {
              status: 403,
              message: `This print job is restricted to machine ${restrictedKiosk}.`
            };
            throw new Error("TX_ABORT");
          }

          const unprintable = unprintableFilesForKiosk(paidDocs.map((d) => d.data()), kioskId);
          if (unprintable.length) {
            transactionFailedError = { status: 400, message: unprintableFilesMessage(unprintable) };
            throw new Error("TX_ABORT");
          }

          if (jobData.status !== "paid") {
            transactionFailedError = { status: 400, message: "Print code already redeemed or job not paid" };
            throw new Error("TX_ABORT");
          }

          // State transition validation guard
          validateStateTransition(jobData.status, PRINT_JOB_STATUS.PRINTING);

          // Set status to printing so the Pi's firebase_listener.py picks it up
          paidDocs.forEach((d) => {
            transaction.update(d.ref, {
              status: "printing",
              printStartedAt: admin.firestore.FieldValue.serverTimestamp(),
              updatedAt: admin.firestore.FieldValue.serverTimestamp(),
              kioskId: kioskId
            });
          });
          updatedJobData = { ...jobData, status: "printing", kioskId: kioskId };
        });
      } catch (txErr) {
        if (txErr.message === "TX_ABORT" && transactionFailedError) {
          return res.status(transactionFailedError.status).json({ error: transactionFailedError.message });
        }
        throw txErr;
      }

      const responsePayload = {
        success: true,
        message: "Print job enqueued successfully",
        job: updatedJobData
      };

      const responseCheck = validateKioskPrintResponse(responsePayload);
      if (!responseCheck.valid) {
        console.error("[SYNC CONTRACT ERROR]", responseCheck.error);
      }

      return res.json(responsePayload);

    } catch (err) {
      console.error("❌ KIOSK PRINT ERROR:", err);
      res.status(500).json({ error: "Server error" });
    }
  });

  // ================= 3. KIOSK: REPORT FAILURE & AUTO-REFUND =================
  router.post("/report-failure", reportFailureLimiter, async (req, res) => {
    try {
      const { jobId, reason, secret } = req.body;
      const expectedSecret = process.env.INTERNAL_WEBHOOK_SECRET || "mimo_secret_123";
      if (!secretsMatch(secret, expectedSecret)) {
        console.warn("[AUTO-REFUND] Unauthorized report-failure call");
        return res.status(403).json({ error: "Unauthorized" });
      }
      if (!jobId) return res.status(400).json({ error: "jobId required" });

      const jobRef = db.collection("print_jobs").doc(jobId);
      const jobSnap = await jobRef.get();
      if (!jobSnap.exists) return res.status(404).json({ error: "Job not found" });

      const job = jobSnap.data();
      const orderId = job.orderId;
      const userId = job.userId;
      const failReason = reason || "Print failed at kiosk";
      const now = admin.firestore.FieldValue.serverTimestamp();

      const paidStatuses = ["paid", "printing"];
      if (!paidStatuses.includes(job.status)) {
        return res.json({ skipped: true, reason: `Job status "${job.status}" is not refundable` });
      }
      if (job.refundId || job.status === "refunded") {
        return res.json({ skipped: true, reason: "Already refunded" });
      }

      let ordSnap = null;
      let orderAmount = 0;
      // WhatsApp (Payment Links) orders store the real Cashfree order_id separately as `cfOrderId`
      // (resolved in getWaPaySuccess via GET /links/{id}/orders) -- our own `orderId` is the link_id,
      // which Cashfree's refund endpoint does not accept. Website orders never set cfOrderId, so this
      // falls back to `orderId`, which already IS their real Cashfree order_id.
      let refundTargetOrderId = orderId;
      if (orderId) {
        let snap = await db.collection("orders").where("orderId", "==", orderId).get();
        if (snap.empty) snap = await db.collection("payment_transactions").where("orderId", "==", orderId).get();
        if (!snap.empty) {
          ordSnap = snap;
          const od = snap.docs[0].data();
          orderAmount = od.amount || od.totals?.totalAmount || od.totalCost || od.order_amount || od.price || 0;
          refundTargetOrderId = od.cfOrderId || orderId;
        }
      }

      if (orderAmount <= 0) {
        validateStateTransition(job.status, PRINT_JOB_STATUS.FAILED);
        await jobRef.update({ status: "failed", printerStatus: failReason, failedAt: now });
        return res.json({ refunded: false, reason: "Free order — no refund needed" });
      }

      // Claim the refund atomically so the failure trigger, an admin refund or a repeated report cannot refund the same order twice.
      if (ordSnap) {
        const claim = await claimRefund(db, ordSnap.docs[0].ref);
        if (!claim.claimed) {
          return res.json({ skipped: true, reason: claim.reason === "in_progress" ? "Refund already in progress" : "Already refunded" });
        }
      }

      const refundId = refundIdFor("autorefund", jobId);
      let cashfreeRefundResponse = null;
      let cashfreeError = null;

      if (axios && CASHFREE_BASE_URL) {
        try {
          const cfRes = await axios.post(
            `${CASHFREE_BASE_URL}/orders/${refundTargetOrderId}/refunds`,
            {
              refund_amount: orderAmount,
              refund_id: refundId,
              refund_note: `Auto-refund: ${failReason}`,
            },
            { headers: cashfreeHeaders, timeout: 15000 }
          );
          cashfreeRefundResponse = cfRes.data;
          console.log(`✅ [AUTO-REFUND] Cashfree refund initiated: ${refundId} — ₹${orderAmount}`);
        } catch (cfErr) {
          cashfreeError = cfErr.response?.data?.message || cfErr.message;
          console.error(`❌ [AUTO-REFUND] Cashfree refund API failed: ${cashfreeError}`);
        }
      }

      const batch = db.batch();
      const targetStatus = cashfreeRefundResponse ? "refunded" : "failed";
      validateStateTransition(job.status, targetStatus);

      batch.update(jobRef, {
        status: targetStatus,
        printerStatus: failReason,
        failedAt: now,
        refundId: cashfreeRefundResponse ? refundId : null,
        refundedAt: cashfreeRefundResponse ? now : null,
        autoRefundAttempted: true,
        autoRefundError: cashfreeError || null,
      });

      if (ordSnap) {
        ordSnap.forEach((doc) => {
          batch.update(doc.ref, {
            status: cashfreeRefundResponse ? "REFUNDED" : "FAILED",
            orderStatus: cashfreeRefundResponse ? "refunded" : "failed",
            refundStatus: cashfreeRefundResponse ? "SUCCESS" : "FAILED",
            refundClaimedAt: admin.firestore.FieldValue.delete(),
            refundId: refundId,
            refundedAt: now,
            refundAmount: orderAmount,
          });
        });
      }

      const refundDocRef = db.collection("refunds").doc(refundId);
      batch.set(refundDocRef, {
        refundId,
        orderId: orderId || null,
        jobId,
        userId: userId || null,
        refundAmount: orderAmount,
        status: cashfreeRefundResponse ? (cashfreeRefundResponse.refund_status || "PENDING") : "CASHFREE_FAILED",
        cashfreeRefundId: cashfreeRefundResponse?.cf_refund_id || null,
        cashfreeError: cashfreeError || null,
        reason: failReason,
        triggeredBy: "auto",
        initiatedAt: now,
      });

      await batch.commit();
      res.json({ refunded: !!cashfreeRefundResponse, refundId, amount: orderAmount, error: cashfreeError || null });
    } catch (err) {
      console.error("[AUTO-REFUND] Unexpected error:", err);
      res.status(500).json({ error: "Auto-refund processing failed" });
    }
  });

  // ================= 4. KIOSK: CUSTOMER REPORTS A BAD PRINTOUT =================
  // The Pi proves sheets came out (printer page counter) but cannot see ink on them. The summary screen asks "Did
  // your pages print correctly?"; a "no" lands here. The order is flagged and the team is emailed once. There is no
  // automatic refund: the team decides, so a false report cannot turn a good print into a free one.
  const sendIssueEmail = dependencies.sendIssueEmail || defaultSendIssueEmail;
  router.post("/report-problem", codeGuessLimiter, async (req, res) => {
    try {
      const { printCode, kioskId, issue } = req.body || {};
      if (!/^\d{4}$/.test(String(printCode || "")) || !REPORTABLE_ISSUES[issue]) {
        return res.status(400).json({ error: "printCode and a valid issue are required" });
      }
      const snapshot = await db.collection("print_jobs").where("printCode", "==", String(printCode)).get();
      const now = Date.now();
      const jobs = snapshot.docs
        .map((d) => ({ ref: d.ref, id: d.id, ...d.data() }))
        .filter((j) => (!kioskId || !j.kioskId || j.kioskId === kioskId))
        .filter((j) => now - toMillis(j.printedAt || j.updatedAt || j.createdAt) < REPORT_WINDOW_MS);
      if (!jobs.length) {
        return res.status(404).json({ error: "No recent print found for this code" });
      }

      const fresh = jobs.filter((j) => !j.customerIssue);
      if (fresh.length) {
        const judgement = judgeReport(issue, fresh[0]);
        let history = null;
        try {
          history = await customerHistory(db, fresh[0].userId, new Set(jobs.map((j) => j.id)));
        } catch (histErr) {
          console.error("[REPORT-PROBLEM] History lookup failed:", histErr.message || histErr);
        }
        const muted = !!history && history.reports >= MUTE_AFTER_REPORTS;
        const report = {
          type: issue,
          label: REPORTABLE_ISSUES[issue],
          kioskId: kioskId || jobs[0].kioskId || null,
          verdict: judgement.verdict,
          evidence: judgement.note,
          earlierReports: history ? history.reports : null,
          muted,
          reportedAt: admin.firestore.FieldValue.serverTimestamp(),
        };
        await Promise.all(fresh.map((j) => j.ref.update({ customerIssue: report })));
        if (muted) {
          console.warn(`[REPORT-PROBLEM] ${fresh[0].userId} has ${history.reports} reports in 30 days; recorded without email.`);
        } else {
          try {
            await sendIssueEmail({ printCode: String(printCode), kioskId: report.kioskId, issue: report.label, jobs: fresh, judgement, history });
          } catch (mailErr) {
            console.error("[REPORT-PROBLEM] Email failed:", mailErr.message || mailErr);
          }
        }
      }
      return res.json({ received: true });
    } catch (err) {
      console.error("[REPORT-PROBLEM] Unexpected error:", err);
      return res.status(500).json({ error: "Could not record the report" });
    }
  });

  // ================= 5. KIOSK: REPORT CLEANING STATUS =================
  // Head cleaning routine for colour printer ink, triggered manually via Admin Dashboard ('Clean Colour Ink' button).
  // All automated schedules (including 3:00 AM and 6:00 AM routines) have been completely removed.
  // Records the maintenance event in Firestore and sends a notification email to visionprintt@gmail.com.
  router.post("/report-clean", async (req, res) => {
    try {
      const { kioskId, printerName, secret, status, detail } = req.body || {};
      const expectedSecret = process.env.INTERNAL_WEBHOOK_SECRET || "mimo_secret_123";
      if (!secretsMatch(secret, expectedSecret)) {
        return res.status(403).json({ error: "Invalid webhook secret" });
      }

      const targetKiosk = kioskId || "SV-002";
      const targetPrinter = printerName || "Epson_L3250";
      const cleanStatus = status || "completed";

      // 1. Record maintenance log in Firestore
      try {
        await db.collection("printer_maintenance").add({
          kioskId: targetKiosk,
          printerName: targetPrinter,
          type: "color_ink_cleaning",
          trigger: "manual",
          status: cleanStatus,
          detail: detail || "Cleaning is done in colour printer ink",
          cleanedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      } catch (dbErr) {
        console.error("[REPORT-CLEAN] Failed to record in DB:", dbErr.message || dbErr);
      }

      // 2. Send notification email to visionprintt@gmail.com
      try {
        const transporter = getTransporter();
        const machines = await loadMachinesMap(db);
        const kioskName = machines.get(targetKiosk)?.name || targetKiosk;

        await transporter.sendMail({
          from: '"Mimo Printing" <visionprintt@gmail.com>',
          to: "visionprintt@gmail.com",
          subject: `MIMO Colour Printer Ink Cleaning Done - ${targetKiosk}`,
          text:
            `MIMO Colour Printer Maintenance Notification\n` +
            `=============================================\n\n` +
            `Kiosk: ${targetKiosk} (${kioskName})\n` +
            `Printer: ${targetPrinter} (Colour Ink Tank)\n` +
            `Task: Manual Colour Ink Head Cleaning (Admin Dashboard)\n` +
            `Status: Cleaning is done in colour printer ink\n` +
            `Details: ${detail || "Head cleaning routine finished successfully without disturbing customer prints."}\n\n` +
            `The colour printer is clean, verified, and operational for printouts.`,
        });
        console.log(`[EMAIL] Colour ink cleaning notification sent for ${targetKiosk}`);
      } catch (mailErr) {
        console.error("[REPORT-CLEAN] Email sending failed:", mailErr.message || mailErr);
      }

      return res.json({ success: true, message: "Cleaning status recorded and notification sent" });
    } catch (err) {
      console.error("[REPORT-CLEAN] Unexpected error:", err);
      return res.status(500).json({ error: "Failed to process cleaning status" });
    }
  });

  // ================= 6. KIOSK: REPORT TONER / DRUM RESET COMPLETION =================
  // Shared handler invoked by the Pi after safely executing a B&W toner or drum reset on an idle printer.
  // Updates printer_maintenance with the physical verification result and notifies visionprintt@gmail.com
  // if triggered without a commandId (e.g. CLI) or if Brother firmware still holds a physical empty lockout.
  function createReportSupplyResetHandler({ kind, label, maintType, notifType, notifPrefix }) {
    const logTag = `REPORT-${kind.toUpperCase()}-RESET`;
    return async (req, res) => {
      try {
        const { kioskId, printerKey, printerName, commandId, secret, status, detail, panelMessage, supplyState, pageCount } = req.body || {};
        const expectedSecret = process.env.INTERNAL_WEBHOOK_SECRET || "mimo_secret_123";
        if (!secretsMatch(secret, expectedSecret)) {
          return res.status(403).json({ error: "Invalid webhook secret" });
        }

        const targetKiosk = kioskId || "SV-002";
        const targetKey = printerKey || (DUAL_PRINTER_KIOSKS.has(targetKiosk) ? `${targetKiosk}-BW` : targetKiosk);
        const targetPrinter = printerName || targetKey;
        const resetStatus = status || "done";
        const now = admin.firestore.FieldValue.serverTimestamp();
        const docId = commandId ? String(commandId) : `${kind}_${targetKiosk}_${Date.now()}`;

        try {
          await db.collection("printer_maintenance").doc(docId).set({
            commandId: commandId || null,
            kioskId: targetKiosk,
            printerKey: targetKey,
            printerName: targetPrinter,
            type: maintType,
            status: resetStatus,
            detail: detail || `${label} reset executed on machine`,
            panelMessage: panelMessage || null,
            supplyState: supplyState || null,
            pageCount: Number.isFinite(Number(pageCount)) ? Number(pageCount) : null,
            completedAt: now,
          }, { merge: true });
        } catch (dbErr) {
          console.error(`[${logTag}] Failed to record in DB:`, dbErr.message || dbErr);
        }

        // Always send a completion / status email to visionprintt@gmail.com once the Pi finishes the reset
        // (or reports a lockout/failure), idempotently tracked per email notification doc.
        try {
          const { isLiveEmailEnvironment } = require("../services/email.service");
          const notifRef = db.collection("email_notifications").doc(`${notifPrefix}_${docId}`);
          const existingNotif = await notifRef.get().catch(() => null);
          if (!existingNotif || !existingNotif.exists) {
            const machines = await loadMachinesMap(db);
            const kioskName = machines.get(targetKiosk)?.name || targetKiosk;
            const subject = supplyState === "empty"
              ? `MIMO ${label} Reset Physical Action Needed - ${targetKiosk}`
              : resetStatus === "failed"
                ? `MIMO ${label} Reset Failed - ${targetKiosk}`
                : `MIMO ${label} Reset Complete - ${targetKiosk} (${kioskName})`;
            const actionSummary = supplyState === "empty"
              ? `${label} reset ran on ${targetPrinter}, but the printer LCD still reports a physical stop (${panelMessage || "Empty"}). Please verify physically on-site.`
              : resetStatus === "failed"
                ? `${label} reset did not complete on ${targetPrinter}.`
                : `${label} is reset to 100% on ${targetPrinter} (${targetKiosk}) and verified cleanly on the machine.`;
            const text =
              `MIMO B&W ${label} Reset Completion Report\n` +
              `========================================\n\n` +
              `Kiosk: ${targetKiosk} (${kioskName})\n` +
              `Printer ID: ${targetKey}\n` +
              `Printer: ${targetPrinter}\n` +
              `Status: ${resetStatus}\n` +
              `New Dashboard ${label} Level: ${supplyState === "empty" ? "0%" : "100%"}\n` +
              `Physical LCD Panel: ${panelMessage || "Normal / Ready"}\n` +
              `Page Counter: ${pageCount !== undefined && pageCount !== null ? pageCount : "Unknown"}\n` +
              `Summary: ${actionSummary}\n` +
              `Details: ${detail || `${label} reset completed cleanly without disturbing customer prints.`}\n`;
            const notifPayload = {
              type: notifType,
              commandId: commandId || null,
              kioskId: targetKiosk,
              printerKey: targetKey,
              printerName: targetPrinter,
              recipient: "visionprintt@gmail.com",
              subject,
              body: text,
              resetStatus,
              createdAt: new Date().toISOString(),
            };
            if (isLiveEmailEnvironment()) {
              const transporter = getTransporter();
              await transporter.sendMail({
                from: '"Mimo Printing" <visionprintt@gmail.com>',
                to: "visionprintt@gmail.com",
                subject,
                text,
              });
              await notifRef.set({ ...notifPayload, status: "DELIVERED" }).catch(() => {});
            } else {
              await notifRef.set({ ...notifPayload, status: "MOCKED_SAFE_ENV" }).catch(() => {});
            }
          }
        } catch (mailErr) {
          console.error(`[${logTag}] Email sending failed:`, mailErr.message || mailErr);
        }

        return res.json({ success: true, status: resetStatus });
      } catch (err) {
        console.error(`[${logTag}] Unexpected error:`, err);
        return res.status(500).json({ error: `Failed to process ${kind} reset status` });
      }
    };
  }

  router.post("/report-toner-reset", createReportSupplyResetHandler({
    kind: "toner", label: "Toner", maintType: "toner_reset", notifType: "TONER_RESET_REPORT", notifPrefix: "toner_report",
  }));
  router.post("/report-drum-reset", createReportSupplyResetHandler({
    kind: "drum", label: "Drum", maintType: "drum_reset", notifType: "DRUM_RESET_REPORT", notifPrefix: "drum_report",
  }));

  return router;
}

module.exports = { createKioskRouter, judgeReport };
