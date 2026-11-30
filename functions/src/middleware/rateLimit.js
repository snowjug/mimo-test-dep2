/**
 * Shared rate limiter for print-code guessing (4-digit codes are brute-forceable).
 *
 * State lives in Firestore (`rate_limits/{scope}_{sha256(ip)}`) so it is shared by every Cloud Functions
 * instance, unlike an in-memory limiter. Only FAILED lookups (404 invalid code / 409 already used) are counted,
 * so normal kiosk polling and successful prints never write. It needs no console setup: the Admin SDK bypasses
 * Firestore rules, lookups are by document ID (no index), and stale documents are deleted opportunistically.
 *
 * Fails open: if Firestore errors the request is allowed (and logged), so an outage cannot lock kiosks out.
 */
const crypto = require("crypto");

const COLLECTION = "rate_limits";
const CLEANUP_PROBABILITY = 0.02;
const CLEANUP_BATCH = 25;

const hashIp = (ip) => crypto.createHash("sha256").update(String(ip || "unknown")).digest("hex").slice(0, 32);

// Seconds until the caller may retry, or 0 when not blocked.
function retryAfterSeconds(data, limits, now) {
  let retry = 0;
  limits.forEach((limit, i) => {
    const w = data && data.w && data.w[i];
    if (w && now < w.start + limit.windowMs && w.count >= limit.max) {
      retry = Math.max(retry, Math.ceil((w.start + limit.windowMs - now) / 1000));
    }
  });
  return retry;
}

/**
 * @param db       Firestore instance
 * @param options  { scope, limits: [{ windowMs, max }], failureStatuses?, now?, random? }
 */
function createFailureLimiter(db, { scope, limits, failureStatuses = [404, 409], now = Date.now, random = Math.random }) {
  const longestWindow = Math.max(...limits.map((l) => l.windowMs));

  async function recordFailure(ref) {
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const data = snap.exists ? snap.data() : {};
      const t = now();
      const w = limits.map((limit, i) => {
        const cur = data.w && data.w[i];
        return cur && t < cur.start + limit.windowMs ? { start: cur.start, count: cur.count + 1 } : { start: t, count: 1 };
      });
      tx.set(ref, { scope, w, updatedAt: t, expireAt: new Date(t + longestWindow) });
    });
    if (random() < CLEANUP_PROBABILITY) {
      const stale = await db.collection(COLLECTION).where("expireAt", "<", new Date(now())).limit(CLEANUP_BATCH).get();
      if (!stale.empty) {
        const batch = db.batch();
        stale.forEach((doc) => batch.delete(doc.ref));
        await batch.commit();
      }
    }
  }

  return async function failureLimiter(req, res, next) {
    const ref = db.collection(COLLECTION).doc(`${scope}_${hashIp(req.ip)}`);
    try {
      const snap = await ref.get();
      const retry = snap.exists ? retryAfterSeconds(snap.data(), limits, now()) : 0;
      if (retry > 0) {
        res.set("Retry-After", String(retry));
        return res.status(429).json({ error: "Too many attempts. Please wait a moment and try again." });
      }
    } catch (err) {
      console.error("[RATE-LIMIT] check failed, allowing request:", err.message);
      return next();
    }

    // Record the failure BEFORE the response is sent: Cloud Run may throttle CPU once the response is out.
    const send = res.json.bind(res);
    res.json = (body) => {
      if (!failureStatuses.includes(res.statusCode)) return send(body);
      recordFailure(ref)
        .catch((err) => console.error("[RATE-LIMIT] could not record failure:", err.message))
        .then(() => send(body));
      return res;
    };
    next();
  };
}

/**
 * Like createFailureLimiter, but counts every request regardless of outcome. For endpoints where the
 * cost/DoS risk is in call VOLUME itself (external API calls: Cloud Run conversion, Cashfree order
 * creation) rather than just failed/guessed attempts -- a successful request is just as costly as a
 * failed one here. Same Firestore-backed per-IP state, same fail-open-on-outage behavior as above.
 */
function createRequestLimiter(db, { scope, limits, now = Date.now, random = Math.random, keyFor = (req) => req.ip }) {
  const longestWindow = Math.max(...limits.map((l) => l.windowMs));

  return async function requestLimiter(req, res, next) {
    const ref = db.collection(COLLECTION).doc(`${scope}_${hashIp(keyFor(req))}`);
    try {
      let blockedRetry = 0;
      await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const data = snap.exists ? snap.data() : {};
        const t = now();
        const retry = retryAfterSeconds(data, limits, t);
        if (retry > 0) {
          blockedRetry = retry;
          return;
        }
        const w = limits.map((limit, i) => {
          const cur = data.w && data.w[i];
          return cur && t < cur.start + limit.windowMs ? { start: cur.start, count: cur.count + 1 } : { start: t, count: 1 };
        });
        tx.set(ref, { scope, w, updatedAt: t, expireAt: new Date(t + longestWindow) });
      });
      if (blockedRetry > 0) {
        res.set("Retry-After", String(blockedRetry));
        return res.status(429).json({ error: "Too many requests. Please wait a moment and try again." });
      }
    } catch (err) {
      console.error("[RATE-LIMIT] check failed, allowing request:", err.message);
      return next();
    }
    if (random() < CLEANUP_PROBABILITY) {
      db.collection(COLLECTION).where("expireAt", "<", new Date(now())).limit(CLEANUP_BATCH).get()
        .then((stale) => {
          if (stale.empty) return;
          const batch = db.batch();
          stale.forEach((doc) => batch.delete(doc.ref));
          return batch.commit();
        })
        .catch((err) => console.error("[RATE-LIMIT] cleanup failed:", err.message));
    }
    next();
  };
}

// One shared budget for the two endpoints that accept a print code, and a looser one for status polling.
// loginLimiter uses the same budget as codeGuessLimiter (credential guessing is brute-forceable the same
// way a 4-digit code is) and counts both "wrong credentials" (400/401) responses used by the login/register
// routes across admin and customer auth as failures.
function createLimiters(db) {
  return {
    codeGuessLimiter: createFailureLimiter(db, {
      scope: "code",
      limits: [{ windowMs: 60 * 1000, max: 5 }, { windowMs: 60 * 60 * 1000, max: 20 }],
    }),
    statusLimiter: createFailureLimiter(db, {
      scope: "status",
      limits: [{ windowMs: 60 * 1000, max: 20 }, { windowMs: 60 * 60 * 1000, max: 100 }],
    }),
    loginLimiter: createFailureLimiter(db, {
      scope: "login",
      limits: [{ windowMs: 60 * 1000, max: 5 }, { windowMs: 60 * 60 * 1000, max: 20 }],
      failureStatuses: [400, 401],
    }),
    // /kiosk/report-failure triggers a real refund and is gated only by a shared secret (no per-user
    // credential): throttle wrong-secret/unknown-job attempts the same way code-guessing is throttled.
    reportFailureLimiter: createFailureLimiter(db, {
      scope: "report-failure",
      limits: [{ windowMs: 60 * 1000, max: 10 }, { windowMs: 60 * 60 * 1000, max: 50 }],
      failureStatuses: [403, 404],
    }),
    // Guards authenticated write/cost-bearing endpoints (uploads, orders, refunds) that have no
    // failure-based signal to key off -- a legitimate-looking flood of successful calls is still a
    // real cost/DoS risk against the Office converter and Cashfree order-creation APIs.
    //
    // Counted PER SIGNED-IN CUSTOMER (these routes all run after authMiddleware), not per IP: a whole campus
    // shares one public IP on college Wi-Fi, so the old 100/hour-per-IP budget blocked everyone's uploads with
    // 429 once a busy hour passed it (150 blocked upload attempts in 3 days, 2026-11-30), and the Cashfree
    // webhook's internal /payment-success call (always from localhost) shared one budget for every customer.
    writeActionLimiter: createRequestLimiter(db, {
      scope: "write",
      limits: [{ windowMs: 60 * 1000, max: 60 }, { windowMs: 60 * 60 * 1000, max: 400 }],
      keyFor: (req) => (req.user && req.user.userId ? `u:${req.user.userId}` : `ip:${req.ip}`),
    }),
  };
}

module.exports = { createFailureLimiter, createRequestLimiter, createLimiters, retryAfterSeconds };
