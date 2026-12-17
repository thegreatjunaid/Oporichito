// Simulates N people chatting. Usage: node test/load.js [users] [seconds]
// Starts its own server with relaxed per-IP limits (all fake users share 127.0.0.1).
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { io } = require("socket.io-client");

const N = Number(process.argv[2]) || 2000;
const SECONDS = Number(process.argv[3]) || 60;
const PORT = 4020;
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "op-load-"));
const env = { ...process.env, PORT, DATA_DIR, MAX_CONN_PER_IP: "100000", CONN_RATE_PER_MIN: "1000000", MAX_ONLINE: "100000", HASH_SALT: "load" };
const srv = spawn("node", ["server.js"], { env, stdio: ["ignore", "ignore", "inherit"] });
const url = `http://localhost:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const m = { connected: 0, errors: 0, matched: 0, sent: 0, recv: 0, lat: [] };
const clients = [];

function makeUser(i) {
  const s = io(url, { auth: { deviceId: "load-device-" + String(i).padStart(10, "0"), adult: true }, transports: ["websocket"], reconnection: false });
  clients.push(s);
  let timer = null;
  s.on("connect", () => { m.connected++; s.emit("find"); });
  s.on("connect_error", () => m.errors++);
  s.on("matched", () => {
    m.matched++;
    clearTimeout(timer);
    const tick = () => {
      if (!s.connected) return;
      s.emit("message", "p" + Date.now().toString(36));
      m.sent++;
      timer = setTimeout(tick, 3000 + Math.random() * 5000);
    };
    timer = setTimeout(tick, Math.random() * 3000);
  });
  s.on("partner-left", () => { clearTimeout(timer); if (s.connected) s.emit("find"); });
  s.on("message", (msg) => { const t = msg.text; m.recv++; const sent = parseInt(t.slice(1), 36); if (sent) m.lat.push(Date.now() - sent); });
}

const pct = (a, p) => { if (!a.length) return 0; const b = [...a].sort((x, y) => x - y); return b[Math.min(b.length - 1, Math.floor(b.length * p))]; };

(async () => {
  await sleep(1000);
  console.log(`Connecting ${N} users (ramp 100 per second)...`);
  for (let i = 0; i < N; i++) { makeUser(i); if (i % 100 === 99) await sleep(1000); }
  const peak = { rss: 0, lag: 0 };
  for (let t = 0; t < SECONDS; t++) {
    await sleep(1000);
    if (t % 5 === 4) {
      const st = await fetch(url + "/healthz").then((r) => r.json()).catch(() => null);
      console.log(`t=${t + 1}s online=${st ? st.online : "?"} matched=${m.matched} sent=${m.sent} recv=${m.recv} errors=${m.errors} p95=${pct(m.lat, 0.95)}ms`);
    }
  }
  console.log("\nSUMMARY");
  console.log({ users: N, connected: m.connected, errors: m.errors, messagesSent: m.sent, messagesReceived: m.recv,
    latencyMs: { p50: pct(m.lat, 0.5), p95: pct(m.lat, 0.95), p99: pct(m.lat, 0.99), max: Math.max(0, ...m.lat.slice(-50000)) } });
  clients.forEach((c) => c.close());
  srv.kill();
  process.exit(0);
})();
