// Starts a real server and checks matching, filters, limits, reports and bans.
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { io } = require("socket.io-client");

const PORT = 4010;
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "op-"));
const srv = spawn("node", ["server.js"], { env: { ...process.env, PORT, DATA_DIR, ADMIN_TOKEN: "t0ken", HASH_SALT: "test" }, stdio: "inherit" });
const url = `http://localhost:${PORT}`;
const fail = (m) => { console.error("FAIL:", m); srv.kill(); process.exit(1); };
const check = (c, m) => { if (!c) fail(m); console.log("ok:", m); };
const once = (s, ev) => new Promise((r) => s.once(ev, r));
const id = (n) => "device-" + String(n).padStart(12, "0");
const user = async (n) => { const s = io(url, { auth: { deviceId: id(n), adult: true }, reconnection: false }); await once(s, "connect"); return s; };
const connectError = (n, auth) => new Promise((r) => { const s = io(url, { auth, reconnection: false }); s.once("connect_error", (e) => { s.close(); r(e.message); }); });
const msg = (s, t) => new Promise((r) => s.emit("message", t, r));
const match = async (x, y) => { x.emit("find"); await once(x, "waiting"); y.emit("find"); await Promise.all([once(x, "matched"), once(y, "matched")]); };

setTimeout(async () => {
  const a = await user(1), b = await user(2);
  await match(a, b);
  check(true, "two users matched");

  const got = once(b, "message");
  await msg(a, "hello from A");
  const gm = await got;
  check(gm.text === "hello from A" && Number.isInteger(gm.id), "message relayed with an id");

  // seen + reactions
  const seenP = once(a, "seen");
  b.emit("seen", gm.id);
  check((await seenP) === gm.id, "seen receipt relayed to sender");
  const reactP = new Promise((r) => a.once("react", (id, e) => r([id, e])));
  b.emit("react", gm.id, "❤️");
  const [rid, remoji] = await reactP;
  check(rid === gm.id && remoji === "❤️", "reaction relayed");
  let bogus = false; a.once("react", () => (bogus = true)); a.once("seen", () => (bogus = true));
  b.emit("react", gm.id, "💣"); b.emit("react", 9999, "👍"); b.emit("seen", 9999); b.emit("seen", "x");
  await new Promise((r) => setTimeout(r, 200));
  check(!bogus, "unknown emoji / unknown ids are ignored");

  // voice
  const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(2000, 1)]);
  const gotVoice = once(b, "voice");
  const vack = await new Promise((r) => a.emit("voice", { audio: webm, mime: "audio/webm;codecs=opus", dur: 3.2 }, r));
  const gv = await gotVoice;
  check(Number.isInteger(vack.id) && gv.id === vack.id && Buffer.from(gv.audio).equals(webm) && gv.mime === "audio/webm", "voice message relayed");
  const badVoice = await new Promise((r) => a.emit("voice", { audio: Buffer.alloc(3000, 7), mime: "audio/webm", dur: 2 }, r));
  check(badVoice.error === "bad", "voice with non-audio bytes rejected");
  const bigVoice = await new Promise((r) => a.emit("voice", { audio: Buffer.concat([webm, Buffer.alloc(600 * 1024)]), mime: "audio/webm", dur: 2 }, r));
  check(bigVoice.error === "bad", "oversized voice rejected");


  const ack = await msg(a, "call me 01712-345678 or visit www.scam.com or a@b.com");
  check(ack.masked && !/0171|scam|a@b/.test(ack.text), "phone, link and email hidden");
  const ack2 = await msg(a, "নম্বর ০১৭১২৩৪৫৬৭৮");
  check(ack2.masked, "Bangla-digit phone hidden");
  const ack3 = await msg(b, "Bangla text আমি ভালো আছি stays");
  check(!ack3.masked, "normal Bangla text untouched");

  await new Promise((r) => setTimeout(r, 4100));
  const long = once(a, "message");
  await msg(b, "x y ".repeat(300));
  check((await long).text.length <= 500, "length capped at 500");

  await new Promise((r) => setTimeout(r, 4100));
  let slow = false; a.once("slow-down", () => (slow = true));
  for (let i = 0; i < 8; i++) a.emit("message", "spam " + i);
  await new Promise((r) => setTimeout(r, 300));
  check(slow, "rate limit triggers");

  a.emit("leave");
  await once(b, "partner-left");
  check(true, "partner-left delivered");
  a.close(); b.close();

  check((await connectError(90, { deviceId: id(90) })) === "adult", "rejects users without 18+ confirmation");
  check((await connectError(91, { adult: true, deviceId: "x" })) === "bad-auth", "rejects bad device id");

  // 3 different reporters -> ban
  const bad = await user(100);
  let banned = false; bad.once("banned", () => (banned = true));
  for (const n of [101, 102, 103]) {
    const r = await user(n);
    bad.emit("find"); await once(bad, "waiting");
    r.emit("find"); await Promise.all([once(bad, "matched"), once(r, "matched")]);
    const left = once(bad, "partner-left"), done = once(r, "reported");
    r.emit("report", "harassment");
    await Promise.all([left, done]);
    r.close();
  }
  await new Promise((r) => setTimeout(r, 300));
  check(banned, "3 reports from different devices ban the user");
  check((await connectError(100, { deviceId: id(100), adult: true })) === "banned", "banned device cannot reconnect");
  const reports = fs.readFileSync(path.join(DATA_DIR, "reports.jsonl"), "utf8").trim().split("\n");
  check(reports.length === 3 && JSON.parse(reports[0]).reason === "harassment", "reports saved for review");

  const stats = await fetch(url + "/admin/stats", { headers: { "x-admin-token": "t0ken" } }).then((r) => r.json());
  check(stats.activeBans === 1, "admin stats work with token");
  check((await fetch(url + "/admin/stats")).status === 404, "admin stats hidden without token");
  check((await fetch(url + "/healthz").then((r) => r.json())).ok, "healthz ok");
  check((await fetch(url + "/privacy")).status === 200 && (await fetch(url + "/terms")).status === 200, "privacy and terms pages served");

  console.log("ALL PASSED");
  srv.kill();
  process.exit(0);
}, 800);
