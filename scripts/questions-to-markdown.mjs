// Writes QUESTIONS.md, a readable list of every question, for review.
// Run: node scripts/questions-to-markdown.mjs
import { writeFileSync } from "node:fs";
import { QUESTIONS, SECTIONS, TRACK_NAMES, ROLE_TRACKS, visibleQuestions, estimateSeconds } from "../public/questions.js";

const typeName = { single: "Pick one", mcq: "Quiz (one right answer)", checkbox: "Pick all that apply", scale: "Rating 1 to 5", flashcards: "Flashcards", short: "Short answer", long: "Long answer", scenario: "Prompt challenge (they write a prompt, see a pretend AI reply, then send one follow-up or say they are happy)" };
const shared = QUESTIONS.filter((q) => !q.tracks && q.section !== "about" && q.required).length;
const lines = [
  "# AI Vibe Check: question list",
  "",
  `Everyone answers ${shared} shared questions, plus the team question and an experience question. Each field also gets its own set of 8 in the "Your field" part, so most people see 43 questions, plus one optional comment box at the end.`,
  "Question order is shuffled within each part for every person; written answers and prompt challenges stay at the end of each part. ✔ marks the right answer on quiz questions.",
  "",
  "| Field | Teams on the role list | Questions | Typical time |",
  "| --- | --- | --- | --- |",
];
for (const [track, name] of Object.entries(TRACK_NAMES)) {
  const roles = Object.entries(ROLE_TRACKS).filter(([, t]) => t === track).map(([r]) => r);
  const qs = visibleQuestions({ role: roles[0] });
  lines.push(`| ${name} | ${roles.join(", ")} | ${qs.filter((q) => q.required).length} | about ${Math.round(estimateSeconds(qs) / 60)} minutes |`);
}
lines.push("", "Typical time is a planning estimate: about 2 and a half minutes for each prompt challenge, and well under a minute for most other questions.", "");
let n = 0;
for (const s of SECTIONS) {
  lines.push(`## ${s.emoji} ${s.title}`, "");
  const qs = QUESTIONS.filter((q) => q.section === s.id);
  const groups = s.id === "role" ? Object.keys(TRACK_NAMES).map((t) => [t, qs.filter((q) => q.tracks && q.tracks.includes(t))]) : [[null, qs]];
  for (const [track, list] of groups) {
    if (track) {
      const roles = Object.entries(ROLE_TRACKS).filter(([, t]) => t === track).map(([r]) => r);
      lines.push(`### ${TRACK_NAMES[track]} (${roles.join(", ")})`, "");
    }
    for (const q of list) {
      n++;
      lines.push(`**${n}. ${q.text}**  `, `_${typeName[q.type]}${q.required ? "" : ", optional"}_`, "");
      if (q.options) for (const o of q.options) lines.push(`- ${o.label}${o.correct ? " ✔" : ""}`);
      if (q.cards) for (const c of q.cards) lines.push(`- **${c.term}**: ${c.meaning}`);
      if (q.type === "scale") lines.push(`- 1 (${q.lowLabel}) to 5 (${q.highLabel})`);
      if (q.maxPick) lines.push(`- (Pick up to ${q.maxPick})`);
      if (q.type === "scenario") {
        lines.push(`> **Situation:** ${q.situation}`, ">", `> **Typing into:** ${q.tool}`, ">", `> **Pretend AI reply to a good prompt:**`, ">");
        for (const l of q.reply.split("\n")) lines.push(`> ${l}`);
        lines.push(">", `> **Reply to a vague prompt:** the AI asks for: ${q.asks.join("; ")}.`);
      }
      lines.push("");
    }
  }
}
writeFileSync(new URL("../QUESTIONS.md", import.meta.url), lines.join("\n"));
console.log(`Wrote QUESTIONS.md with ${n} questions.`);
