"use strict";
const fs = require("fs");

const MASK = "•••";
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
// Zero-width space / word joiner / BOM. ZWJ and ZWNJ (200c, 200d) are kept: Bangla needs them.
const INVISIBLE = /[\u200b\u2060\ufeff]/g;
const BN_DIGITS = "০১২৩৪৫৬৭৮৯";
const toAscii = (s) => s.replace(/[০-৯]/g, (d) => String(BN_DIGITS.indexOf(d)));

const EMAIL_RE = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const TLDS = "com|net|org|xyz|me|io|bd|info|ly|gl|cc|tk|co|app|link|top|site|online|club|vip|gg|tv|in|biz|shop|store|live|fun";
const URL_RE = new RegExp(
  "(?:https?:\\/\\/|www\\.)\\S+|(?<![\\p{L}\\p{N}@])(?:[a-z0-9-]+\\.)+(?:" + TLDS + ")(?![a-z])(?:\\/\\S*)?",
  "giu"
);

// Masks 9+ digits in a row (phone, bKash/Nagad numbers), including Bangla digits.
function maskDigits(text) {
  const a = toAscii(text);
  const re = /\d(?:[\s.\-]?\d){8,}/g;
  let out = "", last = 0, m;
  while ((m = re.exec(a))) {
    out += text.slice(last, m.index) + MASK;
    last = m.index + m[0].length;
  }
  return out + text.slice(last);
}

let badRe = null;
function loadBadWords(file) {
  badRe = null;
  if (!fs.existsSync(file)) return 0;
  const words = fs.readFileSync(file, "utf8").split(/\r?\n/).map((w) => w.trim()).filter((w) => w && !w.startsWith("#"));
  if (!words.length) return 0;
  const parts = words.map((w) => {
    const esc = w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // Plain English words match whole words only (so "class" is not hit by "ass").
    return /^[a-z]+$/i.test(w) ? `(?<![a-z])${esc}(?![a-z])` : esc;
  });
  badRe = new RegExp(parts.join("|"), "giu");
  return words.length;
}

// Returns null for empty messages, otherwise { text, masked }.
function cleanMessage(raw, maxLen) {
  let t = String(raw).replace(CONTROL, "").replace(INVISIBLE, "").replace(/\r\n?/g, "\n");
  t = t.replace(/(.)\1{7,}/gsu, (_m, c) => c.repeat(6)).replace(/\n{3,}/g, "\n\n").trim();
  if (!t) return null;
  t = Array.from(t).slice(0, maxLen).join("");
  const before = t;
  t = t.replace(EMAIL_RE, MASK).replace(URL_RE, MASK);
  t = maskDigits(t);
  if (badRe) t = t.replace(badRe, "***");
  return { text: t, masked: t !== before };
}

module.exports = { cleanMessage, loadBadWords };
