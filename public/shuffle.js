// Per-person randomisation. Everything is driven by a seed saved with the person's
// progress, so their order stays the same when they reload the page.
import { SECTIONS } from "./questions.js";

export function newSeed() {
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    return crypto.getRandomValues(new Uint32Array(1))[0];
  }
  return Math.floor(Math.random() * 2 ** 32);
}

// Small, fast seeded random number generator (mulberry32).
export function rng(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// Shuffles a copy of the list. `salt` gives each list its own order from the same seed.
export function shuffled(list, seed, salt) {
  const out = list.slice();
  const rand = rng((seed ^ hashString(String(salt))) >>> 0);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const FIXED_SECTIONS = new Set(["about"]);
const TEXT_TYPES = new Set(["short", "long", "scenario"]);

// Orders questions: sections stay in their set order; questions inside a section are
// shuffled, with written answers kept at the end of their section so the flow stays natural.
export function orderQuestions(questions, seed) {
  const out = [];
  for (const section of SECTIONS) {
    const inSection = questions.filter((q) => q.section === section.id);
    if (FIXED_SECTIONS.has(section.id)) {
      out.push(...inSection);
      continue;
    }
    const picks = inSection.filter((q) => !TEXT_TYPES.has(q.type));
    const texts = inSection.filter((q) => TEXT_TYPES.has(q.type));
    out.push(...shuffled(picks, seed, section.id), ...texts);
  }
  return out;
}

// Orders answer options. Quiz questions and pick-all lists are shuffled. Ordered scales
// (like "never" to "daily") and the role list keep their order. "None" and "Something else"
// stay at the bottom.
export function orderOptions(q, seed) {
  if (!q.options) return [];
  const shuffle = q.shuffle !== undefined ? q.shuffle : q.type === "mcq" || q.type === "checkbox";
  if (!shuffle) return q.options.slice();
  const tail = q.options.filter((o) => o.none || o.value === "other");
  const body = q.options.filter((o) => !tail.includes(o));
  return [...shuffled(body, seed, q.id), ...tail];
}

export function orderCards(q, seed) {
  return shuffled(q.cards, seed, q.id + ":cards");
}
