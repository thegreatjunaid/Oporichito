"use strict";
(() => {
  const $ = (id) => document.getElementById(id);
  const home = $("home"), chat = $("chat"), log = $("log"), input = $("input");
  const sendBtn = $("send"), nextBtn = $("next"), reportBtn = $("report"), micBtn = $("mic");
  const statusEl = $("status"), typingEl = $("typing"), onlineEl = $("online");
  const agree = $("agree"), startBtn = $("start"), dlg = $("reportDlg");
  const composer = $("composer"), recBar = $("recBar"), recTime = $("recTime");
  const picker = $("picker");

  const MAX_VOICE_SEC = 60;
  const MAX_VOICE_BYTES = 580 * 1024;           // a little under the server limit
  const EMOJIS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];
  const ICON_PLAY = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5Z"/></svg>';
  const ICON_PAUSE = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M7 4h3.5v16H7zM13.5 4H17v16h-3.5z"/></svg>';

  let socket = null;
  let state = "idle"; // idle | waiting | chatting | ended
  let typingTimer = null, iAmTyping = false, maskHintShown = false;

  // Per-chat message bookkeeping
  let byId = new Map();          // server message id -> entry
  let lastMine = null;           // newest message I sent (shows Sent / Seen)
  let seenUpTo = 0;              // highest of my message ids the stranger has seen
  let lastIncoming = 0, lastSeenSent = 0;
  let urls = [], playing = null; // voice blob urls and the audio currently playing
  let rec = null;                // active recording

  // A random id kept in this browser. Bans apply to it, not to the shared mobile IP.
  function deviceId() {
    try {
      let id = localStorage.getItem("op_device");
      if (!id) {
        id = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now().toString(36).padEnd(16, "0"));
        localStorage.setItem("op_device", id);
      }
      return id;
    } catch {
      return crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2) + "0000000000";
    }
  }

  const setStatus = (t) => { statusEl.textContent = t; };
  const scrollDown = () => { log.scrollTop = log.scrollHeight; };
  const fmt = (sec) => { sec = Math.max(0, Math.round(sec)); return Math.floor(sec / 60) + ":" + String(sec % 60).padStart(2, "0"); };

  function addLine(text, cls) {
    const el = document.createElement("div");
    el.className = cls;
    el.textContent = text; // never HTML
    log.appendChild(el);
    scrollDown();
    return el;
  }

  function clearLog() {
    closePicker();
    if (playing) { playing.pause(); playing = null; }
    urls.forEach((u) => URL.revokeObjectURL(u));
    urls = [];
    byId = new Map(); lastMine = null; seenUpTo = 0; lastIncoming = 0; lastSeenSent = 0;
    log.textContent = "";
  }

  // ---- Message rows (text or voice) ----
  // entry = { id, who: "me"|"them", row, bubble, reactsEl, metaEl, react: { me, them } }
  function addRow(who, build) {
    const row = document.createElement("div");
    row.className = "row " + who;
    const bubble = document.createElement("div");
    bubble.className = "msg";
    bubble.tabIndex = 0;
    bubble.setAttribute("role", "button");
    bubble.setAttribute("aria-label", "Message. Press Enter to react.");
    build(bubble);
    const reactsEl = document.createElement("div");
    reactsEl.className = "reacts";
    const metaEl = document.createElement("div");
    metaEl.className = "meta";
    row.append(bubble, reactsEl, metaEl);
    const entry = { id: 0, who, row, bubble, reactsEl, metaEl, react: { me: null, them: null } };
    row._entry = entry;
    log.appendChild(row);
    scrollDown();
    return entry;
  }

  function addText(who, text, id) {
    const entry = addRow(who, (b) => { b.textContent = text; }); // never HTML
    if (id) register(entry, id);
    return entry;
  }

  function register(entry, id) {
    entry.id = id;
    byId.set(id, entry);
    entry.row.classList.remove("pending");
    if (entry.who === "me") updateStatus();
  }

  function trackMine(entry) {
    entry.row.classList.add("pending");
    lastMine = entry;
    updateStatus();
  }

  function updateStatus() {
    for (const el of log.querySelectorAll(".meta")) { el.textContent = ""; el.classList.remove("seen"); }
    const e = lastMine;
    if (!e || !e.row.isConnected) return;
    if (!e.id) e.metaEl.textContent = "Sending…";
    else if (e.id <= seenUpTo) { e.metaEl.textContent = "Seen"; e.metaEl.classList.add("seen"); }
    else e.metaEl.textContent = "Sent";
  }

  function dropEntry(entry) {
    entry.row.remove();
    if (lastMine === entry) {
      lastMine = null;
      const mine = [...log.querySelectorAll(".row.me")];
      lastMine = mine.length ? mine[mine.length - 1]._entry : null;
    }
    updateStatus();
  }

  // ---- Seen ----
  function markSeen() {
    if (state !== "chatting" || !socket) return;
    if (document.visibilityState !== "visible") return;
    if (lastIncoming > lastSeenSent) { lastSeenSent = lastIncoming; socket.emit("seen", lastIncoming); }
  }
  document.addEventListener("visibilitychange", markSeen);
  window.addEventListener("focus", markSeen);

  // ---- Reactions ----
  function renderReacts(entry) {
    entry.reactsEl.textContent = "";
    for (const who of ["them", "me"]) {
      const emoji = entry.react[who];
      if (!emoji) continue;
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "chip" + (who === "me" ? " mine" : "");
      chip.textContent = emoji;
      chip.setAttribute("aria-label", who === "me" ? `Your reaction ${emoji}. Press to remove.` : `Stranger reacted ${emoji}`);
      if (who === "me") chip.addEventListener("click", (ev) => { ev.stopPropagation(); sendReaction(entry, null); });
      else chip.disabled = true;
      entry.reactsEl.appendChild(chip);
    }
  }

  function sendReaction(entry, emoji) {
    if (!entry.id || state !== "chatting") return;
    entry.react.me = emoji;
    renderReacts(entry);
    socket.emit("react", entry.id, emoji);
  }

  let pickerFor = null;
  function openPicker(entry) {
    if (!entry.id || state !== "chatting") return;
    if (pickerFor === entry) return closePicker();
    pickerFor = entry;
    picker.textContent = "";
    for (const e of EMOJIS) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = e;
      b.setAttribute("role", "menuitem");
      b.setAttribute("aria-label", "React " + e);
      if (entry.react.me === e) b.classList.add("on");
      b.addEventListener("click", (ev) => {
        ev.stopPropagation();
        sendReaction(entry, entry.react.me === e ? null : e);
        closePicker();
        entry.bubble.focus({ preventScroll: true });
      });
      picker.appendChild(b);
    }
    picker.hidden = false;
    const r = entry.bubble.getBoundingClientRect(), pw = picker.offsetWidth, ph = picker.offsetHeight;
    let top = r.top - ph - 6;
    if (top < 4) top = r.bottom + 6;
    let left = entry.who === "me" ? r.right - pw : r.left;
    left = Math.max(8, Math.min(left, window.innerWidth - pw - 8));
    picker.style.top = top + "px";
    picker.style.left = left + "px";
    picker.firstChild.focus({ preventScroll: true });
  }
  function closePicker() { pickerFor = null; picker.hidden = true; }

  log.addEventListener("click", (ev) => {
    if (ev.target.closest(".vplay")) return;
    const bubble = ev.target.closest(".msg");
    if (bubble) { ev.stopPropagation(); openPicker(bubble.parentElement._entry); }
  });
  log.addEventListener("keydown", (ev) => {
    if ((ev.key === "Enter" || ev.key === " ") && ev.target.classList && ev.target.classList.contains("msg")) {
      ev.preventDefault();
      openPicker(ev.target.parentElement._entry);
    }
  });
  document.addEventListener("click", (ev) => { if (!picker.hidden && !picker.contains(ev.target)) closePicker(); });
  document.addEventListener("keydown", (ev) => { if (ev.key === "Escape" && !picker.hidden) closePicker(); });
  log.addEventListener("scroll", closePicker, { passive: true });
  window.addEventListener("resize", closePicker);

  // ---- Voice playback ----
  function buildVoice(bubble, blobUrl, dur) {
    bubble.classList.add("has-voice");
    bubble.setAttribute("aria-label", "Voice message, " + fmt(dur) + ". Press Enter to react.");
    const wrap = document.createElement("div");
    wrap.className = "voice";
    const btn = document.createElement("button");
    btn.type = "button"; btn.className = "vplay"; btn.innerHTML = ICON_PLAY;
    btn.setAttribute("aria-label", "Play voice message");
    const bar = document.createElement("div"); bar.className = "vbar";
    const fill = document.createElement("div"); fill.className = "vfill"; bar.appendChild(fill);
    const time = document.createElement("span"); time.className = "vtime"; time.textContent = fmt(dur);
    wrap.append(btn, bar, time);
    bubble.appendChild(wrap);

    const audio = new Audio(blobUrl);
    audio.preload = "auto";
    const reset = () => { btn.innerHTML = ICON_PLAY; btn.setAttribute("aria-label", "Play voice message"); fill.style.width = "0"; time.textContent = fmt(dur); };
    audio.addEventListener("timeupdate", () => {
      fill.style.width = Math.min(100, (audio.currentTime / dur) * 100) + "%";
      time.textContent = fmt(Math.max(0, dur - audio.currentTime));
    });
    audio.addEventListener("ended", () => { if (playing === audio) playing = null; audio.currentTime = 0; reset(); });
    audio.addEventListener("pause", () => { if (!audio.ended) { btn.innerHTML = ICON_PLAY; btn.setAttribute("aria-label", "Play voice message"); } });
    audio.addEventListener("error", () => { reset(); addLine("This voice message could not be played.", "sys warn"); });
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (!audio.paused) { audio.pause(); return; }
      if (playing && playing !== audio) playing.pause();
      playing = audio;
      audio.play().then(() => { btn.innerHTML = ICON_PAUSE; btn.setAttribute("aria-label", "Pause voice message"); }).catch(() => {});
    });
  }

  function addVoice(who, blob, dur, id) {
    const url = URL.createObjectURL(blob);
    urls.push(url);
    const entry = addRow(who, (b) => buildVoice(b, url, dur));
    if (id) register(entry, id);
    return entry;
  }

  // ---- Voice recording ----
  const canRecord = !!(window.MediaRecorder && navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  if (!canRecord) micBtn.hidden = true;

  function pickMime() {
    for (const m of ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4"]) {
      if (MediaRecorder.isTypeSupported(m)) return m;
    }
    return "";
  }

  async function startRec() {
    if (rec || state !== "chatting") return;
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (e) {
      addLine(e && e.name === "NotFoundError" ? "No microphone found." : "Microphone blocked. Allow microphone access in your browser to send voice messages.", "sys warn");
      return;
    }
    if (state !== "chatting") { stream.getTracks().forEach((t) => t.stop()); return; }
    let recorder;
    try {
      const mimeType = pickMime();
      recorder = new MediaRecorder(stream, mimeType ? { mimeType, audioBitsPerSecond: 24000 } : { audioBitsPerSecond: 24000 });
    } catch {
      stream.getTracks().forEach((t) => t.stop());
      addLine("Voice messages are not supported in this browser.", "sys warn");
      return;
    }
    const r = rec = { recorder, stream, chunks: [], start: Date.now(), cancelled: false, timer: null };
    recorder.ondataavailable = (e) => { if (e.data && e.data.size) r.chunks.push(e.data); };
    recorder.onstop = () => finishRec(r);
    recorder.start(250);
    composer.hidden = true; recBar.hidden = false;
    recTime.textContent = "0:00";
    r.timer = setInterval(() => {
      const sec = (Date.now() - r.start) / 1000;
      recTime.textContent = fmt(sec);
      if (sec >= MAX_VOICE_SEC) stopRec(false);
    }, 250);
  }

  function stopRec(cancel) {
    if (!rec) return;
    rec.cancelled = cancel;
    clearInterval(rec.timer);
    if (rec.recorder.state !== "inactive") rec.recorder.stop(); else finishRec(rec);
  }
  const cancelRec = () => stopRec(true);

  function finishRec(r) {
    if (rec !== r) return;
    rec = null;
    clearInterval(r.timer);
    r.stream.getTracks().forEach((t) => t.stop());
    recBar.hidden = true; composer.hidden = false;
    if (r.cancelled || state !== "chatting") return;
    const dur = Math.min((Date.now() - r.start) / 1000, MAX_VOICE_SEC);
    const blob = new Blob(r.chunks, { type: r.recorder.mimeType || "audio/webm" });
    if (dur < 0.6 || !blob.size) return addLine("Voice message too short.", "sys warn");
    if (blob.size > MAX_VOICE_BYTES) return addLine("Voice message is too large. Try a shorter one.", "sys warn");
    sendVoice(blob, dur);
  }

  async function sendVoice(blob, dur) {
    const entry = addVoice("me", blob, dur, 0);
    trackMine(entry);
    const audio = await blob.arrayBuffer();
    socket.timeout(15000).emit("voice", { audio, mime: blob.type, dur }, (err, res) => {
      if (err || !res || res.error) {
        dropEntry(entry);
        addLine(res && res.error === "slow" ? "Too many voice messages. Wait a moment." : "Voice message could not be sent.", "sys warn");
        return;
      }
      register(entry, res.id);
    });
  }

  micBtn.addEventListener("click", startRec);
  $("recCancel").addEventListener("click", cancelRec);
  $("recSend").addEventListener("click", () => stopRec(false));

  // ---- State ----
  function setState(s) {
    state = s;
    const chatting = s === "chatting";
    if (!chatting) { cancelRec(); closePicker(); }
    input.disabled = !chatting;
    sendBtn.disabled = !chatting;
    micBtn.disabled = !chatting;
    reportBtn.disabled = !chatting;
    typingEl.hidden = true;
    nextBtn.textContent = s === "ended" ? "New chat" : "Next";
    nextBtn.disabled = s === "waiting";
    if (chatting) input.focus();
  }

  function closeChat(statusText, line, cls) {
    setState("ended");
    setStatus(statusText);
    if (line) addLine(line, cls || "sys");
  }

  function connect() {
    socket = io({ auth: { deviceId: deviceId(), adult: true } });

    socket.on("waiting", () => { setState("waiting"); setStatus("Looking for someone…"); });
    socket.on("matched", () => {
      clearLog();
      setState("chatting");
      setStatus("Connected to a stranger");
      addLine("You are connected. Say hello! (হ্যালো বলুন!)", "sys");
      addLine("Tap a message to react to it.", "sys");
    });
    socket.on("message", (m) => {
      typingEl.hidden = true;
      addText("them", m.text, m.id);
      lastIncoming = m.id;
      markSeen();
    });
    socket.on("voice", (m) => {
      typingEl.hidden = true;
      addVoice("them", new Blob([m.audio], { type: m.mime }), m.dur, m.id);
      lastIncoming = m.id;
      markSeen();
    });
    socket.on("seen", (id) => { if (id > seenUpTo) { seenUpTo = id; updateStatus(); } });
    socket.on("react", (id, emoji) => {
      const e = byId.get(id);
      if (!e || (emoji !== null && !EMOJIS.includes(emoji))) return;
      e.react.them = emoji;
      renderReacts(e);
    });
    socket.on("typing", (on) => { typingEl.hidden = !on; });
    socket.on("partner-left", () => closeChat("The stranger left", "The stranger left the chat."));
    socket.on("idle", () => closeChat("Chat closed", "Chat closed because nobody wrote for a while."));
    socket.on("reported", () => closeChat("Reported", "Thanks. The chat is closed and your report was sent."));
    socket.on("slow-down", () => addLine("You are sending too fast. Wait a moment.", "sys warn"));
    socket.on("banned", (d) => closeChat("Blocked", `You were reported by several people and are blocked for ${d && d.minutes ? d.minutes : 30} minutes.`, "sys warn"));
    socket.on("server-restart", () => setStatus("Server is restarting. Reconnecting…"));
    socket.on("online", (n) => { onlineEl.textContent = n + " online"; });

    socket.on("disconnect", () => {
      if (state !== "ended") setState("ended");
      setStatus("Connection lost. Reconnecting…");
    });
    socket.on("connect", () => {
      if (state === "ended") setStatus("Connected. Press New chat.");
    });
    socket.on("connect_error", (e) => {
      const msg = {
        country: "This site is only available in Bangladesh.",
        banned: "You are blocked for a while because of reports.",
        "too-many": "Too many connections from your network. Wait a minute and retry.",
        full: "The site is full right now. Try again in a minute.",
        adult: "You must confirm that you are 18 or older.",
      }[e.message] || "Cannot connect. Check your internet.";
      closeChat(msg);
    });
  }

  function send() {
    const t = input.value.trim();
    if (!t || state !== "chatting") return;
    const entry = addText("me", t, 0);
    trackMine(entry);
    socket.emit("message", t, (res) => {
      if (!res) { dropEntry(entry); return; } // blocked by the server (too fast, repeated, empty after filtering)
      entry.bubble.textContent = res.text;
      register(entry, res.id);
      if (res.masked && !maskHintShown) {
        maskHintShown = true;
        addLine("Links, phone numbers and some words are hidden for safety.", "sys");
      }
    });
    input.value = "";
    input.style.height = "auto";
    stopTyping();
  }

  function stopTyping() {
    clearTimeout(typingTimer);
    if (iAmTyping) { iAmTyping = false; socket.emit("typing", false); }
  }

  const syncStart = () => { startBtn.disabled = !agree.checked; };
  agree.addEventListener("change", syncStart);
  syncStart();

  startBtn.addEventListener("click", () => {
    if (!agree.checked) return;
    home.hidden = true; chat.hidden = false;
    connect();
    setState("waiting");
    socket.emit("find");
  });

  nextBtn.addEventListener("click", () => {
    if (!socket || !socket.connected) return;
    if (state === "chatting") socket.emit("leave");
    clearLog();
    setState("waiting");
    setStatus("Looking for someone…");
    socket.emit("find");
  });

  reportBtn.addEventListener("click", () => { if (state === "chatting") dlg.showModal(); });
  dlg.addEventListener("close", () => {
    if (dlg.returnValue === "ok" && state === "chatting") {
      const r = dlg.querySelector('input[name="reason"]:checked');
      socket.emit("report", r ? r.value : "other");
    }
    dlg.returnValue = "";
  });

  sendBtn.addEventListener("click", send);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
  });
  input.addEventListener("input", () => {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 120) + "px";
    if (state !== "chatting") return;
    if (!iAmTyping) { iAmTyping = true; socket.emit("typing", true); }
    clearTimeout(typingTimer);
    typingTimer = setTimeout(stopTyping, 1500);
  });
})();
