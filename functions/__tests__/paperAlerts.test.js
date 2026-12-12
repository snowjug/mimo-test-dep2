const test = require("node:test");
require("./helpers/quiet");
const assert = require("node:assert/strict");
const nodemailer = require("nodemailer");
const { createFakeFirestore } = require("./helpers/fakeFirestore");

process.env.JWT_SECRET = "paper-alert-test-secret-fixture-32chars";

const fake = createFakeFirestore();
fake.install();

const { printerHardwareNotification } = require("../src/triggers/printJob.triggers");
const adminController = require("../src/controllers/admin.controller");

async function subjectsFor(before, after) {
  const sent = [];
  const original = nodemailer.createTransport;
  nodemailer.createTransport = () => ({ sendMail: async (m) => { sent.push(m.subject); } });
  try {
    await printerHardwareNotification.run({
      data: { before: { data: () => ({ "SV-002-BW": before }) }, after: { data: () => ({ "SV-002-BW": after }) } },
    });
  } finally {
    nodemailer.createTransport = original;
  }
  return sent;
}

const bw = (pageCount, extra = {}) => ({ type: "bw", paperLevel: 250, paperRefillPageCount: 1000, pageCount, ...extra });

test.beforeEach(() => fake.reset({}));

test("B&W low-paper email follows the printer's page counter, not the stored refill value", async () => {
  const sent = await subjectsFor(bw(1199), bw(1200));
  assert.equal(sent.length, 1);
  assert.match(sent[0], /Low Paper/);
});

test("B&W out-of-paper email is sent when the counter shows the tray is used up", async () => {
  const sent = await subjectsFor(bw(1249), bw(1250));
  assert.equal(sent.length, 1);
  assert.match(sent[0], /OUT OF PAPER/);
});

test("a printer that physically reports an empty tray sends one OUT OF PAPER email", async () => {
  const first = await subjectsFor(bw(1010, { paperOut: false }), bw(1010, { paperOut: true }));
  assert.equal(first.length, 1);
  assert.match(first[0], /OUT OF PAPER/);
  const repeat = await subjectsFor(bw(1010, { paperOut: true }), bw(1010, { paperOut: true }));
  assert.deepEqual(repeat, []);
});

test("Users page counts only printed pages, including copies", async () => {
  fake.reset({
    users: { u1: { email: "a@example.com" } },
    print_jobs: {
      done: { userId: "u1", status: "completed", pageCount: 3, printOptions: { copies: 2 } },
      failed: { userId: "u1", status: "failed", pageCount: 5, printOptions: { copies: 1 } },
      refunded: { userId: "u1", status: "refunded", pageCount: 7 },
      unpaid: { userId: "u1", status: "pending", pageCount: 11 },
    },
  });
  const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, set() { return this; } };
  await adminController.getAdminUsers({}, res);
  const users = res.body.users || res.body;
  assert.equal(users.find((u) => u.email === "a@example.com").pagesPrinted, 6);
});

const { sendFailureNotification } = require("../src/triggers/printJob.triggers");
const { postAdminRefillPaper } = require("../src/controllers/kioskCommands.controller");
const { trackPaper } = require("../src/services/paperLevel.service");
const { createKioskRouter } = require("../src/routes/kiosk.routes");
const { isColorJob } = require("../src/services/printJob.service");

async function failureMails(before, after) {
  const sent = [];
  const original = nodemailer.createTransport;
  nodemailer.createTransport = () => ({ sendMail: async (m) => { sent.push(m); } });
  try {
    await sendFailureNotification.run({ params: { jobId: "j1" }, data: { before: { data: () => before }, after: { data: () => after } } });
  } finally {
    nodemailer.createTransport = original;
  }
  return sent;
}

test("a failure that was refunded straight away still emails the team, with the printed page count", async () => {
  const sent = await failureMails({ status: "printing" },
    { status: "refunded", autoRefundAttempted: true, kioskId: "SV-002", printerStatus: "Stopped", printedPages: 3, expectedPages: 10 });
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /3 of 10/);
  assert.match(sent[0].text, /Refund: done/);
});

test("a manual refund of a printed job sends no failure email", async () => {
  assert.deepEqual(await failureMails({ status: "completed" }, { status: "refunded" }), []);
});

test("an unconfirmed print (MIMO 1.0) emails the team once", async () => {
  const flagged = { status: "printing", requiresReconciliation: true, kioskId: "CV-001", printerStatus: "Could not confirm" };
  assert.equal((await failureMails({ status: "printing" }, flagged)).length, 1);
  assert.deepEqual(await failureMails(flagged, flagged), []);
});

test("the kiosk screen is told an unconfirmed print failed instead of waiting", async () => {
  fake.reset({ print_jobs: { j1: { printCode: "1234", status: "printing", requiresReconciliation: true, printerStatus: "Could not confirm", createdAt: new Date(), printStartedAt: new Date() } } });
  const router = createKioskRouter({ db: fake.db, admin: fake.admin, isColorJob, CASHFREE_BASE_URL: "", cashfreeHeaders: {}, axios: null });
  const stack = router.stack.find((l) => l.route && l.route.path === "/job-status").route.stack;
  const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, set() { return this; } };
  await stack[stack.length - 1].handle({ query: { printCode: "1234" } }, res);
  assert.equal(res.body.status, "failed");
  assert.equal(res.body.printerStatus, "Could not confirm");
});

test("double-sided pages use half the paper in the tray count", () => {
  const printer = { paperLevel: 250, paperRefillPageCount: 1000, pageCount: 1100, duplexSheetsSaved: 70, paperRefillDuplexSheetsSaved: 20 };
  assert.equal(trackPaper(printer).level, 200); // 100 pages printed, 50 of them shared a sheet
});

test("Paper refilled starts the double-sided count again", async () => {
  fake.reset({ hardware: { printers: { "SV-002-BW": { type: "bw", pageCount: 500, duplexSheetsSaved: 90 } } } });
  const res = { status() { return this; }, json(b) { this.body = b; return this; } };
  await postAdminRefillPaper({ params: { kioskId: "SV-002" }, body: { printerKey: "SV-002-BW" } }, res);
  const saved = (await fake.db.collection("hardware").doc("printers").get()).data()["SV-002-BW"];
  assert.equal(saved.paperRefillDuplexSheetsSaved, 90);
});
