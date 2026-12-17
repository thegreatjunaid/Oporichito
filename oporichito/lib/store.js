"use strict";
const fs = require("fs");
const path = require("path");

const OFFENSE_MEMORY_MS = 30 * 24 * 60 * 60 * 1000;

// Bans survive restarts: kept in memory, saved to data/bans.json (atomic write, debounced).
class BanStore {
  constructor(dir, durationsMs) {
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, "bans.json");
    this.durations = durationsMs;
    this.map = new Map(); // key -> { until, offenses }
    this.timer = null;
    try {
      const data = JSON.parse(fs.readFileSync(this.file, "utf8"));
      for (const [k, v] of Object.entries(data)) this.map.set(k, v);
    } catch { /* first run */ }
  }
  isBanned(key) {
    const b = this.map.get(key);
    return !!b && Date.now() < b.until;
  }
  // Escalates: 30 min, then 24 hours, then 7 days.
  ban(key) {
    const prev = this.map.get(key) || { offenses: 0 };
    const ms = this.durations[Math.min(prev.offenses, this.durations.length - 1)];
    this.map.set(key, { until: Date.now() + ms, offenses: prev.offenses + 1 });
    this.scheduleSave();
    return ms;
  }
  unban(key) {
    const had = this.map.delete(key);
    if (had) this.scheduleSave();
    return had;
  }
  activeCount() {
    const now = Date.now();
    let n = 0;
    for (const b of this.map.values()) if (b.until > now) n++;
    return n;
  }
  sweep() {
    const now = Date.now();
    let changed = false;
    for (const [k, b] of this.map) if (now - b.until > OFFENSE_MEMORY_MS) { this.map.delete(k); changed = true; }
    if (changed) this.scheduleSave();
  }
  scheduleSave() {
    if (this.timer) return;
    this.timer = setTimeout(() => { this.timer = null; this.saveNow(); }, 2000);
    this.timer.unref();
  }
  saveNow() {
    try {
      const tmp = this.file + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.map)));
      fs.renameSync(tmp, this.file);
    } catch (e) { console.error("ban save failed", e.message); }
  }
}

// One JSON line per report, with the last few messages, for human review.
function appendReport(dir, entry) {
  fs.appendFile(path.join(dir, "reports.jsonl"), JSON.stringify(entry) + "\n", (e) => {
    if (e) console.error("report save failed", e.message);
  });
}

module.exports = { BanStore, appendReport };
