// AI Vibe Check: one-time email codes, sent through Brevo.
//
// Turned on by Netlify environment variables (see README.md, "Email codes"):
//   BREVO_API_KEY    Brevo API key (Brevo > SMTP & API > API keys). Required.
//   OTP_FROM_EMAIL   A sender address verified in Brevo. Required.
//   OTP_FROM_NAME    Sender name. Optional, "AI Vibe Check" if empty.
//   OTP_SECRET       A long random text. Optional, but needed to make the Apps Script check codes too.
//   ALLOWED_DOMAIN   Email domain that may take part. Optional, "equestsolutions.net" if empty.
// When BREVO_API_KEY or OTP_FROM_EMAIL is empty, codes are off and the quiz works without them.
//
// Nothing is stored: the code is folded into a signed "challenge" that goes back to the browser,
// and a correct code earns a signed pass that the Apps Script can check with the same OTP_SECRET.
import crypto from "node:crypto";

export const CODE_MINUTES = 10; // how long a code works
export const PASS_HOURS = 24; // how long a confirmed email stays confirmed
const MAX_TRIES = 5; // wrong codes per challenge (best effort, see below)
const MAX_SENDS = 3; // codes per email per CODE_MINUTES (best effort, see below)

export function settings(env = process.env) {
  const apiKey = String(env.BREVO_API_KEY || "").trim();
  const from = String(env.OTP_FROM_EMAIL || "").trim();
  const ownSecret = String(env.OTP_SECRET || "").trim();
  return {
    enabled: !!(apiKey && from),
    apiKey,
    from,
    fromName: String(env.OTP_FROM_NAME || "").trim() || "AI Vibe Check",
    // Without OTP_SECRET the site still checks codes, using a secret made from the API key.
    secret: ownSecret || (apiKey ? crypto.createHash("sha256").update("aivc-otp|" + apiKey).digest("hex") : ""),
    domain: String(env.ALLOWED_DOMAIN || "equestsolutions.net").trim().toLowerCase(),
  };
}

const b64 = (s) => Buffer.from(s, "utf8").toString("base64url");
const unb64 = (s) => Buffer.from(String(s), "base64url").toString("utf8");
const hmac = (secret, text) => crypto.createHmac("sha256", secret).update(text, "utf8").digest("base64url");
function same(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

const normalizeEmail = (v) => String(v ?? "").trim().toLowerCase();
const tidyName = (v) => String(v ?? "").replace(/\s+/g, " ").trim();
function checkPerson(cfg, rawEmail, rawName) {
  const email = normalizeEmail(rawEmail);
  if (email.length > 254 || !/^[a-z0-9._%+'-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(email)) return { error: "bad_email" };
  if (cfg.domain && email.split("@")[1] !== cfg.domain) return { error: "wrong_domain" };
  const name = tidyName(rawName);
  if (name.length < 2 || name.length > 80) return { error: "bad_name" };
  return { email, name };
}

// The pass that the browser sends to the Apps Script: "<payload>.<signature>".
export function makePass(secret, email, now = Date.now()) {
  const body = b64(JSON.stringify({ e: email, x: now + PASS_HOURS * 3600e3 }));
  return { token: `${body}.${hmac(secret, "session|" + body)}`, expiresAt: now + PASS_HOURS * 3600e3 };
}
export function readPass(secret, token, now = Date.now()) {
  const [body, sig] = String(token || "").split(".");
  if (!body || !sig || !same(sig, hmac(secret, "session|" + body))) return null;
  try {
    const data = JSON.parse(unb64(body));
    return Number(data.x) > now ? { email: data.e, expiresAt: Number(data.x) } : null;
  } catch {
    return null;
  }
}

// Best-effort limits. They live in the memory of one running copy of the function, so a
// determined person spreading requests over many copies can get past them.
const tries = new Map();
const sends = new Map();
function tidyLimits(now) {
  for (const [k, v] of tries) if (v.until < now) tries.delete(k);
  for (const [k, v] of sends) {
    const recent = v.filter((t) => t > now - CODE_MINUTES * 60e3);
    recent.length ? sends.set(k, recent) : sends.delete(k);
  }
}
export function resetLimits() {
  tries.clear();
  sends.clear();
}

async function sendEmail(cfg, to, code, fetchImpl) {
  const text = `Your AI Vibe Check code is ${code}\n\nIt works for ${CODE_MINUTES} minutes. If you didn't ask for it, you can ignore this email.`;
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;color:#222">
<p>Hi ${to.name.replace(/[<>&"]/g, "")},</p>
<p>Your AI Vibe Check code is:</p>
<p style="font-size:28px;font-weight:bold;letter-spacing:6px">${code}</p>
<p>It works for ${CODE_MINUTES} minutes. If you didn't ask for it, you can ignore this email.</p></div>`;
  const res = await fetchImpl("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": cfg.apiKey, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      sender: { email: cfg.from, name: cfg.fromName },
      to: [{ email: to.email, name: to.name }],
      subject: `Your AI Vibe Check code: ${code}`,
      htmlContent: html,
      textContent: text,
    }),
  });
  if (!res.ok) {
    let detail = "";
    try {
      detail = (await res.text()).slice(0, 300);
    } catch {}
    console.error(`Brevo refused the email (${res.status}): ${detail}`);
    return false;
  }
  return true;
}

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

// Kept separate from the Netlify wrapper so the tests can pass their own settings and fetch.
export async function handle(req, { env = process.env, fetchImpl = fetch, now = Date.now() } = {}) {
  const cfg = settings(env);
  if (req.method === "GET") return json({ ok: true, enabled: cfg.enabled });
  if (req.method !== "POST") return json({ ok: false, error: "bad_request" }, 405);
  if (!cfg.enabled) return json({ ok: false, error: "otp_off" });

  let body;
  try {
    body = await req.json();
  } catch {
    return json({ ok: false, error: "bad_request" }, 400);
  }
  tidyLimits(now);
  const who = checkPerson(cfg, body.email, body.name || "Someone");
  if (who.error) return json({ ok: false, error: who.error });

  if (body.action === "send") {
    const name = checkPerson(cfg, body.email, body.name);
    if (name.error) return json({ ok: false, error: name.error });
    const recent = sends.get(who.email) || [];
    if (recent.length >= MAX_SENDS) return json({ ok: false, error: "too_many_codes" });
    const code = String(crypto.randomInt(0, 1e6)).padStart(6, "0");
    const until = now + CODE_MINUTES * 60e3;
    const head = b64(JSON.stringify({ e: who.email, x: until, n: crypto.randomBytes(9).toString("base64url") }));
    const challenge = `${head}.${hmac(cfg.secret, "otp|" + head + "|" + code)}`;
    const sent = await sendEmail(cfg, name, code, fetchImpl).catch((err) => {
      console.error("Brevo could not be reached:", err && err.message);
      return false;
    });
    if (!sent) return json({ ok: false, error: "send_failed" });
    sends.set(who.email, [...recent, now]);
    return json({ ok: true, challenge, expiresAt: until });
  }

  if (body.action === "verify") {
    const [head, sig] = String(body.challenge || "").split(".");
    let data;
    try {
      data = JSON.parse(unb64(head));
    } catch {
      return json({ ok: false, error: "bad_challenge" });
    }
    if (!sig || data.e !== who.email) return json({ ok: false, error: "bad_challenge" });
    if (!(Number(data.x) > now)) return json({ ok: false, error: "code_expired" });
    const count = tries.get(head) || { n: 0, until: Number(data.x) };
    if (count.n >= MAX_TRIES) return json({ ok: false, error: "too_many_tries" });
    const code = String(body.code || "").replace(/\D/g, "");
    if (code.length !== 6 || !same(sig, hmac(cfg.secret, "otp|" + head + "|" + code))) {
      count.n += 1;
      tries.set(head, count);
      return json({ ok: false, error: count.n >= MAX_TRIES ? "too_many_tries" : "wrong_code" });
    }
    tries.set(head, { n: MAX_TRIES, until: Number(data.x) }); // a code works once
    return json({ ok: true, ...makePass(cfg.secret, who.email, now) });
  }

  return json({ ok: false, error: "bad_request" }, 400);
}

export default (req) => handle(req);

export const config = { path: "/api/otp" };
