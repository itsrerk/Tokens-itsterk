import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const PUBLIC_URL = process.env.PUBLIC_URL || `http://localhost:${PORT}`;
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || "xtiniqq@gmail.com";
const DB_FILE = path.join(ROOT, "data", "db.json");
const INDEX_FILE = path.join(ROOT, "index.html");
let db = { users: {}, payments: {}, keyRequests: {} };
let writeQueue = Promise.resolve();

async function loadDb() {
  try { db = JSON.parse(await fs.readFile(DB_FILE, "utf8")); }
  catch { await saveDb(); }
}

function saveDb() {
  writeQueue = writeQueue.then(async () => {
    await fs.mkdir(path.dirname(DB_FILE), { recursive: true });
    await fs.writeFile(DB_FILE, JSON.stringify(db, null, 2), "utf8");
  });
  return writeQueue;
}

function send(res, status, body, headers = {}) {
  const payload = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, { "Content-Type": typeof body === "string" ? "text/html; charset=utf-8" : "application/json; charset=utf-8", ...headers });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", chunk => { raw += chunk; if (raw.length > 1_000_000) req.destroy(); });
    req.on("end", () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch { reject(new Error("invalid_json")); } });
    req.on("error", reject);
  });
}

function emailKey(email) { return crypto.createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 32); }
function getUser(email) {
  const key = emailKey(email);
  if (!db.users[key]) db.users[key] = { id: key, email: email.trim().toLowerCase(), balance: 0, createdAt: new Date().toISOString() };
  return db.users[key];
}
function amount(value) { const n = Number(value); return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0; }
function tokenCount(value) { const n = Number(value); return Number.isInteger(n) && n >= 1 ? n : 0; }

async function sendAdminEmail(subject, text) {
  if (!process.env.BREVO_API_KEY || !process.env.MAIL_FROM_EMAIL) {
    console.log(`[email not configured] To: ${ADMIN_EMAIL}\nSubject: ${subject}\n${text}`);
    return false;
  }
  const response = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": process.env.BREVO_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ sender: { email: process.env.MAIL_FROM_EMAIL, name: process.env.MAIL_FROM_NAME || "Tokens from Itsterk" }, to: [{ email: ADMIN_EMAIL }], subject, textContent: text })
  });
  if (!response.ok) throw new Error(`email_failed_${response.status}`);
  return true;
}

async function sendCustomerEmail(email, subject, text) {
  if (!process.env.BREVO_API_KEY || !process.env.MAIL_FROM_EMAIL) return false;
  const response = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": process.env.BREVO_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ sender: { email: process.env.MAIL_FROM_EMAIL, name: process.env.MAIL_FROM_NAME || "Tokens from Itsterk" }, to: [{ email }], subject, textContent: text })
  });
  if (!response.ok) throw new Error(`customer_email_failed_${response.status}`);
  return true;
}

async function createPayment(data) {
  const userEmail = String(data.email || "").trim().toLowerCase();
  const tokens = tokenCount(data.tokens) * 1_000_000;
  const total = amount(data.amount);
  if (!userEmail.includes("@")) throw new Error("email_required");
  if (!tokens || !total) throw new Error("invalid_payment_amount");
  const idempotenceKey = crypto.randomUUID();
  const payment = { id: idempotenceKey, status: "pending", email: userEmail, tokens, amount: total, model: String(data.model || "unknown"), createdAt: new Date().toISOString() };
  if (!process.env.YOOKASSA_SHOP_ID || !process.env.YOOKASSA_SECRET_KEY) {
    db.payments[payment.id] = payment;
    await saveDb();
    return { paymentId: payment.id, status: "pending", confirmationUrl: `${PUBLIC_URL}/payment-pending.html?payment=${encodeURIComponent(payment.id)}`, provider: "not_configured" };
  }
  const auth = Buffer.from(`${process.env.YOOKASSA_SHOP_ID}:${process.env.YOOKASSA_SECRET_KEY}`).toString("base64");
  const response = await fetch("https://api.yookassa.ru/v3/payments", { method: "POST", headers: { Authorization: `Basic ${auth}`, "Idempotence-Key": idempotenceKey, "Content-Type": "application/json" }, body: JSON.stringify({ amount: { value: total.toFixed(2), currency: "RUB" }, capture: true, confirmation: { type: "redirect", return_url: `${PUBLIC_URL}/payment-pending.html?payment=${encodeURIComponent(payment.id)}` }, description: `Tokens from Itsterk: ${tokens} tokens`, metadata: { localPaymentId: payment.id, email: userEmail, tokens: String(tokens) } }) });
  if (!response.ok) throw new Error(`payment_provider_${response.status}`);
  const remote = await response.json();
  payment.providerId = remote.id;
  db.payments[payment.id] = payment;
  await saveDb();
  return { paymentId: payment.id, status: payment.status, confirmationUrl: remote.confirmation?.confirmation_url, provider: "yookassa" };
}

async function updatePayment(localId, status) {
  const payment = db.payments[localId];
  if (!payment || payment.status === "paid") return payment;
  payment.status = status;
  payment.updatedAt = new Date().toISOString();
  if (status === "paid") {
    const user = getUser(payment.email || `anonymous-${localId}@local`);
    user.balance += payment.tokens;
    payment.balanceCredited = true;
    await sendAdminEmail("Payment confirmed - Tokens from Itsterk", `Payment: ${payment.id}\nCustomer: ${payment.email || "not provided"}\nModel: ${payment.model}\nTokens: ${payment.tokens}\nAmount: ${payment.amount} RUB\nBalance credited automatically.`);
  }
  await saveDb();
  return payment;
}

async function api(req, res, url) {
  if (req.method === "GET" && url.pathname === "/api/health") return send(res, 200, { ok: true, service: "tokens-from-itsterk" });
  if (req.method === "POST" && url.pathname === "/api/payments") {
    try { return send(res, 201, await createPayment(await readBody(req))); } catch (error) { return send(res, 400, { error: error.message }); }
  }
  const paymentMatch = url.pathname.match(/^\/api\/payments\/([^/]+)\/status$/);
  if (req.method === "GET" && paymentMatch) {
    const payment = db.payments[paymentMatch[1]];
    if (!payment) return send(res, 404, { error: "payment_not_found" });
    return send(res, 200, { status: payment.status, balance: payment.email ? getUser(payment.email).balance : 0 });
  }
  if (req.method === "POST" && url.pathname === "/api/payments/webhook") {
    try { const body = await readBody(req); const localId = body.object?.metadata?.localPaymentId || body.metadata?.localPaymentId; const status = body.event === "payment.succeeded" || body.object?.status === "succeeded" ? "paid" : body.object?.status === "canceled" ? "canceled" : "pending"; if (!localId) return send(res, 400, { error: "local_payment_id_missing" }); await updatePayment(localId, status); return send(res, 200, { ok: true }); } catch (error) { return send(res, 400, { error: error.message }); }
  }
  if (req.method === "POST" && url.pathname === "/api/key-requests") {
    try {
      const body = await readBody(req); const email = String(body.customerEmail || "").trim().toLowerCase(); const project = String(body.project || "").trim(); const tokens = tokenCount(body.tokens);
      if (!email.includes("@") || !project || !tokens) return send(res, 400, { error: "email_project_and_tokens_required" });
      const user = getUser(email); if (tokens > user.balance) return send(res, 409, { error: "insufficient_balance", balance: user.balance });
      const request = { id: crypto.randomUUID(), email, project, tokens, status: "pending", createdAt: new Date().toISOString() };
      user.balance -= tokens; db.keyRequests[request.id] = request; await saveDb();
      await sendAdminEmail("New API key request", `Request: ${request.id}\nCustomer email: ${email}\nProject: ${project}\nTokens: ${tokens}\nRemaining balance: ${user.balance}\nStatus: pending`);
      return send(res, 201, { ok: true, requestId: request.id, balance: user.balance, status: "pending" });
    } catch (error) { return send(res, 500, { error: "request_failed" }); }
  }
  return send(res, 404, { error: "not_found" });
}

async function main() {
  await loadDb();
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, PUBLIC_URL);
    if (url.pathname.startsWith("/api/")) return api(req, res, url);
    if (req.method !== "GET") return send(res, 405, { error: "method_not_allowed" });
    const requested = url.pathname === "/" ? INDEX_FILE : path.join(ROOT, url.pathname.replace(/^\//, ""));
    if (!requested.startsWith(ROOT)) return send(res, 403, "Forbidden");
    try { const content = await fs.readFile(requested); const type = requested.endsWith(".html") ? "text/html; charset=utf-8" : "application/octet-stream"; res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" }); res.end(content); } catch { send(res, 404, "Not found"); }
  });
  server.listen(PORT, () => console.log(`Tokens from Itsterk backend: ${PUBLIC_URL}`));
}
main().catch(error => { console.error(error); process.exit(1); });
