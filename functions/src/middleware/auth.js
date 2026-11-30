const jwt = require("jsonwebtoken");
const { getSecretKey } = require("../config/env");
const { db } = require("../config/firebase");

// ================= AUTH MIDDLEWARE =================
// Customer sessions SLIDE: while someone keeps using the site, a fresh 30-day token comes back in the
// X-Session-Token response header (at most once a day per token; the website stores it). Before this, tokens
// simply expired after 30 days (guests 7), the next page got a 401, the website wiped the session and a new
// empty guest replaced the customer's account ("signed out after a refresh", codes lost: 2026-11-30).
// A genuine token that expired less than EXPIRED_GRACE_SEC ago is still accepted once and renewed, so people
// who were already past expiry keep their account. Signature and algorithm are always verified.
const SESSION_TTL = "30d";
const RENEW_AFTER_SEC = 24 * 60 * 60;
const EXPIRED_GRACE_SEC = 30 * 24 * 60 * 60;

function verifyCustomerToken(raw) {
  const opts = { algorithms: ["HS256"] };
  try {
    return { verified: jwt.verify(raw, getSecretKey(), opts), expired: false };
  } catch (err) {
    if (err && err.name === "TokenExpiredError") {
      const verified = jwt.verify(raw, getSecretKey(), { ...opts, ignoreExpiration: true });
      const nowSec = Math.floor(Date.now() / 1000);
      if (verified.exp && nowSec - verified.exp <= EXPIRED_GRACE_SEC) return { verified, expired: true };
    }
    throw err;
  }
}

const authMiddleware = async (req, res, next) => {
  const token = req.header("Authorization");
  if (!token) return res.status(401).json({ error: "Access Denied" });
  try {
    const { verified, expired } = verifyCustomerToken(token.replace("Bearer ", ""));
    let userId = verified.userId || verified.id || verified.user?.id;
    if (!userId) return res.status(403).json({ error: "Invalid token payload" });
    // Resolve userId to actual Firestore doc ID
    const directDoc = await db.collection("users").doc(userId).get();
    const snap = await db.collection("users").where("id", "==", userId).get();
    if (!directDoc.exists && snap.empty) return res.status(401).json({ error: "User not found" });
    if (!directDoc.exists) {
      if (!snap.empty) userId = snap.docs[0].id;
    }
    req.user = { userId, id: userId };
    const ageSec = Math.floor(Date.now() / 1000) - (verified.iat || 0);
    if (expired || ageSec > RENEW_AFTER_SEC) {
      res.set("X-Session-Token", jwt.sign({ userId }, getSecretKey(), { expiresIn: SESSION_TTL }));
    }
    next();
  } catch (err) {
    res.status(401).json({ error: "Invalid Token" });
  }
};

// Note: /validate-coupon/:code is defined below as a public route (no auth required)
// ================= ADMIN MIDDLEWARE =================
const adminAuthMiddleware = (req, res, next) => {
  const token = req.header("Authorization");
  if (!token) return res.status(401).json({ error: "Access Denied" });
  try {
    const verified = jwt.verify(token.replace("Bearer ", ""), getSecretKey(), { algorithms: ["HS256"] });
    if (!verified.isAdmin) return res.status(403).json({ error: "Forbidden: Admins only" });
    req.admin = verified;
    next();
  } catch (err) {
    res.status(401).json({ error: "Invalid Token" });
  }
};

/** Accepts either an admin or a finance token -- for the shared role-profile/chat endpoints both
 * roles use. adminAuthMiddleware alone rejects finance (its token carries isAdmin: false by design,
 * see admin.controller.js's postAdminLogin), so this is additive and doesn't touch that behavior. */
const staffAuthMiddleware = (req, res, next) => {
  const token = req.header("Authorization");
  if (!token) return res.status(401).json({ error: "Access Denied" });
  try {
    const verified = jwt.verify(token.replace("Bearer ", ""), getSecretKey(), { algorithms: ["HS256"] });
    if (!verified.isAdmin && verified.role !== "finance") return res.status(403).json({ error: "Forbidden" });
    req.staff = { role: verified.isAdmin ? "admin" : "finance", email: verified.email };
    next();
  } catch (err) {
    res.status(401).json({ error: "Invalid Token" });
  }
};

// ================= MARKETING MIDDLEWARE =================
// Marketing has no named individuals yet, so this is one shared seat (same identity-reread pattern as
// the others) rather than the env-var admin/finance pattern — see marketing.controller.js for why.
const marketingAuthMiddleware = async (req, res, next) => {
  const token = req.header("Authorization");
  if (!token) return res.status(401).json({ error: "Access Denied" });
  try {
    const verified = jwt.verify(token.replace("Bearer ", ""), getSecretKey(), { algorithms: ["HS256"] });
    const memberId = verified.marketingMemberId;
    if (!memberId) return res.status(403).json({ error: "Invalid token payload" });
    const doc = await db.collection("marketing_team").doc(memberId).get();
    if (!doc.exists) return res.status(401).json({ error: "Marketing account not found" });
    const data = doc.data();
    if (data.status === "inactive") return res.status(403).json({ error: "This account has been deactivated" });
    req.marketingMember = { id: memberId, name: data.name, role: data.role, email: data.email };
    next();
  } catch (err) {
    res.status(401).json({ error: "Invalid Token" });
  }
};

// ================= FINANCE / ADMIN MIDDLEWARE =================
// Allows users with role="finance" or admin privileges (isAdmin: true) to access finance-specific endpoints.
const financeOrAdminAuthMiddleware = (req, res, next) => {
  const token = req.header("Authorization");
  if (!token) return res.status(401).json({ error: "Access Denied" });
  try {
    const verified = jwt.verify(token.replace("Bearer ", ""), getSecretKey(), { algorithms: ["HS256"] });
    const hasAccess = verified.isAdmin === true || verified.role === "finance" || verified.role === "admin";
    if (!hasAccess) return res.status(403).json({ error: "Forbidden: Finance or Admin access required" });
    req.admin = verified;
    next();
  } catch (err) {
    res.status(401).json({ error: "Invalid Token" });
  }
};

module.exports = {
  adminAuthMiddleware,
  staffAuthMiddleware,
  authMiddleware,
  marketingAuthMiddleware,
  financeOrAdminAuthMiddleware,
  financeAuthMiddleware: financeOrAdminAuthMiddleware,
};
