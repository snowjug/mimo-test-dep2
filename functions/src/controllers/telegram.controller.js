// Telegram endpoints.
//   POST /telegram/session  { initData }  -> verifies the Mini App launch data and returns the same JWT the
//        website uses, so the Mini App can call the existing upload / create-order / verify-payment endpoints.
//        One MIMO user per Telegram account (users.telegramId); the chat id is kept so the paid-order hook can
//        send the print code into the chat.
//   POST /telegram/webhook -> Bot API updates. Only accepted with the secret header Telegram echoes back
//        (X-Telegram-Bot-Api-Secret-Token), which is derived from the bot token, so nobody else can post updates.
const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const { admin, db } = require("../config/firebase");
const { getSecretKey } = require("../config/env");
const tg = require("../services/telegram.service");

const webhookSecret = () => {
  const token = (process.env.TELEGRAM_BOT_TOKEN || "").trim();
  return token ? crypto.createHash("sha256").update(`mimo-telegram-webhook:${token}`).digest("hex").slice(0, 48) : "";
};

const displayName = (u) => [u.first_name, u.last_name].filter(Boolean).join(" ").trim().slice(0, 60) || (u.username ? `@${u.username}` : "Telegram user");

const postTelegramSession = async (req, res) => {
  try {
    const result = tg.verifyInitData(req.body && req.body.initData);
    if (!result.ok) {
      const status = result.reason === "not_configured" ? 503 : 401;
      return res.status(status).json({ error: status === 503 ? "Telegram is not set up yet." : "Please open MIMO from Telegram again." });
    }
    const u = result.user;
    const telegramId = String(u.id);
    const name = displayName(u);
    const now = admin.firestore.FieldValue.serverTimestamp();

    const existing = await db.collection("users").where("telegramId", "==", telegramId).limit(1).get();
    let userId;
    if (!existing.empty) {
      const doc = existing.docs[0];
      userId = doc.id;
      await doc.ref.update({ telegramChatId: telegramId, telegramUsername: u.username || null, lastLoginAt: now, updatedAt: now });
    } else {
      const ref = await db.collection("users").add({
        username: name,
        email: null,
        mobileNumber: "",
        password: null,
        googleUser: false,
        isGuest: false,
        telegramId,
        telegramChatId: telegramId,
        telegramUsername: u.username || null,
        signupChannel: "telegram",
        createdAt: now,
        updatedAt: now,
        lastLoginAt: now,
        accountStatus: "active",
        totalSpent: 0,
        totalPagesPrinted: 0,
        isVerified: true,
        mimo_coins: { balance: 0, total_earned: 0, total_used: 0 },
      });
      await ref.update({ id: ref.id });
      userId = ref.id;
    }
    const jwtToken = jwt.sign({ userId }, getSecretKey(), { expiresIn: "30d" });
    res.json({ jwtToken, userId, name, firstName: u.first_name || name });
  } catch (err) {
    console.error("[TELEGRAM] session failed:", err.message);
    res.status(500).json({ error: "Could not start your session. Please try again." });
  }
};

const chat = require("../services/telegramChat.service");

const WELCOME = (name) =>
  `👋 Hi ${tg.escapeHtml(name)}! Welcome to <b>MIMO</b>.\n\n` +
  `Two ways to print:\n` +
  `📎 <b>Send a file right here</b> in this chat (PDF, photo, Word, PowerPoint). I'll show the price and options as buttons.\n` +
  `🖨️ Or tap <b>Print now</b> to open the MIMO app.\n\n` +
  `Pay with UPI, get your 4-digit code, and type it on the MIMO machine to collect your pages.`;

const HELP =
  "<b>How to print</b>\n\n" +
  "1. Send your file here, or tap <b>Print now</b>.\n" +
  "2. Pick black &amp; white or colour, sides, copies and the machine. Add a coupon if you have one.\n" +
  "3. Pay with UPI or card. Your 4-digit code arrives in this chat.\n" +
  "4. Type the code on the MIMO machine and collect your pages.\n\n" +
  "Need help? Reply here and our team will get back to you.";

const postTelegramWebhook = async (req, res) => {
  const expected = webhookSecret();
  const got = req.get("X-Telegram-Bot-Api-Secret-Token") || "";
  if (!expected || got.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(expected))) {
    return res.sendStatus(401);
  }
  // Handle the update fully BEFORE answering: on Cloud Run, work left running after the response is sent can be
  // paused, which would cut a file download or an order off half-way. Errors are logged and still answered 200,
  // so Telegram never retries (and repeats) an update.
  try {
    const body = req.body || {};
    if (body.callback_query) {
      if (body.callback_query.message?.chat?.type === "private") await chat.handleCallback(db, body.callback_query);
    } else {
      const msg = body.message;
      if (msg && msg.chat && msg.chat.type === "private" && msg.from) {
        const chatId = msg.chat.id;
        const text = (msg.text || "").trim();
        const name = msg.from.first_name || "there";
        if (msg.document || (Array.isArray(msg.photo) && msg.photo.length)) {
          await chat.handleFile(db, msg);
        } else if (text.startsWith("/start") || text.startsWith("/print")) {
          await tg.sendTelegramMessage(chatId, WELCOME(name), tg.printNowKeyboard());
        } else if (text.startsWith("/help")) {
          await tg.sendTelegramMessage(chatId, HELP, tg.printNowKeyboard());
        } else if (text && (await chat.handleText(db, msg))) {
          // consumed (coupon code)
        } else {
          await tg.sendTelegramMessage(chatId, "Send me a file to print, or tap <b>Print now</b>. 🖨️", tg.printNowKeyboard());
        }
      }
    }
  } catch (err) {
    console.error("[TELEGRAM] webhook handling failed:", err.message);
  }
  res.sendStatus(200);
};

// Configure the bot once per instance (webhook, menu button, commands). Fire-and-forget; never blocks requests.
setImmediate(() => {
  tg.ensureBotSetup({ webhookUrl: "https://api-upqxuj7evq-uc.a.run.app/telegram/webhook", secretToken: webhookSecret() }).catch(() => {});
});

module.exports = { postTelegramSession, postTelegramWebhook, webhookSecret };
