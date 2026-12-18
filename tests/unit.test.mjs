import test from "node:test";
import assert from "node:assert/strict";
import { QUESTIONS, SECTIONS, ROLE_TRACKS, visibleQuestions, questionById, trackForRole, estimateSeconds } from "../public/questions.js";
import { computeResult, scoreQuestion, validateAnswer, cleanAnswers, answersForSheet, firstProblem, levelFor, promptStars } from "../public/scoring.js";
import { orderQuestions, orderOptions, orderCards, shuffled } from "../public/shuffle.js";

export const STRONG_PROMPT =
  "You are a senior expert helping me. Context: our client project uses version 2 and we already tried a restart. Goal: give me a step by step plan in a table, under 200 words, with an example output. Before you answer, check edge cases and ask me if anything is missing.";
export const WEAK_PROMPT = "fix this thing for me quickly ok";

// Builds a complete set of answers. `best` picks the strongest answer everywhere.
function fullAnswers(role, best) {
  const answers = { role };
  for (const q of visibleQuestions(answers)) {
    if (q.id === "role") continue;
    switch (q.type) {
      case "single": {
        const sorted = q.options.slice().sort((a, b) => (b.points || 0) - (a.points || 0));
        answers[q.id] = (best ? sorted[0] : sorted[sorted.length - 1]).value;
        break;
      }
      case "mcq":
        answers[q.id] = q.options.find((o) => (best ? o.correct : !o.correct)).value;
        break;
      case "checkbox":
        if (q.score && q.score.mode === "key") answers[q.id] = q.options.filter((o) => (best ? o.correct : !o.correct)).map((o) => o.value);
        else answers[q.id] = best ? q.options.filter((o) => !o.none).map((o) => o.value).slice(0, q.maxPick || 99) : [q.options.find((o) => o.none)?.value || q.options[0].value];
        break;
      case "scale":
        answers[q.id] = best ? 5 : 1;
        break;
      case "scenario":
        answers[q.id] = best
          ? { prompt: STRONG_PROMPT, sent: true, followup: "Good start. Make it shorter and add a summary table.", followupSent: true }
          : { prompt: WEAK_PROMPT, sent: true, happy: true };
        break;
      case "flashcards":
        answers[q.id] = Object.fromEntries(q.cards.map((c) => [c.id, best ? "know" : "new"]));
        break;
      default:
        answers[q.id] = "This is a thoughtful written answer for testing.";
    }
  }
  return answers;
}

test("question bank is well formed", () => {
  const ids = new Set();
  const sectionIds = new Set(SECTIONS.map((s) => s.id));
  for (const q of QUESTIONS) {
    assert.ok(!ids.has(q.id), `duplicate id ${q.id}`);
    ids.add(q.id);
    assert.match(q.id, /^[a-z0-9_]{1,40}$/);
    assert.ok(sectionIds.has(q.section), `${q.id} has an unknown section`);
    if (q.type === "mcq") assert.equal(q.options.filter((o) => o.correct).length, 1, `${q.id} needs exactly one correct answer`);
    if (q.options) assert.equal(new Set(q.options.map((o) => o.value)).size, q.options.length, `${q.id} has duplicate option values`);
    if (q.layout === "battle") assert.equal(q.options.length, 2);
  }
  for (const role of questionById("role").options.map((o) => o.value)) assert.ok(ROLE_TRACKS[role], `role ${role} has no track`);
});

test("each field gets 30+ shared questions plus its own set of up to 10, within 30 minutes", () => {
  const shared = QUESTIONS.filter((q) => !q.tracks && q.section !== "about" && q.required);
  assert.ok(shared.length >= 30, `only ${shared.length} shared questions`);
  const tracks = [...new Set(Object.values(ROLE_TRACKS))];
  assert.equal(tracks.length, 10);
  const seen = new Map();
  for (const track of tracks) {
    const set = QUESTIONS.filter((q) => q.tracks && q.tracks.includes(track));
    assert.ok(set.length >= 6 && set.length <= 10, `${track} has ${set.length} questions`);
    assert.ok(set.filter((q) => q.type === "scenario").length >= 2, `${track} needs two prompt challenges`);
    for (const q of set) {
      assert.equal(q.tracks.length, 1, `${q.id} should belong to one field only`);
      assert.ok(!seen.has(q.id));
      seen.set(q.id, track);
    }
  }
  for (const role of Object.keys(ROLE_TRACKS)) {
    const minutes = estimateSeconds(visibleQuestions({ role })) / 60;
    assert.ok(minutes <= 28, `${role} takes about ${minutes.toFixed(1)} minutes`);
  }
  assert.equal(trackForRole("bd"), trackForRole("sales"));
  assert.notEqual(trackForRole("hr"), trackForRole("sales"));
  assert.notEqual(trackForRole("frontend"), trackForRole("backend"));
});

test("every team gets the shared core plus its own questions, and a similar length", () => {
  const core = QUESTIONS.filter((q) => !q.tracks).map((q) => q.id);
  const lengths = [];
  for (const role of Object.keys(ROLE_TRACKS)) {
    const ids = visibleQuestions({ role }).map((q) => q.id);
    for (const id of core) assert.ok(ids.includes(id), `${role} is missing core question ${id}`);
    const roleSpecific = ids.filter((id) => !core.includes(id));
    assert.ok(roleSpecific.length >= 2, `${role} has too few role questions`);
    lengths.push(ids.length);
  }
  assert.ok(Math.max(...lengths) - Math.min(...lengths) <= 2);
});

test("best answers score 100, weakest answers score 0, for every team", () => {
  for (const role of Object.keys(ROLE_TRACKS)) {
    const top = computeResult(fullAnswers(role, true));
    const low = computeResult(fullAnswers(role, false));
    assert.equal(top.score, 100, `${role} top score`);
    assert.equal(top.level.id, "wizard");
    assert.equal(low.score, 0, `${role} low score`);
    assert.equal(low.level.id, "curious");
    assert.equal(top.quiz.correct, top.quiz.total);
    assert.equal(low.quiz.correct, 0);
    assert.equal(firstProblem(fullAnswers(role, true)), "");
  }
});

test("level thresholds", () => {
  assert.equal(levelFor(0).id, "curious");
  assert.equal(levelFor(24).id, "curious");
  assert.equal(levelFor(25).id, "explorer");
  assert.equal(levelFor(50).id, "power");
  assert.equal(levelFor(74).id, "power");
  assert.equal(levelFor(75).id, "wizard");
});

test("pick-all prompt question rewards right picks and takes off for wrong ones", () => {
  const q = questionById("p_ingredients");
  assert.deepEqual(scoreQuestion(q, ["context", "example"]), { points: 2, max: 4 });
  assert.deepEqual(scoreQuestion(q, ["context", "please"]), { points: 0, max: 4 });
  assert.deepEqual(scoreQuestion(q, ["please", "vague", "caps"]), { points: 0, max: 4 });
  assert.deepEqual(scoreQuestion(q, ["context", "example", "format", "audience"]), { points: 4, max: 4 });
});

test("ticking every tool box can't beat the cap", () => {
  const q = questionById("tools_used");
  const all = q.options.filter((o) => !o.none).map((o) => o.value);
  assert.deepEqual(scoreQuestion(q, all), { points: 5, max: 5 });
  assert.deepEqual(scoreQuestion(q, ["none"]), { points: 0, max: 5 });
});

test("validation", () => {
  assert.ok(validateAnswer(questionById("role"), undefined));
  assert.equal(validateAnswer(questionById("role"), "qa"), "");
  assert.ok(validateAnswer(questionById("role"), "hacker"));
  assert.ok(validateAnswer(questionById("confidence"), 9));
  assert.ok(validateAnswer(questionById("sub_why"), "short"));
  assert.equal(validateAnswer(questionById("anything_else"), ""), "");
  const fc = questionById("flashcards");
  assert.match(validateAnswer(fc, { llm: "know" }), /Rate all/);
  assert.ok(validateAnswer(questionById("sub_why"), "x".repeat(2000)));
  const wish = questionById("wish_tools");
  assert.equal(validateAnswer(wish, ["chatgpt", "claude", "cursor"]), "");
  assert.match(validateAnswer(wish, ["chatgpt", "claude", "cursor", "canva"]), /up to 3/);
});

test("prompt challenges: send first, then follow up or say you're happy", () => {
  const q = questionById("fe_sc_price");
  assert.match(validateAnswer(q, undefined), /Write your prompt/);
  assert.match(validateAnswer(q, { prompt: "too short" }), /Write your prompt/);
  assert.match(validateAnswer(q, { prompt: STRONG_PROMPT }), /Send to AI/);
  assert.match(validateAnswer(q, { prompt: STRONG_PROMPT, sent: true }), /follow-up/);
  assert.equal(validateAnswer(q, { prompt: STRONG_PROMPT, sent: true, happy: true }), "");
  assert.equal(validateAnswer(q, { prompt: STRONG_PROMPT, sent: true, followup: "Shorter please, as a list", followupSent: true }), "");
  assert.equal(promptStars(q, WEAK_PROMPT), 0);
  assert.equal(promptStars(q, STRONG_PROMPT), 5);
  const mid = "The variant price does not change on iPhone Safari when I pick a size. Please fix it.";
  const stars = promptStars(q, mid);
  assert.ok(stars >= 2 && stars <= 4, `mid prompt got ${stars}`);
  assert.deepEqual(scoreQuestion(q, { prompt: STRONG_PROMPT, sent: true, followup: "Make it shorter please", followupSent: true }), { points: 6, max: 6 });
  assert.deepEqual(scoreQuestion(q, { prompt: STRONG_PROMPT, sent: true, happy: true }), { points: 5, max: 6 });
  assert.deepEqual(scoreQuestion(q, { prompt: STRONG_PROMPT }), { points: 0, max: 6 });
  // Every challenge has what the screen needs.
  for (const sc of QUESTIONS.filter((x) => x.type === "scenario")) {
    for (const f of ["situation", "tool", "reply", "keywords", "asks", "thinking"]) assert.ok(sc[f] && sc[f].length, `${sc.id} is missing ${f}`);
    assert.equal(promptStars(sc, STRONG_PROMPT), 5, `${sc.id}`);
  }
});

test("changing team drops answers that belonged to the old team", () => {
  const a = fullAnswers("frontend", true);
  a.role = "hr";
  const clean = cleanAnswers(a);
  assert.ok(!("fe_tasks" in clean));
  assert.ok(!("fe_sc_price" in clean));
  assert.ok(firstProblem(clean)); // HR questions still need answers
});

test("readable answers for the Sheet", () => {
  const rows = answersForSheet(fullAnswers("seo", true));
  const role = rows.find((r) => r.id === "role");
  assert.equal(role.answer, "SEO and digital marketing");
  assert.match(rows.find((r) => r.id === "q_token").answer, /^✔ /);
  assert.match(rows.find((r) => r.id === "flashcards").answer, /LLM: Know it/);
  assert.ok(rows.find((r) => r.id === "seo_tasks"));
  assert.equal(rows.find((r) => r.id === "seo_sc_brief").answer, STRONG_PROMPT);
  assert.match(rows.find((r) => r.id === "seo_sc_brief_followup").answer, /Make it shorter/);
  assert.equal(rows.find((r) => r.id === "seo_sc_brief_stars").answer, "5");
  const weak = answersForSheet(fullAnswers("hr", false));
  assert.equal(weak.find((r) => r.id === "hr_sc_jd_followup").answer, "(Happy with the first answer)");
  assert.ok(rows.length <= 100);
});

test("shuffling is stable per person, differs between people and keeps sections in order", () => {
  const qs = visibleQuestions({ role: "backend" });
  const a1 = orderQuestions(qs, 111).map((q) => q.id);
  const a2 = orderQuestions(qs, 111).map((q) => q.id);
  const b = orderQuestions(qs, 999).map((q) => q.id);
  assert.deepEqual(a1, a2);
  assert.notDeepEqual(a1, b);
  assert.deepEqual(a1.slice(0, 2), ["role", "experience"]);
  const sectionOrder = SECTIONS.map((s) => s.id);
  const secs = orderQuestions(qs, 111).map((q) => sectionOrder.indexOf(q.section));
  assert.deepEqual(secs, secs.slice().sort((x, y) => x - y));
  // Written answers come last in their section.
  for (const s of SECTIONS) {
    const inSec = orderQuestions(qs, 111).filter((q) => q.section === s.id);
    const isText = (q) => ["short", "long", "scenario"].includes(q.type);
    const firstText = inSec.findIndex(isText);
    if (firstText >= 0) assert.ok(inSec.slice(firstText).every(isText));
  }
  assert.equal(new Set(a1).size, qs.length);
});

test("option shuffling keeps scales in order and 'none' at the bottom", () => {
  const freq = questionById("work_frequency");
  assert.deepEqual(orderOptions(freq, 5).map((o) => o.value), freq.options.map((o) => o.value));
  const tools = questionById("tools_used");
  let differs = false;
  for (const seed of [1, 2, 3, 4, 5]) {
    const order = orderOptions(tools, seed).map((o) => o.value);
    assert.deepEqual(order.slice(-2), ["other", "none"]);
    assert.equal(new Set(order).size, tools.options.length);
    if (order.join() !== tools.options.map((o) => o.value).join()) differs = true;
  }
  assert.ok(differs);
  const cards = orderCards(questionById("flashcards"), 7);
  assert.equal(cards.length, questionById("flashcards").cards.length);
  assert.deepEqual(shuffled([1, 2, 3], 42, "x"), shuffled([1, 2, 3], 42, "x"));
});
