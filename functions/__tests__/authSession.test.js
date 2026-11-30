const test = require("node:test");
const assert = require("node:assert");
const jwt = require("jsonwebtoken");
const { seed } = require("./helpers/orderHarness");
const { authMiddleware } = require("../src/middleware/auth");
const { getSecretKey } = require("../src/config/env");

function run(token) {
  const headers = {};
  const res = { code: 200, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, set(k, v) { headers[k] = v; return this; } };
  let nextCalled = false;
  const req = { header: (h) => (h === "Authorization" && token ? `Bearer ${token}` : undefined) };
  return authMiddleware(req, res, () => { nextCalled = true; }).then(() => ({ res, headers, nextCalled, req }));
}
const now = () => Math.floor(Date.now() / 1000);
const sign = (payload) => jwt.sign(payload, getSecretKey(), { algorithm: "HS256" });

test.describe("customer sessions slide instead of silently expiring", () => {
  test("a fresh token passes and is not renewed", async () => {
    seed({});
    const r = await run(sign({ userId: "u1", iat: now() - 60, exp: now() + 29 * 86400 }));
    assert.strictEqual(r.nextCalled, true);
    assert.strictEqual(r.headers["X-Session-Token"], undefined);
  });

  test("a token older than a day passes and gets a fresh 30-day token back", async () => {
    seed({});
    const r = await run(sign({ userId: "u1", iat: now() - 3 * 86400, exp: now() + 27 * 86400 }));
    assert.strictEqual(r.nextCalled, true);
    const fresh = jwt.verify(r.headers["X-Session-Token"], getSecretKey());
    assert.strictEqual(fresh.userId, "u1");
    assert.ok(fresh.exp - now() > 29 * 86400);
  });

  test("a recently expired genuine token is rescued and renewed (the 'signed out after refresh' bug)", async () => {
    seed({});
    const r = await run(sign({ userId: "u1", iat: now() - 40 * 86400, exp: now() - 10 * 86400 }));
    assert.strictEqual(r.nextCalled, true);
    assert.ok(r.headers["X-Session-Token"]);
  });

  test("long-expired, forged or missing tokens are still rejected", async () => {
    seed({});
    const old = await run(sign({ userId: "u1", iat: now() - 90 * 86400, exp: now() - 60 * 86400 }));
    assert.strictEqual(old.res.code, 401);
    const forged = await run(jwt.sign({ userId: "u1" }, "not-the-real-secret-not-the-real-secret", { expiresIn: "30d" }));
    assert.strictEqual(forged.res.code, 401);
    const none = await run(null);
    assert.strictEqual(none.res.code, 401);
    const ghost = await run(sign({ userId: "nobody", iat: now(), exp: now() + 86400 }));
    assert.strictEqual(ghost.res.code, 401);
  });
});
