"use strict";
const fs = require("fs");
const path = require("path");

// Tiny .env loader (no extra dependency). Real environment variables win.
(function loadEnv() {
  const f = path.join(__dirname, ".env");
  if (!fs.existsSync(f)) return;
  for (const line of fs.readFileSync(f, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
})();

const has = (k) => process.env[k] !== undefined && process.env[k] !== "";
const num = (k, d) => (has(k) && Number.isFinite(Number(process.env[k])) ? Number(process.env[k]) : d);
const bool = (k, d = false) => (has(k) ? process.env[k] === "true" : d);
const production = process.env.NODE_ENV === "production";

module.exports = {
  production,
  port: num("PORT", 3000),
  host: process.env.HOST || (production ? "127.0.0.1" : "0.0.0.0"),
  dataDir: process.env.DATA_DIR || path.join(__dirname, "data"),

  // Country gate. Needs Cloudflare in front (it sends CF-IPCountry).
  bdOnly: bool("BD_ONLY"),
  trustCloudflare: bool("TRUST_CLOUDFLARE"),
  allowedOrigins: (process.env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean),

  // Capacity and abuse limits.
  maxOnline: num("MAX_ONLINE", 3000),
  // Mobile carriers in Bangladesh put many people behind one IP (CGNAT), so keep these generous.
  maxConnPerIp: num("MAX_CONN_PER_IP", 30),
  connRatePerMin: num("CONN_RATE_PER_MIN", 60),
  // Let two tabs of one browser match each other (handy for testing). Off in production.
  allowSameDevice: bool("ALLOW_SAME_DEVICE", !production),
  maxLen: 500,
  // Voice messages (relayed live, never stored).
  maxVoiceSec: num("MAX_VOICE_SEC", 60),
  maxVoiceBytes: num("MAX_VOICE_KB", 600) * 1024,
  voicePerMin: num("VOICE_PER_MIN", 6),
  rateMax: 5,
  rateWindowMs: 4000,
  idleMs: num("IDLE_MINUTES", 10) * 60 * 1000,

  // Reports and bans. Bans are per browser (device id), not per IP, to avoid punishing shared IPs.
  reportsToBan: num("REPORTS_TO_BAN", 3),
  reportWindowMs: 60 * 60 * 1000,
  banDurationsMs: [30 * 60 * 1000, 24 * 60 * 60 * 1000, 7 * 24 * 60 * 60 * 1000],

  hashSalt: process.env.HASH_SALT || "dev-salt-change-me",
  adminToken: process.env.ADMIN_TOKEN || "",
};
