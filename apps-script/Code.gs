/**
 * AI Vibe Check: Google Apps Script backend.
 *
 * Paste this file into the Apps Script editor of the Google Sheet that should hold the
 * answers (Extensions > Apps Script), check the setting below, then deploy it as a web app
 * (see README.md).
 *
 * What it does:
 *  - Accepts the name and work email that people type in, and only emails on your domain.
 *  - Saves one row per email in the "Responses" tab and refuses a second submission.
 *    There is no sign-in, so it can't prove that people typed their own email.
 *  - Logs tab switches and restarts in the "Activity" tab as they happen.
 *  - Optional: when the script property OTP_SECRET is set, only accepts people who confirmed
 *    their email with a code (see "Email codes" in README.md). Leave it empty to turn this off.
 */

// ===== Settings: fill these in =====
var ALLOWED_DOMAINS = ['equestsolutions.net']; // email domains that may take part (match ALLOWED_DOMAIN in public/config.js)
// ===================================

var RESPONSES_SHEET = 'Responses';
var ACTIVITY_SHEET = 'Activity';
var FIXED_HEADERS = [
  'Submitted at', 'Email', 'Name', 'Team', 'Track', 'Score (0-100)', 'Vibe',
  'AI know-how %', 'Prompting %', 'Hands-on use %', 'Confidence %', 'Quiz correct',
  'Minutes taken', 'Tab leaves (browser)', 'Restarts (browser)', 'Leaves logged (server)',
  'Restarts logged (server)', 'Paste attempts', 'Copy attempts', 'App version', 'Raw answers (JSON)'
];
var MAX_TEXT = 5000;

function doPost(e) {
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var auth = checkPerson_(body.email, body.name);
    if (!auth.ok) return json_({ ok: false, error: auth.error });
    if (!emailConfirmed_(body.otpToken, auth.email)) return json_({ ok: false, error: 'otp_required' });

    if (body.action === 'status') {
      return json_({ ok: true, submitted: hasSubmitted_(auth.email) });
    }
    if (body.action === 'log') {
      logActivity_(auth.email, String(body.type || '').slice(0, 30), body.detail);
      return json_({ ok: true });
    }
    if (body.action === 'submit') {
      return json_(submit_(auth, body));
    }
    return json_({ ok: false, error: 'bad_request' });
  } catch (err) {
    console.error(err);
    return json_({ ok: false, error: 'server_error' });
  }
}

function doGet() {
  return json_({ ok: true, service: 'AI Vibe Check', message: 'Up and running.' });
}

// ---------- who is taking part ----------
// Emails are trimmed and lowercased, so "Asha@EquestSolutions.net " and "asha@equestsolutions.net"
// count as the same person. The name is only used for display in the Sheet.
function normalizeEmail_(email) {
  return String(email == null ? '' : email).trim().toLowerCase();
}

function checkPerson_(rawEmail, rawName) {
  var email = normalizeEmail_(rawEmail);
  if (email.length > 254 || !/^[a-z0-9._%+'-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(email)) return { ok: false, error: 'bad_email' };
  var domains = ALLOWED_DOMAINS.map(function (d) { return String(d).trim().toLowerCase(); });
  var domain = email.split('@')[1];
  if (domains.length && domains.indexOf(domain) === -1) return { ok: false, error: 'wrong_domain' };
  var name = String(rawName == null ? '' : rawName).replace(/\s+/g, ' ').trim();
  if (name.length < 2 || name.length > 80) return { ok: false, error: 'bad_name' };
  return { ok: true, email: email, name: name };
}

// ---------- email codes (optional) ----------
// The website's Netlify function emails a code and, once it's typed in, gives the browser a pass
// signed with OTP_SECRET. When the same OTP_SECRET is saved here (Project Settings > Script
// properties), the script refuses anyone without a valid pass, so the code can't be skipped by
// calling this script directly. With no OTP_SECRET here, everyone is accepted as before.
function otpSecret_() {
  return String(PropertiesService.getScriptProperties().getProperty('OTP_SECRET') || '').trim();
}

function emailConfirmed_(token, email) {
  var secret = otpSecret_();
  if (!secret) return true;
  var parts = String(token || '').split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return false;
  var expected = Utilities.base64EncodeWebSafe(
    Utilities.computeHmacSha256Signature('session|' + parts[0], secret, Utilities.Charset.UTF_8)
  ).replace(/=+$/, '');
  if (!sameText_(expected, parts[1])) return false;
  try {
    var padded = parts[0] + '===='.slice((parts[0].length % 4) || 4);
    var data = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(padded)).getDataAsString());
    return normalizeEmail_(data.e) === email && Number(data.x) > Date.now();
  } catch (err) {
    return false;
  }
}

function sameText_(a, b) {
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ---------- saving ----------
function submit_(auth, body) {
  if (!body.answers || typeof body.answers !== 'object' || Array.isArray(body.answers)) return { ok: false, error: 'bad_request' };
  var readable = Array.isArray(body.readable) ? body.readable.slice(0, 100) : [];
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    if (hasSubmitted_(auth.email)) return { ok: false, error: 'already_submitted' };
    var sheet = sheet_(RESPONSES_SHEET, FIXED_HEADERS);

    // One column per question, added the first time someone answers it.
    var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    var byId = {};
    readable.forEach(function (r) {
      var id = String(r.id || '');
      if (!/^[a-z0-9_]{1,40}$/.test(id)) return;
      var header = id + ' | ' + String(r.question || '').slice(0, 120);
      var col = findColumn_(headers, id);
      if (col === -1) {
        headers.push(header);
        col = headers.length - 1;
        sheet.getRange(1, col + 1).setValue(header).setFontWeight('bold');
      }
      byId[col] = String(r.answer == null ? '' : r.answer);
    });

    var res = body.result || {};
    var parts = res.parts || {};
    var integ = body.integrity || {};
    var server = activityCounts_(auth.email);
    var fixed = [
      new Date(), auth.email, auth.name, body.roleLabel || body.role || '', body.track || '',
      num_(res.score), res.level || '', num_(parts.knowledge), num_(parts.prompting), num_(parts.usage), num_(parts.confidence),
      num_(res.quizCorrect) + ' / ' + num_(res.quizTotal),
      body.durationSec ? Math.round(Number(body.durationSec) / 6) / 10 : '',
      num_(integ.leaves), num_(integ.restarts), server.leave, server.restart,
      num_(integ.pasteBlocked), num_(integ.copyBlocked), String(body.clientVersion || ''),
      JSON.stringify(body.answers).slice(0, 45000)
    ];
    var row = new Array(headers.length);
    for (var i = 0; i < row.length; i++) row[i] = '';
    for (var j = 0; j < fixed.length; j++) row[j] = fixed[j];
    Object.keys(byId).forEach(function (c) { row[Number(c)] = byId[c]; });
    sheet.appendRow(row.map(safe_));
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

function findColumn_(headers, id) {
  for (var i = 0; i < headers.length; i++) {
    if (String(headers[i]).split(' | ')[0] === id) return i;
  }
  return -1;
}

function hasSubmitted_(email) {
  var sheet = sheet_(RESPONSES_SHEET, FIXED_HEADERS);
  var last = sheet.getLastRow();
  if (last < 2) return false;
  var emails = sheet.getRange(2, 2, last - 1, 1).getValues();
  for (var i = 0; i < emails.length; i++) {
    if (normalizeEmail_(emails[i][0]) === email) return true;
  }
  return false;
}

function logActivity_(email, type, detail) {
  if (['leave', 'restart'].indexOf(type) === -1) return;
  var sheet = sheet_(ACTIVITY_SHEET, ['When', 'Email', 'Event', 'Details']);
  sheet.appendRow([new Date(), email, type, safe_(JSON.stringify(detail || {}).slice(0, 500))]);
}

function activityCounts_(email) {
  var out = { leave: 0, restart: 0 };
  var sheet = SpreadsheetApp.getActive().getSheetByName(ACTIVITY_SHEET);
  if (!sheet || sheet.getLastRow() < 2) return out;
  var rows = sheet.getRange(2, 2, sheet.getLastRow() - 1, 2).getValues();
  rows.forEach(function (r) {
    if (normalizeEmail_(r[0]) === email && out.hasOwnProperty(r[1])) out[r[1]] += 1;
  });
  return out;
}

// ---------- helpers ----------
function sheet_(name, headers) {
  var ss = SpreadsheetApp.getActive();
  var sheet = ss.getSheetByName(name);
  if (!sheet) sheet = ss.insertSheet(name);
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(headers);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

// Stops text that starts with = + - @ from running as a formula, and trims long text.
function safe_(v) {
  if (typeof v !== 'string') return v;
  var s = v.slice(0, MAX_TEXT);
  return /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
}

function num_(v) {
  var n = Number(v);
  return isFinite(n) ? n : '';
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/** Run this once from the editor to create the tabs and approve permissions. */
function setup() {
  sheet_(RESPONSES_SHEET, FIXED_HEADERS);
  sheet_(ACTIVITY_SHEET, ['When', 'Email', 'Event', 'Details']);
}
