// Telegram chat printing (the "normal chat" way; the Mini App is the other way).
//
// Send a file to @MimoPrint_bot -> it is stored and counted with the SAME path the website uses
// (uploads/<userId>/..., postFinalizeUpload: server-side page count + Office conversion) -> an options card with
// inline buttons (B&W / colour, sides, copies, machine, coupon) and a live total -> "Pay" creates the order with
// the SAME createOrderForUser the website uses (prices, coupons, codes identical) and opens Cashfree in the Mini
// App with one tap -> the paid-order hook (order.service fulfillPaidOrder) sends the code to this chat.
//
// State per chat: telegram_chats/{chatId} { userId, jobs:[{jobId,name,pages}], colorMode, sides, copies, kioskId,
// coupon:{code,pct}|null, stage:"options"|"coupon", panelMessageId, updatedAt }.
const axios = require("axios");
const { admin } = require("../config/firebase");
const R = require("./machineRegistry.service");
const { loadPricing } = require("./pricing.service");
const tg = require("./telegram.service");

const MAX_FILE_BYTES = 20 * 1024 * 1024; // Bot API download limit
const MAX_FILES = 10;
const MAX_COPIES = 20;
const chatRef = (db, chatId) => db.collection("telegram_chats").doc(String(chatId));
const token = () => (process.env.TELEGRAM_BOT_TOKEN || "").trim();
const inr = (n) => `₹${(Math.round(n * 100) / 100).toFixed(2).replace(/\.00$/, "")}`;

async function tgCall(method, body) {
  if (!token()) return null;
  try {
    const res = await axios.post(`https://api.telegram.org/bot${token()}/${method}`, body, { timeout: 10000 });
    return res.data && res.data.result;
  } catch (err) {
    const desc = err.response?.data?.description || err.code || "error";
    if (!/message is not modified/.test(desc)) console.error(`[TELEGRAM] ${method} failed:`, desc);
    return null;
  }
}

/** One MIMO user per Telegram account; shared by the Mini App session and the chat. */
async function findOrCreateTelegramUser(db, from) {
  const telegramId = String(from.id);
  const name = [from.first_name, from.last_name].filter(Boolean).join(" ").trim().slice(0, 60) || (from.username ? `@${from.username}` : "Telegram user");
  const now = admin.firestore.FieldValue.serverTimestamp();
  const existing = await db.collection("users").where("telegramId", "==", telegramId).limit(1).get();
  if (!existing.empty) {
    const doc = existing.docs[0];
    await doc.ref.update({ telegramChatId: telegramId, telegramUsername: from.username || null, lastLoginAt: now, updatedAt: now });
    return { userId: doc.id, name };
  }
  const ref = await db.collection("users").add({
    username: name, email: null, mobileNumber: "", password: null, googleUser: false, isGuest: false,
    telegramId, telegramChatId: telegramId, telegramUsername: from.username || null, signupChannel: "telegram",
    createdAt: now, updatedAt: now, lastLoginAt: now, accountStatus: "active", totalSpent: 0, totalPagesPrinted: 0,
    isVerified: true, mimo_coins: { balance: 0, total_earned: 0, total_used: 0 },
  });
  await ref.update({ id: ref.id });
  return { userId: ref.id, name };
}

async function loadMachines(db) {
  const [machines, templates, locations] = await Promise.all([R.loadMachinesMap(db), R.loadMachineTemplatesMap(db), R.loadLocationsMap(db)]);
  const list = [];
  for (const [id, m] of machines.entries()) {
    const d = R.describeDestination(machines, templates, id);
    if (!d.known || !d.active) continue;
    const loc = m.locationId ? locations.get(m.locationId) : null;
    list.push({ id, name: m.name || id, place: loc?.name || "", supportsColor: d.supportsColor });
  }
  return list.sort((a, b) => a.id.localeCompare(b.id));
}

/** Same pricing as order.service (all pages; duplex halves sheets and uses the B&W duplex rate). */
function priceOf(s, rates) {
  const pages = (s.jobs || []).reduce((a, j) => a + (j.pages || 1), 0);
  const sheets = s.sides === "double" ? Math.ceil(pages / 2) : pages;
  const rate = s.colorMode === "color" ? rates.pricePerPageColor : s.sides === "double" ? rates.pricePerPageBWDuplex : rates.pricePerPageBW;
  const subtotal = Math.round(sheets * (s.copies || 1) * rate * 100) / 100;
  const discount = s.coupon ? Math.round(subtotal * (s.coupon.pct / 100) * 100) / 100 : 0;
  return { pages, sheets, rate, subtotal, discount, total: Math.max(0, Math.round((subtotal - discount) * 100) / 100) };
}

function panel(s, machines, rates) {
  const p = priceOf(s, rates);
  const usable = machines.filter((m) => (s.colorMode === "color" ? m.supportsColor : true));
  const files = s.jobs.map((j) => `📄 ${tg.escapeHtml(j.name)} · ${j.pages} page${j.pages === 1 ? "" : "s"}`).join("\n");
  const machine = usable.find((m) => m.id === s.kioskId);
  const lines = [
    `<b>Your print</b>`,
    files,
    "",
    `${s.colorMode === "color" ? "🎨 Colour" : "⚫ Black &amp; white"} · ${s.sides === "double" ? "both sides" : "one side"} · ${s.copies} cop${s.copies === 1 ? "y" : "ies"}`,
    `🖨️ ${machine ? `${tg.escapeHtml(machine.name)}${machine.place ? `, ${tg.escapeHtml(machine.place)}` : ""}` : "Pick a machine"}`,
    s.coupon ? `🎟️ ${tg.escapeHtml(s.coupon.code)}: ${s.coupon.pct}% off (-${inr(p.discount)})` : null,
    "",
    `${p.sheets} ${s.sides === "double" ? "sheet" : "page"}${p.sheets === 1 ? "" : "s"} × ${s.copies} × ${inr(p.rate)}${s.coupon ? ` = ${inr(p.subtotal)}` : ""}`,
    `<b>Total: ${inr(p.total)}</b>`,
    "",
    `<i>Need only some pages? Use the Print app.</i>`,
  ].filter((x) => x !== null);
  const tick = (on, label) => (on ? `✓ ${label}` : label);
  const kb = [
    [{ text: tick(s.colorMode === "bw", "⚫ B&W"), callback_data: "o:c:bw" }, ...(machines.some((m) => m.supportsColor) ? [{ text: tick(s.colorMode === "color", "🎨 Colour"), callback_data: "o:c:color" }] : [])],
    ...(s.colorMode === "color" ? [] : [[{ text: tick(s.sides === "single", "One side"), callback_data: "o:s:single" }, { text: tick(s.sides === "double", "Both sides"), callback_data: "o:s:double" }]]),
    [{ text: "➖", callback_data: "o:n:-" }, { text: `${s.copies} cop${s.copies === 1 ? "y" : "ies"}`, callback_data: "o:noop" }, { text: "➕", callback_data: "o:n:+" }],
    ...usable.map((m) => [{ text: tick(m.id === s.kioskId, `🖨️ ${m.name}${m.place ? ` · ${m.place}` : ""}`), callback_data: `o:k:${m.id}` }]),
    [s.coupon ? { text: `🎟️ Remove ${s.coupon.code}`, callback_data: "o:cp:x" } : { text: "🎟️ Add coupon", callback_data: "o:cp" }],
    [{ text: p.total > 0 ? `💳 Pay ${inr(p.total)}` : "✅ Get my code", callback_data: "o:pay" }],
    [{ text: "✖ Cancel", callback_data: "o:x" }],
  ];
  return { text: lines.join("\n"), reply_markup: { inline_keyboard: kb } };
}

async function showPanel(db, chatId, s, { fresh = false } = {}) {
  const [machines, { rates }] = await Promise.all([loadMachines(db), loadPricing(db)]);
  const usable = machines.filter((m) => (s.colorMode === "color" ? m.supportsColor : true));
  if (!usable.some((m) => m.id === s.kioskId)) s.kioskId = usable[0]?.id || null;
  const view = panel(s, machines, rates);
  let messageId = s.panelMessageId;
  if (!fresh && messageId) {
    await tgCall("editMessageText", { chat_id: chatId, message_id: messageId, text: view.text, parse_mode: "HTML", reply_markup: view.reply_markup });
  } else {
    const sent = await tgCall("sendMessage", { chat_id: chatId, text: view.text, parse_mode: "HTML", reply_markup: view.reply_markup });
    messageId = sent?.message_id || null;
  }
  await chatRef(db, chatId).set({ ...s, panelMessageId: messageId, updatedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
  return messageId;
}

/** Runs the website's own finalize step (server page count, Office conversion, pending job) for one file. */
async function finalizeLikeWebsite(userId, file) {
  const upload = require("../controllers/upload.controller");
  let status = 200;
  let body = null;
  const res = { status(c) { status = c; return this; }, json(b) { body = b; return this; }, send(b) { body = b; return this; } };
  await upload.postFinalizeUpload({ user: { userId, id: userId }, body: { files: [file] } }, res);
  if (status !== 200 || !body?.files?.[0]?.jobId) throw new Error(body?.error || "Could not prepare this file");
  return body.files[0];
}

async function handleFile(db, msg) {
  const chatId = msg.chat.id;
  const doc = msg.document || null;
  const photo = Array.isArray(msg.photo) && msg.photo.length ? msg.photo[msg.photo.length - 1] : null;
  const fileId = doc ? doc.file_id : photo.file_id;
  const size = doc ? doc.file_size : photo.file_size;
  const name = doc ? (doc.file_name || "document") : `photo_${Date.now()}.jpg`;
  const mime = doc ? (doc.mime_type || "application/octet-stream") : "image/jpeg";
  if (size && size > MAX_FILE_BYTES) {
    await tg.sendTelegramMessage(chatId, "That file is over 20 MB, which is the limit for chat. Please use the Print app for big files.", tg.printNowKeyboard("🖨️  Open Print app"));
    return;
  }
  const snap = await chatRef(db, chatId).get();
  const prev = snap.exists ? snap.data() : null;
  const keep = prev && Array.isArray(prev.jobs) && prev.jobs.length && prev.stage !== "paying" ? prev : null;
  if (keep && keep.jobs.length >= MAX_FILES) {
    await tg.sendTelegramMessage(chatId, `You can print up to ${MAX_FILES} files at once. Pay for these first, then send more.`);
    return;
  }
  const status = await tgCall("sendMessage", { chat_id: chatId, text: `⏳ Preparing <b>${tg.escapeHtml(name)}</b>…`, parse_mode: "HTML" });
  try {
    const { userId } = await findOrCreateTelegramUser(db, msg.from);
    const info = await tgCall("getFile", { file_id: fileId });
    if (!info?.file_path) throw new Error("Telegram could not give us the file");
    const dl = await axios.get(`https://api.telegram.org/file/bot${token()}/${info.file_path}`, { responseType: "arraybuffer", timeout: 60000, maxContentLength: MAX_FILE_BYTES + 1024 });
    const safe = String(name).split(/[\\/]/).pop().replace(/[^\w.\- ()]+/g, "_").slice(0, 120) || "file";
    const objectPath = `uploads/${userId}/${Date.now()}${process.hrtime.bigint()}_${safe}`;
    const bucket = admin.storage().bucket();
    await bucket.file(objectPath).save(Buffer.from(dl.data), { contentType: mime, resumable: false });
    const fileUrl = `https://storage.googleapis.com/${bucket.name}/${objectPath}`;
    const fin = await finalizeLikeWebsite(userId, { clientUploadId: `tg-${msg.message_id}`, name: safe, url: fileUrl, type: mime, size: dl.data.byteLength, pageCount: 1 });
    const s = keep
      ? { ...keep, userId }
      : { userId, jobs: [], colorMode: "bw", sides: "single", copies: 1, kioskId: null, coupon: null, stage: "options", panelMessageId: null };
    s.jobs = [...s.jobs, { jobId: fin.jobId, name: safe, pages: fin.pageCount || 1 }];
    s.stage = "options";
    if (status?.message_id) await tgCall("deleteMessage", { chat_id: chatId, message_id: status.message_id });
    if (s.panelMessageId) await tgCall("deleteMessage", { chat_id: chatId, message_id: s.panelMessageId });
    await showPanel(db, chatId, s, { fresh: true });
  } catch (err) {
    console.error("[TELEGRAM-CHAT] file failed:", err.message);
    if (status?.message_id) await tgCall("deleteMessage", { chat_id: chatId, message_id: status.message_id });
    await tg.sendTelegramMessage(chatId, `Sorry, I couldn't prepare <b>${tg.escapeHtml(name)}</b>. Please send a PDF, photo, Word or PowerPoint file, or try the Print app.`, tg.printNowKeyboard("🖨️  Open Print app"));
  }
}

async function validateCoupon(db, raw) {
  const code = String(raw || "").trim().toUpperCase().slice(0, 40);
  if (!code || !/^[A-Z0-9_-]+$/.test(code)) return { ok: false, error: "That doesn't look like a coupon code" };
  const doc = await db.collection("coupons").doc(code).get();
  if (!doc.exists) return { ok: false, error: "Invalid promo code" };
  const c = doc.data();
  if (!c.isActive) return { ok: false, error: "Promo code is disabled" };
  if (c.expiryDate && c.expiryDate.toDate && c.expiryDate.toDate() < new Date()) return { ok: false, error: "Promo code has expired" };
  const pct = Math.min(100, Math.max(0, Number(c.discountPercentage) || 0));
  if (pct <= 0) return { ok: false, error: "This code gives no discount" };
  return { ok: true, code, pct };
}

/** Text while waiting for a coupon. Returns true when the message was consumed. */
async function handleText(db, msg) {
  const chatId = msg.chat.id;
  const snap = await chatRef(db, chatId).get();
  const s = snap.exists ? snap.data() : null;
  if (!s || s.stage !== "coupon") return false;
  const r = await validateCoupon(db, msg.text);
  if (!r.ok) {
    await tg.sendTelegramMessage(chatId, `❌ ${tg.escapeHtml(r.error)}. Send another code, or tap a button on the card to skip.`);
    await chatRef(db, chatId).set({ stage: "options" }, { merge: true });
    return true;
  }
  s.coupon = { code: r.code, pct: r.pct };
  s.stage = "options";
  await tg.sendTelegramMessage(chatId, `🎟️ <b>${r.code}</b> applied: ${r.pct}% off.`);
  if (s.panelMessageId) await tgCall("deleteMessage", { chat_id: chatId, message_id: s.panelMessageId });
  await showPanel(db, chatId, s, { fresh: true });
  return true;
}

async function handleCallback(db, cq) {
  const chatId = cq.message?.chat?.id;
  const data = String(cq.data || "");
  const answer = (text) => tgCall("answerCallbackQuery", { callback_query_id: cq.id, ...(text ? { text } : {}) });
  if (!chatId || !data.startsWith("o:")) return answer();
  const ref = chatRef(db, chatId);
  const snap = await ref.get();
  const s = snap.exists ? snap.data() : null;
  if (!s || !Array.isArray(s.jobs) || !s.jobs.length || s.stage === "paying" || (s.panelMessageId && cq.message.message_id !== s.panelMessageId)) {
    await answer("This card has expired. Send your file again.");
    return;
  }
  const [, kind, val] = data.split(":");
  if (kind === "noop") return answer();
  if (kind === "x") {
    await ref.delete();
    await tgCall("editMessageText", { chat_id: chatId, message_id: cq.message.message_id, text: "Cancelled. Send a file any time to print." });
    return answer("Cancelled");
  }
  if (kind === "c" && (val === "bw" || val === "color")) { s.colorMode = val; if (val === "color") s.sides = "single"; }
  else if (kind === "s" && (val === "single" || val === "double") && s.colorMode !== "color") s.sides = val;
  else if (kind === "n") s.copies = Math.min(MAX_COPIES, Math.max(1, (s.copies || 1) + (val === "+" ? 1 : -1)));
  else if (kind === "k" && /^[A-Z]{2}-\d{3}$/.test(val || "")) s.kioskId = val;
  else if (kind === "cp" && val === "x") s.coupon = null;
  else if (kind === "cp") {
    await ref.set({ stage: "coupon" }, { merge: true });
    await answer();
    await tg.sendTelegramMessage(chatId, "🎟️ Send your coupon code as a message.");
    return;
  } else if (kind === "pay") {
    await answer("Creating your order…");
    return pay(db, chatId, s);
  }
  await answer();
  await showPanel(db, chatId, s);
}

async function pay(db, chatId, s) {
  const { createOrderForUser, OrderServiceError } = require("./order.service");
  if (!s.kioskId) { await tg.sendTelegramMessage(chatId, "Please pick a machine first."); return; }
  await chatRef(db, chatId).set({ stage: "paying" }, { merge: true }); // a second tap on Pay is ignored
  try {
    const order = await createOrderForUser({
      db,
      userId: s.userId,
      jobIds: s.jobs.map((j) => j.jobId),
      printOptions: { colorMode: s.colorMode, copies: s.copies, doubleSided: s.sides, directKioskId: s.kioskId },
      couponCode: s.coupon?.code,
      returnTo: "telegram",
    });
    if (s.panelMessageId) await tgCall("editMessageReplyMarkup", { chat_id: chatId, message_id: s.panelMessageId, reply_markup: { inline_keyboard: [] } });
    await chatRef(db, chatId).delete();
    if (order.printCode) {
      await tg.sendTelegramMessage(chatId, `✅ <b>No payment needed!</b>\n\nYour print code:\n<code>${order.printCode}</code>\n\nType it on the MIMO machine to collect your pages. 🖨️`, tg.printNowKeyboard("🖨️  Print another file"));
      return;
    }
    const url = `${tg.MINI_APP_URL}?pay=${encodeURIComponent(order.paymentSessionId)}&order=${encodeURIComponent(order.orderId)}`;
    await tg.sendTelegramMessage(
      chatId,
      `💳 <b>Pay ${inr(order.amount)}</b> to get your print code.\n\nUPI or card, secured by Cashfree. Your code arrives here right after payment.`,
      { reply_markup: { inline_keyboard: [[{ text: `💳 Pay ${inr(order.amount)}`, web_app: { url } }]] } },
    );
  } catch (err) {
    const msg = err instanceof OrderServiceError ? err.message : "Something went wrong creating your order.";
    console.error("[TELEGRAM-CHAT] pay failed:", err.message);
    await chatRef(db, chatId).delete();
    await tg.sendTelegramMessage(chatId, `⚠️ ${tg.escapeHtml(msg)} Please send your file again.`);
  }
}

module.exports = { handleFile, handleText, handleCallback, findOrCreateTelegramUser, priceOf, panel, validateCoupon };
