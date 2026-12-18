// Scoring for AI Vibe Check. Pure functions, shared by the browser and the tests.
import { visibleQuestions } from "./questions.js";

// How much each part counts toward the 0 to 100 readiness score.
export const WEIGHTS = { knowledge: 25, prompting: 25, usage: 30, confidence: 20 };

export const FLASHCARD_POINTS = { know: 2, heard: 1, new: 0 };

export const LEVELS = [
  { min: 0, id: "curious", name: "AI Curious", emoji: "🌱", line: "You're at the start of a fun ride. A few small experiments a week will take you far." },
  { min: 25, id: "explorer", name: "AI Explorer", emoji: "🧭", line: "You've dipped your toes in and you know what's out there. Time to make it a daily habit." },
  { min: 50, id: "power", name: "AI Power User", emoji: "⚡", line: "AI is part of how you work. Sharper prompts and saved setups will make you unstoppable." },
  { min: 75, id: "wizard", name: "AI Wizard", emoji: "🧙", line: "You speak fluent prompt. People should be coming to you for tips." },
];

export const PROMPT_MIN = 25;
export const FOLLOWUP_MIN = 10;

const FORMAT_WORDS = ["bullet", "table", "list", "steps", "step by step", "words", "under ", "format", "json", "csv", "short", "tone", "include", "don't", "do not", "avoid", "max", "limit", "sections", "headings", "template", "example output", "in points"];
const CONTEXT_WORDS = ["we ", "our ", "my ", "i am", "i'm", "client", "because", "context", "project", "for a ", "audience", "using ", "version", "currently", "already", "goal"];
const EXTRA_WORDS = ["you are", "act as", "as a senior", "as an expert", "example", "e.g", "for instance", "like this", "ask me", "explain why", "check", "verify", "test", "before you", "first,", "edge case"];

// A rough "prompt power" rating from 0 to 5 stars. It rewards what usually makes AI
// answers better: enough detail, context, a clear format, examples and checks, plus words
// that matter for this particular situation. It's a guide for the fun meter; the real
// prompts are saved word for word for people to read.
export function promptStars(q, text) {
  const t = String(text || "").toLowerCase();
  if (t.trim().length < PROMPT_MIN) return 0;
  const has = (list) => list.some((w) => t.includes(w));
  let stars = 0;
  if (t.length >= 80) stars += 1;
  if (t.length >= 160 || (t.match(/[.?!\n]/g) || []).length >= 2) stars += 1;
  if (has(CONTEXT_WORDS) || /\d/.test(t)) stars += 1;
  if (has(FORMAT_WORDS)) stars += 1;
  if (has(EXTRA_WORDS)) stars += 1;
  const hits = (q.keywords || []).filter((k) => t.includes(k)).length;
  if (hits >= 2 && stars < 5) stars += 1;
  return Math.min(5, stars);
}

function isEmpty(v) {
  return v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);
}

function realSelections(q, value) {
  const noneValues = new Set(q.options.filter((o) => o.none).map((o) => o.value));
  return (Array.isArray(value) ? value : []).filter((v) => !noneValues.has(v));
}

// Returns { points, max } for one question, or null when it isn't scored.
export function scoreQuestion(q, value) {
  if (!q.score) return null;
  switch (q.type) {
    case "single": {
      const max = Math.max(...q.options.map((o) => o.points || 0));
      const opt = q.options.find((o) => o.value === value);
      return { points: opt ? opt.points || 0 : 0, max };
    }
    case "mcq": {
      const opt = q.options.find((o) => o.value === value);
      return { points: opt && opt.correct ? 1 : 0, max: 1 };
    }
    case "scale": {
      const n = Number(value);
      return { points: n >= 1 && n <= 5 ? n - 1 : 0, max: 4 };
    }
    case "checkbox": {
      if (q.score.mode === "key") {
        const picked = new Set(Array.isArray(value) ? value : []);
        const right = q.options.filter((o) => o.correct);
        let points = 0;
        for (const o of q.options) {
          if (!picked.has(o.value) || o.neutral) continue;
          points += o.correct ? 1 : -1;
        }
        return { points: Math.max(0, points), max: right.length };
      }
      const count = realSelections(q, value).length;
      const per = q.score.perItem || 1;
      const cap = q.score.cap || q.options.length;
      return { points: Math.min(cap, count * per), max: cap };
    }
    case "scenario": {
      const v = value && typeof value === "object" ? value : {};
      const stars = v.sent ? promptStars(q, v.prompt) : 0;
      const followed = v.sent && String(v.followup || "").trim().length >= FOLLOWUP_MIN ? 1 : 0;
      return { points: stars + followed, max: 6 };
    }
    case "flashcards": {
      const ratings = value && typeof value === "object" ? value : {};
      let points = 0;
      for (const card of q.cards) points += FLASHCARD_POINTS[ratings[card.id]] || 0;
      return { points, max: q.cards.length * 2 };
    }
    default:
      return null;
  }
}

export function levelFor(score) {
  let level = LEVELS[0];
  for (const l of LEVELS) if (score >= l.min) level = l;
  return level;
}

// Works out the readiness score from a full set of answers.
export function computeResult(answers) {
  const totals = {};
  for (const cat of Object.keys(WEIGHTS)) totals[cat] = { points: 0, max: 0 };
  let correct = 0;
  let quizTotal = 0;
  for (const q of visibleQuestions(answers)) {
    const s = scoreQuestion(q, answers[q.id]);
    if (!s) continue;
    const cat = q.score.category;
    if (!totals[cat]) continue;
    totals[cat].points += s.points;
    totals[cat].max += s.max;
    if (q.type === "mcq") {
      quizTotal += 1;
      correct += s.points;
    }
  }
  const parts = {};
  let score = 0;
  for (const [cat, weight] of Object.entries(WEIGHTS)) {
    const t = totals[cat];
    const ratio = t.max ? t.points / t.max : 0;
    parts[cat] = Math.round(ratio * 100);
    score += ratio * weight;
  }
  score = Math.round(score);
  return { score, level: levelFor(score), parts, quiz: { correct, total: quizTotal } };
}

// Checks one answer. Returns an error message, or "" when it's fine.
export function validateAnswer(q, value) {
  if (q.type === "scenario") {
    const v = value && typeof value === "object" ? value : {};
    if (!v.sent) {
      if (!q.required) return "";
      return String(v.prompt || "").trim().length < PROMPT_MIN
        ? `Write your prompt first (at least ${PROMPT_MIN} characters), then send it to the AI.`
        : "Hit \"Send to AI\" to see what it says.";
    }
    if (!v.happy && !v.followupSent) return "Send a follow-up, or tap \"I'm happy with this\" to continue.";
    return "";
  }
  if (isEmpty(value) || (q.type === "flashcards" && Object.keys(value || {}).length === 0)) {
    return q.required ? "This one needs an answer before you move on." : "";
  }
  switch (q.type) {
    case "single":
    case "mcq":
      return q.options.some((o) => o.value === value) ? "" : "Please pick one of the options.";
    case "checkbox":
      if (!(Array.isArray(value) && value.every((v) => q.options.some((o) => o.value === v)))) return "Please pick from the options.";
      if (q.maxPick && value.length > q.maxPick) return `Please pick up to ${q.maxPick}.`;
      return "";
    case "scale":
      return [1, 2, 3, 4, 5].includes(Number(value)) ? "" : "Please pick a number from 1 to 5.";
    case "flashcards": {
      const missing = q.cards.filter((c) => !(value && FLASHCARD_POINTS[value[c.id]] !== undefined));
      return missing.length && q.required ? `Rate all ${q.cards.length} cards to continue (${missing.length} to go).` : "";
    }
    case "short":
    case "long": {
      const text = String(value).trim();
      if (q.required && text.length < (q.minLength || 1)) return `A little more, please: at least ${q.minLength} characters.`;
      if (q.maxLength && text.length > q.maxLength) return `Please keep it under ${q.maxLength} characters.`;
      return "";
    }
    default:
      return "";
  }
}

// Returns the id of the first unanswered or invalid question, or "" when all is well.
export function firstProblem(answers) {
  for (const q of visibleQuestions(answers)) {
    if (validateAnswer(q, answers[q.id])) return q.id;
  }
  return "";
}

// Keeps only answers to questions this person actually saw (role changes can leave stale ones).
export function cleanAnswers(answers) {
  const out = {};
  for (const q of visibleQuestions(answers)) {
    const v = answers[q.id];
    if (isEmpty(v)) continue;
    out[q.id] = typeof v === "string" ? v.trim() : v;
  }
  return out;
}

// Turns answers into readable text, one entry per question, for the Sheet.
export function answersForSheet(answers) {
  const rows = [];
  for (const q of visibleQuestions(answers)) {
    const v = answers[q.id];
    let text = "";
    if (isEmpty(v)) text = "";
    else if (q.type === "single" || q.type === "mcq") {
      const o = q.options.find((x) => x.value === v);
      text = o ? o.label : String(v);
      if (q.type === "mcq") text = `${o && o.correct ? "✔ " : "✘ "}${text}`;
    } else if (q.type === "checkbox") {
      text = v.map((x) => (q.options.find((o) => o.value === x) || { label: x }).label).join("; ");
    } else if (q.type === "flashcards") {
      const names = { know: "Know it", heard: "Heard of it", new: "New to me" };
      text = q.cards.map((c) => `${c.term}: ${names[v[c.id]] || "-"}`).join("; ");
    } else if (q.type === "scenario") {
      const followup = v.happy ? "(Happy with the first answer)" : String(v.followup || "").trim();
      rows.push({ id: q.id, question: `${q.text}: prompt`, answer: String(v.prompt || "").trim() });
      rows.push({ id: `${q.id}_followup`, question: `${q.text}: follow-up`, answer: followup });
      rows.push({ id: `${q.id}_stars`, question: `${q.text}: prompt stars (0 to 5)`, answer: v.sent ? String(promptStars(q, v.prompt)) : "" });
      continue;
    } else text = String(v);
    rows.push({ id: q.id, question: q.text, answer: text });
  }
  return rows;
}
