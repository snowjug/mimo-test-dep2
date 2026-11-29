const express = require("express");
const telegram = require("../controllers/telegram.controller");

const router = express.Router();

// Telegram Mini App sign-in and the @MimoPrint_bot webhook (see telegram.controller.js). Needs the
// TELEGRAM_BOT_TOKEN secret (Secret Manager, readable by the runtime service account).
router.post("/telegram/session", telegram.postTelegramSession);
router.post("/telegram/webhook", telegram.postTelegramWebhook);

module.exports = router;
