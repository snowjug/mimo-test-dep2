const axios = require("axios");
const { onDocumentUpdated } = require("firebase-functions/v2/firestore");
const { CASHFREE_BASE_URL, cashfreeHeaders } = require("../config/env");
const { admin, db } = require("../config/firebase");
const { RETENTION_MS } = require("../services/storage.service");
const { cleanJobDocument } = require("../services/storageCleanup.service");
const { getTransporter } = require("../services/email.service");
const { sendWhatsAppButtons } = require("../services/whatsapp.service");
const { claimRefund, refundIdFor } = require("../services/refund.service");
const { loadMachinesMap } = require("../services/machineRegistry.service");
const { trackPaper } = require("../services/paperLevel.service");

// ================= AUTO REFUND LISTENER =================
exports.autoRefundJob = onDocumentUpdated("print_jobs/{jobId}", async (event) => {
  const beforeData = event.data.before.data();
  const afterData = event.data.after.data();

  // Trigger ONLY if status changes to "failed"
  if (beforeData.status !== "failed" && afterData.status === "failed") {
    console.log(`[REFUND] Print job ${event.params.jobId} failed. Initiating auto-refund...`);
    const orderId = afterData.orderId;
    if (!orderId) {
      console.log(`[REFUND] No orderId found for job ${event.params.jobId}. Cannot refund.`);
      return;
    }

    // 1. Fetch the Order to get the actual amount paid
    let orderSnapshot = await db.collection("orders").where("orderId", "==", orderId).get();
    if (orderSnapshot.empty) {
      orderSnapshot = await db.collection("payment_transactions").where("orderId", "==", orderId).get();
    }
    if (orderSnapshot.empty) {
      console.log(`[REFUND] Order ${orderId} not found in orders or payment_transactions.`);
      return;
    }
    const orderDoc = orderSnapshot.docs[0];

    // Prevent double refunds: claim the refund atomically. Refused when ANY path (this trigger, an admin refund or the
    // kiosk failure report) already refunded the order, or another run is processing it right now.
    const claim = await claimRefund(db, orderDoc.ref);
    if (!claim.claimed) {
      console.log(`[REFUND] Order ${orderId} not refunded here: ${claim.reason}.`);
      return;
    }
    const orderData = claim.data;

    // Skip refund if the amount is zero (100% discount or free order)
    const refundAmount = orderData.amount || orderData.totals?.totalAmount || orderData.totalCost || orderData.order_amount || orderData.price || 0;
    if (refundAmount <= 0) {
      console.log(`[REFUND] Order ${orderId} has a zero amount. Skipping Cashfree refund API call.`);
      await orderDoc.ref.update({
        refundStatus: "SUCCESS",
        refundNote: "Zero amount order, no gateway refund required",
        refundedAt: admin.firestore.FieldValue.serverTimestamp(),
        refundClaimedAt: admin.firestore.FieldValue.delete()
      });
      return;
    }

    // WhatsApp (Payment Links) orders store the real Cashfree order_id separately as `cfOrderId` --
    // our own `orderId` is the link_id, which Cashfree's refund endpoint does not accept (see
    // getWaPaySuccess, where cfOrderId is resolved via GET /links/{id}/orders). Website orders never
    // set cfOrderId, so this falls back to `orderId`, which already IS their real Cashfree order_id.
    const refundTargetOrderId = orderData.cfOrderId || orderId;

    try {
      // 2. Call Cashfree Refunds API
      const refundId = refundIdFor("refund_auto", orderId);
      const response = await axios.post(
        `${CASHFREE_BASE_URL}/orders/${refundTargetOrderId}/refunds`,
        {
          refund_amount: refundAmount,
          refund_id: refundId,
          refund_note: `Auto-refund for failed print job ${event.params.jobId}`
        },
        { headers: cashfreeHeaders, timeout: 10000 }
      );

      console.log(`[REFUND] Cashfree API response for ${orderId}:`, response.data);

      // 3. Update Order in Firestore
      await orderDoc.ref.update({
        refundStatus: "SUCCESS",
        refundId: refundId,
        refundedAt: admin.firestore.FieldValue.serverTimestamp(),
        refundClaimedAt: admin.firestore.FieldValue.delete()
      });

      console.log(`[REFUND] Order ${orderId} successfully marked as refunded in DB.`);
    } catch (err) {
      console.error(`[REFUND ERROR] Failed to refund order ${orderId}:`, err.response?.data || err.message);
      await orderDoc.ref.update({
        refundStatus: "FAILED",
        refundError: err.response?.data?.message || err.message,
        refundClaimedAt: admin.firestore.FieldValue.delete()
      });
    }
  }
});

// ================= STORAGE AUTO-CLEANUP =================
exports.autoCleanupStorageJob = onDocumentUpdated("print_jobs/{jobId}", async (event) => {
  const beforeData = event.data.before.data();
  const afterData = event.data.after.data();

  // Trigger ONLY if status changes to "completed"
  if (beforeData.status !== "completed" && afterData.status === "completed") {
    const jobId = event.params.jobId;
    console.log(`[STORAGE] Print job ${jobId} completed. Cleaning up files...`);

    // Policy A: a confirmed successful print releases every customer file of the job. The outcome of each object is
    // recorded truthfully (fileDeleted only when nothing is left); a failure is retried by scheduledFileRetentionCleanup
    // and never touches the print result, payment or refund state.
    try {
      if (afterData.fileDeleted === true) {
        console.log(`[STORAGE] Print job ${jobId} already cleaned, nothing to do`);
      } else {
        const result = await cleanJobDocument({
          db, admin, bucket: admin.storage().bucket(),
          ref: db.collection("print_jobs").doc(jobId), jobId, data: afterData,
          mode: "immediate", nowMs: Date.now(), retentionMs: RETENTION_MS,
        });
        console.log(`[STORAGE] Print job ${jobId} cleanup: complete=${result.complete} outcomes=${JSON.stringify(result.counts)}`);
      }
    } catch (cleanupErr) {
      console.error(`[STORAGE ERROR] Cleanup of print job ${jobId} threw (will be retried by the scheduler):`, String(cleanupErr && cleanupErr.message).slice(0, 200));
    }

    // Send WhatsApp Acknowledgement + "Need More Prints" button
    try {
      let waPhone = null;
      if (afterData.source === "whatsapp" && afterData.userId && afterData.userId.startsWith("wa_")) {
        waPhone = afterData.userId.replace("wa_", "");
      } else if (afterData.userPhone || afterData.phoneNumber) {
        waPhone = afterData.userPhone || afterData.phoneNumber;
      }

      if (waPhone) {
        let normalized = waPhone.replace(/[^\d]/g, "");
        if (normalized.length === 10) normalized = "91" + normalized;

        const notifyKioskId = afterData.kioskId || afterData.printDestination;
        const machines = await loadMachinesMap(db);
        const machineLabel = machines.get(notifyKioskId)?.name || notifyKioskId || "Mimo";
        await sendWhatsAppButtons(
          normalized,
          `🎉 *PRINT COMPLETE!* 🎉\n\nYour document *${afterData.fileName || "document"}* was successfully printed at *${machineLabel}*! 🖨️✨\n\nNeed to print more files? Click below!`,
          [
            { id: "need_more_prints", title: "📄 Need More Prints" }
          ]
        );
        console.log(`[WHATSAPP] Sent completion acknowledgment to ${normalized}`);
      }
    } catch (waAckErr) {
      console.error("[WHATSAPP ACK ERROR]", waAckErr);
    }
  }
});

exports.sendFailureNotification = onDocumentUpdated(
  {
    document: "print_jobs/{jobId}",
    region: "asia-south1", // the deployed function lives here; without it a deploy would create a duplicate in us-central1
    secrets: ["GMAIL_APP_PASSWORD"],
  },
  async (event) => {
    try {
      const beforeData = event.data.before?.data() || {};
      const afterData = event.data.after?.data() || {};

      // Trigger once per problem (prevents duplicate alerts). A failure refunded on the spot is saved straight as
      // "refunded", and a print MIMO 1.0 cannot confirm stays "printing" with requiresReconciliation.
      const wasOver = ["failed", "refunded"].includes(beforeData.status);
      const failed = !wasOver && (afterData.status === "failed" ||
        (afterData.status === "refunded" && afterData.autoRefundAttempted === true));
      const unconfirmed = afterData.status === "printing" &&
        afterData.requiresReconciliation === true && beforeData.requiresReconciliation !== true;
      if (!failed && !unconfirmed) {
        return;
      }

      const reason =
        afterData.printerStatus ||
        afterData.error ||
        "Print job failed";

      const kioskId = afterData.kioskId || afterData.printDestination || "Unknown Kiosk";
      const jobId = event.params.jobId;

      const transporter = getTransporter();

      await transporter.sendMail({
        from: '"Mimo Printing" <visionprintt@gmail.com>',
        to: "visionprintt@gmail.com",
        subject: `MIMO Print Job Failed - ${kioskId}`,
        text:
          `MIMO Kiosk Failure Alert\n\n` +
          `Kiosk: ${kioskId}\n` +
          `Job ID: ${jobId}\n` +
          `Problem: ${reason}\n` +
          (afterData.expectedPages ? `Pages printed: ${afterData.printedPages || 0} of ${afterData.expectedPages}\n` : "") +
          (afterData.status === "refunded" ? "Refund: done\n" : "") +
          (unconfirmed ? "The printer could not confirm this print. Please check the tray.\n" : "") +
          `\nPlease check the kiosk immediately.`,
      });

      console.log(
        `[EMAIL] Failure notification sent for kiosk ${kioskId}, job ${jobId}`
      );
    } catch (err) {
      console.error(
        "[EMAIL] Failed to send failure notification:",
        err.message || err
      );
    }
  }
);

// ================= GMAIL: PRINTER HARDWARE NOTIFICATIONS =================
exports.printerHardwareNotification = onDocumentUpdated(
  {
    document: "hardware/printers",
    region: "asia-south1", // the deployed function lives here; without it a deploy would create a duplicate in us-central1
    secrets: ["GMAIL_APP_PASSWORD"],
  },
  async (event) => {
    try {
      const beforeData = event.data.before?.data() || {};
      const afterData = event.data.after?.data() || {};

      const isProblemStatus = (statusStr) => {
        if (!statusStr || typeof statusStr !== "string") return false;
        const s = statusStr.trim().toLowerCase();
        return (
          s === "offline" ||
          s === "disconnected" ||
          s === "unreachable" ||
          s === "power off" ||
          s === "powered off" ||
          s === "unplugged" ||
          s === "paused/error" ||
          s.includes("offline") ||
          s.includes("disconnect") ||
          s.includes("unreachable") ||
          s.includes("power off") ||
          s.includes("powered off") ||
          s.includes("unplugged")
        );
      };

      const machines = await loadMachinesMap(db);
      for (const [printerId, printer] of Object.entries(afterData)) {
        if (!printer || typeof printer !== "object") {
          continue;
        }

        const beforePrinter = beforeData[printerId] || {};

        const isColor =
          printer.type === "color" ||
          printerId.toLowerCase().includes("color");

        // printerId is either a bare kioskId ("CV-001") or a kioskId with a hardware suffix
        // ("SV-002-BW" / "SV-002-COLOR") for a kiosk with separate bw/colour printers.
        const resolvedKioskId = machines.has(printerId)
          ? printerId
          : (machines.has(printerId.replace(/-(BW|COLOR)$/, "")) ? printerId.replace(/-(BW|COLOR)$/, "") : null);

        const kioskId = printer.kioskId || printer.kiosk || resolvedKioskId || "Unknown Kiosk";

        const printerName =
          printer.name ||
          printer.printerName ||
          (resolvedKioskId ? `${machines.get(resolvedKioskId).name} Printer (${printerId})` : printerId);

        const transporter = getTransporter();

        // ── 1. LOW & OUT OF PAPER ALERTS ──
        // The printer itself saying the tray is empty (Pi sets paperOut) wins over the counted level.
        const reportsEmpty = printer.paperOut === true;
        const newlyEmpty = reportsEmpty && beforePrinter.paperOut !== true;
        const paperLevel = reportsEmpty ? 0 : (trackPaper(printer).level ?? NaN);
        const prevPaperLevel = trackPaper(beforePrinter).level ?? NaN;

        if (Number.isFinite(paperLevel)) {
          const paperCapacity = isColor ? 100 : 250;
          const paperThreshold = isColor ? 70 : 50;
          const isOutOfPaper = paperLevel <= 0;

          const paperCrossed = reportsEmpty
            ? newlyEmpty
            : (paperLevel <= paperThreshold &&
                (prevPaperLevel > paperThreshold || !Number.isFinite(prevPaperLevel))) ||
              (isOutOfPaper && prevPaperLevel > 0);

          if (paperCrossed) {
            try {
              const alertPrefix = isOutOfPaper ? "OUT OF PAPER" : "Low Paper";
              await transporter.sendMail({
                from: '"Mimo Printing" <visionprintt@gmail.com>',
                to: "visionprintt@gmail.com",
                subject: `MIMO ${alertPrefix} Alert - ${printerName}`,
                text:
                  `MIMO Kiosk ${alertPrefix} Alert\n\n` +
                  `Alert Type: ${alertPrefix}\n` +
                  `Printer ID: ${printerId}\n` +
                  `Printer: ${printerName}\n` +
                  `Kiosk: ${kioskId}\n` +
                  `Printer Type: ${isColor ? "Colour" : "B&W"}\n` +
                  `Printer Capacity: ${paperCapacity} sheets\n` +
                  `Alert Threshold: ${paperThreshold} sheets\n` +
                  `Current Paper Level: ${paperLevel} sheets\n\n` +
                  `Recommended Action: Please refill the ${isColor ? "colour " : ""}paper tray immediately. Printing is ${isOutOfPaper ? "HALTED" : "at risk"}.`,
              });

              console.log(
                `[EMAIL] ${alertPrefix} notification sent for ${printerId}. Current level: ${paperLevel}`
              );
            } catch (mailErr) {
              console.error(`[EMAIL ERROR] Low paper email failed for ${printerId}:`, mailErr.message || mailErr);
            }
          }
        }

        // ── 2. LOW & OUT OF TONER / DRUM ALERTS (B&W Printers) ──
        if (!isColor) {
          const toResetMs = (ts) => (ts?.toDate ? ts.toDate().getTime() : (ts ? new Date(ts).getTime() : 0));
          const latestResetMs = Math.max(toResetMs(printer.tonerResetAt), toResetMs(printer.drumResetAt));
          const supplyDefs = [
            { field: "tonerLevel", label: "Toner", emptySubject: "OUT OF TONER", lowSubject: "Low Toner", actionItem: "toner cartridge" },
            { field: "drumLevel", label: "Drum", emptySubject: "REPLACE DRUM", lowSubject: "Low Drum", actionItem: "drum unit" },
          ];
          for (const def of supplyDefs) {
            if (printer[def.field] === undefined) continue;
            const level = Number(printer[def.field]);
            const prevLevel = Number(beforePrinter[def.field]);
            if (!Number.isFinite(level)) continue;
            const threshold = 20;
            const isOut = level <= 0;
            const inResetGraceWindow = !isOut && Number.isFinite(latestResetMs) && latestResetMs > 0 && (Date.now() - latestResetMs < 60 * 60 * 1000);
            const crossed =
              !inResetGraceWindow && (
                (level <= threshold && (prevLevel > threshold || !Number.isFinite(prevLevel))) ||
                (isOut && prevLevel > 0)
              );
            if (!crossed) continue;
            try {
              const alertPrefix = isOut ? def.emptySubject : def.lowSubject;
              await transporter.sendMail({
                from: '"Mimo Printing" <visionprintt@gmail.com>',
                to: "visionprintt@gmail.com",
                subject: `MIMO ${alertPrefix} Alert - ${printerName}`,
                text:
                  `MIMO Kiosk ${alertPrefix} Alert\n\n` +
                  `Alert Type: ${alertPrefix}\n` +
                  `Printer ID: ${printerId}\n` +
                  `Printer: ${printerName}\n` +
                  `Kiosk: ${kioskId}\n` +
                  `Printer Type: B&W\n` +
                  `Alert Threshold: ${threshold}%\n` +
                  `Current ${def.label} Level: ${level}%\n\n` +
                  `Recommended Action: Please replace or order a replacement ${def.actionItem}. Printing is ${isOut ? "HALTED" : "at risk"}.`,
              });

              console.log(
                `[EMAIL] ${alertPrefix} notification sent for ${printerId}. Current ${def.label.toLowerCase()} level: ${level}%`
              );
            } catch (mailErr) {
              console.error(`[EMAIL ERROR] ${def.lowSubject} email failed for ${printerId}:`, mailErr.message || mailErr);
            }
          }
        }

        // ── 3. LOW & OUT OF INK ALERT (Colour Printers) ──
        if (isColor && printer.inkLevel !== undefined) {
          const inkLevel = Number(printer.inkLevel);
          const prevInkLevel = Number(beforePrinter.inkLevel);

          if (Number.isFinite(inkLevel)) {
            const inkThreshold = 20;
            const isOutOfInk = inkLevel <= 0;
            const inkCrossed =
              (inkLevel <= inkThreshold &&
                (prevInkLevel > inkThreshold || !Number.isFinite(prevInkLevel))) ||
              (isOutOfInk && prevInkLevel > 0);

            if (inkCrossed) {
              try {
                const alertPrefix = isOutOfInk ? "OUT OF INK" : "Low Ink";
                await transporter.sendMail({
                  from: '"Mimo Printing" <visionprintt@gmail.com>',
                  to: "visionprintt@gmail.com",
                  subject: `MIMO ${alertPrefix} Alert - ${printerName}`,
                  text:
                    `MIMO Kiosk ${alertPrefix} Alert\n\n` +
                    `Alert Type: ${alertPrefix}\n` +
                    `Printer ID: ${printerId}\n` +
                    `Printer: ${printerName}\n` +
                    `Kiosk: ${kioskId}\n` +
                    `Printer Type: Colour\n` +
                    `Alert Threshold: ${inkThreshold}%\n` +
                    `Current Ink Level: ${inkLevel}%\n\n` +
                    `Recommended Action: Please refill the colour ink tanks immediately. Printing is ${isOutOfInk ? "HALTED" : "at risk"}.`,
                });

                console.log(
                  `[EMAIL] ${alertPrefix} notification sent for ${printerId}. Current level: ${inkLevel}%`
                );
              } catch (mailErr) {
                console.error(`[EMAIL ERROR] Low ink email failed for ${printerId}:`, mailErr.message || mailErr);
              }
            }
          }
        }

        // ── 4. PRINTER POWER / OFFLINE / NETWORK ALERT ──
        const currentStatus = String(printer.status || "").trim();
        const prevStatus = String(beforePrinter.status || "").trim();

        if (currentStatus) {
          const isNowProblem = isProblemStatus(currentStatus);
          const wasProblem = isProblemStatus(prevStatus);

          // Trigger ONLY when transitioning from a healthy/online state to a problem state
          if (isNowProblem && !wasProblem) {
            try {
              await transporter.sendMail({
                from: '"Mimo Printing" <visionprintt@gmail.com>',
                to: "visionprintt@gmail.com",
                subject: `MIMO Printer Offline Alert - ${printerName}`,
                text:
                  `MIMO Kiosk Printer Offline Alert\n\n` +
                  `Alert Type: Printer Offline / Disconnected\n` +
                  `Printer ID: ${printerId}\n` +
                  `Printer: ${printerName}\n` +
                  `Kiosk: ${kioskId}\n` +
                  `Current Status: ${currentStatus}\n` +
                  `Previous Status: ${prevStatus || "Online"}\n\n` +
                  `Recommended Action: Please check the printer power switch, USB cable, and network connectivity at ${kioskId}.`,
              });

              console.log(
                `[EMAIL] Printer offline notification sent for ${printerId}. Status: ${currentStatus}`
              );
            } catch (mailErr) {
              console.error(`[EMAIL ERROR] Offline email failed for ${printerId}:`, mailErr.message || mailErr);
            }
          }
        }
      }
    } catch (err) {
      console.error(
        "[EMAIL] Failed to process printer hardware notification:",
        err.message || err
      );
    }
  }
);

// ================= GMAIL: COLOUR PAPER USAGE NOTIFICATION =================
exports.colourPaperUsageNotification = onDocumentUpdated(
  {
    document: "print_jobs/{jobId}",
    region: "asia-south1", // the deployed function lives here; without it a deploy would create a duplicate in us-central1
    secrets: ["GMAIL_APP_PASSWORD"],
  },
  async (event) => {
    try {
      const before = event.data.before.data() || {};
      const after = event.data.after.data() || {};

      // Run only when a print job becomes completed
      if (before.status === "completed" || after.status !== "completed") {
        return;
      }

      // Only colour printing jobs
      const colorMode = String(after.colorMode || "").toLowerCase();

      if (colorMode !== "color" && colorMode !== "colour") {
        return;
      }

      // Actual physical sheets used by this job
      const sheetsUsed = Number(after.paperSheetsUsed);

      if (!Number.isFinite(sheetsUsed) || sheetsUsed <= 0) {
        return;
      }

      const usageKioskId = after.kioskId || after.printDestination || after.destination || "Unknown";
      const usageRef = db
        .collection("printer_usage")
        .doc(`${usageKioskId}-COLOR`);

      let milestone = null;
      let totalSheets = 0;

      await db.runTransaction(async (transaction) => {
        const snap = await transaction.get(usageRef);
        const data = snap.exists ? snap.data() : {};

        const previousTotal = Number(data.totalSheets) || 0;
        const previousMilestone = Number(data.lastAlertMilestone) || 0;

        totalSheets = previousTotal + sheetsUsed;

        const newMilestone = Math.floor(totalSheets / 50) * 50;

        if (newMilestone > previousMilestone) {
          milestone = newMilestone;
        }

        transaction.set(
          usageRef,
          {
            totalSheets: totalSheets,
            lastAlertMilestone: milestone || previousMilestone,
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          },
          { merge: true }
        );

        const hwRef = db.collection("hardware").doc("printers");
        transaction.set(
          hwRef,
          {
            [`${usageKioskId}-COLOR`]: {
              pageCount: totalSheets,
            },
          },
          { merge: true }
        );
      });

      if (!milestone) {
        console.log(
          `[EMAIL] Colour usage: ${totalSheets} sheets. No 50-sheet milestone.`
        );
        return;
      }

      if (!process.env.GMAIL_APP_PASSWORD) {
        console.error("[EMAIL] GMAIL_APP_PASSWORD is not configured.");
        return;
      }

      const transporter = getTransporter();
      const usageMachines = await loadMachinesMap(db);
      const usageKioskName = usageMachines.get(usageKioskId)?.name || usageKioskId;

      await transporter.sendMail({
        from: '"Mimo Printing" <visionprintt@gmail.com>',
        to: "visionprintt@gmail.com",
        subject: `MIMO Colour Paper Usage Alert - ${milestone} Pages`,
        text:
          `MIMO Colour Paper Usage Alert\n\n` +
          `Printer: ${usageKioskId}-COLOR\n` +
          `Kiosk: ${usageKioskId} (${usageKioskName})\n\n` +
          `Total colour pages/sheets printed: ${totalSheets}\n` +
          `Milestone reached: ${milestone}\n\n` +
          `The colour printer has reached another 50-page usage milestone.`,
      });

      console.log(
        `[EMAIL] Colour usage alert sent. Total: ${totalSheets}, milestone: ${milestone}`
      );

    } catch (err) {
      console.error(
        "[EMAIL] Failed to send colour paper usage notification:",
        err.message || err
      );
    }
  }
);
