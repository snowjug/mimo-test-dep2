// Telegram channel for MIMO: the @MimoPrint_bot chat plus its Mini App (printmimo.tech/tg).
//
// - verifyInitData(): proves a Mini App request really comes from that Telegram user. Telegram signs the
//   launch data with a key derived from the bot token (HMAC-SHA256 "WebAppData"), so nobody can pretend to be
//   another user or forge a session without the token. Data older than MAX_AGE_SEC is refused (replay guard).
// - sendTelegramMessage(): Bot API sendMessage; used for /start and for "your print code is ready".
// The bot token only ever comes from the TELEGRAM_BOT_TOKEN secret; it is never logged.
const crypto = require("crypto");
const axios = require("axios");

const MAX_AGE_SEC = 24 * 60 * 60;
const MINI_APP_URL = "https://printmimo.tech/tg";

const botToken = () => (process.env.TELEGRAM_BOT_TOKEN || "").trim();

function verifyInitData(initData, token = botToken(), nowSec = Math.floor(Date.now() / 1000)) {
  if (!token) return { ok: false, reason: "not_configured" };
  if (typeof initData !== "string" || !initData || initData.length > 8192) return { ok: false, reason: "missing" };
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash || !/^[a-f0-9]{64}$/.test(hash)) return { ok: false, reason: "bad_hash" };
  params.delete("hash");
  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
  const secret = crypto.createHmac("sha256", "WebAppData").update(token).digest();
  const expected = crypto.createHmac("sha256", secret).update(dataCheckString).digest("hex");
  if (!crypto.timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(hash, "hex"))) return { ok: false, reason: "bad_signature" };
  const authDate = Number(params.get("auth_date"));
  if (!Number.isFinite(authDate) || nowSec - authDate > MAX_AGE_SEC) return { ok: false, reason: "expired" };
  let user = null;
  try {
    user = JSON.parse(params.get("user") || "null");
  } catch (_) {
    user = null;
  }
  if (!user || !Number.isSafeInteger(user.id)) return { ok: false, reason: "no_user" };
  return { ok: true, user };
}

async function sendTelegramMessage(chatId, text, extra = {}) {
  const token = botToken();
  if (!token || !chatId) return null;
  try {
    const res = await axios.post(
      `https://api.telegram.org/bot${token}/sendMessage`,
      { chat_id: chatId, text, parse_mode: "HTML", disable_web_page_preview: true, ...extra },
      { timeout: 8000 },
    );
    return res.data;
  } catch (err) {
    // Never log the URL (it contains the token).
    console.error("[TELEGRAM] sendMessage failed:", err.response?.data?.description || err.code || "error");
    return null;
  }
}

const escapeHtml = (s) => String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const printNowKeyboard = (label = "🖨️  Print now") => ({
  reply_markup: { inline_keyboard: [[{ text: label, web_app: { url: MINI_APP_URL } }]] },
});

module.exports = { verifyInitData, sendTelegramMessage, escapeHtml, printNowKeyboard, MINI_APP_URL };
