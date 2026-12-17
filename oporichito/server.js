"use strict";
const path = require("path");
const http = require("http");
const crypto = require("crypto");
const { monitorEventLoopDelay } = require("perf_hooks");
const express = require("express");
const helmet = require("helmet");
const { Server } = require("socket.io");

const cfg = require("./config");
const { BanStore, appendReport } = require("./lib/store");
const { cleanMessage, loadBadWords } = require("./lib/filter");

if (cfg.production && cfg.hashSalt === "dev-salt-change-me") {
  console.error("Set HASH_SALT in .env before running in production.");
  process.exit(1);
}

const log = (event, extra = {}) => console.log(JSON.stringify({ t: new Date().toISOString(), event, ...extra }));
const hash = (v) => crypto.createHash("sha256").update(cfg.hashSalt + v).digest("hex").slice(0, 16);

const bans = new BanStore(cfg.dataDir, cfg.banDurationsMs);
const badCount = loadBadWords(path.join(cfg.dataDir, "badwords.txt"));
const loop = monitorEventLoopDelay({ resolution: 20 });
loop.enable();

// ---- Request helpers ----
function ipOf(req) {
  if (cfg.trustCloudflare && req.headers["cf-connecting-ip"]) return String(req.headers["cf-connecting-ip"]);
  if (req.headers["x-real-ip"]) return String(req.headers["x-real-ip"]);
  return req.socket.remoteAddress || "unknown";
}
function outsideBangladesh(req) {
  if (!cfg.bdOnly || !cfg.trustCloudflare) return false;
  const c = req.headers["cf-ipcountry"];
  if (!c) return cfg.production; // no header in production means someone bypassed Cloudflare
  return String(c).toUpperCase() !== "BD";
}

// ---- HTTP ----
const app = express();
app.disable("x-powered-by");
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: true,
    directives: {
      "default-src": ["'self'"],
      "script-src": ["'self'"],
      "style-src": ["'self'", "https://fonts.googleapis.com"],
      "font-src": ["https://fonts.gstatic.com"],
      "connect-src": ["'self'", "ws:", "wss:"],
      "media-src": ["'self'", "blob:"],
      "img-src": ["'self'", "data:"],
      "object-src": ["'none'"],
      "frame-ancestors": ["'none'"],
      "upgrade-insecure-requests": cfg.production ? [] : null,
    },
  },
  referrerPolicy: { policy: "no-referrer" },
}));

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
const adminOnly = (req, res, next) =>
  cfg.adminToken && safeEqual(req.headers["x-admin-token"] || "", cfg.adminToken) ? next() : res.sendStatus(404);

function stats() {
  const mem = process.memoryUsage();
  return {
    online: io.engine.clientsCount,
    waiting: waiting.length,
    chats: activeChats.size,
    activeBans: bans.activeCount(),
    uptimeSec: Math.round(process.uptime()),
    rssMB: Math.round(mem.rss / 1048576),
    heapMB: Math.round(mem.heapUsed / 1048576),
    loopLagP99ms: Math.round(loop.percentile(99) / 1e6),
  };
}

app.get("/healthz", (_req, res) => res.json({ ok: true, online: io.engine.clientsCount }));
app.get("/admin/stats", adminOnly, (_req, res) => res.json(stats()));
app.post("/admin/unban/:key", adminOnly, (req, res) => res.json({ unbanned: bans.unban(req.params.key) }));

app.use((req, res, next) => {
  if (outsideBangladesh(req)) {
    return res.status(403).sendFile(path.join(__dirname, "public", "unavailable.html"));
  }
  next();
});
app.use(express.static(path.join(__dirname, "public"), {
  extensions: ["html"],
  maxAge: cfg.production ? "1h" : 0,
  setHeaders: (res, file) => { if (file.endsWith(".html")) res.setHeader("Cache-Control", "no-cache"); },
}));

const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: cfg.maxVoiceBytes + 8 * 1024, // room for one voice message; text is capped separately
  pingInterval: 25000,
  pingTimeout: 20000,
  perMessageDeflate: false, // saves CPU and memory at thousands of sockets
  allowRequest: (req, cb) => {
    if (cfg.allowedOrigins.length && req.headers.origin && !cfg.allowedOrigins.includes(req.headers.origin)) {
      return cb("origin", false);
    }
    cb(null, true);
  },
});

// ---- State (single process, in memory) ----
const waiting = [];
const activeChats = new Set();
const reports = new Map();      // reportedKey -> { reporters:Set, first }
const connsPerIp = new Map();   // ip -> open sockets
const connRate = new Map();     // ip -> { n, start }
const REACTIONS = new Set(["👍", "❤️", "😂", "😮", "😢", "🙏"]);
const VOICE_MIMES = new Set(["audio/webm", "audio/ogg", "audio/mp4"]);
// Cheap check that the bytes really are a webm / ogg / mp4 container, not arbitrary data.
function looksLikeAudio(b) {
  if (b.length < 12) return false;
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return true;       // webm / matroska
  if (b.toString("latin1", 0, 4) === "OggS") return true;                                   // ogg
  if (b.toString("latin1", 4, 8) === "ftyp") return true;                                   // mp4 / m4a
  return false;
}
const REASONS = new Set(["harassment", "sexual", "scam", "spam", "minor", "other"]);

io.use((socket, next) => {
  const req = socket.request;
  const auth = socket.handshake.auth || {};
  const ip = ipOf(req);
  if (outsideBangladesh(req)) return next(new Error("country"));
  if (auth.adult !== true) return next(new Error("adult"));
  if (typeof auth.deviceId !== "string" || !/^[a-zA-Z0-9-]{16,64}$/.test(auth.deviceId)) return next(new Error("bad-auth"));
  const deviceKey = hash("d:" + auth.deviceId);
  if (bans.isBanned(deviceKey)) return next(new Error("banned"));
  if (io.engine.clientsCount > cfg.maxOnline) return next(new Error("full"));

  const now = Date.now();
  const r = connRate.get(ip);
  if (!r || now - r.start > 60000) connRate.set(ip, { n: 1, start: now });
  else if (++r.n > cfg.connRatePerMin) return next(new Error("too-many"));
  if ((connsPerIp.get(ip) || 0) >= cfg.maxConnPerIp) return next(new Error("too-many"));

  socket.data = { ip, deviceKey, partner: null, chat: null, last: null, times: [], voiceTimes: [], lightTimes: [], lastText: "", dups: 0, reportsMade: 0 };
  connsPerIp.set(ip, (connsPerIp.get(ip) || 0) + 1);
  next();
});

// ---- Matching ----
function removeFromQueue(s) {
  const i = waiting.indexOf(s);
  if (i > -1) waiting.splice(i, 1);
}
function endChat(s) {
  const p = s.data.partner;
  if (p) {
    activeChats.delete(s.data.chat);
    s.data.partner = p.data.partner = null;
    s.data.chat = p.data.chat = null;
    p.emit("partner-left");
  }
  removeFromQueue(s);
}
function pair(a, b) {
  const chat = { a, b, log: [], seq: 0, lastActivity: Date.now() };
  a.data.partner = b; b.data.partner = a;
  a.data.chat = b.data.chat = chat;
  a.data.last = b.id; b.data.last = a.id;
  activeChats.add(chat);
  a.emit("matched"); b.emit("matched");
}
function findPartner(s) {
  endChat(s);
  const i = waiting.findIndex((w) => w !== s && w.id !== s.data.last && (cfg.allowSameDevice || w.data.deviceKey !== s.data.deviceKey));
  if (i > -1) pair(s, waiting.splice(i, 1)[0]);
  else { waiting.push(s); s.emit("waiting"); }
}
function rateLimited(s) {
  const now = Date.now();
  s.data.times = s.data.times.filter((t) => now - t < cfg.rateWindowMs);
  if (s.data.times.length >= cfg.rateMax) return true;
  s.data.times.push(now);
  return false;
}

// Cheap events (seen, react): generous, but not unlimited.
function lightLimited(s) {
  const now = Date.now();
  s.data.lightTimes = s.data.lightTimes.filter((t) => now - t < 5000);
  if (s.data.lightTimes.length >= 30) return true;
  s.data.lightTimes.push(now);
  return false;
}
function voiceLimited(s) {
  const now = Date.now();
  s.data.voiceTimes = s.data.voiceTimes.filter((t) => now - t < 60000);
  if (s.data.voiceTimes.length >= cfg.voicePerMin) return true;
  s.data.voiceTimes.push(now);
  return false;
}
const pushLog = (chat, socket, text) => {
  chat.log.push({ w: chat.a === socket ? "a" : "b", text });
  if (chat.log.length > 12) chat.log.shift();
};

io.on("connection", (socket) => {
  socket.on("find", () => findPartner(socket));
  socket.on("leave", () => endChat(socket));

  socket.on("message", (text, ack) => {
    const p = socket.data.partner;
    const nack = () => { if (typeof ack === "function") ack(null); }; // tells the sender it was not delivered
    if (!p || typeof text !== "string") return nack();
    if (rateLimited(socket)) { socket.emit("slow-down"); return nack(); }
    const clean = cleanMessage(text.slice(0, 2000), cfg.maxLen);
    if (!clean) return nack();
    if (clean.text === socket.data.lastText) {
      if (++socket.data.dups >= 3) { socket.emit("slow-down"); return nack(); }
    } else { socket.data.lastText = clean.text; socket.data.dups = 0; }

    const chat = socket.data.chat;
    chat.lastActivity = Date.now();
    pushLog(chat, socket, clean.text);
    const id = ++chat.seq;
    p.emit("message", { id, text: clean.text });
    if (typeof ack === "function") ack({ ...clean, id });
  });

  // Voice message: relayed live, never stored. Reports only keep a "[voice message]" marker.
  socket.on("voice", (d, ack) => {
    const p = socket.data.partner;
    const reply = (r) => { if (typeof ack === "function") ack(r); };
    if (!p || !d || typeof d !== "object") return reply({ error: "bad" });
    const audio = d.audio, dur = Number(d.dur);
    const mime = typeof d.mime === "string" ? d.mime.split(";")[0].trim().toLowerCase() : "";
    if (!Buffer.isBuffer(audio) || audio.length > cfg.maxVoiceBytes || !VOICE_MIMES.has(mime) ||
        !(dur >= 0.3 && dur <= cfg.maxVoiceSec + 1) || !looksLikeAudio(audio)) return reply({ error: "bad" });
    if (voiceLimited(socket)) return reply({ error: "slow" });

    const chat = socket.data.chat;
    chat.lastActivity = Date.now();
    pushLog(chat, socket, `[voice message ${Math.round(dur)}s]`);
    const id = ++chat.seq;
    p.emit("voice", { id, audio, mime, dur: Math.min(dur, cfg.maxVoiceSec) });
    reply({ id });
  });

  // "I have seen everything up to message id N"
  socket.on("seen", (id) => {
    const p = socket.data.partner, chat = socket.data.chat;
    if (!p || !Number.isInteger(id) || id < 1 || id > chat.seq || lightLimited(socket)) return;
    p.emit("seen", id);
  });

  // Reaction to one message; emoji null removes it.
  socket.on("react", (id, emoji) => {
    const p = socket.data.partner, chat = socket.data.chat;
    if (!p || !Number.isInteger(id) || id < 1 || id > chat.seq || lightLimited(socket)) return;
    if (emoji !== null && !REACTIONS.has(emoji)) return;
    chat.lastActivity = Date.now();
    p.emit("react", id, emoji);
  });

  socket.on("typing", (on) => {
    const p = socket.data.partner;
    if (!p) return;
    socket.data.chat.lastActivity = Date.now();
    p.emit("typing", !!on);
  });

  socket.on("report", (reason) => {
    const p = socket.data.partner, chat = socket.data.chat;
    if (!p || ++socket.data.reportsMade > 5) return;
    reason = REASONS.has(reason) ? reason : "other";
    const me = chat.a === socket ? "a" : "b";
    const target = p.data.deviceKey;

    appendReport(cfg.dataDir, {
      time: new Date().toISOString(), reason,
      reporter: socket.data.deviceKey, reported: target,
      messages: chat.log.map((m) => ({ from: m.w === me ? "reporter" : "reported", text: m.text })),
    });

    const r = reports.get(target) || { reporters: new Set(), first: Date.now() };
    if (Date.now() - r.first > cfg.reportWindowMs) { r.reporters.clear(); r.first = Date.now(); }
    r.reporters.add(socket.data.deviceKey);
    reports.set(target, r);

    endChat(socket);
    socket.emit("reported");

    if (r.reporters.size >= cfg.reportsToBan) {
      const ms = bans.ban(target);
      reports.delete(target);
      log("ban", { key: target, minutes: Math.round(ms / 60000), reason });
      p.emit("banned", { minutes: Math.round(ms / 60000) });
      p.disconnect(true);
    }
  });

  socket.on("disconnect", () => {
    endChat(socket);
    const ip = socket.data.ip;
    const n = (connsPerIp.get(ip) || 1) - 1;
    if (n <= 0) connsPerIp.delete(ip); else connsPerIp.set(ip, n);
  });
});

// ---- Background jobs ----
setInterval(() => io.emit("online", io.engine.clientsCount), 5000).unref();

setInterval(() => { // close chats where nobody has typed for IDLE_MINUTES
  const now = Date.now();
  for (const chat of [...activeChats]) {
    if (now - chat.lastActivity > cfg.idleMs) {
      chat.a.emit("idle");
      endChat(chat.a);
    }
  }
}, 30000).unref();

setInterval(() => {
  bans.sweep();
  const now = Date.now();
  for (const [k, v] of reports) if (now - v.first > cfg.reportWindowMs) reports.delete(k);
  for (const [ip, v] of connRate) if (now - v.start > 60000) connRate.delete(ip);
}, 60000).unref();

setInterval(() => { log("stats", stats()); loop.reset(); }, 5 * 60 * 1000).unref();

// ---- Start / stop ----
server.listen(cfg.port, cfg.host, () =>
  log("listening", { host: cfg.host, port: cfg.port, bdOnly: cfg.bdOnly, badWords: badCount, production: cfg.production }));

function shutdown(signal) {
  log("shutdown", { signal });
  io.emit("server-restart");
  bans.saveNow();
  setTimeout(() => process.exit(0), 1500).unref();
  server.close();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("unhandledRejection", (e) => log("unhandledRejection", { error: String(e) }));
