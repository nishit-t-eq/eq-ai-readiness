// A small in-memory stand-in for the Google Apps Script services that Code.gs uses,
// so the backend can be tested without a real Google account.
const fs = require("fs");
const path = require("path");
const vm = require("vm");

function makeSheet(name) {
  const rows = [];
  const sheet = {
    name,
    rows,
    getLastRow: () => rows.length,
    getLastColumn: () => rows.reduce((m, r) => Math.max(m, r.length), 0),
    appendRow: (r) => {
      rows.push(r.slice());
      return sheet;
    },
    setFrozenRows: () => sheet,
    getRange: (row, col, numRows = 1, numCols = 1) => {
      const range = {
        getValues: () => {
          const out = [];
          for (let i = 0; i < numRows; i++) {
            const src = rows[row - 1 + i] || [];
            const line = [];
            for (let j = 0; j < numCols; j++) line.push(src[col - 1 + j] === undefined ? "" : src[col - 1 + j]);
            out.push(line);
          }
          return out;
        },
        setValue: (v) => {
          while (rows.length < row) rows.push([]);
          rows[row - 1][col - 1] = v;
          return range;
        },
        setFontWeight: () => range,
      };
      return range;
    },
  };
  return sheet;
}

function loadBackend({ domains = ["equestsolutions.net"], props = {} } = {}) {
  const crypto = require("crypto");
  const sheets = {};
  const ss = {
    getSheetByName: (n) => sheets[n] || null,
    insertSheet: (n) => (sheets[n] = makeSheet(n)),
  };
  let locks = 0;
  const context = {
    console,
    JSON,
    Date,
    Math,
    Number,
    String,
    Object,
    Array,
    isFinite,
    encodeURIComponent,
    SpreadsheetApp: { getActive: () => ss },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null) }) },
    // Byte arrays as Apps Script returns them: signed numbers from -128 to 127.
    Utilities: {
      Charset: { UTF_8: "UTF-8" },
      computeHmacSha256Signature: (value, key) => [...crypto.createHmac("sha256", key).update(value, "utf8").digest()].map((b) => (b > 127 ? b - 256 : b)),
      base64EncodeWebSafe: (bytes) => Buffer.from(bytes.map((b) => b & 255)).toString("base64").replace(/\+/g, "-").replace(/\//g, "_"),
      base64DecodeWebSafe: (s) => [...Buffer.from(String(s).replace(/-/g, "+").replace(/_/g, "/"), "base64")].map((b) => (b > 127 ? b - 256 : b)),
      newBlob: (bytes) => ({ getDataAsString: () => Buffer.from(bytes.map((b) => b & 255)).toString("utf8") }),
    },
    LockService: { getScriptLock: () => ({ waitLock: () => locks++, releaseLock: () => {} }) },
    ContentService: {
      MimeType: { JSON: "application/json" },
      createTextOutput: (s) => ({ content: s, setMimeType() { return this; } }),
    },
  };
  vm.createContext(context);
  let code = fs.readFileSync(path.join(__dirname, "..", "apps-script", "Code.gs"), "utf8");
  code = code
    .replace(/var ALLOWED_DOMAINS = \[[^\]]*\];/, `var ALLOWED_DOMAINS = ${JSON.stringify(domains)};`);
  vm.runInContext(code, context, { filename: "Code.gs" });
  const post = (body) => JSON.parse(context.doPost({ postData: { contents: typeof body === "string" ? body : JSON.stringify(body) } }).content);
  return { post, sheets, context, locks: () => locks };
}

module.exports = { loadBackend };
