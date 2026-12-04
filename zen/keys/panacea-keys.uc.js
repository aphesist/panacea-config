// ==UserScript==
// @name        Panacea keys
// @description Keyboard navigation for Zen (Vimium-like, drawn in Panacea's look): link hints with
//              an action menu, a command bar (centred palette and one rising out of the dock),
//              find from the dock, a cheat sheet and a side panel, and desktop actions (Claude,
//              the Obsidian vault, mpv, yt-dlp, wallpaper) that report on the island.
// ==/UserScript==
// Part of panacea-config (zen/keys). Keys and actions: chrome/keys.json (reloads live; defaults in
// chrome/JS/panacea-keys/keys.default.json). Look: chrome/panacea-keys.css (reloads live).
// Off: about:config, panacea.keys.enabled = false (live).
// The mode lives in one place (setMode below): <html panacea-keys-mode="normal|insert|hint|pass|
// command|find|help"> plus a "PanaceaKeysMode" event on window ({detail: {mode, previous}}), for
// the mode tab (P1, modeTab below) and anything else that wants it.
(function () {
  if (window.PanaceaKeys) return;
  const XH = "http://www.w3.org/1999/xhtml";
  const CHROME = PathUtils.join(PathUtils.profileDir, "chrome");
  const CSS_FILE = PathUtils.join(CHROME, "panacea-keys.css");
  const USER_FILE = PathUtils.join(CHROME, "keys.json");
  const DEFAULT_FILE = PathUtils.join(CHROME, "JS", "panacea-keys", "keys.default.json");
  const ACTORS = "chrome://userscripts/content/panacea-keys/";
  const PREF = "panacea.keys.enabled";
  const HOME = Services.dirsvc.get("Home", Ci.nsIFile).path;
  const QS_DIR = PathUtils.join(HOME, ".config", "panacea");
  const lazy = {};
  ChromeUtils.defineESModuleGetters(lazy, {
    Subprocess: "resource://gre/modules/Subprocess.sys.mjs",
    Downloads: "resource://gre/modules/Downloads.sys.mjs",
    PlacesUtils: "resource://gre/modules/PlacesUtils.sys.mjs",
  });
  if (!Services.prefs.prefHasUserValue(PREF)) Services.prefs.setBoolPref(PREF, true);

  // ------------------------------------------------------------------ the page actor (once per process)
  try {
    ChromeUtils.registerWindowActor("PanaceaKeys", {
      parent: { esModuleURI: ACTORS + "PanaceaKeysParent.sys.mjs" },
      child: {
        esModuleURI: ACTORS + "PanaceaKeysChild.sys.mjs",
        events: {
          keydown: { capture: true }, keyup: { capture: true },
          focusin: {}, focusout: {},
          mouseover: { capture: true, passive: true },
          pagehide: { createActor: false },
        },
      },
      allFrames: true,
      messageManagerGroups: ["browsers"],
      // web and file:// pages run in "untrusted" processes: without this the actor never loads there
      safeForUntrustedWebProcess: true,
    });
  } catch (e) {
    if (e.name !== "NotSupportedError") console.error("panacea-keys: actor", e);
  }

  // ------------------------------------------------------------------ about:keys (the settings page, once per process)
  // An about: module serving chrome/JS/panacea-keys/settings.html. It loads in the parent process with
  // chrome rights, so the page can read and write keys.json itself.
  const SETTINGS_PAGE = ACTORS + "settings.html";
  let ABOUT_URL = "about:keys";
  try {
    const reg = Components.manager.QueryInterface(Ci.nsIComponentRegistrar);
    const CONTRACT = "@mozilla.org/network/protocol/about;1?what=keys";
    if (!reg.isContractIDRegistered(CONTRACT)) {
      const about = {
        QueryInterface: ChromeUtils.generateQI(["nsIAboutModule"]),
        newChannel(uri, loadInfo) {
          const ch = Services.io.newChannelFromURIWithLoadInfo(Services.io.newURI(SETTINGS_PAGE), loadInfo);
          ch.originalURI = uri;
          return ch;
        },
        getURIFlags: () => Ci.nsIAboutModule.ALLOW_SCRIPT | Ci.nsIAboutModule.HIDE_FROM_ABOUTABOUT,
        getChromeURI: () => Services.io.newURI(SETTINGS_PAGE),
      };
      const factory = { createInstance: (iid) => about.QueryInterface(iid), QueryInterface: ChromeUtils.generateQI(["nsIFactory"]) };
      reg.registerFactory(Components.ID("{3c5e9a1d-7b2f-4c8e-9d61-5a0f2b7e4c19}"), "about:keys", CONTRACT, factory);
    }
  } catch (e) { console.error("panacea-keys: about:keys", e); ABOUT_URL = SETTINGS_PAGE; }

  // ------------------------------------------------------------------ icons (Phosphor, as the island)
  const ICON = {
    "arrow-square-out": 58846, plus: 58324, copy: 57802, link: 58082, "film-strip": 59282, "download-simple": 57868,
    "paper-plane-tilt": 58264, "note-pencil": 58188, monitor: 58158, image: 58058, "floppy-disk": 57928, tabs: 59256,
    "clock-counter-clockwise": 57760, "bookmark-simple": 57578, keyboard: 58072, "magnifying-glass": 58124,
    "caret-up": 57660, "caret-down": 57654, "cursor-click": 59336, "mouse-scroll": 58162, "arrow-left": 57432,
    "arrow-right": 57452, x: 58614, "arrow-counter-clockwise": 57400, "eye-slash": 57892, terminal: 58494, globe: 57992,
    "music-notes": 58176, "shield-check": 58380, camera: 57614, "spotify-logo": 58990, "markdown-logo": 58632,
    "mask-happy": 59892, "check-circle": 57732, info: 58062, "warning-circle": 58594, gear: 57968, house: 58050,
    sidebar: 60086, question: 58344, play: 58320, lightning: 58078, list: 58096, "text-aa": 59118,
  };
  const glyph = (name) => String.fromCodePoint(ICON[name] || ICON.lightning);

  // ------------------------------------------------------------------ built-in commands
  // name: [label, help group, icon, detail]
  const G = { scroll: "Scroll & move", hints: "Links & hints", tabs: "Tabs", find: "Find & yank", desk: "To the desktop", modes: "Modes", page: "Page" };
  const BUILTIN = {
    scrollDown: ["Scroll down", G.scroll, "mouse-scroll"], scrollUp: ["Scroll up", G.scroll, "mouse-scroll"],
    scrollLeft: ["Scroll left", G.scroll, "mouse-scroll"], scrollRight: ["Scroll right", G.scroll, "mouse-scroll"],
    scrollHalfDown: ["Half page down", G.scroll, "mouse-scroll"], scrollHalfUp: ["Half page up", G.scroll, "mouse-scroll"],
    scrollPageDown: ["Page down", G.scroll, "mouse-scroll"], scrollPageUp: ["Page up", G.scroll, "mouse-scroll"],
    scrollTop: ["Top of the page", G.scroll, "caret-up"], scrollBottom: ["Bottom of the page", G.scroll, "caret-down"],
    back: ["Back", G.scroll, "arrow-left"], forward: ["Forward", G.scroll, "arrow-right"],
    focusInput: ["Focus first input", G.scroll, "text-aa"],
    hints: ["Open link", G.hints, "cursor-click", "hint, then type its letters"],
    hintsBackground: ["Open link in background tab", G.hints, "plus"],
    hintsChooser: ["Link actions", G.hints, "list", "hint, then pick what to do"],
    hintsCopy: ["Copy a link", G.hints, "copy"],
    prevTab: ["Previous tab", G.tabs, "tabs"], nextTab: ["Next tab", G.tabs, "tabs"],
    firstTab: ["First tab", G.tabs, "tabs"], lastTab: ["Last tab", G.tabs, "tabs"],
    closeTab: ["Close tab", G.tabs, "x"], restoreTab: ["Restore closed tab", G.tabs, "arrow-counter-clockwise"],
    newTab: ["New tab", G.tabs, "plus"], duplicateTab: ["Duplicate tab", G.tabs, "copy"], pinTab: ["Pin / unpin tab", G.tabs, "tabs"],
    find: ["Find in page", G.find, "magnifying-glass"], findNext: ["Next match", G.find, "caret-down"], findPrev: ["Previous match", G.find, "caret-up"],
    copyUrl: ["Copy URL", G.find, "link"], copyMarkdown: ["Copy as Markdown", G.find, "markdown-logo", "[title](url)"],
    reload: ["Reload", G.page, "arrow-counter-clockwise"], reloadHard: ["Reload, skip cache", G.page, "arrow-counter-clockwise"],
    zoomIn: ["Zoom in", G.page, "plus"], zoomOut: ["Zoom out", G.page, "mouse-scroll"], zoomReset: ["Reset zoom", G.page, "mouse-scroll"],
    insertMode: ["Insert mode", G.modes, "text-aa", "keys go to the page until Esc"],
    passthrough: ["Passthrough", G.modes, "eye-slash", "all keys go to the page"],
    commandPalette: ["Command palette", G.modes, "terminal"], commandDock: ["Command bar (dock)", G.modes, "terminal"],
    help: ["Keys cheat sheet", G.modes, "keyboard"], helpSide: ["Keys side panel", G.modes, "sidebar"],
    keysSettings: ["Keys settings", G.modes, "gear", "about:keys: keys, actions, look"],
  };
  const DESK_ICON = { claude: "paper-plane-tilt", vault: "note-pencil", mpv: "film-strip", download: "download-simple",
    wallpaper: "monitor", saveImage: "floppy-disk" };
  // the hint action menu (A1d): action -> [label, icon, desktop?]
  const CHOICE = {
    open: ["Open", "arrow-square-out"], newTab: ["Open in new tab", "plus"], backgroundTab: ["Open in background tab", "tabs"],
    privateWindow: ["Open in private window", "mask-happy"], copyLink: ["Copy link", "copy"], copyMarkdown: ["Copy as Markdown", "markdown-logo"],
    openInMpv: ["Open in mpv", "film-strip", true], download: ["Download", "download-simple", true],
    sendToClaude: ["Send to Claude", "paper-plane-tilt", true], saveToVault: ["Save to vault", "note-pencil", true],
    setWallpaper: ["Set as wallpaper", "monitor", true], saveImage: ["Save image…", "floppy-disk", true],
  };

  // ------------------------------------------------------------------ config (keys.json over the defaults)
  let cfg = null, defaults = null, cfgMtime = -1, defMtime = -1;
  const NAMED = { esc: "Esc", escape: "Esc", cr: "CR", enter: "CR", return: "CR", space: "Space", tab: "Tab", bs: "BS",
    backspace: "BS", del: "Del", delete: "Del", up: "Up", down: "Down", left: "Left", right: "Right",
    pageup: "PageUp", pagedown: "PageDown", home: "Home", end: "End", insert: "Insert" };
  function canonToken(t) {
    if (t.length === 1 || !t.startsWith("<") || !t.endsWith(">") || t === "<>") return t;
    const parts = t.slice(1, -1).split("-");
    let base = parts.pop();
    if (base === "" && parts.length) { parts.pop(); base = "-"; }   // <C-->
    const m = new Set(parts.map((p) => p.toUpperCase()));
    if (NAMED[base.toLowerCase()]) base = NAMED[base.toLowerCase()];
    else if (/^f\d{1,2}$/i.test(base)) base = base.toUpperCase();
    const mods = ["C", "A", "M"].filter((x) => m.has(x));
    if (base.length === 1) {
      if (!mods.length) return m.has("S") ? base.toUpperCase() : base;   // <S-a> = A
      if (/[A-Z]/.test(base)) m.add("S");
      base = base.toLowerCase();
    }
    if (m.has("S") && !(base.length === 1 && !/[a-z]/.test(base))) mods.push("S");
    return mods.length ? `<${mods.join("-")}-${base}>` : `<${base}>`;
  }
  const tokens = (seq) => (seq.match(/<[^<>]+>|./gu) || []).map(canonToken);
  const canon = (seq) => tokens(seq).join("");
  function mergeMap(a, b) {
    const out = {};
    for (const [k, v] of Object.entries(a || {})) out[canon(k)] = v;
    for (const [k, v] of Object.entries(b || {})) out[canon(k)] = v;
    for (const k of Object.keys(out)) if (!out[k]) delete out[k];
    return out;
  }
  const expandHome = (p) => String(p || "").replace(/^~(?=\/|$)/, HOME).replace(/\$HOME|\$\{HOME\}/g, HOME);

  async function readJSON(path) {
    const txt = await IOUtils.readUTF8(path);
    return JSON.parse(txt);
  }
  async function loadConfig(force) {
    let um = 0, dm = 0;
    try { dm = (await IOUtils.stat(DEFAULT_FILE)).lastModified; } catch (e) {}
    try { um = (await IOUtils.stat(USER_FILE)).lastModified; } catch (e) {}
    if (!force && um === cfgMtime && dm === defMtime && cfg) return;
    const first = cfgMtime === -1;
    cfgMtime = um; defMtime = dm;
    try { defaults = await readJSON(DEFAULT_FILE); } catch (e) { defaults = defaults || { settings: {}, keys: {}, global: {}, chooser: {}, actions: {} }; console.error("panacea-keys: defaults", e); }
    let user = {};
    if (um) {
      try { user = await readJSON(USER_FILE); }
      catch (e) { if (!first) toast(`keys.json: ${String(e.message || e).slice(0, 120)}`, { caption: "Keys · not reloaded", icon: "warning-circle", error: true }); if (cfg) return; }
    }
    const actions = {};
    for (const [k, v] of Object.entries(defaults.actions || {})) actions[k] = { ...v };
    for (const [k, v] of Object.entries(user.actions || {})) actions[k] = v ? { ...(actions[k] || {}), ...v } : undefined;
    for (const k of Object.keys(actions)) if (!actions[k]) delete actions[k];
    const next = {
      settings: { ...(defaults.settings || {}), ...(user.settings || {}) },
      keys: mergeMap(defaults.keys, user.keys),
      global: mergeMap(defaults.global, user.global),
      chooser: mergeMap(defaults.chooser, user.chooser),
      actions,
      theme: { ...(defaults.theme || {}), ...(user.theme || {}) },
    };
    if (!Array.isArray(next.settings.chooserOrder)) next.settings.chooserOrder = Object.keys(CHOICE);
    next.settings.enabled = next.settings.enabled !== false && Services.prefs.getBoolPref(PREF, true);
    const prefixes = new Set();
    for (const k of Object.keys(next.keys)) {
      const t = tokens(k);
      for (let i = 1; i < t.length; i++) prefixes.add(t.slice(0, i).join(""));
    }
    next.prefixes = [...prefixes];
    cfg = next;
    share();
    applyTheme();
    if (!first && mainWindow() && !/^about:keys|panacea-keys\/settings/.test(gBrowser.currentURI?.spec || "")) toast("keys.json reloaded", { caption: "Keys", icon: "check-circle" });
  }
  // "theme" in keys.json: CSS variables over panacea-keys.css's defaults (accent -> --pk-accent),
  // plus hint-style (pill | badge) as an attribute
  let themed = [];
  function applyTheme() {
    const rootEl = document.documentElement;
    for (const name of themed) rootEl.style.removeProperty(name);
    themed = [];
    rootEl.setAttribute("pk-hint-style", "pill");
    for (const [k, v] of Object.entries(cfg?.theme || {})) {
      if (v === "" || v == null) continue;
      if (k === "hint-style") { rootEl.setAttribute("pk-hint-style", String(v)); continue; }
      const name = "--pk-" + k.replace(/^--pk-/, "");
      rootEl.style.setProperty(name, String(v));
      themed.push(name);
    }
  }
  function share() {
    if (!cfg) return;
    try {
      Services.ppmm.sharedData.set("PanaceaKeys:config", {
        enabled: cfg.settings.enabled, settings: cfg.settings, keys: cfg.keys, prefixes: cfg.prefixes, disabledOn: cfg.settings.disabledOn || [],
      });
      Services.ppmm.sharedData.flush();
    } catch (e) { console.error("panacea-keys: share", e); }
  }
  const mainWindow = () => Services.wm.getMostRecentWindow("navigator:browser") === window;

  // ------------------------------------------------------------------ the look (live reload)
  const wu = window.windowUtils;
  let sheet = null, cssMtime = 0;
  async function loadCSS() {
    let st;
    try { st = await IOUtils.stat(CSS_FILE); } catch (e) { return; }
    if (sheet && st.lastModified === cssMtime) return;
    cssMtime = st.lastModified;
    const uri = PathUtils.toFileURI(CSS_FILE) + "?v=" + cssMtime;
    if (sheet) { try { wu.removeSheetUsingURIString(sheet, wu.USER_SHEET); } catch (e) {} }
    wu.loadSheetUsingURIString(uri, wu.USER_SHEET);
    sheet = uri;
  }

  // ------------------------------------------------------------------ the mode: one place
  const baseMode = new WeakMap();          // browser -> "normal" | "insert" (reported by the page)
  let transient = null;                    // "hint" | "command" | "find" | "help" while one is open
  let pass = false;                        // passthrough (all keys to the page)
  let mode = "";
  function setMode() {
    const b = gBrowser?.selectedBrowser;
    const m = transient || (pass ? "pass" : (b && baseMode.get(b)) || "normal");
    if (m === mode) return;
    const previous = mode;
    mode = m;
    document.documentElement.setAttribute("panacea-keys-mode", m);
    window.dispatchEvent(new CustomEvent("PanaceaKeysMode", { detail: { mode: m, previous } }));
    try { modeTab(m); } catch (e) { console.error("panacea-keys modeTab", e); }
  }

  // ------------------------------------------------------------------ the mode tab (P1)
  // A tab of the frame's black rising out of the page's bottom-left corner while in a mode, saying
  // the mode; it sinks back when the mode ends (settings.modeIndicator: "on" | "off").
  // Normal mode, and the modes with their own surface (command, find, help), show nothing.
  const MODE_TAB = { insert: ["\uE7D8", "insert"], hint: ["\uE1D8", "hint"], pass: ["\uE3DE", "passthrough"] };
  function modeTab(m) {
    const how = cfg?.settings?.modeIndicator || "on";
    let t = $("pk-mode");
    if (how === "off" || !MODE_TAB[m]) { t?.classList.add("hide"); return; }
    if (!t) {
      t = el("div", "pk-mode hide"); t.id = "pk-mode";
      const clip = el("div", "clip"), inner = el("div", "in");
      inner.append(el("i", "pk-ic f"), el("span", "w"));
      clip.appendChild(inner); t.appendChild(clip);
      layer().appendChild(t);
    }
    const b = gBrowser.selectedBrowser, r = (b?.closest?.(".browserSidebarContainer") || b).getBoundingClientRect();
    t.style.left = r.left + "px";
    t.style.bottom = Math.max(0, window.innerHeight - r.bottom) + "px";
    const wasHidden = t.classList.contains("hide");
    const inner = t.querySelector(".in"), clip = t.querySelector(".clip");
    t.dataset.m = m;
    inner.querySelector(".pk-ic").textContent = MODE_TAB[m][0];
    inner.querySelector(".w").textContent = MODE_TAB[m][1];
    if (wasHidden) { clip.style.width = "0px"; t.getBoundingClientRect(); }   // grows from nothing as it rises
    clip.style.width = inner.offsetWidth + "px";
    t.classList.remove("hide");
    t.classList.remove("pop"); void t.offsetWidth; t.classList.add("pop");    // the label slides in on each change
  }
  function setTransient(m) { transient = m; setMode(); }
  function setPass(on) {
    pass = on;
    try { Services.ppmm.sharedData.set("PanaceaKeys:state", { pass }); Services.ppmm.sharedData.flush(); } catch (e) {}
    setMode();
    toast(on ? "Passthrough: keys go to the page" : "Passthrough off", { caption: "Keys", icon: on ? "eye-slash" : "keyboard",
      sub: on ? `${keyFor("passthrough") || "Shift+Esc"} to come back` : "" });
  }

  // ------------------------------------------------------------------ helpers
  function el(tag, cls, text) {
    const e = document.createElementNS(XH, tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function icon(name, fill) { const i = el("span", "pk-ic" + (fill ? " f" : "")); i.textContent = glyph(name); return i; }
  function kbd(t) { return el("span", "pk-kbd", t); }
  const PRETTY = { "<CR>": "⏎", "<Esc>": "Esc", "<Space>": "Space", "<Tab>": "Tab", "<S-Esc>": "⇧Esc", "<Up>": "↑", "<Down>": "↓",
    "<BS>": "⌫", "<S-Space>": "⇧Space" };
  function prettyToken(t) {
    if (PRETTY[t]) return PRETTY[t];
    const m = t.match(/^<(.+)-(.+)>$/);
    if (m) {
      const mods = m[1].split("-").map((x) => ({ C: "⌃", A: "⌥", M: "◆", S: "⇧" })[x] || x).join("");
      return mods + (m[2].length === 1 ? m[2].toUpperCase() : m[2]);
    }
    return t.replace(/^<|>$/g, "");
  }
  // keys shown as caps: "gg" -> [gg], "<C-S-p>" -> [⌃⇧P]
  function keyCaps(seq) {
    const t = tokens(seq);
    if (t.every((x) => x.length === 1)) return [t.join("")];
    return t.map(prettyToken);
  }
  function keysFor(action) {
    const out = [];
    for (const [k, v] of Object.entries(cfg?.global || {})) if (v === action) out.push(k);
    for (const [k, v] of Object.entries(cfg?.keys || {})) if (v === action) out.push(k);
    return out;
  }
  const keyFor = (action) => { const k = keysFor(action)[0]; return k ? keyCaps(k).join(" ") : ""; };
  const shq = (s) => "'" + String(s ?? "").replace(/'/g, "'\\''") + "'";
  const clip = (s) => { Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(String(s)); };
  const hostOf = (u) => { try { return new URL(u).host.replace(/^www\./, ""); } catch (e) { return ""; } };
  const shortUrl = (u) => { try { const x = new URL(u); return (x.host.replace(/^www\./, "") + x.pathname + x.search).replace(/\/$/, ""); } catch (e) { return u; } };
  const MEDIA_RE = /youtube\.com\/(watch|shorts|live|embed)|youtu\.be\/|vimeo\.com\/\d|twitch\.tv\/|dailymotion\.com\/video|soundcloud\.com\/|bandcamp\.com\/(track|album)|tiktok\.com\/.+\/video|x\.com\/.+\/status|twitter\.com\/.+\/status|reddit\.com\/r\/.+\/comments|streamable\.com\//i;
  const FILE_MEDIA_RE = /\.(mp4|webm|mkv|mov|m4v|avi|mp3|m4a|ogg|oga|opus|flac|wav|m3u8|mpd)(\?|#|$)/i;
  const isMedia = (u, kind) => kind === "video" || MEDIA_RE.test(u || "") || FILE_MEDIA_RE.test(u || "");
  const actorOf = (browser) => browser?.browsingContext?.currentWindowGlobal?.getActor("PanaceaKeys");
  async function ask(name, data, browser = gBrowser.selectedBrowser) {
    try { return await actorOf(browser)?.sendQuery(name, data || {}); } catch (e) { return null; }
  }
  const contentRect = () => (document.getElementById("tabbrowser-tabbox") || gBrowser.selectedBrowser).getBoundingClientRect();
  function zoomOf(browser) { try { return ZoomManager.getZoomForBrowser(browser) || 1; } catch (e) { return browser.fullZoom || 1; } }

  // ------------------------------------------------------------------ the layer
  let root = null;
  function layer() {
    if (root?.isConnected) return root;
    root = el("div");
    root.id = "pk-root";
    const toasts = el("div"); toasts.id = "pk-toasts";
    const hints = el("div"); hints.id = "pk-hints";
    const trap = el("input"); trap.id = "pk-trap"; trap.setAttribute("tabindex", "-1"); trap.setAttribute("aria-hidden", "true");
    root.append(hints, toasts, trap);
    (document.body || document.documentElement).appendChild(root);
    trap.addEventListener("keydown", onTrapKey, true);
    trap.addEventListener("keyup", onTrapKeyUp, true);
    trap.addEventListener("blur", () => setTimeout(() => {
      if (document.activeElement !== trap && (hintState || chooserState)) { endHints(true); closeChooser(true); }
    }, 0));
    return root;
  }
  const $ = (id) => document.getElementById(id);

  // ------------------------------------------------------------------ toasts (A6a: browser-only results)
  function toast(text, opts = {}) {
    if (!document.body) return;
    const box = layer().querySelector("#pk-toasts");
    for (const old of box.children) old.classList.add("old");
    while (box.children.length > 2) box.firstChild.remove();
    const t = el("div", "toast pk-glass" + (opts.error ? " err" : ""));
    const tx = el("div", "tx");
    tx.append(el("span", "c1", opts.caption || "Zen"), el("span", "c2", text));
    t.append(icon(opts.icon || "check-circle", !opts.error), tx);
    box.appendChild(t);
    const secs = (cfg?.settings.toastSeconds || 3) * 1000 + (opts.error ? 1500 : 0);
    setTimeout(() => { t.classList.add("gone"); setTimeout(() => t.remove(), 300); }, secs);
  }

  // ------------------------------------------------------------------ the desktop (A6b: island notifications)
  // (tests: PANACEA_KEYS_TEST_LOG=<file> writes island calls and notifications there instead)
  const TEST_LOG = Services.env.get("PANACEA_KEYS_TEST_LOG");
  const testLog = (line) => IOUtils.writeUTF8(TEST_LOG, line + "\n", { mode: "append" }).catch(() => {});
  function island(fn, ...args) {
    if (TEST_LOG) return testLog(`island ${fn} ${args.join(" ")}`);
    try {
      lazy.Subprocess.call({ command: "/usr/bin/qs", arguments: ["-p", QS_DIR, "ipc", "call", "pill", fn, ...args] })
        .then((p) => p.wait()).catch(() => {});
    } catch (e) {}
  }
  async function sh(cmd, { wait = true } = {}) {
    try {
      const p = await lazy.Subprocess.call({ command: "/bin/sh", arguments: ["-c", cmd], stderr: "stdout", environmentAppend: true, environment: {} });
      if (!wait) { p.stdout.close?.().catch?.(() => {}); return { proc: p }; }
      let out = "", chunk;
      while ((chunk = await p.stdout.readString())) out += chunk;
      const { exitCode } = await p.wait();
      return { out: out.trim(), code: exitCode };
    } catch (e) { return { out: String(e), code: -1 }; }
  }
  const haveCache = {};
  async function have(bin) {
    if (bin in haveCache) return haveCache[bin];
    const r = await sh(`command -v ${shq(bin)}`);
    return (haveCache[bin] = r.code === 0);
  }
  // summary/body on the island (it is the notification server); an "Open" action runs `open`
  async function notify(summary, body, open) {
    if (TEST_LOG) return testLog(`notify ${summary} | ${body || ""}${open ? " [open]" : ""}`);
    const args = ["-a", "Zen", "-i", "zen-browser", summary, body || ""];
    if (open) args.unshift("-A", "open=Open");
    try {
      const p = await lazy.Subprocess.call({ command: "/usr/bin/notify-send", arguments: args });
      if (!open) { p.wait().catch(() => {}); return; }
      let out = "", c;
      while ((c = await p.stdout.readString())) out += c;
      await p.wait();
      if (out.trim() === "open") open();
    } catch (e) { toast(body ? `${summary}: ${body}` : summary, { caption: "System", icon: "info" }); }
  }

  // ------------------------------------------------------------------ context for actions
  // target: {url, title, selection, kind, src, text, page}
  async function pageTarget(browser = gBrowser.selectedBrowser, selection) {
    const c = (await ask("context", {}, browser)) || {};
    const url = browser.currentURI?.spec || c.url || "";
    return { page: true, url, title: browser.contentTitle || c.title || url, selection: selection ?? c.selection ?? "",
      image: c.image || "", ogImage: c.ogImage || "", description: c.description || "", text: c.text || "",
      kind: c.contentType?.startsWith("image/") ? "image" : (c.hasVideo ? "video" : "page"),
      src: c.contentType?.startsWith("image/") ? url : (c.image || "") };
  }
  function fill(tpl, t, extra = {}) {
    const v = { url: t.url, title: t.title, selection: t.selection, text: t.text, file: t.file, dir: t.dir, ...extra };
    return tpl.replace(/\{(url|title|selection|text|file|dir|out)\}/g, (_, k) => shq(v[k] ?? ""));
  }
  const fileName = (s, ext) => (String(s || "untitled").replace(/[\/\\:*?"<>|#^\[\]]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120) || "untitled") + (ext || "");

  async function runAction(name, target) {
    const a = cfg.actions[name];
    if (!a) return toast(`Unknown action “${name}”`, { icon: "warning-circle", error: true });
    try {
      for (const bin of a.requires || []) {
        if (a.builtin === "download" && !isMedia(target.url, target.kind)) break;
        if (!(await have(bin))) {
          return notify(`${a.label}: ${bin} isn't installed`, bin === "yt-dlp" ? "Install it with: sudo pacman -S yt-dlp" : `Install ${bin} first`);
        }
      }
      switch (a.builtin) {
        case "claude": return actClaude(a, target);
        case "vault": return actVault(a, target);
        case "mpv": return actMpv(a, target);
        case "download": return actDownload(a, target);
        case "wallpaper": return actWallpaper(a, target);
        case "saveImage": return actSaveImage(a, target);
      }
      if (!a.shell) return toast(`${a.label}: nothing to run`, { icon: "warning-circle", error: true });
      const cmd = fill(a.shell, { ...target, dir: expandHome(cfg.settings.downloads) });
      const r = await sh(cmd);
      if (r.code !== 0) return notify(`${a.label} failed`, r.out.split("\n").slice(-2).join(" ").slice(0, 200));
      if (a.notify !== false) {
        const n = typeof a.notify === "object" ? a.notify : {};
        notify(n.title || a.label, (n.body || "{out}").replace("{out}", r.out.split("\n").pop() || "Done"));
      }
    } catch (e) {
      console.error("panacea-keys action", name, e);
      notify(`${a.label} failed`, String(e.message || e).slice(0, 200));
    }
  }

  function actClaude(a, t) {
    const quote = t.selection ? "\n" + t.selection.split("\n").map((l) => "> " + l).join("\n") + "\n" : "";
    const url = t.url || "";
    const draft = (a.draft || "About this page: {title}\n{url}\n{quote}\n")
      .replace("{title}", t.title || t.text || url).replace("{url}", url).replace("{quote}", quote).replace("{selection}", t.selection || "");
    island("askAbout", JSON.stringify({ draft, send: false }));
  }

  async function actVault(a, t) {
    let page = t;
    if (!t.page) page = { ...t, title: t.text || t.title || shortUrl(t.url), description: "", text: "" };
    const dir = PathUtils.join(expandHome(cfg.settings.vault), cfg.settings.vaultFolder || "Inbox");
    await IOUtils.makeDirectory(dir, { ignoreExisting: true });
    let name = fileName(page.title || hostOf(page.url), ".md"), path = PathUtils.join(dir, name);
    for (let i = 2; await IOUtils.exists(path) && i < 100; i++) path = PathUtils.join(dir, (name = fileName(page.title, ` ${i}.md`)));
    const yaml = (s) => JSON.stringify(String(s || ""));
    let md = `---\nsource: ${yaml(page.url)}\ntitle: ${yaml(page.title)}\nsaved: ${new Date().toISOString().slice(0, 16).replace("T", " ")}\ntags: [zen]\n---\n\n`;
    md += `# ${page.title || page.url}\n\n[${hostOf(page.url) || page.url}](${page.url})\n\n`;
    if (page.description) md += `${page.description}\n\n`;
    if (page.selection) md += page.selection.split("\n").map((l) => "> " + l).join("\n") + "\n\n";
    else if (page.text) md += page.text.slice(0, 20000) + "\n";
    await IOUtils.writeUTF8(path, md);
    const vault = PathUtils.filename(expandHome(cfg.settings.vault));
    const rel = `${cfg.settings.vaultFolder || "Inbox"}/${name}`;
    notify("Saved to vault", rel, () => sh(`xdg-open ${shq(`obsidian://open?vault=${encodeURIComponent(vault)}&file=${encodeURIComponent(rel)}`)} >/dev/null 2>&1 &`));
  }

  async function actMpv(a, t) {
    const url = t.kind === "video" && t.src && !t.src.startsWith("blob:") && !t.page ? t.src : t.url;
    if (!FILE_MEDIA_RE.test(url) && !(await have("yt-dlp"))) {
      return notify("mpv needs yt-dlp", `To play ${hostOf(url) || "this"} links: sudo pacman -S yt-dlp`);
    }
    const r = await sh(fill(a.shell, { ...t, url }));
    if (r.code !== 0) return notify("mpv failed", r.out.slice(0, 200));
    notify("Playing in mpv", t.title && t.page ? t.title : shortUrl(url));
  }

  async function actDownload(a, t) {
    const url = t.kind === "image" && t.src ? t.src : t.url;
    if (isMedia(url, t.kind) && t.kind !== "image") {
      const dir = expandHome(cfg.settings.downloads);
      notify("Downloading with yt-dlp", t.title && t.page ? t.title : shortUrl(url));
      const r = await sh(fill(a.shell, { ...t, url, dir }));
      const last = r.out.split("\n").filter((l) => /Destination|has already been downloaded|Merging/.test(l)).pop() || "";
      const file = (last.match(/(?:Destination: |Merging formats into ")(.+?)"?$/) || last.match(/\] (.+) has already/))?.[1] || "";
      if (r.code !== 0) return notify("yt-dlp failed", r.out.split("\n").filter((l) => /ERROR/.test(l)).pop()?.slice(0, 200) || `exit ${r.code}`);
      return notify("Downloaded", file ? PathUtils.filename(file) : shortUrl(url),
        () => sh(`xdg-open ${shq(file ? PathUtils.join(dir, PathUtils.filename(file)) : dir)} >/dev/null 2>&1 &`));
    }
    // a normal download, in Zen's own list
    const dir = await lazy.Downloads.getPreferredDownloadsDirectory();
    let name = "download";
    try { name = decodeURIComponent(new URL(url).pathname.split("/").pop()) || hostOf(url) || "download"; } catch (e) {}
    const dl = await lazy.Downloads.createDownload({ source: { url, isPrivate: PrivateBrowsingUtils.isWindowPrivate(window) },
      target: PathUtils.join(dir, fileName(name)) });
    (await lazy.Downloads.getList(lazy.Downloads.ALL)).add(dl);
    dl.start().catch(() => {});
    toast(fileName(name), { caption: "Downloading · Zen", icon: "download-simple" });
  }

  function imageOf(t) {
    if (t.kind === "image" && t.src) return t.src;
    if (t.src && !t.page) return t.src;
    return t.image || "";
  }
  async function fetchImage(url) {
    const r = await fetch(url, { credentials: "include" });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const type = r.headers.get("content-type") || "";
    const buf = new Uint8Array(await r.arrayBuffer());
    let ext = (type.match(/image\/(png|jpe?g|webp|gif|avif|bmp|svg)/) || [])[1] || "";
    if (!ext) ext = (url.match(/\.(png|jpe?g|webp|gif|avif|bmp)(\?|#|$)/i) || [])[1] || "jpg";
    if (ext === "jpeg") ext = "jpg";
    if (ext === "svg") ext = "svg";
    let base = "image";
    try { base = decodeURIComponent(new URL(url).pathname.split("/").pop()).replace(/\.[a-z0-9]{2,5}$/i, "") || hostOf(url) || "image"; } catch (e) {}
    return { buf, ext, base: fileName(base) };
  }
  async function actWallpaper(a, t) {
    const url = imageOf(t);
    if (!url) return toast("Point at an image (hover it, or hint it with Ctrl+letters) first", { caption: "Set as wallpaper", icon: "image", error: true });
    try {
      const img = await fetchImage(url);
      const dir = expandHome(cfg.settings.wallpapers);
      await IOUtils.makeDirectory(dir, { ignoreExisting: true });
      const file = PathUtils.join(dir, `${img.base}.${img.ext}`);
      await IOUtils.write(file, img.buf);
      const r = await sh(fill(a.shell, { ...t, file }));
      if (r.code !== 0) return notify("Wallpaper failed", r.out.slice(0, 200));
      notify("Wallpaper set", PathUtils.filename(file));
    } catch (e) { notify("Wallpaper failed", String(e.message || e)); }
  }
  async function actSaveImage(a, t) {
    const url = imageOf(t);
    if (!url) return toast("Point at an image (hover it, or hint it with Ctrl+letters) first", { caption: "Save image", icon: "image", error: true });
    let img;
    try { img = await fetchImage(url); } catch (e) { return notify("Save image failed", String(e.message || e)); }
    // Zen's save dialog goes through the desktop portal: Panacea's island file picker
    const fp = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
    fp.init(window.browsingContext, "Save image", Ci.nsIFilePicker.modeSave);
    fp.defaultString = `${img.base}.${img.ext}`;
    try { const d = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile); d.initWithPath(PathUtils.join(HOME, "Pictures")); if (d.exists()) fp.displayDirectory = d; } catch (e) {}
    fp.open(async (res) => {
      if (res !== Ci.nsIFilePicker.returnOK && res !== Ci.nsIFilePicker.returnReplace) return;
      try { await IOUtils.write(fp.file.path, img.buf); notify("Image saved", fp.file.path.replace(HOME, "~")); }
      catch (e) { notify("Save image failed", String(e.message || e)); }
    });
  }

  // ------------------------------------------------------------------ built-in commands
  function selectTab(tab) {
    if (!tab) return;
    if (window.gZenWorkspaces?.switchTabIfNeeded) gZenWorkspaces.switchTabIfNeeded(tab);
    else gBrowser.selectedTab = tab;
  }
  const visibleTabs = () => [...(gBrowser.visibleTabs || gBrowser.tabs)].filter((t) => !t.hidden && !t.closing && !t.hasAttribute("zen-empty-tab") && !t.hasAttribute("zen-glance-tab"));
  // the address a target stands for: its link, else its media file; never a page-internal blob:/data:
  // address (a streamed video's src): such a video means the page it plays on
  const realUrl = (u) => (u && !/^(blob|data|javascript):/i.test(u) ? u : "");
  function linkOf(info, browser) {
    const href = realUrl(info.href);
    if (href) return href;
    if (info.kind === "image" || info.kind === "video") {
      const src = realUrl(info.src);
      if (src) return src;
      if (info.kind === "video" && info.src) return browser?.currentURI?.spec || "";
    }
    return "";
  }
  function openUrl(url, where, browser = gBrowser.selectedBrowser) {
    if (!url) return;
    const principal = browser?.contentPrincipal || Services.scriptSecurityManager.createNullPrincipal({});
    if (where === "private") {
      openLinkIn(url, "window", { private: true, triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({ privateBrowsingId: 1 }) });
      return;
    }
    if (where === "current") { openLinkIn(url, "current", { triggeringPrincipal: principal }); return; }
    const tab = gBrowser.addTab(url, { triggeringPrincipal: principal, inBackground: where === "background", relatedToCurrent: true });
    if (where === "tab" && tab) gBrowser.selectedTab = tab;
  }

  async function run(action, ctx = {}) {
    const browser = ctx.browser || gBrowser.selectedBrowser;
    if (!cfg || !action) return;
    switch (action) {
      case "escape": return;
      case "back": return browser.canGoBack ? gBrowser.goBack() : toast("Nothing to go back to", { icon: "arrow-left" });
      case "forward": return browser.canGoForward ? gBrowser.goForward() : toast("Nothing to go forward to", { icon: "arrow-right" });
      case "reload": return BrowserCommands.reload();
      case "reloadHard": return BrowserCommands.reloadSkipCache();
      case "prevTab": case "nextTab": {
        const tabs = visibleTabs(), i = tabs.indexOf(gBrowser.selectedTab);
        if (tabs.length < 2) return;
        return selectTab(tabs[(i + (action === "nextTab" ? 1 : -1) + tabs.length) % tabs.length]);
      }
      case "firstTab": return selectTab(visibleTabs()[0]);
      case "lastTab": return selectTab(visibleTabs().at(-1));
      case "closeTab": return gBrowser.removeTab(gBrowser.selectedTab, { animate: true });
      case "restoreTab": {
        let n = 0;
        try { n = SessionStore.getClosedTabCountForWindow(window); } catch (e) {}
        if (!n) return toast("No closed tabs", { icon: "arrow-counter-clockwise" });
        const cmd = document.getElementById("History:UndoCloseTab");
        if (cmd) return cmd.doCommand();
        return SessionStore.undoCloseTab(window, 0);
      }
      case "newTab": return document.getElementById("cmd_newNavigatorTab")?.doCommand();
      case "duplicateTab": { const t = gBrowser.duplicateTab(gBrowser.selectedTab); gBrowser.selectedTab = t; return; }
      case "pinTab": { const t = gBrowser.selectedTab; return t.pinned ? gBrowser.unpinTab(t) : gBrowser.pinTab(t); }
      case "copyUrl": {
        const u = browser.currentURI?.displaySpec || "";
        clip(u);
        return toast(shortUrl(u), { caption: "Copied URL · Zen", icon: "link" });
      }
      case "copyMarkdown": {
        const u = browser.currentURI?.spec || "", t = (browser.contentTitle || u).replace(/([\[\]])/g, "\\$1");
        clip(`[${t}](${u})`);
        return toast(`[${t}](…)`, { caption: "Copied as Markdown · Zen", icon: "markdown-logo" });
      }
      case "zoomIn": return FullZoom.enlarge();
      case "zoomOut": return FullZoom.reduce();
      case "zoomReset": return FullZoom.reset();
      case "hints": return startHints("follow");
      case "hintsBackground": return startHints("background");
      case "hintsChooser": return startHints("chooser");
      case "hintsCopy": return startHints("copy");
      case "passthrough": return setPass(!pass);
      case "commandPalette": return openCommand("palette");
      case "commandDock": return openCommand("dock");
      case "help": return openSheet();
      case "helpSide": return toggleSide();
      case "keysSettings": return openSettings();
      case "find": return openFind();
      case "findNext": case "findPrev": return findStep(action === "findNext" ? 1 : -1);
      case "scrollDown": case "scrollUp": case "scrollLeft": case "scrollRight": case "scrollHalfDown": case "scrollHalfUp":
      case "scrollPageDown": case "scrollPageUp": case "scrollTop": case "scrollBottom": case "focusInput": case "insertMode":
        browser.focus();
        return ask("local", { action }, browser);
    }
    if (cfg.actions[action]) return runAction(action, ctx.target || (await pageTarget(browser, ctx.selection || undefined)));
    toast(`Unknown command “${action}”`, { icon: "warning-circle", error: true });
  }

  // ------------------------------------------------------------------ messages from the pages
  function onMessage(name, data, browser) {
    switch (name) {
      case "PK:mode":
        baseMode.set(browser, data.mode);
        if (browser === gBrowser.selectedBrowser) setMode();
        return null;
      case "PK:run":
        if (browser !== gBrowser.selectedBrowser) return null;
        run(data.action, { browser, selection: data.selection });
        return null;
      case "PK:toast":
        toast(data.text, { icon: "info" });
        return null;
      case "PK:findpos":
        if (findState) { findState.count = data.count; findState.index = data.index; showFindCount(); }
        return null;
    }
    return null;
  }

  // ------------------------------------------------------------------ chrome keys (Ctrl+F, Ctrl+Shift+P)
  function notation(e) {
    const k = e.key;
    if (!k || ["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock", "OS", "Dead", "Process", "Unidentified"].includes(k)) return null;
    const named = { Escape: "Esc", Enter: "CR", " ": "Space", Tab: "Tab", Backspace: "BS", Delete: "Del", ArrowUp: "Up", ArrowDown: "Down",
      ArrowLeft: "Left", ArrowRight: "Right", PageUp: "PageUp", PageDown: "PageDown", Home: "Home", End: "End", Insert: "Insert" };
    let base = named[k] || k;
    const special = !!named[k] || k.length > 1;
    const mods = [];
    if (e.ctrlKey) mods.push("C");
    if (e.altKey) mods.push("A");
    if (e.metaKey) mods.push("M");
    if (mods.length) {
      if (base.length === 1) { if (e.shiftKey && /[a-z]/i.test(base)) mods.push("S"); base = base.toLowerCase(); }
      else if (e.shiftKey) mods.push("S");
      return `<${mods.join("-")}-${base}>`;
    }
    if (special) return e.shiftKey && base !== "Space" ? `<S-${base}>` : `<${base}>`;
    return base;
  }
  let blockUntil = 0, recording = false;
  const BLOCK_CMDS = /^(cmd_find|cmd_findAgain|cmd_findPrevious|Tools:PrivateBrowsing|Browser:Find|Browser:FindAgain|Browser:FindPrevious)$/;
  window.addEventListener("keydown", (e) => {
    if (!cfg?.settings.enabled || !e.isTrusted || recording) return;
    const k = notation(e);
    if (!k) return;
    const act = cfg.global[k];
    if (!act) return;
    if ((act === "find" || act === "findNext" || act === "findPrev") && cfg.settings.replaceFindBar === false) return;
    if ((act === "findNext" || act === "findPrev") && !findState && !lastFind) return;
    // hint letters typed with Ctrl (Ctrl+F included) belong to the hints
    if (hintState || chooserState) return;
    // inside our own UI: the palette's own keys win
    if (e.target?.closest?.("#pk-root") && act !== "find" && act !== "findNext" && act !== "findPrev") return;
    e.preventDefault(); e.stopImmediatePropagation();
    blockUntil = Date.now() + 500;
    run(act);
  }, true);
  window.addEventListener("command", (e) => {
    if (Date.now() > blockUntil) return;
    const t = e.target, id = t?.id || "", cmd = t?.getAttribute?.("command") || "";
    if (BLOCK_CMDS.test(id) || BLOCK_CMDS.test(cmd)) { e.stopPropagation(); e.preventDefault(); }
  }, true);

  // ------------------------------------------------------------------ hints (A1a) + action menu (A1d)
  let hintState = null, chooserState = null;
  function labelsFor(n, chars) {
    chars = [...new Set(chars.toLowerCase())].join("");
    if (n <= 0) return [];
    if (n <= chars.length) return chars.slice(0, n).split("");
    // the shortest prefix-free labels (Vimium's scheme)
    let hints = [""], offset = 0;
    while (hints.length - offset < n || hints.length === 1) {
      const h = hints[offset++];
      for (const c of chars) hints.push(c + h);
    }
    return hints.slice(offset, offset + n).sort().map((s) => [...s].reverse().join(""));
  }

  async function startHints(hmode) {
    closeAll();
    const browser = gBrowser.selectedBrowser;
    const list = await ask("collect", {}, browser);
    if (!list) return toast("Hints don't work on this page", { icon: "cursor-click", error: true });
    if (!list.length) return toast("Nothing to click here", { icon: "cursor-click" });
    const labels = labelsFor(list.length, cfg.settings.hintChars || "sdfjklaeghio");
    const box = layer().querySelector("#pk-hints");
    box.textContent = "";
    const br = browser.getBoundingClientRect(), z = zoomOf(browser);
    const cs = getComputedStyle(document.documentElement);
    const dx = parseFloat(cs.getPropertyValue("--pk-hint-dx")) || -8, dy = parseFloat(cs.getPropertyValue("--pk-hint-dy")) || -13;
    const pills = list.map((item, i) => {
      const p = el("div", "pk-h");
      p.append(el("span", "t", ""), el("span", "r", labels[i]));
      const x = Math.max(br.left + 2, Math.min(br.right - 40, br.left + item.rect.x * z + dx));
      const y = Math.max(br.top + 2, Math.min(br.bottom - 24, br.top + item.rect.y * z + dy));
      p.style.left = x + "px"; p.style.top = y + "px";
      box.appendChild(p);
      return p;
    });
    hintState = { list, labels, pills, typed: "", hmode, browser, ctrl: false };
    setTransient("hint");
    const trap = $("pk-trap");
    trap.value = "";
    trap.focus();
  }
  function updateHints() {
    const s = hintState;
    s.pills.forEach((p, i) => {
      const l = s.labels[i], m = l.startsWith(s.typed);
      p.classList.toggle("n", !m);
      p.classList.toggle("ctrl", m && s.ctrl);
      p.firstChild.textContent = m ? s.typed : "";
      p.lastChild.textContent = m ? l.slice(s.typed.length) : l;
    });
  }
  function endHints(keepFocus) {
    if (!hintState) return;
    const b = hintState.browser;
    hintState = null;
    $("pk-hints").textContent = "";
    if (!chooserState) setTransient(null);
    if (!keepFocus && !chooserState) b.focus();
  }
  function onTrapKeyUp(e) {
    if (hintState && e.key === "Control") { hintState.ctrlHeld = false; }
  }
  function onTrapKey(e) {
    if (e.key === "Control" && hintState) { hintState.ctrlHeld = true; return; }
    if (["Shift", "Alt", "Meta", "Control"].includes(e.key)) return;
    e.preventDefault(); e.stopPropagation();
    if (chooserState) return chooserKey(e);
    const s = hintState;
    if (!s) return;
    if (e.key === "Escape") return endHints();
    if (e.key === "Backspace") { s.typed = s.typed.slice(0, -1); if (!s.typed) s.ctrl = false; return updateHints(); }
    const ch = e.key.length === 1 ? e.key.toLowerCase() : "";
    if (!ch || !(cfg.settings.hintChars || "").toLowerCase().includes(ch)) return;
    const typed = s.typed + ch;
    const matches = s.labels.filter((l) => l.startsWith(typed));
    if (!matches.length) return;   // a key that matches nothing: ignored
    s.typed = typed;
    if (e.ctrlKey) s.ctrl = true;
    const i = s.labels.indexOf(typed);
    if (i >= 0) return pickHint(i, s.ctrl || s.hmode === "chooser");
    updateHints();
  }
  async function pickHint(i, chooser) {
    const s = hintState, info = s.list[i], browser = s.browser;
    const url = linkOf(info, browser);
    if (chooser) { openChooser(s, i); return; }
    endHints(true);
    if (s.hmode === "copy") {
      browser.focus();
      if (!url) return toast("That one has no link", { icon: "link", error: true });
      clip(url);
      return toast(shortUrl(url), { caption: "Copied link · Zen", icon: "link" });
    }
    if (s.hmode === "background" && url && !url.startsWith("javascript:")) {
      browser.focus();
      openUrl(url, "background", browser);
      return toast(info.text || shortUrl(url), { caption: "Opened in background · Zen", icon: "tabs" });
    }
    browser.focus();
    await ask("activate", { id: i, how: "click" }, browser);
  }

  function openChooser(s, i) {
    const info = s.list[i], browser = s.browser;
    const url = linkOf(info, browser);
    const img = info.kind === "image" ? info.src : (info.src && /\.(png|jpe?g|webp|gif|avif)(\?|$)/i.test(info.src) ? info.src : (info.kind === "link" ? info.src : ""));
    const media = isMedia(url, info.kind) || isMedia(info.src, info.kind);
    // the target and its label stay; the other hints go
    $("pk-hints").textContent = "";
    const br = browser.getBoundingClientRect(), z = zoomOf(browser);
    const r = { left: br.left + info.rect.x * z, top: br.top + info.rect.y * z, width: info.rect.w * z, height: info.rect.h * z };
    const ring = el("div"); ring.id = "pk-pick";
    Object.assign(ring.style, { left: r.left - 4 + "px", top: r.top - 4 + "px", width: r.width + 8 + "px", height: r.height + 8 + "px" });
    const lab = el("div", "", s.labels[i]); lab.id = "pk-pick-label";
    Object.assign(lab.style, { left: r.left - 8 + "px", top: r.top - 13 + "px" });
    const menu = el("div", "pk-glass"); menu.id = "pk-chooser";
    const head = el("div", "ah");
    head.append(el("span", "pk-cap", info.kind === "image" ? "IMAGE" : info.kind === "video" || media ? "VIDEO" : info.kind === "input" ? "FIELD" : info.kind === "button" ? "BUTTON" : "LINK"),
      el("span", "au", url ? shortUrl(url) : info.text || ""));
    menu.appendChild(head);
    const ok = {
      open: true, custom: !!(url || info.text), newTab: !!url, backgroundTab: !!url, privateWindow: !!url, copyLink: !!url, copyMarkdown: !!url,
      openInMpv: media, download: !!(url || img), sendToClaude: !!(url || info.text), saveToVault: !!url,
      setWallpaper: !!img, saveImage: !!img,
    };
    const keyOf = {};
    for (const [k, v] of Object.entries(cfg.chooser)) if (!keyOf[v]) keyOf[v] = k;
    const rows = [];
    let anyDesk = false;
    const order = ["open", ...cfg.settings.chooserOrder.filter((a) => a !== "open")];
    for (const act of order) {
      const custom = !CHOICE[act] && cfg.actions[act];
      if (!CHOICE[act] && !custom) continue;
      if (cfg.actions[act]?.menu === false) continue;
      if (!(custom ? ok.custom : ok[act]) || !(act in keyOf) && act !== "open") continue;
      const [label, ic, desk] = custom ? [custom.label || act, custom.icon || DESK_ICON[custom.builtin] || "terminal", custom.scope !== "zen"] : CHOICE[act];
      const row = el("div", "am");
      row.append(kbd(prettyToken(keyOf[act] || "<CR>")), icon(ic), el("span", "al", act === "setWallpaper" && info.kind !== "image" ? "Image as wallpaper" : label));
      if (desk) { row.appendChild(el("i", "pk-dot")); anyDesk = true; }
      row.addEventListener("mousedown", (ev) => { ev.preventDefault(); ev.stopPropagation(); chooseRow(rows.indexOf(entry)); });
      row.addEventListener("mousemove", () => selRow(rows.indexOf(entry)));
      const entry = { act, row };
      rows.push(entry);
      menu.appendChild(row);
    }
    if (anyDesk) { const f = el("div", "af"); f.append(el("i", "pk-dot"), el("span", "", "leaves the browser")); menu.appendChild(f); }
    const L = layer();
    L.append(ring, lab, menu);
    // beside the target: right if there is room, else left; kept on screen
    const mw = 296, mh = menu.getBoundingClientRect().height || 400;
    let left = r.left + r.width + 16;
    if (left + mw > br.right - 8) left = r.left - mw - 16;
    if (left < br.left + 8) left = Math.min(br.right - mw - 8, Math.max(br.left + 8, r.left));
    let top = Math.max(br.top + 8, Math.min(br.bottom - mh - 8, r.top - 24));
    if (left === Math.max(br.left + 8, r.left) && r.top + r.height + mh + 12 < br.bottom) top = r.top + r.height + 12;
    menu.style.left = left + "px"; menu.style.top = top + "px";
    chooserState = { info, url, img, browser, rows, sel: 0, ring, lab, menu, keyOf, label: s.labels[i], id: i };
    selRow(0);
    hintState = null;
    setTransient("hint");
    $("pk-trap").focus();
  }
  function selRow(i) {
    const c = chooserState;
    if (!c || i < 0) return;
    c.sel = i;
    c.rows.forEach((r, j) => r.row.classList.toggle("sel", j === i));
  }
  function closeChooser(keepFocus) {
    const c = chooserState;
    if (!c) return;
    chooserState = null;
    c.ring.remove(); c.lab.remove(); c.menu.remove();
    setTransient(null);
    if (!keepFocus) c.browser.focus();
  }
  function chooserKey(e) {
    const c = chooserState;
    if (e.key === "Escape") return closeChooser();
    if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n") || (e.key === "Tab" && !e.shiftKey)) return selRow((c.sel + 1) % c.rows.length);
    if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p") || (e.key === "Tab" && e.shiftKey)) return selRow((c.sel - 1 + c.rows.length) % c.rows.length);
    if (e.key === "Enter") return chooseRow(c.sel);
    const k = canonToken(e.key.length === 1 ? e.key : `<${e.key}>`);
    const act = cfg.chooser[k];
    const i = c.rows.findIndex((r) => r.act === act);
    if (i >= 0) chooseRow(i);
  }
  async function chooseRow(i) {
    const c = chooserState;
    if (!c || !c.rows[i]) return;
    const act = c.rows[i].act, { info, url, img, browser } = c;
    closeChooser(true);
    browser.focus();
    const target = { page: false, url: url || browser.currentURI?.spec, title: info.text || shortUrl(url), text: info.text, selection: "",
      kind: info.kind, src: act === "setWallpaper" || act === "saveImage" ? img : (info.src || ""), image: img };
    switch (act) {
      case "open": return ask("activate", { id: c.id, how: "click" }, browser);
      case "newTab": openUrl(url, "tab", browser); return;
      case "backgroundTab": openUrl(url, "background", browser); return toast(info.text || shortUrl(url), { caption: "Opened in background · Zen", icon: "tabs" });
      case "privateWindow": return openUrl(url, "private", browser);
      case "copyLink": clip(url); return toast(shortUrl(url), { caption: "Copied link · Zen", icon: "link" });
      case "copyMarkdown": {
        const t = (info.text || shortUrl(url)).replace(/([\[\]])/g, "\\$1");
        clip(info.kind === "image" ? `![${t}](${url})` : `[${t}](${url})`);
        return toast(`[${t}](…)`, { caption: "Copied as Markdown · Zen", icon: "markdown-logo" });
      }
    }
    return runAction(act, target);
  }

  // ------------------------------------------------------------------ fuzzy matching
  function fuzzy(q, s) {
    if (!q) return { score: 0, idx: [] };
    const ql = q.toLowerCase(), sl = s.toLowerCase();
    const at = sl.indexOf(ql);
    if (at >= 0) {
      const idx = []; for (let i = 0; i < ql.length; i++) idx.push(at + i);
      const wordStart = at === 0 || /[\s\-_./·:]/.test(sl[at - 1]);
      return { score: 100 + (at === 0 ? 60 : wordStart ? 30 : 0) - at * 0.5 - s.length * 0.05, idx };
    }
    let si = 0, score = 0, prev = -2;
    const idx = [];
    for (const c of ql) {
      if (c === " ") continue;
      const j = sl.indexOf(c, si);
      if (j < 0) return null;
      const wordStart = j === 0 || /[\s\-_./·:]/.test(sl[j - 1]);
      score += j === prev + 1 ? 8 : wordStart ? 6 : 1;
      idx.push(j); prev = j; si = j + 1;
    }
    return { score: score - (idx[0] || 0) * 0.3 - s.length * 0.05, idx };
  }
  function marked(text, idx) {
    const span = el("span", "ct");
    const set = new Set(idx || []);
    let buf = "", bold = false;
    const flush = () => { if (!buf) return; span.appendChild(bold ? el("b", "", buf) : document.createTextNode(buf)); buf = ""; };
    [...text].forEach((ch, i) => { const b = set.has(i); if (b !== bold) { flush(); bold = b; } buf += ch; });
    flush();
    return span;
  }

  // ------------------------------------------------------------------ command bar (A2a palette / A2b dock)
  let cmdState = null;
  let placesCache = null, placesAt = 0;
  async function loadPlaces() {
    if (placesCache && Date.now() - placesAt < 60000) return placesCache;
    const out = { history: [], bookmarks: [] };
    try {
      const db = await lazy.PlacesUtils.promiseDBConnection();
      const h = await db.execute("SELECT url, title FROM moz_places WHERE hidden = 0 AND last_visit_date NOT NULL AND url LIKE :http ORDER BY frecency DESC LIMIT 3000", { http: "http%" });
      out.history = h.map((r) => ({ url: r.getResultByName("url"), title: r.getResultByName("title") || "" }));
      const b = await db.execute("SELECT b.title AS t, p.url AS url FROM moz_bookmarks b JOIN moz_places p ON p.id = b.fk WHERE b.type = 1 AND p.url NOT LIKE :place LIMIT 3000", { place: "place:%" });
      out.bookmarks = b.map((r) => ({ url: r.getResultByName("url"), title: r.getResultByName("t") || "" }));
    } catch (e) { console.error("panacea-keys places", e); }
    placesCache = out; placesAt = Date.now();
    return out;
  }
  function commandRows() {
    const rows = [];
    const hide = new Set(["escape", "hintsCopy", "scrollLeft", "scrollRight", "scrollPageDown", "scrollPageUp"]);
    for (const [name, [label, group, ic, detail]] of Object.entries(BUILTIN)) {
      if (hide.has(name)) continue;
      rows.push({ type: "cmd", name, title: label, detail: detail || group, icon: ic, scope: "Zen", keys: keysFor(name)[0] || "" });
    }
    for (const [name, a] of Object.entries(cfg.actions)) {
      if (a.palette === false) continue;
      rows.push({ type: "act", name, title: a.label || name, detail: a.detail || (a.shell ? "shell" : ""), icon: a.icon || DESK_ICON[a.builtin] || "terminal",
        scope: a.scope === "zen" ? "Zen" : "System", keys: keysFor(name)[0] || "" });
    }
    return rows;
  }
  async function openCommand(variant) {
    closeAll();
    const b = gBrowser.selectedBrowser;
    const selection = ""; // read when a row runs
    const input = el("input", "pk-input");
    input.setAttribute("placeholder", variant === "palette" ? "Commands, tabs, bookmarks, history…" : "command, tab, bookmark…");
    let box, list;
    if (variant === "palette") {
      const r = contentRect();
      const scrim = el("div"); scrim.id = "pk-scrim";
      Object.assign(scrim.style, { left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px" });
      scrim.addEventListener("mousedown", (e) => { e.preventDefault(); closeCommand(); });
      box = el("div", "pk-glass"); box.id = "pk-palette";
      const inp = el("div", "inp");
      const count = el("span", "pk-cap"); count.style.fontWeight = "500";
      inp.append(el("span", "prompt", ":"), input, count);
      list = el("div", "pk-results");
      const foot = el("div", "foot");
      const f = (keys, text) => { const s = el("span"); keys.forEach((k) => s.appendChild(kbd(k))); s.append(text); return s; };
      foot.append(f(["↑", "↓"], " choose"), f(["Tab"], " complete"), f(["⏎"], " run"), f(["⇧⏎"], " new tab"), f(["Esc"], " close"));
      box.append(inp, list, foot);
      const w = Math.min(660, window.innerWidth * 0.86);
      box.style.left = r.left + r.width / 2 - w / 2 + "px";
      box.style.top = r.top + Math.min(150, r.height * 0.14) + "px";
      layer().append(scrim, box);
      cmdState = { variant, box, scrim, input, list, count, browser: b, rows: [], sel: 0 };
    } else {
      box = notch("cmd");
      list = el("div", "pk-results");
      const field = el("div", "field");
      const hint = el("span", "pk-cap");
      hint.append(kbd("Tab"), " complete · ", kbd("⏎"), " run");
      field.append(el("span", "prompt", ":"), input, hint);
      box.append(list, field);
      cmdState = { variant, box, input, list, browser: b, rows: [], sel: 0 };
    }
    setTransient("command");
    const all = commandRows();
    cmdState.base = all;
    loadPlaces().then(() => { if (cmdState?.input === input) refresh(); });
    const refresh = () => renderCommand(input.value);
    input.addEventListener("input", refresh);
    input.addEventListener("keydown", commandKey, true);
    input.addEventListener("blur", () => setTimeout(() => { if (cmdState?.input === input && !box.contains(document.activeElement)) closeCommand(true); }, 120));
    renderCommand("");
    input.focus();
  }
  function renderCommand(q) {
    const c = cmdState;
    if (!c) return;
    q = q.trim();
    const groups = [];
    const score = (row, text) => { const m = fuzzy(q, text); return m ? { ...row, score: m.score, idx: m.idx } : null; };
    const cmds = c.base.map((r) => score(r, r.title) || (q && score({ ...r, idxDetail: true }, r.name) ? { ...r, score: score(r, r.name).score - 20, idx: [] } : null))
      .filter(Boolean).sort((a, b) => b.score - a.score);
    const tabs = [...gBrowser.tabs].filter((t) => !t.closing && !t.hasAttribute("zen-empty-tab") && !t.hasAttribute("zen-glance-tab"))
      .map((t, i) => {
        const url = t.linkedBrowser?.currentURI?.spec || "", host = hostOf(url);
        const title = `${t.label}${host ? " · " + host : ""}`;
        return score({ type: "tab", tab: t, title, detail: t === gBrowser.selectedTab ? "this tab" : `tab ${i + 1}`, icon: "tabs", scope: "Zen" }, title);
      }).filter(Boolean)
      .sort((a, b) => q ? b.score - a.score : (b.tab.lastAccessed || 0) - (a.tab.lastAccessed || 0));
    const places = placesCache || { history: [], bookmarks: [] };
    const placeRows = (arr, type, ic) => {
      if (!q) return [];
      const out = [];
      for (const p of arr) {
        const text = p.title ? `${p.title} · ${hostOf(p.url)}` : shortUrl(p.url);
        const m = fuzzy(q, text) || fuzzy(q, p.url);
        if (m) out.push({ type, url: p.url, title: text, detail: shortUrl(p.url), icon: ic, scope: "Zen", score: m.score, idx: fuzzy(q, text)?.idx || [] });
        if (out.length > 400) break;
      }
      return out.sort((a, b) => b.score - a.score);
    };
    const bms = placeRows(places.bookmarks, "bookmark", "bookmark-simple").slice(0, 5);
    const bmUrls = new Set(bms.map((x) => x.url));
    const hist = placeRows(places.history, "history", "clock-counter-clockwise").filter((x) => !bmUrls.has(x.url)).slice(0, 6);
    const zen = cmds.filter((r) => r.type === "cmd"), sys = cmds.filter((r) => r.type === "act");
    const lim = q ? 6 : 8;
    const best = q ? [...zen.slice(0, 1), ...sys.slice(0, 1), ...tabs.slice(0, 1), ...bms.slice(0, 1), ...hist.slice(0, 1)].sort((a, b) => b.score - a.score)[0] : null;
    const not = (r) => r !== best;
    if (best) groups.push(["BEST MATCH", [best]]);
    groups.push(["ACTIONS", sys.filter(not).slice(0, q ? 5 : 9)]);
    groups.push(["COMMANDS", zen.filter(not).slice(0, lim)]);
    groups.push(["TABS", tabs.filter(not).slice(0, q ? 4 : 5)]);
    groups.push(["BOOKMARKS", bms.filter(not)]);
    groups.push(["HISTORY", hist.filter(not)]);
    if (q && (/^[a-z][\w+.-]*:\/\//i.test(q) || /^[^\s/]+\.[a-z]{2,}(\/|$)/i.test(q) || !groups.some(([, r]) => r.length))) {
      const looksUrl = /^[a-z][\w+.-]*:\/\//i.test(q) || /^[^\s/]+\.[a-z]{2,}(\/|$)/i.test(q);
      groups.push(["OPEN", [{ type: "open", q, url: looksUrl ? q : "", title: looksUrl ? `Open ${q}` : `Search for “${q}”`, detail: looksUrl ? "address" : "web search", icon: looksUrl ? "globe" : "magnifying-glass", scope: "Zen", idx: [] }]]);
    }
    c.rows = [];
    c.list.textContent = "";
    let n = 0;
    for (const [name, rows] of groups) {
      if (!rows.length) continue;
      c.list.appendChild(el("div", "grp", name));
      for (const r of rows) {
        const row = el("div", "crow");
        row.append(icon(r.icon, false), marked(r.title, r.idx), el("span", "cs", r.detail || ""));
        const chip = el("span", "pk-chip" + (r.scope === "System" ? " sys" : ""), r.scope);
        const keys = el("span", "ck");
        if (r.keys) for (const k of keyCaps(r.keys)) keys.appendChild(kbd(k));
        row.append(chip, keys);
        const i = n++;
        row.addEventListener("mousedown", (e) => { e.preventDefault(); c.sel = i; runRow(e.shiftKey); });
        row.addEventListener("mousemove", () => { if (c.sel !== i) { c.sel = i; markSel(); } });
        c.rows.push({ ...r, row });
        c.list.appendChild(row);
      }
    }
    if (!c.rows.length) c.list.appendChild(el("div", "pk-empty", "Nothing matches"));
    if (c.count) c.count.textContent = q ? `${c.rows.length} matches · ${hostOf(c.browser.currentURI?.spec) || "page"}` : `page: ${hostOf(c.browser.currentURI?.spec) || "—"}`;
    c.sel = 0;
    markSel();
  }
  function markSel() {
    const c = cmdState;
    c.rows.forEach((r, i) => r.row.classList.toggle("sel", i === c.sel));
    const cur = c.rows[c.sel]?.row;
    if (cur) {
      // keep the group label in view for the first row
      const target = c.sel === 0 ? (cur.previousElementSibling || cur) : cur;
      target.scrollIntoView({ block: "nearest" });
    }
  }
  function commandKey(e) {
    const c = cmdState;
    if (!c) return;
    const k = e.key;
    if (k === "Escape") { e.preventDefault(); e.stopPropagation(); return closeCommand(); }
    const down = k === "ArrowDown" || (e.ctrlKey && (k === "n" || k === "j"));
    const up = k === "ArrowUp" || (e.ctrlKey && (k === "p" || k === "k"));
    if (down || up) {
      e.preventDefault(); e.stopPropagation();
      if (!c.rows.length) return;
      c.sel = (c.sel + (down ? 1 : -1) + c.rows.length) % c.rows.length;
      return markSel();
    }
    if (k === "Tab") {
      e.preventDefault(); e.stopPropagation();
      const r = c.rows[c.sel];
      if (r) { c.input.value = r.type === "history" || r.type === "bookmark" ? r.url : r.title; renderCommand(c.input.value); }
      return;
    }
    if (k === "Enter") { e.preventDefault(); e.stopPropagation(); return runRow(e.shiftKey); }
  }
  async function runRow(newTab) {
    const c = cmdState;
    const r = c?.rows[c.sel];
    if (!r) return;
    const browser = c.browser;
    closeCommand(true);
    browser.focus();
    switch (r.type) {
      case "cmd": return run(r.name, { browser });
      case "act": return run(r.name, { browser });
      case "tab": return selectTab(r.tab);
      case "history": case "bookmark": return newTab ? openUrl(r.url, "tab", browser) : openTrustedLinkIn(r.url, "current");
      case "open": {
        let url = r.url;
        if (url && !/^[a-z][\w+.-]*:/i.test(url)) url = "https://" + url;
        if (!url) {
          try {
            const engine = await Services.search.getDefault();
            url = engine.getSubmission(r.q).uri.spec;
          } catch (e) { url = "https://duckduckgo.com/?q=" + encodeURIComponent(r.q); }
        }
        return newTab ? openTrustedLinkIn(url, "tab") : openTrustedLinkIn(url, "current");
      }
    }
  }
  function closeCommand(keepFocus) {
    const c = cmdState;
    if (!c) return;
    cmdState = null;
    if (c.variant === "palette") { c.box.remove(); c.scrim.remove(); }
    else hideNotch();
    setTransient(null);
    if (!keepFocus) c.browser.focus();
  }

  // ------------------------------------------------------------------ the notch (A2b, A5a)
  // Drawn by us whatever the address-bar mode: in island mode the real dock is hidden, so this is
  // its stand-in for the command bar and find only; in dock mode the real dock steps aside while
  // it is up. The real url bar itself is never touched.
  function notch(kind) {
    let n = $("pk-notch");
    if (n) { n.remove(); }
    n = el("div");
    n.id = "pk-notch";
    n.className = "pk-notch hide";   // styled by class: it keeps its look while it sinks away (the id goes at once)
    n.style.setProperty("--pk-notch-w", kind === "find" ? "var(--pk-notch-find-w, 430px)" : "var(--pk-notch-cmd-w, 720px)");
    layer().appendChild(n);
    document.documentElement.setAttribute("pk-notch-open", "true");
    n.getBoundingClientRect();     // the hidden state is laid out first, so it rises from there
    n.classList.remove("hide");
    return n;
  }
  function hideNotch() {
    const n = $("pk-notch");
    document.documentElement.removeAttribute("pk-notch-open");
    if (!n) return;
    n.classList.add("hide");
    n.id = "";
    setTimeout(() => n.remove(), 360);
  }

  // ------------------------------------------------------------------ find (A5a)
  let findState = null, lastFind = null, findTimer = null;
  function findColors() {
    const cs = getComputedStyle(document.documentElement);
    const v = (n) => cs.getPropertyValue(n).trim();
    const m = cfg.settings.findHighlight === "orange" ? "orange" : "white";
    return { mode: m, curBg: v(`--pk-find-${m}-cur-bg`), curFg: v(`--pk-find-${m}-cur-fg`), otherBg: v(`--pk-find-${m}-other-bg`),
      curBgLight: m === "white" ? v("--pk-find-light-cur-bg") : v(`--pk-find-${m}-cur-bg`),
      curFgLight: m === "white" ? v("--pk-find-light-cur-fg") : v(`--pk-find-${m}-cur-fg`),
      otherBgLight: m === "white" ? v("--pk-find-light-other-bg") : v(`--pk-find-${m}-other-bg`) };
  }
  function openFind() {
    if (findState) { findState.input.focus(); findState.input.select(); return; }
    closeAll();
    const b = gBrowser.selectedBrowser;
    const box = notch("find");
    const field = el("div", "field find");
    const input = el("input", "pk-input");
    input.setAttribute("placeholder", "Find in page");
    const count = el("span", "dim", "");
    const up = icon("caret-up"), down = icon("caret-down");
    up.classList.add("nav"); down.classList.add("nav");
    up.addEventListener("mousedown", (e) => { e.preventDefault(); findStep(-1); });
    down.addEventListener("mousedown", (e) => { e.preventDefault(); findStep(1); });
    field.append(icon("magnifying-glass"), input, count, up, down);
    box.appendChild(field);
    findState = { box, field, input, count, browser: b, count_: 0, index: -1 };
    setTransient("find");
    if (lastFind && lastFind.browser === b) { input.value = lastFind.query; }
    input.addEventListener("input", () => {
      clearTimeout(findTimer);
      findTimer = setTimeout(() => doFind(input.value), 70);
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); return closeFind(true); }
      if (e.key === "Enter") {
        e.preventDefault(); e.stopPropagation();
        if (e.shiftKey) return findStep(-1);
        // Enter: back to the page, the match selected; n / N go on from there
        return closeFind(false);
      }
      if (e.key === "ArrowDown" || (e.key === "g" && e.ctrlKey && !e.shiftKey)) { e.preventDefault(); e.stopPropagation(); return findStep(1); }
      if (e.key === "ArrowUp" || (e.key === "G" && e.ctrlKey)) { e.preventDefault(); e.stopPropagation(); return findStep(-1); }
    }, true);
    input.addEventListener("blur", () => setTimeout(() => { if (findState?.input === input && document.activeElement !== input) closeFind(false, true); }, 150));
    input.focus();
    if (input.value) { input.select(); doFind(input.value); }
  }
  async function doFind(q) {
    const f = findState;
    if (!f) return;
    const r = await ask("find", { query: q, colors: findColors() }, f.browser);
    if (findState !== f) return;
    f.count_ = r?.count || 0; f.index = r?.index ?? -1;
    f.query = q;
    lastFind = { query: q, browser: f.browser };
    showFindCount();
  }
  function showFindCount() {
    const f = findState;
    if (!f) return;
    const n = f.count_ ?? f.count;
    f.field.classList.toggle("none", !!f.query && !n);
    f.count.textContent = !f.query ? "" : n ? `${f.index + 1} of ${n}` : "no matches";
  }
  async function findStep(dir) {
    const b = gBrowser.selectedBrowser;
    if (findState) {
      const r = await ask("findStep", { dir }, findState.browser);
      if (r && findState) { findState.count_ = r.count; findState.index = r.index; showFindCount(); }
      return;
    }
    const st = await ask("findState", {}, b);
    if (!st && lastFind?.query) {
      // the page was reloaded or this is another tab: search again
      await ask("find", { query: lastFind.query, colors: findColors() }, b);
      return;
    }
    const r = await ask("findStep", { dir }, b);
    if (r && r.count) toast(`${r.index + 1} of ${r.count}`, { caption: `Find · “${st?.query || ""}”`, icon: "magnifying-glass" });
  }
  function closeFind(clear, keepFocus) {
    const f = findState;
    if (!f) return;
    findState = null;
    hideNotch();
    setTransient(null);
    if (clear) { ask("findClear", {}, f.browser); lastFind = null; }
    else ask("findSelect", {}, f.browser);
    if (!keepFocus) f.browser.focus();
  }

  // ------------------------------------------------------------------ help: sheet (A4a) and side panel (A4c)
  const GROUP_ICON = { [G.scroll]: "mouse-scroll", [G.hints]: "cursor-click", [G.tabs]: "tabs", [G.find]: "magnifying-glass",
    [G.desk]: "monitor", [G.modes]: "keyboard", [G.page]: "globe" };
  function helpGroups(filter) {
    const groups = new Map(Object.values(G).map((g) => [g, []]));
    const seen = new Set();
    const add = (name, label, group, desk) => {
      const keys = keysFor(name);
      if (!keys.length || seen.has(name)) return;
      if (filter && !fuzzy(filter, `${label} ${keys.join(" ")}`)) return;
      seen.add(name);
      groups.get(group).push({ keys, label, desk });
    };
    for (const [name, [label, group]] of Object.entries(BUILTIN)) add(name, label, group);
    for (const [name, a] of Object.entries(cfg.actions)) add(name, a.label || name, a.scope === "zen" ? G.page : G.desk, a.scope !== "zen");
    return [...groups.entries()].filter(([, rows]) => rows.length);
  }
  function groupEl(name, rows) {
    const g = el("div", "wg");
    const h = el("div", "wh"); h.append(icon(GROUP_ICON[name] || "keyboard"), el("span", "", name));
    g.appendChild(h);
    for (const r of rows) {
      const row = el("div", "wr");
      const wk = el("span", "wk");
      for (const k of r.keys.slice(0, 2)) for (const cap of keyCaps(k)) wk.appendChild(kbd(cap));
      const d = el("span", "wd", r.label);
      if (r.desk) d.appendChild(el("i", "pk-dot"));
      row.append(wk, d);
      g.appendChild(row);
    }
    return g;
  }
  let sheetState = null;
  function openSheet() {
    if (sheetState) return closeSheet();
    closeAll();
    const b = gBrowser.selectedBrowser;
    const r = contentRect();
    const scrim = el("div", "dark"); scrim.id = "pk-scrim";
    Object.assign(scrim.style, { left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px" });
    scrim.addEventListener("mousedown", (e) => { e.preventDefault(); closeSheet(); });
    const box = el("div", "pk-glass"); box.id = "pk-sheet";
    const top = el("div", "top");
    const srch = el("div", "srch");
    const input = el("input", "pk-input"); input.setAttribute("placeholder", "filter bindings");
    srch.append(icon("magnifying-glass"), input);
    const host = hostOf(b.currentURI?.spec);
    top.append(icon("keyboard"), el("h3", "", "Keys"), el("span", "pk-cap", host ? `${host}${pass ? " · passthrough" : ""}` : ""), srch);
    top.querySelector(".pk-cap").style.fontWeight = "500";
    const cols = el("div", "cols");
    const ft = el("div", "ft");
    const f = (k, t) => { const s = el("span"); s.append(kbd(k), t); return s; };
    ft.append(f("Esc", " close"), f("e", " settings"), f(keyFor("helpSide") || "g?", " side panel"), el("span", "", "leaves the browser"));
    ft.lastChild.prepend(el("i", "pk-dot"));
    ft.lastChild.firstChild.style.marginRight = "6px";
    box.append(top, cols, ft);
    const w = Math.min(980, window.innerWidth * 0.92);
    box.style.left = r.left + r.width / 2 - w / 2 + "px";
    box.style.top = r.top + Math.max(24, Math.min(96, r.height * 0.09)) + "px";
    const render = () => { cols.textContent = ""; for (const [g, rows] of helpGroups(input.value.trim())) cols.appendChild(groupEl(g, rows)); };
    render();
    input.addEventListener("input", render);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); return closeSheet(); }
      if (e.key === "e" && !input.value) { e.preventDefault(); e.stopPropagation(); closeSheet(); return openSettings(); }
      if (e.key === "?" && !input.value) { e.preventDefault(); e.stopPropagation(); return closeSheet(); }
    }, true);
    input.addEventListener("blur", () => setTimeout(() => { if (sheetState?.input === input && !box.contains(document.activeElement)) closeSheet(true); }, 150));
    layer().append(scrim, box);
    sheetState = { box, scrim, input, browser: b };
    setTransient("help");
    input.focus();
  }
  function closeSheet(keepFocus) {
    const s = sheetState;
    if (!s) return;
    sheetState = null;
    s.box.remove(); s.scrim.remove();
    setTransient(null);
    if (!keepFocus) s.browser.focus();
  }
  async function editKeys() {
    if (!(await IOUtils.exists(USER_FILE))) await IOUtils.copy(DEFAULT_FILE, USER_FILE).catch(() => {});
    sh(`xdg-open ${shq(USER_FILE)} >/dev/null 2>&1 &`, { wait: false });
    toast("keys.json opened · it reloads when you save", { caption: "Keys", icon: "note-pencil" });
  }

  let sideTab = "Normal";
  function toggleSide() {
    const open = document.documentElement.hasAttribute("pk-side-open");
    if (open) return closeSide();
    let side = $("pk-side");
    if (!side) { side = el("div", "hide"); side.id = "pk-side"; layer().appendChild(side); }
    renderSide(side);
    document.documentElement.setAttribute("pk-side-open", "true");
    placeSide();
    side.getBoundingClientRect();
    side.classList.remove("hide");
  }
  function closeSide() {
    document.documentElement.removeAttribute("pk-side-open");
    const side = $("pk-side");
    side?.classList.add("hide");
  }
  // the panel takes the room the page gave up: same top, height and corners as the page
  function placeSide() {
    const side = $("pk-side");
    if (!side || !document.documentElement.hasAttribute("pk-side-open")) return;
    const box = document.getElementById("tabbrowser-tabbox");
    if (!box) return;
    const parent = box.parentElement.getBoundingClientRect();
    const cs = getComputedStyle(box);
    const r = box.getBoundingClientRect();
    const sep = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--zen-element-separation")) || 8;
    const w = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--pk-side-w")) || 380;
    // the page's final right edge: its parent's right minus its end margin
    const right = parent.right - parseFloat(cs.marginRight || 0) + w + sep;
    side.style.left = right - w + "px";
    side.style.top = r.top + "px";
    side.style.height = r.height + "px";
  }
  function renderSide(side) {
    side.textContent = "";
    const top = el("div", "top");
    top.append(icon("keyboard"), el("span", "", "Keys"), el("span"), kbd(keyFor("helpSide") || "g?"));
    top.children[2].style.flex = "1";
    const seg = el("div", "seg");
    for (const t of ["Normal", "Hints", "Global"]) {
      const s = el("span", t === sideTab ? "on" : "", t);
      s.addEventListener("mousedown", (e) => { e.preventDefault(); sideTab = t; renderSide(side); });
      seg.appendChild(s);
    }
    const body = el("div", "body");
    if (sideTab === "Normal") for (const [g, rows] of helpGroups("")) body.appendChild(groupEl(g, rows));
    else if (sideTab === "Hints") {
      const rows = Object.entries(cfg.chooser).filter(([, a]) => CHOICE[a]).map(([k, a]) => ({ keys: [k], label: CHOICE[a][0], desk: CHOICE[a][2] }));
      body.appendChild(groupEl(G.hints, [{ keys: keysFor("hints"), label: "hint, then type the letters" },
        { keys: ["<C-x>"], label: "hold Ctrl while typing: actions" }, ...rows]));
    } else {
      const rows = Object.entries(cfg.global).map(([k, a]) => ({ keys: [k], label: BUILTIN[a]?.[0] || cfg.actions[a]?.label || a }));
      rows.push({ keys: ["<Esc>"], label: "leave a field (insert mode)" });
      body.appendChild(groupEl(G.modes, rows));
    }
    side.append(top, seg, body);
  }

  function closeAll() {
    endHints(true); closeChooser(true); closeCommand(true); closeFind(false, true); closeSheet(true);
  }

  // ------------------------------------------------------------------ the settings page (about:keys)
  function openSettings() {
    const open = [...gBrowser.tabs].find((t) => /^(about:keys|chrome:\/\/userscripts\/content\/panacea-keys\/settings)/.test(t.linkedBrowser?.currentURI?.spec || ""));
    if (open) return selectTab(open);
    gBrowser.selectedTab = gBrowser.addTrustedTab(ABOUT_URL);
  }
  // a test run from the page: on the last web page you were on (or example.org)
  async function testAction(a) {
    const tabs = [...gBrowser.tabs].filter((t) => t !== gBrowser.selectedTab && /^(https?|file):/.test(t.linkedBrowser?.currentURI?.spec || ""))
      .sort((x, y) => (y.lastAccessed || 0) - (x.lastAccessed || 0));
    const b = tabs[0]?.linkedBrowser;
    const target = b ? await pageTarget(b) : { page: true, url: "https://example.org/", title: "Example Domain", selection: "", text: "", kind: "page", src: "" };
    const name = "__pkTest";
    cfg.actions[name] = { label: "Test", ...a };
    try { await runAction(name, target); } finally { delete cfg.actions[name]; }
    return target.url;
  }

  // ------------------------------------------------------------------ wiring
  window.PanaceaKeys = { onMessage, run, setMode, get mode() { return mode; }, get config() { return cfg; }, toast,
    // for about:keys
    meta: { BUILTIN, CHOICE, G, ICON, DESK_ICON }, canon, tokens, keyCaps, notation, testAction, openKeysFile: () => editKeys(),
    setRecording(on) { recording = !!on; }, paths: { user: USER_FILE, defaults: DEFAULT_FILE, css: CSS_FILE }, reload: () => loadConfig(true) };
  function start() {
    loadCSS();
    loadConfig(true).then(() => setMode());
    const timer = setInterval(() => { loadCSS(); loadConfig(false); }, 1000);
    const prefObs = { observe: () => loadConfig(true) };
    Services.prefs.addObserver(PREF, prefObs);
    window.addEventListener("unload", () => { clearInterval(timer); Services.prefs.removeObserver(PREF, prefObs); }, { once: true });
    gBrowser.tabContainer.addEventListener("TabSelect", () => {
      closeAll();
      setMode();
      // the page knows if a field has focus
      ask("mode").then((m) => { if (m) { baseMode.set(gBrowser.selectedBrowser, m); setMode(); } });
    });
    window.addEventListener("resize", () => { placeSide(); closeAll(); });
    const box = document.getElementById("tabbrowser-tabbox");
    if (box) new ResizeObserver(() => placeSide()).observe(box.parentElement);
    document.getElementById("tabbrowser-tabbox")?.addEventListener("transitionend", placeSide);
    setMode();
  }
  if (document.readyState === "complete") start();
  else window.addEventListener("load", start, { once: true });
})();
