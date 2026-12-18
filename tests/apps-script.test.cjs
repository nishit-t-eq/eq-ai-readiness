const test = require("node:test");
const assert = require("node:assert/strict");
const { loadBackend } = require("./gas-harness.cjs");

const ASHA = { email: "asha@equestsolutions.net", name: "Asha Patel" };

function submission(person = ASHA, answers = { role: "qa", experience: "1to3" }) {
  return {
    action: "submit",
    email: person.email,
    name: person.name,
    role: answers.role,
    roleLabel: "QA and testing",
    track: "QA",
    result: { score: 64, level: "AI Power User", parts: { knowledge: 80, prompting: 50, usage: 60, confidence: 70 }, quizCorrect: 7, quizTotal: 10 },
    integrity: { leaves: 2, restarts: 0, pasteBlocked: 1, copyBlocked: 0 },
    durationSec: 1260,
    clientVersion: "3.0.0",
    answers,
    readable: [
      { id: "role", question: "Which team are you on?", answer: "QA and testing" },
      { id: "experience", question: "How long have you been working in your field?", answer: "1 to 3 years" },
      { id: "anything_else", question: "Anything else?", answer: "=HYPERLINK(\"http://evil\")" },
    ],
  };
}

test("status for a new person says not submitted", () => {
  const be = loadBackend();
  assert.deepEqual(be.post({ action: "status", ...ASHA }), { ok: true, submitted: false });
});

test("rejects a missing or broken email, another domain, and a missing name", () => {
  const be = loadBackend();
  assert.equal(be.post({ action: "status", name: "Asha" }).error, "bad_email");
  assert.equal(be.post({ action: "status", email: "asha", name: "Asha" }).error, "bad_email");
  assert.equal(be.post({ action: "status", email: "asha@", name: "Asha" }).error, "bad_email");
  assert.equal(be.post({ action: "status", email: "a sha@equestsolutions.net", name: "Asha" }).error, "bad_email");
  assert.equal(be.post({ action: "status", email: "asha@gmail.com", name: "Asha" }).error, "wrong_domain");
  assert.equal(be.post({ action: "status", email: "asha@equestsolutions.net.evil.com", name: "Asha" }).error, "wrong_domain");
  assert.equal(be.post({ action: "status", email: "asha@equestsolutions.net" }).error, "bad_name");
  assert.equal(be.post({ action: "status", email: "asha@equestsolutions.net", name: " A " }).error, "bad_name");
  assert.equal(be.post("not json").error, "server_error");
  assert.equal(be.post({ action: "nope", ...ASHA }).error, "bad_request");
});

test("saves one row with fixed columns and a column per question, with a tidy email and name", () => {
  const be = loadBackend();
  assert.deepEqual(be.post(submission({ email: "  Asha@EquestSolutions.NET ", name: "  Asha   Patel " })), { ok: true });
  const rows = be.sheets.Responses.rows;
  assert.equal(rows.length, 2);
  const [header, row] = rows;
  assert.equal(row[1], "asha@equestsolutions.net");
  assert.equal(row[2], "Asha Patel");
  assert.equal(row[3], "QA and testing");
  assert.equal(row[5], 64);
  assert.equal(row[11], "7 / 10");
  assert.equal(row[12], 21); // minutes
  const col = header.findIndex((h) => String(h).startsWith("experience | "));
  assert.equal(row[col], "1 to 3 years");
  const extra = header.findIndex((h) => String(h).startsWith("anything_else | "));
  assert.equal(row[extra], "'=HYPERLINK(\"http://evil\")", "formula text is defused");
});

test("a name that looks like a formula is defused too", () => {
  const be = loadBackend();
  be.post(submission({ email: ASHA.email, name: "=1+1" }));
  assert.equal(be.sheets.Responses.rows[1][2], "'=1+1");
});

test("refuses a second submission from the same email, even in different letter case or with spaces", () => {
  const be = loadBackend();
  be.post(submission());
  assert.equal(be.post(submission({ email: " ASHA@equestsolutions.net", name: "Someone Else" })).error, "already_submitted");
  assert.equal(be.post({ action: "status", ...ASHA }).submitted, true);
  assert.equal(be.sheets.Responses.rows.length, 2);
});

test("a second person gets a row, and new questions add columns without moving old ones", () => {
  const be = loadBackend();
  be.post(submission());
  const before = be.sheets.Responses.rows[0].slice();
  const s = submission({ email: "ravi@equestsolutions.net", name: "Ravi" }, { role: "devops", experience: "10plus" });
  s.readable.push({ id: "do_tasks", question: "Which DevOps tasks?", answer: "Shell scripts" });
  assert.deepEqual(be.post(s), { ok: true });
  const header = be.sheets.Responses.rows[0];
  assert.deepEqual(header.slice(0, before.length), before);
  const col = header.findIndex((h) => String(h).startsWith("do_tasks | "));
  assert.ok(col >= before.length);
  assert.equal(be.sheets.Responses.rows[2][col], "Shell scripts");
});

test("activity log records leaves and restarts and feeds the server-side counts", () => {
  const be = loadBackend();
  be.post({ action: "log", ...ASHA, type: "leave", detail: { seconds: 5 } });
  be.post({ action: "log", email: "ASHA@equestsolutions.net", name: "Asha", type: "leave", detail: { seconds: 9 } });
  be.post({ action: "log", ...ASHA, type: "restart", detail: {} });
  be.post({ action: "log", ...ASHA, type: "something_else", detail: {} });
  assert.equal(be.sheets.Activity.rows.length, 4); // header + 3
  be.post(submission());
  const row = be.sheets.Responses.rows[1];
  assert.equal(row[15], 2); // leaves logged on the server
  assert.equal(row[16], 1); // restarts logged on the server
});

test("rejects a submission with no answers", () => {
  const be = loadBackend();
  assert.equal(be.post({ action: "submit", ...ASHA }).error, "bad_request");
});

test("setup creates both tabs with their headers", () => {
  const be = loadBackend();
  be.context.setup();
  assert.equal(be.sheets.Responses.rows[0][1], "Email");
  assert.deepEqual([...be.sheets.Activity.rows[0]], ["When", "Email", "Event", "Details"]);
});
