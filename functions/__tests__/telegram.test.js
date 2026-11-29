const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const { seed, response } = require("./helpers/orderHarness");
const tg = require("../src/services/telegram.service");
const controller = require("../src/controllers/telegram.controller");
const { db } = require("../src/config/firebase");

const TOKEN = "123456:TEST-token-for-unit-tests";
function signed(fields, token = TOKEN) {
  const params = new URLSearchParams(fields);
  const dcs = [...params.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join("\n");
  const secret = crypto.createHmac("sha256", "WebAppData").update(token).digest();
  params.set("hash", crypto.createHmac("sha256", secret).update(dcs).digest("hex"));
  return params.toString();
}
const now = () => Math.floor(Date.now() / 1000);
const userJson = JSON.stringify({ id: 987654321, first_name: "Asha", username: "asha_k" });

test.describe("Telegram Mini App sign-in", () => {
  test("a correctly signed launch is accepted; forged, edited, foreign-bot and old ones are refused", () => {
    const good = signed({ user: userJson, auth_date: String(now()), query_id: "AAE" });
    assert.strictEqual(tg.verifyInitData(good, TOKEN).ok, true);
    assert.strictEqual(tg.verifyInitData(good, TOKEN).user.id, 987654321);
    assert.strictEqual(tg.verifyInitData(good.replace("Asha", "Eve"), TOKEN).ok, false);
    assert.strictEqual(tg.verifyInitData(signed({ user: userJson, auth_date: String(now()) }, "999:other-bot"), TOKEN).ok, false);
    assert.strictEqual(tg.verifyInitData(signed({ user: userJson, auth_date: String(now() - 2 * 86400) }), TOKEN).ok, false);
    assert.strictEqual(tg.verifyInitData("", TOKEN).ok, false);
    assert.strictEqual(tg.verifyInitData(good, "").reason, "not_configured");
  });

  test("POST /telegram/session creates one MIMO user per Telegram account and returns a session", async () => {
    seed({});
    process.env.TELEGRAM_BOT_TOKEN = TOKEN;
    const r1 = response();
    await controller.postTelegramSession({ body: { initData: signed({ user: userJson, auth_date: String(now()) }) } }, r1);
    assert.strictEqual(r1.code, 200);
    assert.ok(r1.body.jwtToken);
    const r2 = response();
    await controller.postTelegramSession({ body: { initData: signed({ user: userJson, auth_date: String(now()) }) } }, r2);
    assert.strictEqual(r2.body.userId, r1.body.userId);
    const users = await db.collection("users").where("telegramId", "==", "987654321").get();
    assert.strictEqual(users.size, 1);
    assert.strictEqual(users.docs[0].data().telegramChatId, "987654321");

    const bad = response();
    await controller.postTelegramSession({ body: { initData: "user=x&hash=" + "a".repeat(64) } }, bad);
    assert.strictEqual(bad.code, 401);
    delete process.env.TELEGRAM_BOT_TOKEN;
  });

  test("the webhook refuses requests without Telegram's secret header", async () => {
    process.env.TELEGRAM_BOT_TOKEN = TOKEN;
    const res = response();
    await controller.postTelegramWebhook({ get: () => "wrong", body: {} }, res);
    assert.strictEqual(res.code, 401);
    const ok = response();
    await controller.postTelegramWebhook({ get: () => controller.webhookSecret(), body: {} }, ok);
    assert.strictEqual(ok.code, 200);
    delete process.env.TELEGRAM_BOT_TOKEN;
  });
});
