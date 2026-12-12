/**
 * Admin → kiosk remote commands. One document per kiosk: kiosk_commands/{kioskId}.
 * The Pi listener watches its own document, waits for printing to finish, marks it "rebooting" and reboots; after
 * boot it marks it "done". Statuses: pending → waiting_idle → rebooting → done (or failed / expired).
 */
const crypto = require("crypto");
const { admin, db } = require("../config/firebase");
const A = require("../services/analytics.service");
const R = require("../services/machineRegistry.service");
const { isLiveEmailEnvironment, getTransporter } = require("../services/email.service");
// Kiosks with a B&W Brother ("<id>-BW") and a colour Epson ("<id>-COLOR"): MIMO 2.0 and MIMO 3.0.
const DUAL_PRINTER_KIOSKS = new Set(["SV-002", "SV-003"]);

const IN_FLIGHT = ["pending", "waiting_idle", "rebooting", "cleaning", "resetting_toner", "resetting_drum"];
// A command that has not finished in this long is treated as stuck, so the admin may send a new one.
const IN_FLIGHT_MAX_MS = 10 * 60 * 1000;

const SUPPLY_RESET_CONFIG = {
  toner: {
    action: "reset_toner",
    label: "Toner",
    maintType: "toner_reset",
    notifType: "TONER_RESET",
    notifPrefix: "toner_reset",
    levelField: "tonerLevel",
    atField: "tonerResetAt",
    pageCountField: "tonerResetPageCount",
    byField: "tonerResetBy",
    pendingMessage: "Waiting for the Pi to verify idle printer and reset toner state.",
    logTag: "TONER-RESET",
  },
  drum: {
    action: "reset_drum",
    label: "Drum",
    maintType: "drum_reset",
    notifType: "DRUM_RESET",
    notifPrefix: "drum_reset",
    levelField: "drumLevel",
    atField: "drumResetAt",
    pageCountField: "drumResetPageCount",
    byField: "drumResetBy",
    pendingMessage: "Waiting for the Pi to verify idle printer and reset drum state.",
    logTag: "DRUM-RESET",
  },
};

async function validateKioskAndCheckConflict(kioskId, conflictError) {
  if (!A.KIOSK_ID_PATTERN.test(kioskId)) return { error: { status: 400, message: "Unknown kiosk" } };
  const [statusDoc, cmdDoc, machineDoc] = await Promise.all([
    db.collection("system_status").doc(kioskId).get(),
    db.collection("kiosk_commands").doc(kioskId).get(),
    db.collection("machines").doc(kioskId).get(),
  ]);
  if (!A.KNOWN_KIOSKS[kioskId] && !statusDoc.exists && !machineDoc.exists) {
    return { error: { status: 404, message: "Unknown kiosk" } };
  }
  const current = cmdDoc.exists ? cmdDoc.data() : null;
  if (current && IN_FLIGHT.includes(current.status) && Date.now() - A.toMillis(current.updatedAt || current.requestedAt) < IN_FLIGHT_MAX_MS) {
    return { error: { status: 409, message: conflictError, statusValue: current.status } };
  }
  return { statusDoc, cmdDoc, machineDoc };
}

async function sendSupplyResetEmail(cfg, {
  commandId,
  kioskId,
  kioskName,
  printerKey,
  printerName,
  previousSupplyLevel,
  previousPanelMessage,
  pageCount,
  actor,
}) {
  const subject = `MIMO ${cfg.label} Reset Alert - ${printerName} (${kioskId})`;
  const prevPctText = Number.isFinite(previousSupplyLevel) ? `${previousSupplyLevel}%` : "Unknown";
  const body =
    `MIMO Kiosk ${cfg.label} Reset Alert\n\n` +
    `Alert Type: ${cfg.label} Reset Executed (Admin Dashboard)\n` +
    `Printer ID: ${printerKey}\n` +
    `Printer: ${printerName}\n` +
    `Kiosk: ${kioskId}${kioskName ? ` (${kioskName})` : ""}\n` +
    `Printer Type: B&W\n` +
    `Previous ${cfg.label} Level: ${prevPctText}\n` +
    `Previous Panel Message: ${previousPanelMessage || "None"}\n` +
    `New Dashboard ${cfg.label} Level: 100%\n` +
    `Page Counter Baseline: ${pageCount !== null ? pageCount : "Unavailable"}\n` +
    `Triggered By: ${actor}\n` +
    `Command ID: ${commandId}\n\n` +
    `Action Summary: ${cfg.label} level reset to 100% in Admin Dashboard and an idle-safe reset command (${cfg.action}) has been dispatched to the kiosk Pi.\n`;

  const notifRef = db.collection("email_notifications").doc(`${cfg.notifPrefix}_${commandId}`);
  const payload = {
    type: cfg.notifType,
    commandId,
    kioskId,
    printerKey,
    printerName,
    recipient: "visionprintt@gmail.com",
    subject,
    body,
    createdAt: new Date().toISOString(),
  };

  if (!isLiveEmailEnvironment()) {
    await notifRef.set({ ...payload, status: "MOCKED_SAFE_ENV" }).catch(() => {});
    return { sent: true, mock: true };
  }

  try {
    const transporter = getTransporter();
    await transporter.sendMail({
      from: '"Mimo Printing" <visionprintt@gmail.com>',
      to: "visionprintt@gmail.com",
      subject,
      text: body,
    });
    await notifRef.set({ ...payload, status: "DELIVERED" }).catch(() => {});
    return { sent: true, mock: false };
  } catch (mailErr) {
    console.error(`[${cfg.logTag}] Email failed for ${printerKey}:`, mailErr.message || mailErr);
    await notifRef.set({ ...payload, status: "FAILED", error: mailErr.message || String(mailErr) }).catch(() => {});
    return { sent: false, error: mailErr.message || String(mailErr) };
  }
}

const postAdminKioskRestart = async (req, res) => {
  try {
    const kioskId = String(req.params.kioskId || "");
    const check = await validateKioskAndCheckConflict(kioskId, "A restart is already in progress for this kiosk");
    if (check.error) {
      return res.status(check.error.status).json(
        check.error.statusValue ? { error: check.error.message, status: check.error.statusValue } : { error: check.error.message }
      );
    }

    const commandId = crypto.randomUUID();
    const now = admin.firestore.FieldValue.serverTimestamp();
    const commandPayload = {
      kioskId,
      action: "reboot",
      status: "pending",
      commandId,
      message: "Waiting for the Pi to pick this up.",
      requestedBy: (req.admin && req.admin.email) || "admin",
      requestedAt: now,
      updatedAt: now,
    };
    if (req.body && typeof req.body.password === "string" && req.body.password.trim()) {
      commandPayload.password = req.body.password.trim();
    }
    await db.collection("kiosk_commands").doc(kioskId).set(commandPayload);
    console.log(`[KIOSK-COMMAND] Reboot requested for ${kioskId} (${commandId})`);
    return res.json({ commandId, status: "pending" });
  } catch (err) {
    console.error("[KIOSK-COMMAND] Restart request failed:", err);
    return res.status(500).json({ error: "Could not send the restart request" });
  }
};

/**
 * "Paper refilled" for one printer tray. Sets the tray to full and remembers the printer's page counter at this
 * moment, so paper left can be computed from real printed sheets afterwards (see hardwareFor in adminInsights).
 */
const postAdminRefillPaper = async (req, res) => {
  try {
    const { BW_PAPER_CAPACITY, COLOR_PAPER_CAPACITY } = require("./adminInsights.controller");
    const kioskId = String(req.params.kioskId || "");
    const printerKey = String((req.body && req.body.printerKey) || kioskId);
    if (!A.KIOSK_ID_PATTERN.test(kioskId) || !(printerKey === kioskId || printerKey.startsWith(`${kioskId}-`))) {
      return res.status(400).json({ error: "Unknown printer" });
    }
    const hwRef = db.collection("hardware").doc("printers");
    const hw = await hwRef.get();
    const printer = (hw.exists && hw.data()[printerKey]) || {};
    const isColor = printer.type === "color" || printerKey.toUpperCase().includes("COLOR");
    const capacity = isColor ? Number(printer.paperCapacity) || COLOR_PAPER_CAPACITY : BW_PAPER_CAPACITY;
    const pageCount = Number.isFinite(printer.pageCount) ? printer.pageCount : null;
    await hwRef.set({
      [printerKey]: {
        paperLevel: capacity,
        paperCapacity: capacity,
        paperRefillPageCount: pageCount,
        paperRefillDuplexSheetsSaved: Number(printer.duplexSheetsSaved) || 0,
        paperOut: false,
        paperRefilledAt: admin.firestore.FieldValue.serverTimestamp(),
      },
    }, { merge: true });
    return res.json({ printerKey, paperLevel: capacity, tracked: pageCount !== null });
  } catch (err) {
    console.error("[KIOSK-COMMAND] Paper refill failed:", err);
    return res.status(500).json({ error: "Could not record the refill" });
  }
};

/**
 * Self-test for a provisioned machine (brief item 12): a freshly provisioned machine stays in PROVISIONING
 * until it has a template, a location, has reported at least one heartbeat, and (if it has a printer entry)
 * that printer isn't in an error state. Only once all of those pass does this flip it to ACTIVE.
 *
 * CV-001 and SV-002 are seeded straight into ACTIVE (see scripts/seed-machine-registry.js) since they're
 * already-working production machines that predate this check — verify is only required for a *new*
 * machine's first activation, so calling (or never calling) this endpoint cannot affect them.
 */
const postAdminKioskVerify = async (req, res) => {
  try {
    const kioskId = String(req.params.kioskId || "");
    if (!A.KIOSK_ID_PATTERN.test(kioskId)) return res.status(400).json({ error: "Unknown kiosk" });

    const machineRef = db.collection("machines").doc(kioskId);
    const [machineDoc, templates, locations, hwDoc, statusDoc] = await Promise.all([
      machineRef.get(),
      R.loadMachineTemplatesMap(db),
      R.loadLocationsMap(db),
      db.collection("hardware").doc("printers").get(),
      db.collection("system_status").doc(kioskId).get(),
    ]);
    if (!machineDoc.exists) return res.status(404).json({ error: "No registry record for this kiosk yet" });

    const machine = machineDoc.data();
    const hardware = hwDoc.exists ? hwDoc.data() : {};
    const printerKeys = Object.keys(hardware).filter((k) => k === kioskId || k.startsWith(`${kioskId}-`));

    const checks = {
      hasTemplate: !!machine.templateId && templates.has(machine.templateId),
      hasLocation: !!machine.locationId && locations.has(machine.locationId),
      printerVerified: printerKeys.length > 0 && printerKeys.every((k) => hardware[k]?.status !== "Paused/Error"),
      hasReportedIn: statusDoc.exists,
    };
    const passed = Object.values(checks).every(Boolean);
    const willActivate = passed && machine.status === "PROVISIONING";

    await machineRef.set({
      selfTest: { passed, checks, checkedAt: admin.firestore.FieldValue.serverTimestamp() },
      ...(willActivate ? { status: "ACTIVE" } : {}),
    }, { merge: true });

    return res.json({ kioskId, passed, checks, status: willActivate ? "ACTIVE" : machine.status });
  } catch (err) {
    console.error("[KIOSK-COMMAND] Self-test failed:", err);
    return res.status(500).json({ error: "Could not run the self-test" });
  }
};

/**
 * Admin → kiosk remote colour printhead clean request.
 * Writes to kiosk_commands/{kioskId} with action="clean_color_head", status="pending".
 * The Pi listener watches its kiosk document, waits for printing to finish, runs ESC/P head clean,
 * sends confirmation email to visionprintt@gmail.com, and marks it "done".
 */
const postAdminKioskCleanColorHead = async (req, res) => {
  try {
    const kioskId = String(req.params.kioskId || "");
    const check = await validateKioskAndCheckConflict(kioskId, "A cleaning or maintenance command is already in progress for this kiosk");
    if (check.error) {
      return res.status(check.error.status).json(
        check.error.statusValue ? { error: check.error.message, status: check.error.statusValue } : { error: check.error.message }
      );
    }

    const commandId = crypto.randomUUID();
    const now = admin.firestore.FieldValue.serverTimestamp();
    await db.collection("kiosk_commands").doc(kioskId).set({
      kioskId,
      action: "clean_color_head",
      status: "pending",
      commandId,
      message: "Waiting for the Pi to start colour printhead cleaning.",
      requestedBy: (req.admin && req.admin.email) || "admin",
      requestedAt: now,
      updatedAt: now,
    });
    console.log(`[KIOSK-COMMAND] Clean colour head requested for ${kioskId} (${commandId})`);
    return res.json({ commandId, status: "pending", action: "clean_color_head" });
  } catch (err) {
    console.error("[KIOSK-COMMAND] Clean colour head request failed:", err);
    return res.status(500).json({ error: "Could not send the clean colour head request" });
  }
};

/**
 * Shared safe B&W supply reset ("toner" or "drum") triggered by an Admin from Edge Guardian -> Network.
 * Validates B&W printer & idle-safe lock, updates hardware/printers, queues kiosk_commands/{kioskId},
 * records printer_maintenance, and sends a company confirmation email to visionprintt@gmail.com.
 */
const executeBwSupplyReset = async (kind, req, res) => {
  const cfg = SUPPLY_RESET_CONFIG[kind];
  try {
    const kioskId = String(req.params.kioskId || "");
    const requestedKey = req.body && typeof req.body.printerKey === "string" ? req.body.printerKey.trim() : "";
    if (requestedKey && !(requestedKey === kioskId || requestedKey.startsWith(`${kioskId}-`))) {
      return res.status(400).json({ error: "Unknown printer" });
    }

    const check = await validateKioskAndCheckConflict(kioskId, "A maintenance command is already in progress for this kiosk");
    if (check.error) {
      return res.status(check.error.status).json(
        check.error.statusValue ? { error: check.error.message, status: check.error.statusValue } : { error: check.error.message }
      );
    }

    const hwRef = db.collection("hardware").doc("printers");
    const [hwSnap, machines] = await Promise.all([hwRef.get(), R.loadMachinesMap(db)]);
    const hardware = hwSnap.exists ? hwSnap.data() || {} : {};

    let printerKey = requestedKey;
    if (!printerKey) {
      const bwKey = Object.keys(hardware).find((k) => {
        if (!(k === kioskId || k.startsWith(`${kioskId}-`))) return false;
        const p = hardware[k];
        return p && p.type !== "color" && !k.toUpperCase().includes("COLOR");
      });
      printerKey = bwKey || (DUAL_PRINTER_KIOSKS.has(kioskId) ? `${kioskId}-BW` : kioskId);
    }

    const existing = hardware[printerKey] || {};
    const isColor = existing.type === "color" || printerKey.toUpperCase().includes("COLOR");
    if (isColor) {
      return res.status(400).json({ error: `${cfg.label} reset applies only to B&W laser printers` });
    }

    const actor = (req.admin && req.admin.email) || "admin";
    const commandId = crypto.randomUUID();
    const now = admin.firestore.FieldValue.serverTimestamp();
    const pageCount = Number.isFinite(existing.pageCount) ? existing.pageCount : null;
    const rawLevel = existing[cfg.levelField] !== undefined ? existing[cfg.levelField] : existing.tonerLevel;
    const previousSupplyLevel = Number.isFinite(Number(rawLevel)) ? Number(rawLevel) : null;
    const previousPanelMessage = existing.panelMessage || null;
    const kioskName = machines.get(kioskId)?.name || check.machineDoc?.data()?.name || kioskId;
    const printerName = existing.printerName || existing.name || printerKey;

    const isTonerPanel = /toner/i.test(previousPanelMessage || "");
    const hwPatch = {
      supplyState: "ok",
      panelMessage: null,
      [cfg.levelField]: 100,
      [cfg.atField]: now,
      [cfg.pageCountField]: pageCount,
      [cfg.byField]: actor,
    };
    if (kind === "toner" || !isTonerPanel) {
      hwPatch.tonerLevel = 100;
    } else if (Number.isFinite(Number(existing.tonerLevel))) {
      hwPatch.tonerLevel = Number(existing.tonerLevel);
    }

    const maintDoc = {
      commandId,
      kioskId,
      printerKey,
      printerName,
      type: cfg.maintType,
      trigger: "manual_admin_dashboard",
      status: "pending",
      previousPanelMessage,
      pageCountAtReset: pageCount,
      requestedBy: actor,
      createdAt: now,
      ...(kind === "toner" ? { previousTonerLevel: previousSupplyLevel } : { previousDrumLevel: previousSupplyLevel }),
    };

    await Promise.all([
      hwRef.set({ [printerKey]: hwPatch }, { merge: true }),
      db.collection("kiosk_commands").doc(kioskId).set({
        kioskId,
        printerKey,
        printerName,
        action: cfg.action,
        status: "pending",
        commandId,
        message: cfg.pendingMessage,
        requestedBy: actor,
        requestedAt: now,
        updatedAt: now,
      }),
      db.collection("printer_maintenance").doc(commandId).set(maintDoc),
    ]);

    const emailResult = await sendSupplyResetEmail(cfg, {
      commandId,
      kioskId,
      kioskName,
      printerKey,
      printerName,
      previousSupplyLevel,
      previousPanelMessage,
      pageCount,
      actor,
    });

    console.log(`[KIOSK-COMMAND] ${cfg.label} reset requested for ${kioskId}/${printerKey} (${commandId})`);
    return res.json({
      commandId,
      status: "pending",
      action: cfg.action,
      kioskId,
      printerKey,
      [cfg.levelField]: 100,
      tonerLevel: hwPatch.tonerLevel ?? (Number.isFinite(Number(existing.tonerLevel)) ? Number(existing.tonerLevel) : 100),
      emailSent: Boolean(emailResult.sent),
    });
  } catch (err) {
    console.error(`[KIOSK-COMMAND] ${cfg.label} reset request failed:`, err);
    return res.status(500).json({ error: `Could not send the ${kind} reset request` });
  }
};

const postAdminKioskResetToner = (req, res) => executeBwSupplyReset("toner", req, res);
const postAdminKioskResetDrum = (req, res) => executeBwSupplyReset("drum", req, res);

module.exports = {
  postAdminKioskRestart,
  postAdminRefillPaper,
  postAdminKioskVerify,
  postAdminKioskCleanColorHead,
  postAdminKioskResetToner,
  postAdminKioskResetDrum,
};

