const test = require("node:test");
require("./helpers/quiet");
const assert = require("node:assert/strict");
const nodemailer = require("nodemailer");
const { createFakeFirestore } = require("./helpers/fakeFirestore");

process.env.JWT_SECRET = "toner-reset-test-secret-fixture-32chars";
process.env.INTERNAL_WEBHOOK_SECRET = "test-toner-webhook-secret-123";

const fake = createFakeFirestore();
fake.install();

const { postAdminKioskResetToner, postAdminKioskResetDrum } = require("../src/controllers/kioskCommands.controller");
const { getAdminKiosks } = require("../src/controllers/adminInsights.controller");
const { createKioskRouter } = require("../src/routes/kiosk.routes");
const { isColorJob } = require("../src/services/printJob.service");
const { printerHardwareNotification } = require("../src/triggers/printJob.triggers");

const router = createKioskRouter({ db: fake.db, admin: fake.admin, isColorJob, CASHFREE_BASE_URL: "", cashfreeHeaders: {}, axios: null });
const reportLayer = router.stack.find((l) => l.route && l.route.path === "/report-toner-reset" && l.route.methods.post).route.stack;
const reportTonerReset = reportLayer[reportLayer.length - 1].handle;
const reportDrumLayer = router.stack.find((l) => l.route && l.route.path === "/report-drum-reset" && l.route.methods.post).route.stack;
const reportDrumReset = reportDrumLayer[reportDrumLayer.length - 1].handle;

function response() {
  return { code: 200, body: undefined, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, set() { return this; } };
}

async function callResetToner(kioskId, body = {}, adminUser = { email: "ops@mimo.in" }) {
  const res = response();
  await postAdminKioskResetToner({ params: { kioskId }, body, admin: adminUser }, res);
  return res;
}

async function callResetDrum(kioskId, body = {}, adminUser = { email: "ops@mimo.in" }) {
  const res = response();
  await postAdminKioskResetDrum({ params: { kioskId }, body, admin: adminUser }, res);
  return res;
}

test.beforeEach(() => {
  fake.reset({});
});

test("postAdminKioskResetToner resets B&W toner baseline, dispatches reset_toner Pi command, logs maintenance, and records company email", async () => {
  fake.reset({
    system_status: { "SV-002": { lastSeen: new Date() } },
    hardware: {
      printers: {
        "SV-002-BW": { type: "bw", printerName: "Brother HL-L2440DW", tonerLevel: 20, supplyState: "low", panelMessage: "Toner Low", pageCount: 5958 },
        "SV-002-COLOR": { type: "color", printerName: "Epson L3250", inkLevel: 85, paperLevel: 50 },
      },
    },
  });

  const res = await callResetToner("SV-002", { printerKey: "SV-002-BW" });
  assert.equal(res.code, 200);
  assert.equal(res.body.action, "reset_toner");
  assert.equal(res.body.status, "pending");
  assert.equal(res.body.printerKey, "SV-002-BW");
  assert.equal(res.body.tonerLevel, 100);
  assert.equal(res.body.emailSent, true);

  const hw = fake.data("hardware").printers["SV-002-BW"];
  assert.equal(hw.tonerLevel, 100);
  assert.equal(hw.supplyState, "ok");
  assert.equal(hw.panelMessage, null);
  assert.equal(hw.tonerResetPageCount, 5958);
  assert.equal(hw.tonerResetBy, "ops@mimo.in");
  assert.ok(hw.tonerResetAt);

  // Colour printer entry untouched
  assert.equal(fake.data("hardware").printers["SV-002-COLOR"].inkLevel, 85);

  const cmd = fake.data("kiosk_commands")["SV-002"];
  assert.equal(cmd.action, "reset_toner");
  assert.equal(cmd.status, "pending");
  assert.equal(cmd.printerKey, "SV-002-BW");
  assert.equal(cmd.commandId, res.body.commandId);

  const maint = fake.data("printer_maintenance")[res.body.commandId];
  assert.equal(maint.type, "toner_reset");
  assert.equal(maint.previousTonerLevel, 20);
  assert.equal(maint.previousPanelMessage, "Toner Low");
  assert.equal(maint.pageCountAtReset, 5958);

  const notif = fake.data("email_notifications")[`toner_reset_${res.body.commandId}`];
  assert.equal(notif.recipient, "visionprintt@gmail.com");
  assert.match(notif.subject, /MIMO Toner Reset Alert/i);
  assert.match(notif.body, /SV-002-BW/);
  assert.match(notif.body, /100%/);
});

test("postAdminKioskResetToner rejects colour printers, mismatched keys, invalid/unknown kiosks, and concurrent in-flight commands", async () => {
  fake.reset({
    system_status: { "SV-002": { lastSeen: new Date() } },
    hardware: {
      printers: {
        "SV-002-BW": { type: "bw", tonerLevel: 20 },
        "SV-002-COLOR": { type: "color", inkLevel: 40 },
      },
    },
  });

  assert.equal((await callResetToner("SV-002", { printerKey: "SV-002-COLOR" })).code, 400);
  assert.equal((await callResetToner("SV-002", { printerKey: "CV-001" })).code, 400);
  assert.equal((await callResetToner("../bad")).code, 400);
  assert.equal((await callResetToner("ZZ-999")).code, 404);

  // Active in-flight command -> 409
  fake.reset({
    system_status: { "CV-001": { lastSeen: new Date() } },
    kiosk_commands: { "CV-001": { action: "reset_toner", status: "resetting_toner", updatedAt: new Date() } },
  });
  assert.equal((await callResetToner("CV-001")).code, 409);

  // Stale command > 10m -> allowed & defaults printerKey cleanly
  fake.reset({
    system_status: { "CV-001": { lastSeen: new Date() } },
    kiosk_commands: { "CV-001": { action: "reset_toner", status: "pending", updatedAt: new Date(Date.now() - 11 * 60 * 1000) } },
  });
  const retryRes = await callResetToner("CV-001");
  assert.equal(retryRes.code, 200);
  assert.equal(retryRes.body.printerKey, "CV-001");
});

test("GET /admin/kiosks exposes tonerReset command status without polluting restart or cleaning views", async () => {
  fake.reset({
    system_status: { "SV-002": { lastSeen: new Date() } },
    kiosk_commands: {
      "SV-002": { action: "reset_toner", status: "resetting_toner", message: "Resetting...", requestedAt: new Date(), updatedAt: new Date() },
    },
    hardware: { printers: { "SV-002-BW": { type: "bw", tonerLevel: 100, tonerResetAt: new Date() } } },
  });
  const res = response();
  await getAdminKiosks({ query: {} }, res);
  assert.equal(res.code, 200);
  const sv002 = res.body.kiosks.find((k) => k.kioskId === "SV-002");
  assert.equal(sv002.tonerReset.status, "resetting_toner");
  assert.equal(sv002.restart, null);
  assert.equal(sv002.cleaning, null);
  assert.ok(sv002.printers[0].tonerResetAt);
});

test("POST /kiosk/report-toner-reset validates secret, updates maintenance log, and alerts on physical empty lockout", async () => {
  const unauth = response();
  await reportTonerReset({ body: { kioskId: "SV-002", secret: "wrong" } }, unauth);
  assert.equal(unauth.code, 403);

  fake.reset({ printer_maintenance: { cmd1: { commandId: "cmd1", status: "pending" } } });
  const okRes = response();
  await reportTonerReset({
    body: {
      secret: "test-toner-webhook-secret-123",
      kioskId: "SV-002",
      printerKey: "SV-002-BW",
      commandId: "cmd1",
      status: "done",
      supplyState: "ok",
      panelMessage: "Sleep",
      pageCount: 5960,
    },
  }, okRes);
  assert.equal(okRes.code, 200);
  assert.equal(fake.data("printer_maintenance").cmd1.status, "done");
  const okEmail = fake.data("email_notifications").toner_report_cmd1;
  assert.equal(okEmail.recipient, "visionprintt@gmail.com");
  assert.match(okEmail.subject, /MIMO Toner Reset Complete/i);
  assert.match(okEmail.body, /Toner is reset to 100%/i);

  // Physical firmware empty lockout -> sends physical action needed alert
  const emptyRes = response();
  await reportTonerReset({
    body: {
      secret: "test-toner-webhook-secret-123",
      kioskId: "SV-002",
      printerKey: "SV-002-BW",
      commandId: "cmd2",
      status: "done",
      supplyState: "empty",
      panelMessage: "Replace Toner",
      pageCount: 5960,
    },
  }, emptyRes);
  assert.equal(emptyRes.code, 200);
  assert.match(fake.data("email_notifications").toner_report_cmd2.subject, /Physical Action Needed/i);
});

test("printerHardwareNotification suppresses duplicate Low Toner email shortly after tonerResetAt, but still alerts on OUT OF TONER (0%)", async () => {
  const sent = [];
  const origCreateTransport = nodemailer.createTransport;
  nodemailer.createTransport = () => ({ sendMail: async (msg) => { sent.push(msg); return { messageId: "m1" }; } });
  try {
    // Recent reset (< 1h): 100 -> 20 Low Toner suppressed
    await printerHardwareNotification.run({
      data: {
        before: { data: () => ({ "SV-002-BW": { type: "bw", tonerLevel: 100 } }) },
        after: { data: () => ({ "SV-002-BW": { type: "bw", tonerLevel: 20, tonerResetAt: new Date(Date.now() - 5 * 60 * 1000) } }) },
      },
    });
    assert.equal(sent.length, 0);

    // Recent reset (< 1h): 20 -> 0 OUT OF TONER still alerts immediately
    await printerHardwareNotification.run({
      data: {
        before: { data: () => ({ "SV-002-BW": { type: "bw", tonerLevel: 20 } }) },
        after: { data: () => ({ "SV-002-BW": { type: "bw", tonerLevel: 0, tonerResetAt: new Date(Date.now() - 5 * 60 * 1000) } }) },
      },
    });
    assert.equal(sent.length, 1);
    assert.match(sent[0].subject, /OUT OF TONER/i);
  } finally {
    nodemailer.createTransport = origCreateTransport;
  }
});

test("postAdminKioskResetDrum resets B&W drum baseline, dispatches reset_drum Pi command, exposes drumReset in GET /admin/kiosks, and sends MIMO Drum Reset Alert", async () => {
  fake.reset({
    system_status: { "SV-002": { lastSeen: new Date() } },
    hardware: {
      printers: {
        "SV-002-BW": { type: "bw", printerName: "Brother HL-L2440DW", tonerLevel: 20, supplyState: "low", panelMessage: "Drum End Soon", pageCount: 12100 },
        "SV-002-COLOR": { type: "color", printerName: "Epson L3250", inkLevel: 85, paperLevel: 50 },
      },
    },
  });

  const res = await callResetDrum("SV-002", { printerKey: "SV-002-BW" });
  assert.equal(res.code, 200);
  assert.equal(res.body.action, "reset_drum");
  assert.equal(res.body.drumLevel, 100);
  assert.equal(res.body.tonerLevel, 100);
  assert.equal(res.body.emailSent, true);

  const hw = fake.data("hardware").printers["SV-002-BW"];
  assert.equal(hw.drumLevel, 100);
  assert.equal(hw.tonerLevel, 100);
  assert.equal(hw.supplyState, "ok");
  assert.equal(hw.panelMessage, null);
  assert.equal(hw.drumResetPageCount, 12100);
  assert.equal(hw.drumResetBy, "ops@mimo.in");
  assert.ok(hw.drumResetAt);

  const cmd = fake.data("kiosk_commands")["SV-002"];
  assert.equal(cmd.action, "reset_drum");
  assert.equal(cmd.status, "pending");

  const maint = fake.data("printer_maintenance")[res.body.commandId];
  assert.equal(maint.type, "drum_reset");
  assert.equal(maint.pageCountAtReset, 12100);

  const notif = fake.data("email_notifications")[`drum_reset_${res.body.commandId}`];
  assert.equal(notif.recipient, "visionprintt@gmail.com");
  assert.match(notif.subject, /MIMO Drum Reset Alert/i);

  // Rejects colour printers and concurrent commands (409)
  assert.equal((await callResetDrum("SV-002", { printerKey: "SV-002-COLOR" })).code, 400);
  await fake.db.collection("kiosk_commands").doc("SV-002").update({ updatedAt: new Date() });
  assert.equal((await callResetToner("SV-002", { printerKey: "SV-002-BW" })).code, 409);

  // GET /admin/kiosks shows drumReset cleanly without polluting tonerReset/restart/cleaning
  // (fakeFirestore.set({ [key]: patch }) does not recursively resolve nested serverTimestamp() sentinels)
  await fake.db.collection("hardware").doc("printers").update({ "SV-002-BW.drumResetAt": new Date() });
  const kiosksRes = response();
  await getAdminKiosks({ query: {} }, kiosksRes);
  const sv002 = kiosksRes.body.kiosks.find((k) => k.kioskId === "SV-002");
  assert.equal(sv002.drumReset.status, "pending");
  assert.equal(sv002.tonerReset, null);
  assert.ok(sv002.printers.find((p) => p.key === "SV-002-BW").drumResetAt);

  // /kiosk/report-drum-reset records physical completion and escalates Replace Drum empty lockouts
  const unauth = response();
  await reportDrumReset({ body: { kioskId: "SV-002", secret: "wrong" } }, unauth);
  assert.equal(unauth.code, 403);

  const emptyRes = response();
  await reportDrumReset({
    body: {
      secret: "test-toner-webhook-secret-123",
      kioskId: "SV-002",
      printerKey: "SV-002-BW",
      commandId: "cmd_drum_empty",
      status: "done",
      supplyState: "empty",
      panelMessage: "Replace Drum",
      pageCount: 12100,
    },
  }, emptyRes);
  assert.equal(emptyRes.code, 200);
  assert.match(fake.data("email_notifications").drum_report_cmd_drum_empty.subject, /Drum Reset Physical Action Needed/i);

  // Normal drum completion also sends completion email
  const drumOkRes = response();
  await reportDrumReset({
    body: {
      secret: "test-toner-webhook-secret-123",
      kioskId: "SV-002",
      printerKey: "SV-002-BW",
      commandId: "cmd_drum_done",
      status: "done",
      supplyState: "ok",
      panelMessage: "Ready",
      pageCount: 12101,
    },
  }, drumOkRes);
  assert.equal(drumOkRes.code, 200);
  assert.match(fake.data("email_notifications").drum_report_cmd_drum_done.subject, /MIMO Drum Reset Complete/i);
});

test("postAdminKioskResetDrum preserves genuine Toner Low warning while resetting drumLevel to 100", async () => {
  fake.reset({
    system_status: { "SV-002": { lastSeen: new Date() } },
    hardware: {
      printers: {
        "SV-002-BW": { type: "bw", printerName: "Brother HL-L2440DW", tonerLevel: 20, supplyState: "low", panelMessage: "Toner Low", pageCount: 24838 },
      },
    },
  });
  const res = await callResetDrum("SV-002", { printerKey: "SV-002-BW" });
  assert.equal(res.code, 200);
  assert.equal(res.body.drumLevel, 100);
  assert.equal(res.body.tonerLevel, 20);
  const hw = fake.data("hardware").printers["SV-002-BW"];
  assert.equal(hw.drumLevel, 100);
  assert.equal(hw.tonerLevel, 20);
});

test("printerHardwareNotification suppresses duplicate Low alert shortly after drumResetAt and alerts on Low Drum", async () => {
  const sent = [];
  const origCreateTransport = nodemailer.createTransport;
  nodemailer.createTransport = () => ({ sendMail: async (msg) => { sent.push(msg); return { messageId: "m2" }; } });
  try {
    await printerHardwareNotification.run({
      data: {
        before: { data: () => ({ "SV-002-BW": { type: "bw", tonerLevel: 100 } }) },
        after: { data: () => ({ "SV-002-BW": { type: "bw", tonerLevel: 20, drumResetAt: new Date(Date.now() - 5 * 60 * 1000) } }) },
      },
    });
    assert.equal(sent.length, 0);

    // Low Drum alert fires when drumLevel drops <= 20 outside grace window
    await printerHardwareNotification.run({
      data: {
        before: { data: () => ({ "SV-002-BW": { type: "bw", drumLevel: 100 } }) },
        after: { data: () => ({ "SV-002-BW": { type: "bw", drumLevel: 20 } }) },
      },
    });
    assert.equal(sent.length, 1);
    assert.match(sent[0].subject, /Low Drum/i);
  } finally {
    nodemailer.createTransport = origCreateTransport;
  }
});
