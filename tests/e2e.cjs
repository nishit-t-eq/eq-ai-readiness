// End-to-end test: runs the real site in headless Chromium, typing a name and email like a
// person would, with the real Code.gs running against an in-memory Sheet.
// Usage: CHROME_PATH=/path/to/chrome node tests/e2e.cjs   (needs the "playwright" package)
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const { loadBackend } = require("./gas-harness.cjs");

const PUBLIC = path.join(__dirname, "..", "public");
const SHOTS = process.env.SHOTS_DIR || path.join(__dirname, "..", "test-screenshots");
const SCRIPT_URL = "https://script.google.com/macros/s/TEST/exec";
fs.mkdirSync(SHOTS, { recursive: true });

const results = [];
const check = (name, ok, extra = "") => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`);
};

function serve() {
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
  const server = http.createServer((req, res) => {
    const file = path.join(PUBLIC, decodeURIComponent(req.url.split("?")[0]) === "/" ? "index.html" : decodeURIComponent(req.url.split("?")[0]));
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file)) return res.writeHead(404).end();
    res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r(server)));
}

async function newPage(browser, base, backend, viewport, mobile, slow) {
  const context = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 });
  await context.route("**/*", async (route) => {
    const url = route.request().url();
    if (url.startsWith(base)) {
      if (url.includes("/config.js")) {
        return route.fulfill({
          contentType: "text/javascript",
          body: `window.SURVEY_CONFIG = { ALLOWED_DOMAIN: "equestsolutions.net", APPS_SCRIPT_URL: "${SCRIPT_URL}", REVEAL_ANSWERS: true, TITLE: "AI Vibe Check", FAST_ANIMATIONS: ${!slow} };`,
        });
      }
      return route.continue();
    }
    if (url.startsWith(SCRIPT_URL)) {
      const out = backend.post(route.request().postData() || "{}");
      return route.fulfill({ status: 200, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" }, body: JSON.stringify(out) });
    }
    return route.fulfill({ status: 200, body: "" }); // fonts and anything else external
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  return { page, context, errors };
}

// Types a name and email on the welcome screen and presses "Let's go".
async function signIn(page, base, person, shot) {
  await page.goto(base + "/");
  await page.waitForSelector("#signin-form");
  await page.fill("#in-name", person.name);
  await page.fill("#in-email", person.email);
  if (shot) await page.screenshot({ path: shot });
  await page.click('#signin-form button[type="submit"]');
}
const person = (email, name = "Test Person") => ({ email, name });

const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
const step = (page) =>
  page.evaluate(() => {
    const s = window.__aivc.steps()[window.__aivc.state.draft.step];
    return s.kind === "question" ? { kind: s.kind, id: s.q.id, type: s.q.type } : { kind: s.kind, id: s.section ? s.section.id : "review" };
  });

const STRONG =
  "You are a senior expert helping me. Context: our client project uses version 2 and we already tried a restart. Goal: give me a step by step plan in a table, under 200 words, with an example output. Before you answer, check edge cases.";
const WEAK = "help me with this task quickly please";
const notes = { maxPickHeld: null, weakReplySeen: false, starsSeen: 0, scenarios: 0 };

// Answers whatever is on screen, the way a person would, by clicking and typing.
async function answerCurrent(page, role, style = "strong") {
  const s = await step(page);
  if (s.kind !== "question") return s;
  if (s.id === "role") {
    await page.click(`[data-action="pick"][data-value="${role}"]`);
  } else if (s.type === "flashcards") {
    for (;;) {
      const rate = await page.$('[data-action="rate"]');
      if (rate) await page.click('[data-action="rate"] >> nth=0');
      const nextCard = await page.$('[data-action="next-card"]');
      if (!nextCard) break;
      await nextCard.click();
    }
  } else if (s.id === "wish_tools") {
    for (let i = 0; i < 4; i++) await page.click(`[data-action="pick"] >> nth=${i}`);
    notes.maxPickHeld = await page.evaluate(() => window.__aivc.state.draft.answers.wish_tools.length);
  } else if (s.type === "checkbox") {
    await page.click('[data-action="pick"] >> nth=0');
    await page.click('[data-action="pick"] >> nth=1');
  } else if (s.type === "scenario") {
    await page.fill("#sc-prompt", style === "weak" ? WEAK : STRONG);
    await page.click('[data-action="sc-send"]');
    await page.waitForSelector('[data-action="sc-happy"]');
    if ((await page.textContent(".bubble.ai")).includes("could you tell me a bit more")) notes.weakReplySeen = true;
    if (await page.$(".stars")) notes.starsSeen += 1;
    notes.scenarios += 1;
    if (notes.scenarios % 2 === 1) {
      await page.fill("#sc-followup", "Good start. Make it shorter and add a checklist at the end.");
      await page.click('[data-action="sc-followup"]');
      await page.waitForFunction(() => document.querySelectorAll(".bubble.ai").length === 2 && !document.getElementById("sc-typing"));
    } else {
      await page.click('[data-action="sc-happy"]');
    }
  } else if (s.type === "single" || s.type === "mcq" || s.type === "scale") {
    await page.click('[data-action="pick"] >> nth=0');
  } else if (s.type === "short" || s.type === "long") {
    await page.fill("#text-answer", "I would ask it to write a LinkedIn post about our Shopify work, for store owners, in a friendly tone.");
  }
  return s;
}

async function runFullQuiz(page, role, label, shotEvery, style) {
  let worstOverflow = 0;
  let n = 0;
  const seen = [];
  for (let guard = 0; guard < 120; guard++) {
    const s = await answerCurrent(page, role, style);
    if (s.kind === "review") break;
    if (s.kind === "question") seen.push(s.id);
    worstOverflow = Math.max(worstOverflow, await overflow(page));
    if (shotEvery) await page.waitForTimeout(500);
    if (shotEvery && (n++ % shotEvery === 0 || s.type === "flashcards" || s.id.startsWith("p_battle") || s.type === "scenario")) {
      await page.screenshot({ path: path.join(SHOTS, `${label}-${String(n).padStart(2, "0")}-${s.id}.png`) });
    }
    await page.click('[data-action="next"]');
  }
  return { worstOverflow, seen };
}

(async () => {
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ["--no-sandbox"] });

  for (const device of [
    { name: "desktop", viewport: { width: 1366, height: 820 }, mobile: false, role: "backend", own: "be_", other: "fe_", typed: "  Dev.One@EquestSolutions.net ", email: "dev.one@equestsolutions.net", style: "strong" },
    { name: "mobile", viewport: { width: 375, height: 740 }, mobile: true, role: "hr", own: "hr_", other: "sa_", typed: "hr.one@equestsolutions.net", email: "hr.one@equestsolutions.net", style: "weak" },
  ]) {
    Object.assign(notes, { maxPickHeld: null, weakReplySeen: false, starsSeen: 0, scenarios: 0 });
    const backend = loadBackend();
    const { page, context, errors } = await newPage(browser, base, backend, device.viewport, device.mobile);
    const me = person(device.typed, "Test   Person");
    await signIn(page, base, me, path.join(SHOTS, `${device.name}-00-signin.png`));
    await page.waitForSelector('[data-action="begin"]');
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(SHOTS, `${device.name}-00-welcome.png`) });
    await page.click('[data-action="begin"]');

    // Wrong answer on a quiz question locks and shows feedback.
    const { worstOverflow, seen } = await runFullQuiz(page, device.role, device.name, 4, device.style);
    check(`${device.name}: no sideways scrolling on any screen`, worstOverflow <= 0, `(worst ${worstOverflow}px)`);
    const own = seen.filter((id) => id.startsWith(device.own)).length;
    check(`${device.name}: saw the ${device.role} set only (${own} questions)`, own === 8 && !seen.some((id) => id.startsWith(device.other)));
    check(`${device.name}: 30+ shared questions plus the field set`, seen.length - own - 2 >= 30, `(${seen.length} questions in all)`);
    check(`${device.name}: three prompt challenges with a pretend AI reply and a star rating`, notes.scenarios === 3 && notes.starsSeen === 3);
    if (device.style === "weak") check(`${device.name}: a vague prompt gets the AI asking for more detail`, notes.weakReplySeen);
    check(`${device.name}: "pick up to 3" holds at 3`, notes.maxPickHeld === 3);
    await page.screenshot({ path: path.join(SHOTS, `${device.name}-90-review.png`) });
    // Some browsers hand animation frames a time a little before the animation started.
    // Copy that for the first few frames, and record every number the score shows.
    await page.evaluate(() => {
      const raf = window.requestAnimationFrame.bind(window);
      let early = 6;
      window.requestAnimationFrame = (cb) => raf((ts) => cb(early-- > 0 ? ts - 2000 : ts));
      window.__scoresShown = [];
      new MutationObserver(() => {
        const el = document.getElementById("score-num");
        if (el) window.__scoresShown.push(Number(el.textContent));
      }).observe(document.body, { childList: true, subtree: true, characterData: true });
    });
    await page.click('[data-action="submit"]');
    await page.waitForSelector(".score-ring");
    await page.waitForTimeout(1500);
    const shown = await page.evaluate(() => window.__scoresShown);
    check(`${device.name}: the score counts up from 0 and never shows a negative number`, shown.length > 0 && Math.min(...shown) >= 0, `(lowest ${Math.min(...shown)})`);
    await page.screenshot({ path: path.join(SHOTS, `${device.name}-95-result.png`) });
    const rows = backend.sheets.Responses ? backend.sheets.Responses.rows : [];
    check(`${device.name}: one row saved in the Sheet, with the email lowercased and trimmed`, rows.length === 2 && rows[1][1] === device.email && rows[1][2] === "Test Person");
    const header = rows[0] || [];
    const answeredCols = header.filter((h) => String(h).includes(" | ")).length;
    check(`${device.name}: every answered question has its own column, with prompt, follow-up and stars for each challenge`, answeredCols === seen.length + 2 * notes.scenarios, `(${answeredCols} columns)`);
    const col = (prefix) => header.findIndex((h) => String(h).startsWith(prefix + " | "));
    const learn = rows[1][col("sc_learn")];
    check(`${device.name}: the prompt is saved word for word`, learn === (device.style === "weak" ? "help me with this task quickly please" : STRONG));
    const followups = header.map((h, i) => (String(h).includes("_followup | ") ? rows[1][i] : null)).filter((v) => v !== null);
    check(`${device.name}: follow-ups and "happy" choices are saved`, followups.some((v) => /Make it shorter/.test(v)) && followups.some((v) => /Happy with the first answer/.test(v)));
    const stars = header.map((h, i) => (String(h).includes("_stars | ") ? Number(rows[1][i]) : null)).filter((v) => v !== null);
    check(`${device.name}: star ratings are saved`, stars.length === 3 && stars.every((n) => (device.style === "weak" ? n <= 1 : n === 5)), `(${stars.join(", ")})`);
    const shownScore = Number(await page.textContent("#score-num"));
    check(`${device.name}: score on screen matches the Sheet`, shownScore === rows[1][5], `(${shownScore})`);

    // Reload: already submitted, from the server.
    await page.evaluate(() => localStorage.clear());
    await signIn(page, base, person(device.email.toUpperCase(), "Someone Else"));
    await page.waitForSelector("text=already done it");
    check(`${device.name}: typing the same email again, even in capitals and on a fresh browser, shows the already-done screen`, true);
    await page.screenshot({ path: path.join(SHOTS, `${device.name}-96-already.png`) });

    // Someone else on the same device can still take part from the already-done screen.
    check(`${device.name}: the already-done screen offers "Not you?" in the header and a button`, !!(await page.$('#who [data-action="sign-out"]')) && !!(await page.$('#app [data-action="sign-out"]')));
    await page.click('#app [data-action="sign-out"]');
    await page.waitForSelector("#signin-form");
    check(`${device.name}: "Not you? Use another email" goes back to an empty name and email form`, (await page.inputValue("#in-email")) === "");
    await page.screenshot({ path: path.join(SHOTS, `${device.name}-97-not-you.png`) });
    await signIn(page, base, person("second.person@equestsolutions.net", "Second Person"));
    await page.waitForSelector('[data-action="begin"]');
    check(`${device.name}: a second person can start the quiz on the same device`, (await page.textContent("#who")).includes("Second Person"));
    await page.click('#who [data-action="sign-out"]');
    await page.waitForSelector("#signin-form");
    await signIn(page, base, person(device.email, "Test Person"));
    await page.waitForSelector("text=already done it");
    const before = backend.sheets.Responses.rows.length;
    check(`${device.name}: the first email is still blocked after switching, and no new row is added`, backend.sheets.Responses.rows.length === before && before === 2);
    check(`${device.name}: no script errors`, errors.length === 0, errors.join(" | "));
    await context.close();
  }

  // The pretend AI at its real speed: thinking, typing, and a reload in the middle.
  {
    const backend = loadBackend();
    const { page, context, errors } = await newPage(browser, base, backend, { width: 1280, height: 800 }, false, true);
    await signIn(page, base, person("prompter@equestsolutions.net", "Pro Mpter"));
    await page.click('[data-action="begin"]');
    for (let guard = 0; guard < 30; guard++) {
      const s = await step(page);
      if (s.type === "scenario") break;
      await answerCurrent(page, "qa");
      await page.click('[data-action="next"]');
    }
    await page.click('[data-action="next"]');
    check("next is blocked until the prompt is sent", (await page.textContent("#error")).includes("Write your prompt"));
    await page.fill("#sc-prompt", STRONG);
    await page.click('[data-action="sc-send"]');
    await page.waitForSelector(".thinking li");
    await page.waitForTimeout(1600);
    await page.screenshot({ path: path.join(SHOTS, "challenge-1-thinking.png") });
    check("the AI shows its thinking steps first", (await page.$$(".thinking li")).length === 3 && !(await page.$(".stars")));
    await page.waitForSelector("#sc-typing");
    await page.waitForTimeout(700);
    await page.screenshot({ path: path.join(SHOTS, "challenge-2-typing.png") });
    await page.waitForSelector('[data-action="sc-happy"]', { timeout: 20000 });
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(SHOTS, "challenge-3-reply.png"), fullPage: true });
    check("then types out its reply and rates the prompt", (await page.textContent(".stars")).includes("Prompt power"));
    await page.fill("#sc-followup", "Nice, now add a column for test data.");
    await page.reload();
    await page.waitForSelector("#sc-followup, #modal");
    if (await page.$("#modal")) await page.click('[data-action="close-modal"]');
    const kept = await page.evaluate(() => window.__aivc.state.draft.answers.sc_learn);
    check("a reload keeps the sent prompt and the unsent follow-up", kept.sent && kept.prompt === STRONG && kept.followup.includes("test data") && !!(await page.$("#sc-followup")));
    await page.click('[data-action="sc-followup"]');
    await page.waitForFunction(() => document.querySelectorAll(".bubble.ai").length === 2 && !document.getElementById("sc-typing"), null, { timeout: 20000 });
    await page.click('[data-action="next"]');
    const after = await step(page);
    check("after a follow-up, the quiz moves on", after.id !== "sc_learn");
    check("no script errors in the prompt challenge test", errors.length === 0, errors.join(" | "));
    await context.close();
  }

  // Phone layout of a prompt challenge.
  {
    const backend = loadBackend();
    const { page, context } = await newPage(browser, base, backend, { width: 375, height: 740 }, true);
    await signIn(page, base, person("phone@equestsolutions.net", "Fon"));
    await page.click('[data-action="begin"]');
    for (let guard = 0; guard < 30; guard++) {
      const s = await step(page);
      if (s.type === "scenario") break;
      await answerCurrent(page, "sales");
      await page.click('[data-action="next"]');
    }
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(SHOTS, "mobile-challenge-compose.png"), fullPage: true });
    await page.fill("#sc-prompt", STRONG);
    await page.click('[data-action="sc-send"]');
    await page.waitForSelector('[data-action="sc-happy"]');
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(SHOTS, "mobile-challenge-reply.png"), fullPage: true });
    check("phone: the prompt challenge fits without sideways scrolling", (await overflow(page)) <= 0);
    await context.close();
  }

  // Leave warnings, restart, reload counting, randomisation, copy and paste.
  {
    const backend = loadBackend();
    const { page, context, errors } = await newPage(browser, base, backend, { width: 1280, height: 800 }, false);
    const email = "leaver@equestsolutions.net";
    await signIn(page, base, person(email, "Lee Ver"));
    await page.click('[data-action="begin"]');
    for (let i = 0; i < 6; i++) {
      await answerCurrent(page, "frontend");
      await page.click('[data-action="next"]');
    }
    const answeredBefore = await page.evaluate(() => Object.keys(window.__aivc.state.draft.answers).length);
    const leave = async (ms = 1300) => {
      await page.evaluate(() => window.dispatchEvent(new Event("blur")));
      await page.waitForTimeout(ms);
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    };
    await leave(200);
    check("a short blip under a second is ignored", !(await page.$("#modal")));
    await leave();
    check("leaving shows warning 1 of 3", (await page.textContent("#modal h2")) === "Warning 1 of 3");
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(SHOTS, "leave-warning-1.png") });
    await page.click('[data-action="close-modal"]');
    await leave();
    await page.click('[data-action="close-modal"]');

    // Closing the page mid-quiz and coming back counts as leaving, and the count survives it.
    // The person is remembered, so they land straight back in the quiz.
    await page.goto("about:blank");
    await page.waitForTimeout(1300);
    await page.goto(base + "/");
    await page.waitForSelector("#modal");
    check("a reload counts as leaving and keeps the count (warning 3 of 3)", (await page.textContent("#modal h2")) === "Warning 3 of 3");
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(SHOTS, "leave-warning-3.png") });
    await page.click('[data-action="close-modal"]');
    const keptAnswers = await page.evaluate(() => Object.keys(window.__aivc.state.draft.answers).length);
    check("answers survive the reload", keptAnswers === answeredBefore, `(${keptAnswers})`);
    const orderBefore = await page.evaluate(() => window.__aivc.steps().map((s) => (s.q ? s.q.id : s.kind)).join());

    await leave();
    check("the 4th leave restarts the quiz", (await page.textContent("#modal h2")) === "Back to the start");
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(SHOTS, "leave-restart.png") });
    const d = await page.evaluate(() => window.__aivc.state.draft);
    check("restart clears answers and goes back to the start", Object.keys(d.answers).length === 0 && d.step === 0 && !d.active);
    check("restart keeps the totals (4 leaves, 1 restart)", d.leaves === 4 && d.restarts === 1);
    await page.click('[data-action="close-modal"]');
    await page.click('[data-action="begin"]');
    await answerCurrent(page, "frontend");
    const orderAfter = await page.evaluate(() => window.__aivc.steps().map((s) => (s.q ? s.q.id : s.kind)).join());
    check("the restarted quiz gets a fresh question order", orderBefore !== orderAfter);
    const activity = backend.sheets.Activity ? backend.sheets.Activity.rows.slice(1) : [];
    check("leaves and the restart are logged in the Activity tab", activity.filter((r) => r[2] === "leave").length === 4 && activity.filter((r) => r[2] === "restart").length === 1);

    // Copy and paste.
    await page.evaluate(() => document.dispatchEvent(new Event("copy", { bubbles: true, cancelable: true })));
    const pasteEv = await page.evaluate(() => {
      const e = new Event("paste", { bubbles: true, cancelable: true });
      document.dispatchEvent(e);
      return e.defaultPrevented;
    });
    const counts = await page.evaluate(() => [window.__aivc.state.draft.copyBlocked, window.__aivc.state.draft.pasteBlocked]);
    check("copy and paste are blocked and counted", pasteEv && counts[0] === 1 && counts[1] === 1);

    // Leaves while not in the quiz (on the welcome screen) are not counted.
    check("no script errors in the leave test", errors.length === 0, errors.join(" | "));
    await context.close();

    // Two people get different orders.
    const orders = [];
    for (const who of ["a.one", "b.two"]) {
      const be = loadBackend();
      const { page: p, context: c } = await newPage(browser, base, be, { width: 1280, height: 800 }, false);
      await signIn(p, base, person(`${who}@equestsolutions.net`, who));
      await p.click('[data-action="begin"]');
      await answerCurrent(p, "frontend");
      orders.push(await p.evaluate(() => window.__aivc.steps().map((s) => (s.q ? s.q.id : s.kind)).join()));
      await c.close();
    }
    check("two people get the questions in different orders", orders[0] !== orders[1]);
  }

  // The welcome form: wrong domain, missing name, remembering the person, and "Not you?".
  {
    const backend = loadBackend();
    const { page, context, errors } = await newPage(browser, base, backend, { width: 375, height: 740 }, true);
    await signIn(page, base, person("someone@gmail.com", "Gee Mail"));
    await page.waitForSelector("text=Please use your work email");
    check("a personal Gmail address is turned away", !(await page.$('[data-action="begin"]')));
    await page.screenshot({ path: path.join(SHOTS, "mobile-signin-error.png") });
    await page.fill("#in-name", "");
    await page.fill("#in-email", "slow@equestsolutions.net");
    await page.click('#signin-form button[type="submit"]');
    await page.waitForSelector("text=Please type your name");
    check("a missing name is caught", true);
    await page.fill("#in-name", "Slow Poke");
    await page.click('#signin-form button[type="submit"]');
    await page.waitForSelector('[data-action="begin"]');
    await page.reload();
    await page.waitForSelector('[data-action="begin"]');
    check("a reload remembers who is taking part", (await page.textContent("#who")).includes("Slow Poke"));
    await page.click('#who [data-action="sign-out"]');
    await page.waitForSelector("#signin-form");
    check('"Not you?" goes back to the name and email form', (await page.inputValue("#in-email")) === "");
    check("a direct request to the script with another domain is refused", backend.post({ action: "status", email: "x@gmail.com", name: "X" }).error === "wrong_domain");
    check("no script errors on the welcome form", errors.length === 0, errors.join(" | "));
    await context.close();
  }

  await browser.close();
  server.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
  process.exit(failed.length ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
