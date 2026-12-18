// Email codes: the Netlify function, and the Apps Script check that stops the code being skipped.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { handle, resetLimits, makePass, settings } from "../netlify/functions/otp.mjs";

const require = createRequire(import.meta.url);
const { loadBackend } = require("./gas-harness.cjs");

const ENV = { BREVO_API_KEY: "xkeysib-test", OTP_FROM_EMAIL: "quiz@equestsolutions.net", OTP_SECRET: "a-long-shared-secret-for-tests" };
const ASHA = { email: "asha@equestsolutions.net", name: "Asha Patel" };

// A stand-in for Brevo that remembers what it was asked to send.
function fakeBrevo(status = 201) {
  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ messageId: "x" }), { status });
  };
  const lastCode = () => sent.at(-1).body.textContent.match(/\b(\d{6})\b/)[1];
  return { sent, fetchImpl, lastCode };
}

const post = (body, opts) => handle(new Request("https://site/api/otp", { method: "POST", body: JSON.stringify(body) }), opts).then((r) => r.json());
const get = (opts) => handle(new Request("https://site/api/otp"), opts).then((r) => r.json());

test("codes are off until the Brevo key and sender are both set", async () => {
  resetLimits();
  assert.deepEqual(await get({ env: {} }), { ok: true, enabled: false });
  assert.deepEqual(await get({ env: { BREVO_API_KEY: "k" } }), { ok: true, enabled: false });
  assert.deepEqual(await get({ env: { OTP_FROM_EMAIL: "a@b.c" } }), { ok: true, enabled: false });
  assert.deepEqual(await get({ env: ENV }), { ok: true, enabled: true });
  assert.equal((await post({ action: "send", ...ASHA }, { env: {} })).error, "otp_off");
});

test("sends a 6-digit code through Brevo to the typed email, and never returns the code itself", async () => {
  resetLimits();
  const brevo = fakeBrevo();
  const res = await post({ action: "send", email: " Asha@EquestSolutions.net ", name: "Asha  Patel" }, { env: ENV, fetchImpl: brevo.fetchImpl });
  assert.equal(res.ok, true);
  assert.equal(brevo.sent.length, 1);
  const call = brevo.sent[0];
  assert.equal(call.url, "https://api.brevo.com/v3/smtp/email");
  assert.equal(call.headers["api-key"], "xkeysib-test");
  assert.deepEqual(call.body.sender, { email: "quiz@equestsolutions.net", name: "AI Vibe Check" });
  assert.deepEqual(call.body.to, [{ email: "asha@equestsolutions.net", name: "Asha Patel" }]);
  assert.match(brevo.lastCode(), /^\d{6}$/);
  assert.ok(!JSON.stringify(res).includes(brevo.lastCode()));
});

test("turns away other domains and bad emails without sending anything", async () => {
  resetLimits();
  const brevo = fakeBrevo();
  assert.equal((await post({ action: "send", email: "asha@gmail.com", name: "Asha" }, { env: ENV, fetchImpl: brevo.fetchImpl })).error, "wrong_domain");
  assert.equal((await post({ action: "send", email: "asha", name: "Asha" }, { env: ENV, fetchImpl: brevo.fetchImpl })).error, "bad_email");
  assert.equal((await post({ action: "send", email: ASHA.email, name: "" }, { env: ENV, fetchImpl: brevo.fetchImpl })).error, "bad_name");
  assert.equal(brevo.sent.length, 0);
});

test("says so when Brevo refuses the email", async () => {
  resetLimits();
  const brevo = fakeBrevo(401);
  const origError = console.error;
  console.error = () => {};
  try {
    assert.equal((await post({ action: "send", ...ASHA }, { env: ENV, fetchImpl: brevo.fetchImpl })).error, "send_failed");
  } finally {
    console.error = origError;
  }
});

test("the right code earns a pass; a wrong code, another email or an old code doesn't", async () => {
  resetLimits();
  const brevo = fakeBrevo();
  const now = Date.now();
  const sent = await post({ action: "send", ...ASHA }, { env: ENV, fetchImpl: brevo.fetchImpl, now });
  const code = brevo.lastCode();
  const wrong = code === "000000" ? "111111" : "000000";
  assert.equal((await post({ action: "verify", ...ASHA, challenge: sent.challenge, code: wrong }, { env: ENV, now })).error, "wrong_code");
  assert.equal(
    (await post({ action: "verify", email: "ravi@equestsolutions.net", challenge: sent.challenge, code }, { env: ENV, now })).error,
    "bad_challenge"
  );
  assert.equal((await post({ action: "verify", ...ASHA, challenge: sent.challenge, code }, { env: ENV, now: now + 11 * 60e3 })).error, "code_expired");
  const ok = await post({ action: "verify", ...ASHA, challenge: sent.challenge, code }, { env: ENV, now });
  assert.equal(ok.ok, true);
  assert.ok(ok.token && ok.expiresAt > now);
  assert.equal((await post({ action: "verify", ...ASHA, challenge: sent.challenge, code }, { env: ENV, now })).error, "too_many_tries", "a code works once");
});

test("five wrong codes lock that code, and three codes per email per 10 minutes is the limit", async () => {
  resetLimits();
  const brevo = fakeBrevo();
  const sent = await post({ action: "send", ...ASHA }, { env: ENV, fetchImpl: brevo.fetchImpl });
  const code = brevo.lastCode();
  const wrong = code === "000000" ? "111111" : "000000";
  for (let i = 0; i < 4; i++) assert.equal((await post({ action: "verify", ...ASHA, challenge: sent.challenge, code: wrong }, { env: ENV })).error, "wrong_code");
  assert.equal((await post({ action: "verify", ...ASHA, challenge: sent.challenge, code: wrong }, { env: ENV })).error, "too_many_tries");
  assert.equal((await post({ action: "verify", ...ASHA, challenge: sent.challenge, code }, { env: ENV })).error, "too_many_tries");
  await post({ action: "send", ...ASHA }, { env: ENV, fetchImpl: brevo.fetchImpl });
  await post({ action: "send", ...ASHA }, { env: ENV, fetchImpl: brevo.fetchImpl });
  assert.equal((await post({ action: "send", ...ASHA }, { env: ENV, fetchImpl: brevo.fetchImpl })).error, "too_many_codes");
  assert.equal(brevo.sent.length, 3);
});

test("a challenge signed with another secret is refused", async () => {
  resetLimits();
  const brevo = fakeBrevo();
  const sent = await post({ action: "send", ...ASHA }, { env: { ...ENV, OTP_SECRET: "other" }, fetchImpl: brevo.fetchImpl });
  assert.equal((await post({ action: "verify", ...ASHA, challenge: sent.challenge, code: brevo.lastCode() }, { env: ENV })).error, "wrong_code");
});

test("without OTP_SECRET a secret is made from the API key, so codes still work on the site", async () => {
  resetLimits();
  const env = { BREVO_API_KEY: "xkeysib-test", OTP_FROM_EMAIL: "quiz@equestsolutions.net" };
  assert.ok(settings(env).secret.length >= 32);
  const brevo = fakeBrevo();
  const sent = await post({ action: "send", ...ASHA }, { env, fetchImpl: brevo.fetchImpl });
  assert.equal((await post({ action: "verify", ...ASHA, challenge: sent.challenge, code: brevo.lastCode() }, { env })).ok, true);
});

// ---------- the Apps Script side ----------

test("with no OTP_SECRET in the script, it works exactly as before", () => {
  const be = loadBackend();
  assert.deepEqual(be.post({ action: "status", ...ASHA }), { ok: true, submitted: false });
});

test("with OTP_SECRET in the script, calls without a valid pass are refused, so the code can't be skipped", () => {
  const be = loadBackend({ props: { OTP_SECRET: ENV.OTP_SECRET } });
  assert.equal(be.post({ action: "status", ...ASHA }).error, "otp_required");
  assert.equal(be.post({ action: "submit", ...ASHA, answers: { role: "qa" } }).error, "otp_required");
  assert.equal(be.post({ action: "status", ...ASHA, otpToken: "nonsense" }).error, "otp_required");
  const pass = makePass(ENV.OTP_SECRET, ASHA.email).token;
  assert.equal(be.post({ action: "status", email: "ravi@equestsolutions.net", name: "Ravi", otpToken: pass }).error, "otp_required", "a pass is for one email only");
  assert.equal(be.post({ action: "status", ...ASHA, otpToken: makePass("wrong-secret", ASHA.email).token }).error, "otp_required");
  assert.equal(be.post({ action: "status", ...ASHA, otpToken: makePass(ENV.OTP_SECRET, ASHA.email, Date.now() - 25 * 3600e3).token }).error, "otp_required", "an old pass has expired");
  const [body, sig] = pass.split(".");
  const forged = Buffer.from(JSON.stringify({ e: "ravi@equestsolutions.net", x: Date.now() + 3600e3 })).toString("base64url");
  assert.equal(be.post({ action: "status", email: "ravi@equestsolutions.net", name: "Ravi", otpToken: `${forged}.${sig}` }).error, "otp_required");
  assert.deepEqual(be.post({ action: "status", ...ASHA, otpToken: pass }), { ok: true, submitted: false });
  assert.ok(body);
});

test("a pass from the function's own verify step is accepted by the script, in capitals too", async () => {
  resetLimits();
  const brevo = fakeBrevo();
  const sent = await post({ action: "send", ...ASHA }, { env: ENV, fetchImpl: brevo.fetchImpl });
  const ok = await post({ action: "verify", ...ASHA, challenge: sent.challenge, code: brevo.lastCode() }, { env: ENV });
  const be = loadBackend({ props: { OTP_SECRET: ENV.OTP_SECRET } });
  assert.deepEqual(be.post({ action: "status", email: "ASHA@equestsolutions.net", name: "Asha", otpToken: ok.token }), { ok: true, submitted: false });
});
