const test = require("node:test");
const assert = require("node:assert");
const { seed, pendingJob } = require("./helpers/orderHarness");
const chat = require("../src/services/telegramChat.service");
const { db } = require("../src/config/firebase");

const rates = { pricePerPageBW: 2.8, pricePerPageColor: 10, pricePerPageBWDuplex: 3.3 };
const baseState = (over = {}) => ({ userId: "u1", jobs: [{ jobId: "j1", name: "notes.pdf", pages: 10 }], colorMode: "bw", sides: "single", copies: 1, kioskId: "SV-003", coupon: null, stage: "options", panelMessageId: 77, ...over });
const cq = (data) => ({ id: "cq1", data, message: { message_id: 77, chat: { id: 555, type: "private" } } });
const state = async () => (await db.collection("telegram_chats").doc("555").get()).data();

test.describe("Telegram chat printing", () => {
  test("price matches the website rules (B&W, both sides, colour, coupon)", () => {
    assert.strictEqual(chat.priceOf(baseState(), rates).total, 28);
    assert.strictEqual(chat.priceOf(baseState({ sides: "double" }), rates).total, 16.5);
    assert.strictEqual(chat.priceOf(baseState({ colorMode: "color", copies: 2 }), rates).total, 200);
    assert.strictEqual(chat.priceOf(baseState({ colorMode: "color", copies: 2, coupon: { code: "MIMO20", pct: 20 } }), rates).total, 160);
  });

  test("the options card has every choice and only colour machines when colour is picked", () => {
    const machines = [{ id: "CV-001", name: "MIMO 1.0", place: "CV Raman Block", supportsColor: false }, { id: "SV-003", name: "MIMO 3.0", place: "", supportsColor: true }];
    const bw = chat.panel(baseState(), machines, rates);
    const flat = (v) => v.reply_markup.inline_keyboard.flat().map((b) => b.callback_data);
    assert.ok(flat(bw).includes("o:s:double") && flat(bw).includes("o:k:CV-001") && flat(bw).includes("o:cp") && flat(bw).includes("o:pay"));
    assert.match(bw.text, /Total: ₹28/);
    const col = chat.panel(baseState({ colorMode: "color" }), machines, rates);
    assert.ok(!flat(col).includes("o:k:CV-001") && !flat(col).includes("o:s:double"));
  });

  test("buttons change the saved choices; colour turns off both sides; copies stay 1-20", async () => {
    seed({});
    await db.collection("telegram_chats").doc("555").set(baseState({ sides: "double" }));
    await chat.handleCallback(db, cq("o:c:color"));
    let s = await state();
    assert.strictEqual(s.colorMode, "color");
    assert.strictEqual(s.sides, "single");
    await chat.handleCallback(db, cq("o:n:-"));
    assert.strictEqual((await state()).copies, 1);
    for (let i = 0; i < 25; i++) await chat.handleCallback(db, cq("o:n:+"));
    assert.strictEqual((await state()).copies, 20);
    await chat.handleCallback(db, cq("o:k:CV-001")); // B&W-only machine is not usable for colour: falls back to a colour machine
    assert.notStrictEqual((await state()).kioskId, "CV-001");
  });

  test("a coupon sent as a message is checked and applied; a bad one is rejected", async () => {
    seed({ coupons: { MIMO20: { isActive: true, discountPercentage: 20 }, OLD: { isActive: false, discountPercentage: 50 } } });
    await db.collection("telegram_chats").doc("555").set(baseState({ stage: "coupon" }));
    const msg = (text) => ({ chat: { id: 555 }, from: { id: 1 }, text });
    assert.strictEqual(await chat.handleText(db, msg("old")), true);
    assert.strictEqual((await state()).coupon, null);
    await db.collection("telegram_chats").doc("555").set({ stage: "coupon" }, { merge: true });
    await chat.handleText(db, msg("mimo20"));
    assert.deepStrictEqual((await state()).coupon, { code: "MIMO20", pct: 20 });
    assert.strictEqual(await chat.handleText(db, msg("hello")), false); // not waiting for a coupon any more
  });

  test("Pay creates the order with the shared website order logic and clears the chat state", async () => {
    seed({ jobs: { j1: pendingJob({ pageCount: 10 }) } });
    await db.collection("telegram_chats").doc("555").set(baseState({ jobs: [{ jobId: "j1", name: "doc.pdf", pages: 10 }] }));
    await chat.handleCallback(db, cq("o:pay"));
    const orders = await db.collection("print_jobs").where("userId", "==", "u1").get();
    const order = orders.docs.map((d) => d.data()).find((d) => d.sourceJobIds);
    assert.ok(order, "order created");
    assert.strictEqual(order.kioskId, "SV-003");
    assert.strictEqual((await db.collection("telegram_chats").doc("555").get()).exists, false);
  });
});
