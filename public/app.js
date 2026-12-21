// AI Vibe Check: the quiz app. Plain JavaScript, no build step.
import { SECTIONS, ROLE_TRACKS, visibleQuestions, trackForRole, TRACK_NAMES, questionById, estimateSeconds } from "./questions.js";
import { computeResult, validateAnswer, cleanAnswers, answersForSheet, firstProblem, WEIGHTS, promptStars, PROMPT_MIN, FOLLOWUP_MIN } from "./scoring.js";
import { orderQuestions, orderOptions, orderCards, newSeed } from "./shuffle.js";

const VERSION = "3.1.1";
const CFG = Object.assign(
  {
    ALLOWED_DOMAIN: "",
    APPS_SCRIPT_URL: "",
    REVEAL_ANSWERS: true,
    TITLE: "AI Vibe Check",
    MAX_WARNINGS: 3, // warnings before the quiz restarts on the next leave
    LEAVE_GRACE_MS: 1000, // ignore blips shorter than this
    BLOCK_PASTE: true,
    FAST_ANIMATIONS: false, // shortens the pretend AI replies (used by the automated tests)
    OTP_URL: "/api/otp", // the Netlify function that emails sign-in codes (off unless Brevo is set up)
  },
  window.SURVEY_CONFIG || {}
);

const isPlaceholder = (v) => !v || /PASTE_YOUR/i.test(v);
const params = new URLSearchParams(location.search);
const DEMO = params.has("demo") || isPlaceholder(CFG.APPS_SCRIPT_URL);

const $app = document.getElementById("app");
const $who = document.getElementById("who");
const $progressWrap = document.getElementById("progress-wrap");
const $progressFill = document.getElementById("progress-fill");
const $progressSection = document.getElementById("progress-section");
const $progressCount = document.getElementById("progress-count");

const state = {
  user: null, // { email, name } as typed on the welcome screen
  draft: null,
  screen: "loading",
  flipped: false,
  busy: false,
  anim: null, // the pretend AI reply that is playing right now
  otp: { enabled: false, pending: null }, // email codes: on when the Netlify function says so
};

// ---------- small helpers ----------
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const firstName = () => (state.user && state.user.name ? state.user.name.split(" ")[0] : "there");
const CHEERS = ["Nice one!", "Love it.", "Great pick.", "Onwards!", "You're on a roll.", "Noted!", "Smooth."];
const cheer = () => CHEERS[Math.floor(Math.random() * CHEERS.length)];


// ---------- storage ----------
const storeKey = (kind) => `aivc:v1:${kind}:${state.user ? state.user.email : "anon"}`;
function loadDraft() {
  try {
    return JSON.parse(localStorage.getItem(storeKey("draft")) || "null");
  } catch {
    return null;
  }
}
function saveDraft() {
  if (!state.draft) return;
  try {
    localStorage.setItem(storeKey("draft"), JSON.stringify(state.draft));
  } catch {
    /* storage full or blocked: the quiz still works, it just won't survive a reload */
  }
}
function clearDraft() {
  localStorage.removeItem(storeKey("draft"));
}
function freshDraft(carry = {}) {
  return {
    answers: {},
    step: 0,
    seed: newSeed(),
    locked: {},
    deck: {},
    startedAt: null,
    leaves: carry.leaves || 0,
    leavesSinceRestart: 0,
    restarts: carry.restarts || 0,
    pasteBlocked: carry.pasteBlocked || 0,
    copyBlocked: carry.copyBlocked || 0,
    awayAt: null,
    active: false,
  };
}

// ---------- the list of steps ----------
// Each section starts with a short intro card, then its questions, then a final review step.
function questionOrder() {
  return orderQuestions(visibleQuestions(state.draft.answers), state.draft.seed);
}
function steps() {
  const list = [];
  const qs = questionOrder();
  for (const section of SECTIONS) {
    const inSection = qs.filter((q) => q.section === section.id);
    if (!inSection.length) continue;
    list.push({ kind: "intro", section });
    for (const q of inSection) list.push({ kind: "question", q, section });
  }
  list.push({ kind: "review" });
  return list;
}

// ---------- server ----------
const otpToken = () => (state.user && state.user.otp ? state.user.otp.token : undefined);

async function callServer(payload) {
  const res = await fetch(CFG.APPS_SCRIPT_URL, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" }, // a "simple" request: no CORS preflight
    body: JSON.stringify({ ...payload, otpToken: otpToken() }),
    redirect: "follow",
  });
  if (!res.ok) throw new Error(`Server replied ${res.status}`);
  return res.json();
}

function logEvent(type, detail) {
  if (DEMO || !state.user) return;
  try {
    fetch(CFG.APPS_SCRIPT_URL, {
      method: "POST",
      mode: "no-cors",
      keepalive: true,
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ action: "log", email: state.user.email, name: state.user.name, type, detail, otpToken: otpToken() }),
    }).catch(() => {});
  } catch {
    /* logging is best effort */
  }
}

// ---------- who is taking part ----------
// There is no sign-in: people type their name and work email. The Apps Script checks the
// same rules again and allows one submission per email.
const ME_KEY = "aivc:v1:me";
const normalizeEmail = (v) => String(v ?? "").trim().toLowerCase();
const tidyName = (v) => String(v ?? "").replace(/\s+/g, " ").trim();

function checkPerson(rawName, rawEmail) {
  const name = tidyName(rawName);
  const email = normalizeEmail(rawEmail);
  if (name.length < 2) return { error: "Please type your name.", field: "name" };
  if (name.length > 80) return { error: "That name is a bit long. Please shorten it.", field: "name" };
  if (!/^[a-z0-9._%+'-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(email) || email.length > 254) {
    return { error: "That doesn't look like an email address. Please check it.", field: "email" };
  }
  const domain = (CFG.ALLOWED_DOMAIN || "").trim().toLowerCase();
  if (domain && email.split("@")[1] !== domain) {
    return { error: `Please use your work email, the one ending in @${esc(domain)}.`, field: "email" };
  }
  return { name, email };
}

function rememberMe() {
  try {
    localStorage.setItem(ME_KEY, JSON.stringify(state.user));
  } catch {
    /* storage blocked: they'll just type their details again after a reload */
  }
}
function loadMe() {
  try {
    const me = JSON.parse(localStorage.getItem(ME_KEY) || "null");
    if (!me) return null;
    const ok = checkPerson(me.name, me.email);
    return ok.error ? null : { ...ok, otp: me.otp || null };
  } catch {
    return null;
  }
}

function startAs(person) {
  if (state.otp.enabled && !passIsGood(person)) return sendCode(person);
  state.user = { name: person.name, email: person.email, otp: state.otp.enabled ? person.otp : null };
  rememberMe();
  renderWho();
  afterSignIn();
}

// ---------- email codes (only when the Netlify function has Brevo details) ----------
const passIsGood = (p) => !!(p && p.otp && p.otp.token && p.otp.email === p.email && p.otp.expiresAt > Date.now() + 60e3);

async function otpCall(body) {
  const res = await fetch(CFG.OTP_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return res.json();
}

async function checkOtpSwitch() {
  if (DEMO) return;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    const res = await fetch(CFG.OTP_URL, { signal: ctrl.signal, cache: "no-store" });
    clearTimeout(timer);
    const data = res.ok ? await res.json() : null;
    state.otp.enabled = !!(data && data.enabled === true);
  } catch {
    state.otp.enabled = false; // no function, or it didn't answer: carry on without codes
  }
}

async function sendCode(person, fromCodeScreen = false) {
  if (!fromCodeScreen) renderLoading("Sending your code…");
  let res;
  try {
    res = await otpCall({ action: "send", email: person.email, name: person.name });
  } catch {
    res = { ok: false, error: "send_failed" };
  }
  if (!res.ok) {
    const msg =
      res.error === "too_many_codes"
        ? "We've sent a few codes already. Please wait 10 minutes, or use the latest code in your inbox."
        : res.error === "wrong_domain"
        ? `Please use your work email, the one ending in @${CFG.ALLOWED_DOMAIN}.`
        : res.error === "bad_email" || res.error === "bad_name"
        ? "Please check your name and email."
        : "We couldn't send your code just now. Please try again in a minute.";
    if (fromCodeScreen && state.otp.pending && res.error === "too_many_codes") return showCodeError(msg);
    return renderSignIn(msg, person);
  }
  state.otp.pending = { person, challenge: res.challenge, sentAt: Date.now() };
  renderCode(fromCodeScreen ? "We sent you a new code." : "");
}

function renderCode(note) {
  state.screen = "code";
  setProgress(false);
  renderWho();
  const p = state.otp.pending.person;
  $app.innerHTML = `
    <section class="card center">
      <span class="big-emoji">📬</span>
      <h2>Check your email</h2>
      <p class="muted">We sent a 6-digit code to <strong>${esc(p.email)}</strong>. It works for 10 minutes.</p>
      <form class="signin-form" id="code-form" novalidate>
        <label class="field"><span>Your code</span>
          <input type="text" id="in-code" name="code" autocomplete="one-time-code" inputmode="numeric" pattern="[0-9]*"
            maxlength="6" placeholder="123456" required /></label>
        <p class="form-error" id="code-error" role="alert">${note ? esc(note) : ""}</p>
        <button class="btn big" type="submit">Confirm</button>
        <p class="hint">No email? Check your spam folder, or
          <button class="link" type="button" data-action="otp-resend">send a new code</button>.
          Not you? <button class="link" type="button" data-action="sign-out">Use another email</button></p>
      </form>
    </section>`;
  document.getElementById("in-code").focus();
}

function showCodeError(msg) {
  const el = document.getElementById("code-error");
  if (el) el.textContent = msg;
}

async function confirmCode(code) {
  const pending = state.otp.pending;
  if (!pending || state.busy) return;
  if (!/^\d{6}$/.test(code)) return showCodeError("The code has 6 digits. Please check it.");
  state.busy = true;
  let res;
  try {
    res = await otpCall({ action: "verify", email: pending.person.email, name: pending.person.name, challenge: pending.challenge, code });
  } catch {
    res = { ok: false, error: "network" };
  }
  state.busy = false;
  if (res.ok) {
    state.otp.pending = null;
    state.user = { name: pending.person.name, email: pending.person.email, otp: { token: res.token, email: pending.person.email, expiresAt: res.expiresAt } };
    rememberMe();
    renderWho();
    return afterSignIn();
  }
  const msg = {
    wrong_code: "That code doesn't match. Please check the email and try again.",
    code_expired: "That code has expired. Please send a new one.",
    too_many_tries: "Too many tries with that code. Please send a new one.",
    bad_challenge: "Something went wrong with that code. Please send a new one.",
  }[res.error] || "We couldn't check your code just now. Please try again.";
  showCodeError(msg);
  const input = document.getElementById("in-code");
  if (input) {
    input.select();
    input.focus();
  }
}

function resendCode() {
  const pending = state.otp.pending;
  if (!pending) return;
  const wait = Math.ceil((pending.sentAt + 30e3 - Date.now()) / 1000);
  if (wait > 0) return showCodeError(`You can ask for a new code in ${wait} second${wait === 1 ? "" : "s"}.`);
  sendCode(pending.person, true);
}

async function afterSignIn() {
  if (localStorage.getItem(storeKey("done"))) return renderAlready();
  renderLoading("Checking your spot…");
  if (!DEMO) {
    try {
      const res = await callServer({ action: "status", email: state.user.email, name: state.user.name });
      if (!res.ok) return handleServerError(res.error);
      if (res.submitted) {
        localStorage.setItem(storeKey("done"), "1");
        return renderAlready();
      }
    } catch {
      return renderError("We couldn't reach the survey server. Check your connection and try again.", false, afterSignIn);
    }
  }
  state.draft = loadDraft() || freshDraft();
  if (state.draft.awayAt && state.draft.active) {
    // They left (or closed the page) mid-quiz and came back.
    const away = Date.now() - state.draft.awayAt;
    state.draft.awayAt = null;
    if (away >= CFG.LEAVE_GRACE_MS) return registerLeave(away, true);
  }
  render();
}

function signOut() {
  localStorage.removeItem(ME_KEY);
  state.otp.pending = null;
  state.user = null;
  state.draft = null;
  renderWho();
  renderSignIn();
}

// ---------- leave detection ----------
const quizActive = () => state.screen === "quiz" && state.draft && state.draft.active;

function markAway() {
  if (!quizActive() || state.draft.awayAt) return;
  state.draft.awayAt = Date.now();
  saveDraft(); // so a refresh or closed tab still counts
}
function markBack() {
  if (!state.draft || !state.draft.awayAt) return;
  const away = Date.now() - state.draft.awayAt;
  state.draft.awayAt = null;
  saveDraft();
  if (!quizActive() || away < CFG.LEAVE_GRACE_MS) return;
  registerLeave(away, false);
}
document.addEventListener("visibilitychange", () => (document.hidden ? markAway() : markBack()));
window.addEventListener("blur", markAway);
window.addEventListener("focus", markBack);
window.addEventListener("pagehide", markAway);

function registerLeave(awayMs, afterReload) {
  const d = state.draft;
  d.leaves += 1;
  d.leavesSinceRestart += 1;
  const seconds = Math.round(awayMs / 1000);
  logEvent("leave", { seconds, afterReload, step: d.step, warning: d.leavesSinceRestart });
  if (d.leavesSinceRestart > CFG.MAX_WARNINGS) {
    state.anim = null;
    state.draft = freshDraft(d);
    state.draft.restarts += 1;
    saveDraft();
    logEvent("restart", { restarts: state.draft.restarts });
    render();
    showModal({
      emoji: "🔁",
      title: "Back to the start",
      body: `You left the quiz ${CFG.MAX_WARNINGS + 1} times, so it starts again from the top with fresh questions. Stay on this tab this time and you'll fly through it.`,
      button: "Start again",
    });
    return;
  }
  saveDraft();
  render();
  const left = CFG.MAX_WARNINGS - d.leavesSinceRestart;
  showModal({
    emoji: "👀",
    title: `Warning ${d.leavesSinceRestart} of ${CFG.MAX_WARNINGS}`,
    body:
      `Looks like you left the quiz${afterReload ? " or reloaded the page" : ""} for about ${seconds} second${seconds === 1 ? "" : "s"}. ` +
      `Please stay on this tab until you're done. ` +
      (left > 0
        ? `${left} more ${left === 1 ? "time" : "times"} and you'll still get a warning, after that the quiz restarts from the beginning.`
        : `Next time you leave, the quiz restarts from the beginning.`),
    button: "Got it, I'm back",
  });
}

function showModal({ emoji, title, body, button }) {
  closeModal();
  const wrap = document.createElement("div");
  wrap.className = "modal-backdrop";
  wrap.id = "modal";
  wrap.setAttribute("role", "dialog");
  wrap.setAttribute("aria-modal", "true");
  wrap.innerHTML = `<div class="modal card center"><span class="big-emoji">${emoji}</span><h2>${esc(title)}</h2>
    <p class="muted">${esc(body)}</p><button class="btn" data-action="close-modal">${esc(button)}</button></div>`;
  document.body.appendChild(wrap);
  wrap.querySelector("button").focus();
}
function closeModal() {
  const m = document.getElementById("modal");
  if (m) m.remove();
}

// Copy and paste guards (only while the quiz is running).
document.addEventListener("copy", (e) => {
  if (!quizActive()) return;
  e.preventDefault();
  state.draft.copyBlocked += 1;
  saveDraft();
  toast("Copying is turned off during the quiz.");
});
document.addEventListener("paste", (e) => {
  if (!quizActive() || !CFG.BLOCK_PASTE) return;
  e.preventDefault();
  state.draft.pasteBlocked += 1;
  saveDraft();
  toast("Pasting is turned off. Your own words, please!");
});
document.addEventListener("contextmenu", (e) => {
  if (quizActive() && e.target.closest(".card")) e.preventDefault();
});

let toastTimer;
function toast(msg) {
  let t = document.getElementById("toast");
  if (!t) {
    t = document.createElement("div");
    t.id = "toast";
    t.className = "toast";
    document.body.appendChild(t);
  }
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 2600);
}

// ---------- rendering ----------
function renderWho() {
  if (!state.user) {
    $who.innerHTML = "";
    return;
  }
  $who.innerHTML = `<span class="who-name">${esc(state.user.name)}</span>${
    state.screen === "result" ? "" : `<button class="link" data-action="sign-out">Not you?</button>`
  }`;
}

function setProgress(show) {
  $progressWrap.hidden = !show;
  if (!show) return;
  const qs = questionOrder();
  const answered = qs.filter((q) => !validateAnswer(q, state.draft.answers[q.id]) && state.draft.answers[q.id] !== undefined).length;
  const s = steps()[state.draft.step];
  $progressFill.style.width = `${Math.round((answered / qs.length) * 100)}%`;
  $progressSection.textContent = s && s.section ? `${s.section.emoji} ${s.section.title}` : "✅ Final check";
  $progressCount.textContent = `${answered} of ${qs.length} answered`;
}

function renderLoading(msg) {
  state.screen = "loading";
  setProgress(false);
  $app.innerHTML = `<section class="card center"><div class="spinner"></div><p class="muted">${esc(msg)}</p></section>`;
}

function renderSignIn(message, prefill = {}) {
  state.screen = "signin";
  setProgress(false);
  renderWho();
  const domain = (CFG.ALLOWED_DOMAIN || "").trim().toLowerCase();
  $app.innerHTML = `
    <section class="card center">
      <span class="big-emoji">🤖</span>
      <div class="kicker">Team challenge</div>
      <h1><span class="gradient-text">${esc(CFG.TITLE)}</span></h1>
      <p class="muted">How AI-savvy are you, really? Flashcards, prompt challenges and a few quick questions,
        then you get your very own AI vibe.</p>
      <div class="pills"><span class="pill">⏱️ About ${esc(minutesRange().replace(/^about /, ""))} minutes</span><span class="pill">🃏 Flashcards</span><span class="pill">✍️ Prompt challenges</span><span class="pill">🏅 Your AI vibe</span></div>
      <form class="signin-form" id="signin-form" novalidate>
        <label class="field"><span>Your name</span>
          <input type="text" id="in-name" name="name" autocomplete="name" maxlength="80" value="${esc(prefill.name || "")}" required /></label>
        <label class="field"><span>Work email</span>
          <input type="email" id="in-email" name="email" autocomplete="email" inputmode="email" autocapitalize="off" spellcheck="false"
            maxlength="254" placeholder="${domain ? `you@${esc(domain)}` : "you@company.com"}" value="${esc(prefill.email || "")}" required /></label>
        <p class="form-error" id="signin-error" role="alert">${message ? esc(message) : ""}</p>
        <button class="btn big" type="submit">Let's go</button>
        <p class="hint">${
          DEMO
            ? "Demo mode: nothing is saved to the Sheet."
            : `Use your ${domain ? `@${esc(domain)} ` : ""}work email. Everyone can take part once.${
                state.otp.enabled ? " We'll email you a code to confirm it's you." : ""
              }`
        }</p>
      </form>
    </section>`;
}

function renderAlready() {
  state.screen = "already";
  setProgress(false);
  renderWho();
  $app.innerHTML = `
    <section class="card center">
      <span class="big-emoji">🎉</span>
      <h2>You've already done it, ${esc(firstName())}!</h2>
      <p class="muted">Your answers are in and locked, so there's nothing more to do. Thanks for taking part.</p>
      <div class="nav" style="justify-content:center">
        <button class="btn ghost" data-action="sign-out">Not ${esc(firstName())}? Use another email</button>
      </div>
    </section>`;
}

function renderError(msg, offerSwitch, retry) {
  state.screen = "error";
  setProgress(false);
  $app.innerHTML = `
    <section class="card center">
      <span class="big-emoji">😵‍💫</span>
      <h2>Hmm, something's off</h2>
      <p class="muted">${msg}</p>
      <div class="nav" style="justify-content:center">
        ${retry ? `<button class="btn" data-action="retry">Try again</button>` : ""}
        ${offerSwitch ? `<button class="btn ghost" data-action="sign-out">Use another email</button>` : ""}
      </div>
    </section>`;
  state.retry = retry || null;
}

function render() {
  if (!state.draft) return;
  state.screen = "quiz";
  renderWho();
  if (!state.draft.active) return renderWelcome();
  const list = steps();
  if (state.draft.step >= list.length) state.draft.step = list.length - 1;
  const s = list[state.draft.step];
  setProgress(true);
  if (s.kind === "intro") renderSectionIntro(s.section, list);
  else if (s.kind === "question") renderQuestion(s.q, list);
  else renderReview(list);
  // Only animate the card in when moving to a new step, not on every click.
  const key = `${state.draft.restarts}:${state.draft.step}`;
  const card = $app.querySelector(".card");
  if (card && key === lastStepKey) card.classList.add("still");
  lastStepKey = key;
}
let lastStepKey = "";

// Typical time, worked out from the question bank, across all the team sets.
function minutesRange() {
  const per = [...new Set(Object.values(ROLE_TRACKS))].map((track) => {
    const role = Object.keys(ROLE_TRACKS).find((r) => ROLE_TRACKS[r] === track);
    return Math.round(estimateSeconds(visibleQuestions({ role })) / 60);
  });
  const lo = Math.min(...per);
  const hi = Math.max(...per);
  return lo === hi ? `about ${lo}` : `${lo} to ${hi}`;
}

function renderWelcome() {
  setProgress(false);
  const d = state.draft;
  const resumed = d.restarts > 0;
  $app.innerHTML = `
    <section class="card center">
      <span class="big-emoji">👋</span>
      <h1>Hey ${esc(firstName())}!</h1>
      <p class="muted">Ready to find your AI vibe? A few ground rules before we start:</p>
      <div class="rules">
        <div class="rule"><span>⏱️</span><div><strong>No timer.</strong> Take your time. Most people finish in ${minutesRange()} minutes.</div></div>
        <div class="rule"><span>✍️</span><div><strong>Prompt challenges.</strong> A few times you'll write the prompt you'd really use. Any language is fine, Hindi and Gujarati included.</div></div>
        <div class="rule"><span>🙈</span><div><strong>Stay on this tab.</strong> Switching tabs, apps or windows counts as leaving. You get ${CFG.MAX_WARNINGS} warnings, then the quiz restarts from the beginning.</div></div>
        <div class="rule"><span>🧠</span><div><strong>No looking things up.</strong> Your first instinct is the fun part. Copy and paste are off.</div></div>
        <div class="rule"><span>🔒</span><div><strong>One go only.</strong> Once you submit, your answers are saved with your work account and can't be changed.</div></div>
      </div>
      ${resumed ? `<p class="hint">This is restart number ${d.restarts}.</p>` : ""}
      <button class="btn big" data-action="begin">Let's go 🚀</button>
    </section>`;
}

function renderSectionIntro(section, list) {
  const idx = SECTIONS.findIndex((s) => s.id === section.id);
  const count = list.filter((s) => s.kind === "question" && s.section.id === section.id).length;
  const visible = SECTIONS.filter((s) => list.some((x) => x.section && x.section.id === s.id));
  $app.innerHTML = `
    <section class="card center section-intro">
      <div class="kicker">Part ${visible.findIndex((s) => s.id === section.id) + 1} of ${visible.length}</div>
      <span class="big-emoji">${section.emoji}</span>
      <h2>${esc(section.title)}</h2>
      <p class="muted">${esc(section.blurb)} ${count} question${count === 1 ? "" : "s"}.</p>
      <div class="section-steps">${visible
        .map((s) => {
          const i = SECTIONS.indexOf(s);
          return `<span class="${i < idx ? "done" : i === idx ? "current" : ""}">${s.emoji} ${esc(s.title)}</span>`;
        })
        .join("")}</div>
      <div class="nav">
        ${state.draft.step > 0 ? `<button class="btn ghost" data-action="back">← Back</button>` : "<span></span>"}
        <button class="btn" data-action="next">Let's do it →</button>
      </div>
    </section>`;
}

function questionHeader(q, list) {
  const qNumber = list.filter((s) => s.kind === "question").findIndex((s) => s.q.id === q.id) + 1;
  const typeLabel = {
    single: "Pick one",
    mcq: q.layout === "battle" ? "Prompt battle" : "Quick quiz",
    checkbox: "Pick all that apply",
    scale: "Rate it",
    flashcards: "Flashcards",
    short: "Short answer",
    long: "In your own words",
    scenario: "Prompt challenge",
  }[q.type];
  return `<div class="q-meta"><span class="q-tag">${typeLabel}</span>${q.required ? "" : `<span class="q-tag optional">Optional</span>`}
    <span class="hint">Q${qNumber}</span></div><h2 class="q-text">${esc(q.text)}</h2>`;
}

function renderQuestion(q, list) {
  const value = state.draft.answers[q.id];
  let body = "";
  switch (q.type) {
    case "single":
    case "mcq":
      body = q.layout === "battle" ? battleHtml(q, value) : optionsHtml(q, value, false);
      break;
    case "checkbox":
      body = optionsHtml(q, value, true);
      break;
    case "scale":
      body = scaleHtml(q, value);
      break;
    case "flashcards":
      body = flashcardsHtml(q, value || {});
      break;
    case "scenario":
      body = scenarioHtml(q, value);
      break;
    case "short":
      body = `<input type="text" id="text-answer" maxlength="${q.maxLength || 300}" placeholder="${esc(q.placeholder || "Type your answer")}" value="${esc(value || "")}" autocomplete="off" />
        <div class="char-count"><span id="char-count">${(value || "").length}</span> / ${q.maxLength || 300}</div>`;
      break;
    case "long":
      body = `<textarea id="text-answer" maxlength="${q.maxLength || 1500}" placeholder="${esc(q.placeholder || "Type your answer")}">${esc(value || "")}</textarea>
        <div class="char-count"><span id="char-count">${(value || "").length}</span> / ${q.maxLength || 1500}${q.minLength ? ` (at least ${q.minLength})` : ""}</div>`;
      break;
  }
  $app.innerHTML = `
    <section class="card" id="qcard" data-qid="${q.id}">
      ${questionHeader(q, list)}
      ${body}
      ${feedbackHtml(q, value)}
      <div class="error" id="error"></div>
      <div class="nav">
        <button class="btn ghost" data-action="back">← Back</button>
        <span class="hint keyhint">${q.type === "long" || q.type === "scenario" ? "" : "Tip: press Enter for next"}</span>
        <button class="btn" data-action="next">${state.draft.step === list.length - 2 ? "Finish →" : "Next →"}</button>
      </div>
    </section>`;
  const input = document.getElementById("text-answer");
  if (input) {
    input.addEventListener("input", () => {
      state.draft.answers[q.id] = input.value;
      document.getElementById("char-count").textContent = input.value.length;
      saveDraft();
    });
    input.focus();
  }
  if (q.type === "scenario") wireScenario(q);
}

// ---------- prompt challenges ----------
const FOLLOWUP_REPLY =
  "Done! I've reworked the answer with your changes.\n\n(This is a practice run, so the second answer stays secret. Nice move asking for changes in the same chat instead of starting over.)";

function weakReply(q) {
  return `I can help with that! To get it right, could you tell me a bit more?\n\n${(q.asks || [])
    .map((a) => `• ${a}`)
    .join("\n")}\n\nOr I can make some guesses and give you a general answer.`;
}
function replyFor(q, v) {
  return promptStars(q, v.prompt) <= 2 ? weakReply(q) : q.reply;
}
function starsLine(stars) {
  const tip =
    stars <= 2
      ? "The AI had to guess. Context, the format you want and an example get a far better first answer."
      : stars < 5
      ? "Nice! Adding an example, a format or how to check the result could make it even sharper."
      : "Superb prompt. The AI had everything it needed.";
  return `<div class="stars" aria-label="Prompt power ${stars} out of 5"><span class="stars-label">Prompt power</span><span class="stars-row">${"★".repeat(
    stars
  )}<span class="off">${"★".repeat(5 - stars)}</span></span><span class="small muted">${esc(tip)}</span></div>`;
}
function thinkingHtml(q) {
  const speed = CFG.FAST_ANIMATIONS ? 0.1 : 1;
  const stepsHtml = (q.thinking || ["Thinking"])
    .map((t, i) => `<li style="animation-delay:${(i * 0.7 * speed).toFixed(2)}s">${esc(t)}…</li>`)
    .join("");
  return `<div class="bubble ai thinking" data-action="sc-skip" title="Tap to skip"><div class="dots"><span></span><span></span><span></span></div><ul>${stepsHtml}</ul></div>`;
}
function aiBubble(text, typing) {
  return typing
    ? `<div class="bubble ai" data-action="sc-skip" title="Tap to skip"><span id="sc-typing"></span><span class="caret"></span></div>`
    : `<div class="bubble ai">${esc(text)}</div>`;
}

function scenarioHtml(q, value) {
  const v = value && typeof value === "object" ? value : {};
  const anim = state.anim && state.anim.qid === q.id ? state.anim : null;
  let html = `<div class="scenario">
    <div class="sc-situation"><span class="sc-label">The situation</span><p>${esc(q.situation)}</p>
      <span class="sc-tool">💻 You're typing into: ${esc(q.tool)}</span></div>`;
  if (!v.sent) {
    const len = String(v.prompt || "").length;
    return `${html}
      <div class="compose">
        <textarea id="sc-prompt" maxlength="2000" placeholder="${esc(q.placeholder || "Write your prompt")}">${esc(v.prompt || "")}</textarea>
        <div class="compose-row"><span class="char-count"><span id="sc-count">${len}</span> characters (at least ${PROMPT_MIN})</span>
          <button class="btn send" data-action="sc-send">Send to AI ➤</button></div>
      </div></div>`;
  }
  html += `<div class="chat"><div class="bubble me">${esc(v.prompt)}</div>`;
  if (anim && anim.which === 1) {
    html += anim.stage === "think" ? thinkingHtml(q) : aiBubble("", true);
    return html + "</div></div>";
  }
  html += aiBubble(replyFor(q, v), false);
  html += starsLine(promptStars(q, v.prompt));
  if (v.followupSent) {
    html += `<div class="bubble me">${esc(v.followup)}</div>`;
    if (anim && anim.which === 2) html += anim.stage === "think" ? thinkingHtml(q) : aiBubble("", true);
    else html += aiBubble(FOLLOWUP_REPLY, false);
    return html + "</div></div>";
  }
  if (v.happy) return html + `<div class="feedback good">👍 You were happy with the first answer.</div></div></div>`;
  const len = String(v.followup || "").length;
  return `${html}</div>
    <div class="compose followup">
      <label class="small muted" for="sc-followup">Not quite right? Send one follow-up, like you would in real life.</label>
      <textarea id="sc-followup" maxlength="1000" placeholder="Tell the AI what to change or add">${esc(v.followup || "")}</textarea>
      <div class="compose-row"><span class="char-count"><span id="sc-fcount">${len}</span> characters</span>
        <span class="compose-actions"><button class="btn ghost" data-action="sc-happy">I'm happy with this 👍</button>
        <button class="btn send" data-action="sc-followup">Send follow-up ➤</button></span></div>
    </div></div>`;
}

function wireScenario(q) {
  const bind = (id, countId, field) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener("input", () => {
      const v = Object.assign({}, state.draft.answers[q.id] || {});
      v[field] = el.value;
      state.draft.answers[q.id] = v;
      document.getElementById(countId).textContent = el.value.length;
      saveDraft();
    });
    return el;
  };
  const p = bind("sc-prompt", "sc-count", "prompt");
  bind("sc-followup", "sc-fcount", "followup");
  if (p) p.focus();
  if (state.anim && state.anim.qid === q.id && state.anim.stage === "type") typeOut();
}

function scenarioError(msg) {
  const box = document.getElementById("error");
  if (box) box.textContent = msg;
  const card = document.getElementById("qcard");
  if (card) {
    card.classList.remove("shake", "still");
    void card.offsetWidth;
    card.classList.add("shake");
  }
}

function playReply(q, which) {
  const token = {};
  const v = state.draft.answers[q.id];
  const full = which === 1 ? replyFor(q, v) : FOLLOWUP_REPLY;
  state.anim = { qid: q.id, which, stage: "think", token, full, shown: 0 };
  render();
  const speed = CFG.FAST_ANIMATIONS ? 0.1 : 1;
  setTimeout(() => {
    if (!state.anim || state.anim.token !== token) return;
    state.anim.stage = "type";
    render();
  }, Math.round(((q.thinking || [1]).length * 700 + 400) * speed));
}

// Types the reply out a few letters at a time. Survives re-renders by remembering progress.
function typeOut() {
  const a = state.anim;
  if (!a || a.typing) return;
  a.typing = true;
  const speed = CFG.FAST_ANIMATIONS ? 0.1 : 1;
  const tick = () => {
    if (state.anim !== a) return;
    const el = document.getElementById("sc-typing");
    if (!el || a.skip) a.shown = a.full.length;
    else a.shown = Math.min(a.full.length, a.shown + 3);
    if (el) el.textContent = a.full.slice(0, a.shown);
    if (a.shown < a.full.length) setTimeout(tick, Math.max(1, Math.round(16 * speed)));
    else {
      state.anim = null;
      if (state.screen === "quiz" && state.draft && state.draft.active) render();
    }
  };
  tick();
}

function scenarioAction(kind) {
  const s = currentStep();
  if (!s || s.kind !== "question" || s.q.type !== "scenario") return;
  const q = s.q;
  const v = Object.assign({}, state.draft.answers[q.id] || {});
  if (kind === "send") {
    if (v.sent) return;
    if (String(v.prompt || "").trim().length < PROMPT_MIN) return scenarioError(`Write a bit more first: at least ${PROMPT_MIN} characters.`);
    v.prompt = String(v.prompt).trim();
    v.sent = true;
    state.draft.answers[q.id] = v;
    saveDraft();
    playReply(q, 1);
  } else if (kind === "followup") {
    if (!v.sent || v.followupSent || v.happy) return;
    if (String(v.followup || "").trim().length < FOLLOWUP_MIN) return scenarioError(`Your follow-up needs at least ${FOLLOWUP_MIN} characters, or tap "I'm happy with this".`);
    v.followup = String(v.followup).trim();
    v.followupSent = true;
    state.draft.answers[q.id] = v;
    saveDraft();
    playReply(q, 2);
  } else if (kind === "happy") {
    if (!v.sent || v.followupSent) return;
    v.happy = true;
    v.followup = "";
    state.draft.answers[q.id] = v;
    saveDraft();
    render();
  } else if (kind === "skip") {
    if (!state.anim) return;
    if (state.anim.stage === "think") {
      state.anim.stage = "type";
      state.anim.skip = true;
      render();
    } else state.anim.skip = true;
  }
}

const KEYS = "123456789ABCDEFGHIJKLMNOP";

function optionsHtml(q, value, multi) {
  const selected = multi ? new Set(Array.isArray(value) ? value : []) : new Set(value ? [value] : []);
  const opts = orderOptions(q, state.draft.seed);
  const locked = q.type === "mcq" && CFG.REVEAL_ANSWERS && state.draft.locked[q.id];
  const cls = opts.length > 6 ? "options two-col" : "options";
  return `<div class="${cls}" role="${multi ? "group" : "radiogroup"}">${opts
    .map((o, i) => {
      let c = "option";
      if (selected.has(o.value)) c += " selected";
      if (locked) {
        c += " locked";
        if (o.correct) c += " correct";
        else if (selected.has(o.value)) c += " wrong";
      }
      return `<button class="${c}" data-action="pick" data-value="${esc(o.value)}" role="${multi ? "checkbox" : "radio"}" aria-checked="${selected.has(
        o.value
      )}"><span class="key">${KEYS[i]}</span><span class="label">${esc(o.label)}</span><span class="check">✓</span></button>`;
    })
    .join("")}</div>`;
}

function battleHtml(q, value) {
  const opts = orderOptions(q, state.draft.seed);
  const locked = CFG.REVEAL_ANSWERS && state.draft.locked[q.id];
  const card = (o, i) => {
    let c = "option";
    if (value === o.value) c += " selected";
    if (locked) {
      c += " locked";
      if (o.correct) c += " correct";
      else if (value === o.value) c += " wrong";
    }
    return `<button class="${c}" data-action="pick" data-value="${esc(o.value)}" role="radio" aria-checked="${value === o.value}">
      <span class="key">Prompt ${"AB"[i]}</span><span class="label">${esc(o.label)}</span></button>`;
  };
  return `<div class="battle">${card(opts[0], 0)}<div class="vs">VS</div>${card(opts[1], 1)}</div>`;
}

function feedbackHtml(q, value) {
  if (q.type !== "mcq" || !CFG.REVEAL_ANSWERS || !state.draft.locked[q.id]) return "";
  const pick = q.options.find((o) => o.value === value);
  if (pick && pick.correct) return `<div class="feedback good">✅ ${cheer()} That's the one.</div>`;
  const right = q.options.find((o) => o.correct);
  return `<div class="feedback bad">🙃 Not quite. The best answer is: <strong>${esc(right.label)}</strong></div>`;
}

const FACES = ["😬", "😕", "😐", "🙂", "😎"];
function scaleHtml(q, value) {
  return `<div class="scale options" role="radiogroup">${[1, 2, 3, 4, 5]
    .map(
      (n) => `<button class="option ${Number(value) === n ? "selected" : ""}" data-action="pick" data-value="${n}" role="radio" aria-checked="${
        Number(value) === n
      }"><span class="face">${FACES[n - 1]}</span><span>${n}</span></button>`
    )
    .join("")}</div><div class="scale-labels"><span>${esc(q.lowLabel || "Low")}</span><span>${esc(q.highLabel || "High")}</span></div>`;
}

const RATINGS = [
  { value: "know", label: "Know it", emo: "😎" },
  { value: "heard", label: "Heard of it", emo: "🤔" },
  { value: "new", label: "New to me", emo: "🆕" },
];
function flashcardsHtml(q, ratings) {
  const cards = orderCards(q, state.draft.seed);
  let i = state.draft.deck[q.id] || 0;
  if (i >= cards.length) i = cards.length - 1;
  const card = cards[i];
  const rated = ratings[card.id];
  const allDone = cards.every((c) => ratings[c.id]);
  const dots = cards
    .map((c, j) => `<span class="${j === i ? "current" : ratings[c.id] ? "done" : ""}"></span>`)
    .join("");
  return `
    <div class="deck-progress">${dots}</div>
    <div class="flashcard ${rated ? "flipped" : ""}" id="flashcard">
      <div class="flashcard-inner">
        <div class="face-side face-front"><div class="kicker">Card ${i + 1} of ${cards.length}</div><div class="term">${esc(card.term)}</div>
          <p class="small">Do you know this one?</p></div>
        <div class="face-side face-back"><div class="kicker">${esc(card.term)}</div><p>${esc(card.meaning)}</p></div>
      </div>
    </div>
    ${
      rated
        ? `<div class="deck-nav">
             ${i < cards.length - 1 ? `<button class="btn" data-action="next-card">Next card →</button>` : allDone ? `<p class="hint">All cards done! Hit Next to keep going.</p>` : ""}
           </div>`
        : `<div class="rate">${RATINGS.map(
            (r) => `<button class="option" data-action="rate" data-value="${r.value}"><span class="emo">${r.emo}</span><span>${r.label}</span></button>`
          ).join("")}</div>`
    }`;
}

function renderReview(list) {
  const qs = list.filter((s) => s.kind === "question").map((s) => s.q);
  const missing = qs.filter((q) => validateAnswer(q, state.draft.answers[q.id]));
  $app.innerHTML = `
    <section class="card center">
      <span class="big-emoji">🏁</span>
      <h2>That's a wrap, ${esc(firstName())}!</h2>
      ${
        missing.length
          ? `<p class="muted">${missing.length} question${missing.length === 1 ? " still needs" : "s still need"} an answer before you can send.</p>
             <button class="btn" data-action="goto-missing">Take me there</button>`
          : `<p class="muted">Ready to send your answers and see your AI vibe? Once you send them, they're locked in for good.</p>
             <div class="nav" style="justify-content:center">
               <button class="btn ghost" data-action="back">← Back</button>
               <button class="btn big" data-action="submit">Send my answers ✨</button>
             </div>`
      }
    </section>`;
}

function renderResult(result) {
  state.screen = "result";
  setProgress(false);
  renderWho();
  const names = { knowledge: "AI know-how", prompting: "Prompting", usage: "Hands-on use", confidence: "Confidence" };
  $app.innerHTML = `
    <section class="card center">
      <div class="kicker">Your AI vibe</div>
      <span class="big-emoji">${result.level.emoji}</span>
      <h1><span class="gradient-text">${esc(result.level.name)}</span></h1>
      <div class="score-ring" id="ring" style="--p:0"><div class="inner"><div class="num" id="score-num">0</div><div class="small muted">out of 100</div></div></div>
      <p class="muted">${esc(result.level.line)}</p>
      <div class="bars">${Object.keys(WEIGHTS)
        .map(
          (k) => `<div class="bar-row"><span>${names[k]}</span><div class="bar"><i data-w="${result.parts[k]}"></i></div><strong>${result.parts[k]}%</strong></div>`
        )
        .join("")}</div>
      <p class="muted">You got <strong>${result.quiz.correct} of ${result.quiz.total}</strong> quiz questions right. Your answers are saved. Thanks for playing!</p>
    </section>`;
  requestAnimationFrame(() => {
    document.querySelectorAll(".bar > i").forEach((el) => (el.style.width = el.dataset.w + "%"));
    animateNumber(result.score);
    confetti();
  });
}

function animateNumber(target) {
  const ring = document.getElementById("ring");
  const num = document.getElementById("score-num");
  // Read one clock only. The frame time a browser passes to requestAnimationFrame
  // can run far behind performance.now(), which froze the score at 0 (or showed
  // big negative numbers before the clamp).
  const start = performance.now();
  const finish = () => {
    num.textContent = target;
    ring.style.setProperty("--p", target);
  };
  if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return finish();
  (function tick() {
    const t = Math.min(1, Math.max(0, (performance.now() - start) / 1200));
    const v = Math.round(target * (1 - Math.pow(1 - t, 3)));
    num.textContent = v;
    ring.style.setProperty("--p", v);
    if (t < 1) requestAnimationFrame(tick);
  })();
  // Safety net: if frames stall (hidden tab, slow device), still show the real score.
  setTimeout(finish, 1600);
}

function confetti() {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const canvas = document.getElementById("confetti");
  const ctx = canvas.getContext("2d");
  canvas.width = innerWidth;
  canvas.height = innerHeight;
  const colors = ["#8b5cf6", "#22d3ee", "#f472b6", "#fbbf24", "#34d399"];
  const bits = Array.from({ length: 160 }, () => ({
    x: Math.random() * canvas.width,
    y: -20 - Math.random() * canvas.height * 0.5,
    r: 4 + Math.random() * 6,
    c: colors[Math.floor(Math.random() * colors.length)],
    vy: 2 + Math.random() * 4,
    vx: -2 + Math.random() * 4,
    rot: Math.random() * 6,
  }));
  const end = performance.now() + 3500;
  (function frame(now) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const b of bits) {
      b.y += b.vy;
      b.x += b.vx;
      b.rot += 0.1;
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.rotate(b.rot);
      ctx.fillStyle = b.c;
      ctx.fillRect(-b.r / 2, -b.r / 2, b.r, b.r * 0.6);
      ctx.restore();
    }
    if (now < end) requestAnimationFrame(frame);
    else ctx.clearRect(0, 0, canvas.width, canvas.height);
  })(performance.now());
}

// ---------- actions ----------
function currentStep() {
  return steps()[state.draft.step];
}

function go(delta) {
  const list = steps();
  state.draft.step = Math.max(0, Math.min(list.length - 1, state.draft.step + delta));
  state.flipped = false;
  saveDraft();
  render();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function next() {
  const s = currentStep();
  if (s.kind === "question") {
    const err = validateAnswer(s.q, state.draft.answers[s.q.id]);
    if (err) {
      const box = document.getElementById("error");
      if (box) box.textContent = err;
      const card = document.getElementById("qcard");
      if (card) {
        card.classList.remove("shake", "still");
        void card.offsetWidth;
        card.classList.add("shake");
      }
      return;
    }
  }
  go(1);
}

function pick(value) {
  const s = currentStep();
  if (!s || s.kind !== "question") return;
  const q = s.q;
  const a = state.draft.answers;
  if (q.type === "checkbox") {
    const opt = q.options.find((o) => o.value === value);
    let list = Array.isArray(a[q.id]) ? a[q.id].slice() : [];
    if (list.includes(value)) list = list.filter((v) => v !== value);
    else if (opt && opt.none) list = [value];
    else {
      const noneValues = q.options.filter((o) => o.none).map((o) => o.value);
      list = list.filter((v) => !noneValues.includes(v));
      if (q.maxPick && list.length >= q.maxPick) {
        toast(`You can pick up to ${q.maxPick}. Untick one to swap.`);
        return;
      }
      list = list.concat(value);
    }
    a[q.id] = list;
  } else if (q.type === "mcq") {
    if (CFG.REVEAL_ANSWERS && state.draft.locked[q.id]) return;
    a[q.id] = value;
    if (CFG.REVEAL_ANSWERS) state.draft.locked[q.id] = true;
  } else if (q.type === "scale") {
    a[q.id] = Number(value);
  } else {
    const changedRole = q.id === "role" && a.role !== value;
    a[q.id] = value;
    if (changedRole) {
      // Drop answers that belonged to another team's questions.
      const keep = new Set(visibleQuestions(a).map((x) => x.id));
      for (const k of Object.keys(a)) if (!keep.has(k)) delete a[k];
    }
  }
  saveDraft();
  render();
}

function rate(value) {
  const s = currentStep();
  const q = s.q;
  const cards = orderCards(q, state.draft.seed);
  const i = state.draft.deck[q.id] || 0;
  const ratings = Object.assign({}, state.draft.answers[q.id] || {});
  if (ratings[cards[i].id]) return;
  ratings[cards[i].id] = value;
  state.draft.answers[q.id] = ratings;
  saveDraft();
  render();
}

function nextCard() {
  const s = currentStep();
  const q = s.q;
  const cards = orderCards(q, state.draft.seed);
  state.draft.deck[q.id] = Math.min(cards.length - 1, (state.draft.deck[q.id] || 0) + 1);
  saveDraft();
  render();
}

function gotoMissing() {
  const id = firstProblem(state.draft.answers);
  const idx = steps().findIndex((s) => s.kind === "question" && s.q.id === id);
  if (idx >= 0) {
    state.draft.step = idx;
    saveDraft();
    render();
  }
}

async function submit() {
  if (state.busy) return;
  const answers = cleanAnswers(state.draft.answers);
  const problem = firstProblem(answers);
  if (problem) return gotoMissing();

  const result = computeResult(answers);
  const d = state.draft;
  const payload = {
    action: "submit",
    email: state.user.email,
    name: state.user.name,
    clientVersion: VERSION,
    role: answers.role,
    roleLabel: (questionById("role").options.find((o) => o.value === answers.role) || {}).label,
    track: TRACK_NAMES[trackForRole(answers.role)],
    result: { score: result.score, level: result.level.name, parts: result.parts, quizCorrect: result.quiz.correct, quizTotal: result.quiz.total },
    integrity: { leaves: d.leaves, restarts: d.restarts, pasteBlocked: d.pasteBlocked, copyBlocked: d.copyBlocked },
    durationSec: d.startedAt ? Math.round((Date.now() - d.startedAt) / 1000) : null,
    answers,
    readable: answersForSheet(answers),
  };

  state.busy = true;
  d.active = false; // stop leave detection while sending
  renderLoading("Sending your answers…");
  try {
    if (DEMO) {
      console.info("[demo] submission payload", payload);
      window.__lastSubmission = payload;
      await new Promise((r) => setTimeout(r, 600));
    } else {
      const res = await callServer(payload);
      if (!res.ok) {
        d.active = true;
        state.busy = false;
        return handleServerError(res.error);
      }
    }
    localStorage.setItem(storeKey("done"), "1");
    clearDraft();
    state.busy = false;
    renderResult(result);
  } catch {
    d.active = true;
    state.busy = false;
    saveDraft();
    renderError("We couldn't send your answers. They're still saved on this device, so check your connection and try again.", false, () => {
      state.screen = "quiz";
      submit();
    });
  }
}

function handleServerError(code) {
  switch (code) {
    case "otp_required": {
      // The script wants a confirmed email, and this browser has no valid pass for it.
      const person = { name: state.user.name, email: state.user.email };
      if (state.draft) saveDraft();
      if (!state.otp.enabled) {
        return renderError("This survey needs an email code, but codes can't be sent right now. Please try again later.", false, () =>
          checkOtpSwitch().then(() => startAs(person))
        );
      }
      state.user = null;
      localStorage.removeItem(ME_KEY);
      return sendCode(person);
    }
    case "already_submitted":
      localStorage.setItem(storeKey("done"), "1");
      clearDraft();
      return renderAlready();
    case "wrong_domain":
      return renderError(`Only ${esc(CFG.ALLOWED_DOMAIN)} emails can take part. Please use your work email.`, true);
    case "bad_email":
    case "bad_name":
      return renderError("The survey server couldn't accept that name or email. Please check them and try again.", true);
    default:
      return renderError("The survey server had a hiccup. Please try again in a moment.", false, () => {
        state.screen = "quiz";
        state.draft ? submit() : afterSignIn();
      });
  }
}

document.addEventListener("click", onClick);

document.addEventListener("submit", (e) => {
  if (e.target.id !== "signin-form") return;
  e.preventDefault();
  const name = document.getElementById("in-name").value;
  const email = document.getElementById("in-email").value;
  const res = checkPerson(name, email);
  if (res.error) {
    document.getElementById("signin-error").innerHTML = res.error;
    document.getElementById(res.field === "name" ? "in-name" : "in-email").focus();
    return;
  }
  startAs(res);
});

document.addEventListener("submit", (e) => {
  if (e.target.id !== "code-form") return;
  e.preventDefault();
  confirmCode(document.getElementById("in-code").value.replace(/\D/g, ""));
});

function onClick(e) {
  const btn = e.target.closest("[data-action]");
  if (!btn) return;
  const action = btn.dataset.action;
  switch (action) {
    case "begin":
      state.draft.active = true;
      if (!state.draft.startedAt) state.draft.startedAt = Date.now();
      saveDraft();
      render();
      break;
    case "next":
      next();
      break;
    case "back":
      go(-1);
      break;
    case "pick":
      pick(btn.dataset.value);
      break;
    case "rate":
      rate(btn.dataset.value);
      break;
    case "next-card":
      nextCard();
      break;
    case "sc-send":
      scenarioAction("send");
      break;
    case "sc-followup":
      scenarioAction("followup");
      break;
    case "sc-happy":
      scenarioAction("happy");
      break;
    case "sc-skip":
      scenarioAction("skip");
      break;
    case "goto-missing":
      gotoMissing();
      break;
    case "submit":
      submit();
      break;
    case "close-modal":
      closeModal();
      break;
    case "sign-out":
      signOut();
      break;
    case "otp-resend":
      resendCode();
      break;
    case "retry":
      if (state.retry) state.retry();
      break;
  }
}

document.addEventListener("keydown", (e) => {
  if (document.getElementById("modal")) {
    if (e.key === "Enter" || e.key === "Escape") closeModal();
    return;
  }
  if (state.screen !== "quiz" || !state.draft || !state.draft.active) return;
  const tag = (e.target.tagName || "").toLowerCase();
  if (tag === "textarea") return;
  if (e.key === "Enter" && tag !== "button") {
    e.preventDefault();
    next();
    return;
  }
  if (tag === "input") return;
  const s = currentStep();
  if (!s || s.kind !== "question") return;
  const i = KEYS.indexOf(e.key.toUpperCase());
  if (i < 0) return;
  const buttons = [...document.querySelectorAll('#qcard [data-action="pick"], #qcard [data-action="rate"]')];
  if (buttons[i]) buttons[i].click();
});

// ---------- start ----------
document.title = CFG.TITLE;
document.getElementById("brand-title").textContent = CFG.TITLE;
if (DEMO) {
  const banner = document.createElement("div");
  banner.className = "banner";
  banner.textContent = "Demo mode: answers are not sent anywhere.";
  document.querySelector(".topbar").after(banner);
}
checkOtpSwitch().then(() => {
  const me = loadMe();
  if (me) startAs(me);
  else renderSignIn();
});

// Exposed for automated tests only.
window.__aivc = { state, steps, CFG, DEMO };
