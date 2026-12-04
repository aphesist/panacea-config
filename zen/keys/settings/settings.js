// about:keys: the settings page of Panacea keys (mock A7). Part of panacea-config (zen/keys).
// Reads chrome/JS/panacea-keys/keys.default.json and chrome/keys.json; every change is checked, then
// written to keys.json (same sections, _about kept), and the mod reloads it within a second.
// The page runs with chrome rights (about:keys loads in the parent process), and gets the
// command list, key notation and test runs from the mod (window.PanaceaKeys in the browser window).
"use strict";

const XH = "http://www.w3.org/1999/xhtml";
const W = window.browsingContext?.topChromeWindow;
const PK = W?.wrappedJSObject?.PanaceaKeys || W?.PanaceaKeys;
const HOME = Services.dirsvc.get("Home", Ci.nsIFile).path;
const tilde = (p) => String(p).replace(HOME, "~");

let def = null, user = null, lastText = "", undo = [], defTheme = {};
let section = (location.hash || "#general").slice(1);
let query = "", errors = [], status = { ok: true, text: "" };
const openCards = new Set();

// ------------------------------------------------------------------ helpers
function h(tag, attrs, ...kids) {
  const e = document.createElementNS(XH, tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k === "value") e.value = v;
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) e.append(k instanceof Node ? k : String(k));
  return e;
}
const ic = (name, fill) => h("span", { class: "ic" + (fill ? " f" : "") }, String.fromCodePoint(PK.meta.ICON[name] || PK.meta.ICON.lightning));
const kbd = (t) => h("span", { class: "kbd" }, t);
const clone = (o) => o == null ? o : JSON.parse(JSON.stringify(o));
const S = (k) => (user.settings && k in user.settings ? user.settings[k] : def.settings[k]);

function sw(on, onchange) {
  return h("button", { class: "sw" + (on ? " on" : ""), role: "switch", "aria-checked": String(!!on), onclick: () => onchange(!on) });
}
function segm(options, value, onchange) {
  return h("span", { class: "segm" }, options.map(([v, label]) => h("span", { class: v === value ? "on" : "", onclick: () => onchange(v) }, label)));
}
function slider(value, min, max, step, unit, onchange) {
  const out = h("span", { class: "tv" }, `${value}${unit}`);
  const r = h("input", { type: "range", min, max, step, value });
  r.addEventListener("input", () => { out.textContent = `${r.value}${unit}`; });
  r.addEventListener("change", () => onchange(Number(r.value)));
  return [r, out];
}
function text(value, onchange, opts = {}) {
  const t = h("input", { class: "txt " + (opts.cls || "w"), value: value ?? "", placeholder: opts.placeholder || "", spellcheck: "false" });
  t.addEventListener("change", () => onchange(t.value));
  t.addEventListener("keydown", (e) => { if (e.key === "Enter") t.blur(); });
  if (opts.check) t.addEventListener("input", () => t.classList.toggle("bad", !opts.check(t.value)));
  return t;
}

// ------------------------------------------------------------------ the file
async function readJSON(p) { return JSON.parse(await IOUtils.readUTF8(p)); }
async function load() {
  def = await readJSON(PK.paths.defaults);
  try { user = await readJSON(PK.paths.user); }
  catch (e) {
    if (await IOUtils.exists(PK.paths.user)) {
      errors = [`keys.json can't be read (${e.message}). Fix it by hand (Open keys.json), or Reset a section to start over from the defaults.`];
      user = clone(def);
    } else user = clone(def);
  }
  lastText = format(user);
  try {   // the theme defaults: panacea-keys.css's own :root block
    const css = await IOUtils.readUTF8(PK.paths.css);
    const block = css.match(/:root\s*\{([\s\S]*?)\n\}/)?.[1] || "";
    for (const m of block.matchAll(/--pk-([\w-]+):\s*([^;]+);/g)) defTheme[m[1]] = m[2].trim();
  } catch (e) {}
}
// same layout as the shipped file: one line per entry inside each section
function format(o) {
  const keys = Object.keys(o);
  const body = keys.map((k) => {
    const v = o[k];
    let val;
    if (v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length)
      val = "{\n" + Object.keys(v).map((ik) => `    ${JSON.stringify(ik)}: ${JSON.stringify(v[ik])}`).join(",\n") + "\n  }";
    else val = JSON.stringify(v);
    return `  ${JSON.stringify(k)}: ${val}`;
  });
  return "{\n" + body.join(",\n\n") + "\n}\n";
}

// ------------------------------------------------------------------ checks before anything is written
const NUMS = { scrollStep: [10, 1000], holdSpeed: [100, 8000], sequenceTimeout: [200, 5000], toastSeconds: [1, 30] };
function validate(u) {
  const err = [];
  const s = { ...def.settings, ...(u.settings || {}) };
  if (typeof s.hintChars !== "string" || new Set(s.hintChars.replace(/\s/g, "")).size < 2 || /\s/.test(s.hintChars))
    err.push("Hint letters: at least two different characters, no spaces.");
  for (const [k, [lo, hi]] of Object.entries(NUMS))
    if (typeof s[k] !== "number" || !isFinite(s[k]) || s[k] < lo || s[k] > hi) err.push(`${k}: a number from ${lo} to ${hi}.`);
  if (!["white", "orange"].includes(s.findHighlight)) err.push("Find highlight: white or orange.");
  if (!["on", "off"].includes(s.modeIndicator)) err.push("Mode tab: on or off.");
  for (const re of s.disabledOn || []) { try { new RegExp(re); } catch (e) { err.push(`Site pattern “${re}”: ${e.message}`); } }
  for (const k of ["vault", "vaultFolder", "downloads", "wallpapers"]) if (typeof s[k] !== "string" || !s[k].trim()) err.push(`${k}: can't be empty.`);
  const actions = { ...def.actions };
  for (const [k, v] of Object.entries(u.actions || {})) actions[k] = v ? { ...(actions[k] || {}), ...v } : undefined;
  const known = (a) => !a || PK.meta.BUILTIN[a] || actions[a] || a === "escape";
  for (const sec of ["keys", "global"]) for (const [k, a] of Object.entries(u[sec] || {})) {
    if (!known(a)) err.push(`Key ${k}: no command or action called “${a}”.`);
  }
  for (const [k, a] of Object.entries(u.chooser || {})) if (a && !PK.meta.CHOICE[a] && !actions[a]) err.push(`Menu letter ${k}: unknown row “${a}”.`);
  for (const [name, a] of Object.entries(actions)) {
    if (!a) continue;
    if (!String(a.label || "").trim()) err.push(`Action ${name}: needs a label.`);
    if (!a.builtin && !String(a.shell || "").trim()) err.push(`Action “${a.label || name}”: needs a shell command.`);
  }
  for (const [k, v] of Object.entries(u.theme || {})) {
    if (v === "" || v == null) continue;
    const t = TOKENS.find((x) => x[0] === k);
    if (k === "hint-style") { if (!["pill", "badge"].includes(v)) err.push("hint-style: pill or badge."); continue; }
    if (!t) continue;
    if (t[2] === "color" && !CSS.supports("color", v) && !/^var\(/.test(v)) err.push(`${k}: “${v}” isn't a colour.`);
    if (t[2] === "px" && !CSS.supports("width", v)) err.push(`${k}: “${v}” isn't a length.`);
    if (t[2] === "num" && !isFinite(parseFloat(v))) err.push(`${k}: a number.`);
  }
  return err;
}

async function commit(mutate, msg) {
  const next = clone(user);
  mutate(next);
  const err = validate(next);
  let txt;
  try { txt = format(next); JSON.parse(txt); } catch (e) { err.push("Couldn't build valid JSON: " + e.message); }
  if (err.length) { errors = err; render(); return false; }
  errors = [];
  if (txt === lastText) { render(); return true; }
  try {
    await IOUtils.writeUTF8(PK.paths.user, txt, { tmpPath: PK.paths.user + ".tmp" });
  } catch (e) { errors = ["Couldn't write keys.json: " + e.message]; render(); return false; }
  undo.push(lastText);
  if (undo.length > 60) undo.shift();
  lastText = txt;
  user = next;
  status = { ok: true, text: (msg || "Saved") + " · live in a second" };
  render();
  return true;
}
async function doUndo() {
  const prev = undo.pop();
  if (prev == null) return;
  await IOUtils.writeUTF8(PK.paths.user, prev, { tmpPath: PK.paths.user + ".tmp" });
  lastText = prev;
  user = JSON.parse(prev);
  errors = [];
  status = { ok: true, text: "Undone" };
  render();
}
function resetSection() {
  const msg = "Reset to defaults";
  return commit((u) => {
    if (section === "general") u.settings = clone(def.settings);
    if (section === "keys") { u.keys = clone(def.keys); u.global = clone(def.global); }
    if (section === "menu") { u.chooser = clone(def.chooser); u.settings = { ...(u.settings || {}), chooserOrder: clone(def.settings.chooserOrder) }; }
    if (section === "actions") u.actions = clone(def.actions);
    if (section === "look") u.theme = {};
  }, msg);
}

// ------------------------------------------------------------------ bindings
function mapOf(u, sec) {   // canonical, merged over the defaults
  const out = {};
  for (const [k, v] of Object.entries(def[sec] || {})) out[PK.canon(k)] = v;
  for (const [k, v] of Object.entries(u[sec] || {})) out[PK.canon(k)] = v;
  for (const k of Object.keys(out)) if (!out[k]) delete out[k];
  return out;
}
function actionsOf(u) {
  const a = {};
  for (const [k, v] of Object.entries(def.actions || {})) a[k] = { ...v };
  for (const [k, v] of Object.entries(u.actions || {})) a[k] = v ? { ...(a[k] || {}), ...v } : undefined;
  for (const k of Object.keys(a)) if (!a[k]) delete a[k];
  return a;
}
const isGlobal = (seq) => /<(C|A|M)-/.test(seq);
// set (or with action "" remove) one key in u.keys / u.global, keeping the file canonical
function setKey(u, seq, action) {
  const sec = isGlobal(seq) ? "global" : "keys";
  const cur = {};
  for (const [k, v] of Object.entries(u[sec] || {})) cur[PK.canon(k)] = v;
  const defHas = Object.keys(def[sec] || {}).some((k) => PK.canon(k) === seq);
  if (action) cur[seq] = action;
  else if (defHas) cur[seq] = "";
  else delete cur[seq];
  u[sec] = cur;
}
function bindingsFor(u, action) {
  const out = [];
  for (const sec of ["global", "keys"]) for (const [k, v] of Object.entries(mapOf(u, sec))) if (v === action) out.push(k);
  return out;
}
function defaultBindings(action) {
  const out = [];
  for (const sec of ["global", "keys"]) for (const [k, v] of Object.entries(def[sec] || {})) if (v === action) out.push(PK.canon(k));
  return out;
}
function label(action) {
  const b = PK.meta.BUILTIN[action];
  if (b) return b[0];
  return actionsOf(user)[action]?.label || action;
}
// what binding `seq` to `action` would break
function conflicts(seq, action, replacing) {
  const sec = isGlobal(seq) ? "global" : "keys";
  const map = mapOf(user, sec);
  const out = { replace: [], blocks: [], waits: [] };
  for (const [k, a] of Object.entries(map)) {
    if (k === replacing) continue;
    if (k === seq && a !== action) out.replace.push([k, a]);
    else if (sec === "keys" && seq !== k && seq.startsWith(k) && PK.tokens(seq).slice(0, PK.tokens(k).length).join("") === k) out.blocks.push([k, a]);
    else if (sec === "keys" && seq !== k && k.startsWith(seq) && PK.tokens(k).slice(0, PK.tokens(seq).length).join("") === seq) out.waits.push([k, a]);
  }
  return out;
}

// ------------------------------------------------------------------ the key recorder
function record({ title, action, replacing, single, onsave }) {
  let seq = [];
  const seqBox = h("div", { class: "seq" }, "press a key, or a sequence");
  const warn = h("div", { class: "warn" });
  const save = h("button", { class: "pbtn sm", disabled: true }, "Save");
  const scrim = h("div", { class: "scrim" },
    h("div", { class: "rec" }, h("h3", {}, title), seqBox, warn,
      h("div", { class: "foot" }, h("span", { class: "hint" }, single ? "one key · ⏎ save · Esc cancel" : "keys in a row make a sequence · ⌫ undo a key · ⏎ save · Esc cancel"),
        h("button", { class: "gbtn sm", onclick: () => close() }, "Cancel"), save)));
  const show = () => {
    seqBox.textContent = "";
    if (!seq.length) seqBox.append("press a key, or a sequence");
    const s = seq.join("");
    for (const c of seq.length ? PK.keyCaps(s) : []) seqBox.append(kbd(c));
    warn.textContent = "";
    save.toggleAttribute("disabled", !seq.length);
    if (!seq.length || single) return;
    const c = conflicts(s, action, replacing);
    const name = ([k, a]) => [h("b", {}, PK.keyCaps(k).join(" ")), ` (${label(a)})`];
    if (c.replace.length) warn.append("Already used by ", ...c.replace.flatMap(name), ": saving moves it here. ");
    if (c.blocks.length) warn.append(...c.blocks.flatMap(name), " fires first, so this sequence couldn't be typed: saving removes it. ");
    if (c.waits.length) warn.append("After this key the page waits for: ", ...c.waits.slice(0, 4).flatMap((x, i) => [i ? ", " : "", ...name(x)]), " (they run after a pause instead).");
    if (isGlobal(s)) warn.append(warn.textContent ? " " : "", "With Ctrl/Alt it works everywhere, text fields included.");
  };
  const onkey = (e) => {
    if (["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock", "OS"].includes(e.key)) return;
    e.preventDefault(); e.stopPropagation();
    const plain = !e.ctrlKey && !e.altKey && !e.metaKey;
    if (plain && e.key === "Escape" && !e.shiftKey) return close();
    if (plain && e.key === "Enter" && seq.length) return done();
    if (plain && e.key === "Backspace") { seq.pop(); return show(); }
    const n = PK.notation(e);
    if (!n) return;
    if (single || isGlobal(n) || seq.some(isGlobal)) seq = [n];
    else seq.push(n);
    show();
  };
  const close = () => { window.removeEventListener("keydown", onkey, true); PK.setRecording(false); scrim.remove(); };
  const done = () => { const s = seq.join(""); const c = conflicts(s, action, replacing); close(); onsave(s, c); };
  save.addEventListener("click", done);
  PK.setRecording(true);
  window.addEventListener("keydown", onkey, true);
  document.body.append(scrim);
  show();
}

// ------------------------------------------------------------------ layout
const SECTIONS = [
  ["general", "General", "gear"], ["keys", "Keys", "keyboard"], ["menu", "Action menu", "list"],
  ["actions", "Actions", "terminal"], ["look", "Look", "text-aa"],
];
function renderNav() {
  const nav = document.getElementById("nav");
  nav.textContent = "";
  nav.append(h("div", { class: "brand" }, ic("keyboard"), h("span", {}, "Keys")));
  for (const [id, name, icon] of SECTIONS)
    nav.append(h("div", { class: "ni" + (id === section ? " on" : ""), onclick: () => { section = id; query = ""; location.hash = id; render(); } }, ic(icon, id === section), name));
  nav.append(h("div", { class: "files" },
    h("span", { class: "cap" }, "ON DISK"), h("code", {}, tilde(PK.paths.user)),
    h("span", { class: "note" }, "Changes here are written there and apply live; edits there show up here when you come back."),
    h("button", { class: "gbtn sm", onclick: () => PK.openKeysFile() }, ic("note-pencil"), "Open keys.json")));
}
function header(title, opts = {}) {
  const st = h("span", { class: "status" + (status.ok ? " ok" : "") }, status.text ? [h("i", { class: "dot" }), status.text] : "");
  const bar = h("div", { class: "ttl" }, h("h2", {}, title), st, h("span", { class: "grow" }));
  if (opts.search) {
    const inp = h("input", { placeholder: opts.search, value: query, spellcheck: "false" });
    inp.addEventListener("input", () => { query = inp.value; renderBody(); });
    bar.append(h("span", { class: "srch" }, ic("magnifying-glass"), inp));
  }
  bar.append(h("button", { class: "gbtn", disabled: !undo.length, onclick: doUndo, title: "Undo the last change" }, ic("arrow-counter-clockwise"), "Undo"),
    h("button", { class: "gbtn", onclick: resetSection, title: "Put this section back to the shipped defaults" }, "Reset section"));
  return bar;
}
let bodyEl = null;
function render() {
  renderNav();
  const main = document.getElementById("main");
  const scroll = main.scrollTop;
  const focusId = document.activeElement?.closest?.(".srch") ? "srch" : "";
  main.textContent = "";
  const titles = { general: "General", keys: "Keys", menu: "Action menu", actions: "Actions", look: "Look" };
  main.append(header(titles[section] || "General", { search: section === "keys" ? "search commands or keys" : section === "actions" ? "search actions" : "" }));
  if (errors.length) main.append(h("div", { class: "banner" }, h("b", {}, "Not saved: "), errors.join(" ")));
  bodyEl = h("div");
  main.append(bodyEl);
  renderBody();
  main.scrollTop = scroll;
  if (focusId) { const i = main.querySelector(".srch input"); i?.focus(); i?.setSelectionRange(i.value.length, i.value.length); }
}
function renderBody() {
  bodyEl.textContent = "";
  ({ general: renderGeneral, keys: renderKeys, menu: renderMenu, actions: renderActions, look: renderLook }[section] || renderGeneral)(bodyEl);
}
const setS = (k, v) => commit((u) => { u.settings = { ...(u.settings || {}), [k]: v }; }, "Saved");
function row(title, sub, ...controls) {
  return h("div", { class: "kr" }, h("span", { class: "tn" }, title, sub ? h("small", {}, sub) : null), ...controls);
}

// ------------------------------------------------------------------ General
function renderGeneral(root) {
  root.append(h("div", { class: "cols2" },
    h("div", {},
      h("span", { class: "cap sec" }, "KEYS"),
      h("div", { class: "card" },
        row("Keys on", "off: the page gets every key (as passthrough)", sw(S("enabled") !== false, (v) => setS("enabled", v))),
        row("Hint letters", "typed to pick a hint; home-row letters first", text(S("hintChars"), (v) => setS("hintChars", v.trim()), { cls: "", check: (v) => new Set(v).size >= 2 && !/\s/.test(v) })),
        row("Key sequence timeout", "how long gg waits for its second key", ...slider(S("sequenceTimeout"), 300, 3000, 100, " ms", (v) => setS("sequenceTimeout", v))),
        row("Esc leaves text fields", "Esc in a field gives the keys back", sw(S("escBlurs") !== false, (v) => setS("escBlurs", v))),
      ),
      h("span", { class: "cap sec" }, "SCROLLING"),
      h("div", { class: "card" },
        row("Scroll step", "j / k", ...slider(S("scrollStep"), 20, 400, 10, " px", (v) => setS("scrollStep", v))),
        row("Held key speed", "holding j / k", ...slider(S("holdSpeed"), 200, 4000, 100, " px/s", (v) => setS("holdSpeed", v))),
        row("Smooth scrolling", null, sw(S("smoothScroll") !== false, (v) => setS("smoothScroll", v))),
      ),
      h("span", { class: "cap sec" }, "FIND AND RESULTS"),
      h("div", { class: "card" },
        row("Replace Ctrl+F", "find rises out of the dock instead of Zen's find bar", sw(S("replaceFindBar") !== false, (v) => setS("replaceFindBar", v))),
        row("Match highlight", "current match solid, others a veil", segm([["white", "white"], ["orange", "orange"]], S("findHighlight"), (v) => setS("findHighlight", v))),
        row("Toast seconds", "browser-only results (desktop ones go to the island)", ...slider(S("toastSeconds"), 1, 10, 1, " s", (v) => setS("toastSeconds", v))),
        row("Mode tab", "rises from the page's corner in insert, hint and passthrough", sw(S("modeIndicator") !== "off", (v) => setS("modeIndicator", v ? "on" : "off"))),
      )),
    h("div", {},
      h("span", { class: "cap sec" }, "FOLDERS"),
      h("div", { class: "card" },
        row("Obsidian vault", null, text(S("vault"), (v) => setS("vault", v))),
        row("Vault folder for notes", null, text(S("vaultFolder"), (v) => setS("vaultFolder", v))),
        row("Downloads (yt-dlp)", null, text(S("downloads"), (v) => setS("downloads", v))),
        row("Wallpapers", null, text(S("wallpapers"), (v) => setS("wallpapers", v))),
      ),
      h("span", { class: "cap sec" }, "SITES WHERE KEYS ARE OFF"),
      sitesCard())));
}
function sitesCard() {
  const list = [...(S("disabledOn") || [])];
  const save = (l) => setS("disabledOn", l);
  const okRe = (v) => { try { new RegExp(v); return !!v; } catch (e) { return false; } };
  const card = h("div", { class: "card" });
  list.forEach((re, i) => card.append(h("div", { class: "list-row" },
    text(re, (v) => { const l = [...list]; l[i] = v; save(l.filter(Boolean)); }, { cls: "full", check: okRe }),
    h("button", { class: "iconbtn", title: "Remove", onclick: () => save(list.filter((_, j) => j !== i)) }, ic("x")))));
  const add = text("", (v) => { if (v) save([...list, v]); }, { cls: "full", placeholder: "add a pattern, e.g. ^https://mail\\.example\\.com/", check: (v) => !v || okRe(v) });
  card.append(h("div", { class: "list-row" }, add, h("span", { class: "iconbtn" }, ic("plus"))));
  const probe = h("input", { class: "txt full", placeholder: "test an address: https://…", spellcheck: "false" });
  const verdict = h("span", { class: "tv" }, "");
  probe.addEventListener("input", () => {
    const u = probe.value.trim();
    const hit = u && list.find((re) => { try { return new RegExp(re).test(u); } catch (e) { return false; } });
    verdict.textContent = !u ? "" : hit ? "keys off" : "keys on";
  });
  card.append(h("div", { class: "list-row" }, probe, verdict));
  card.append(h("div", { class: "list-row note" }, "Regular expressions matched against the page address. about: pages are off by default because keys break them."));
  return card;
}

// ------------------------------------------------------------------ Keys
function renderKeys(root) {
  const { BUILTIN, G } = PK.meta;
  const actions = actionsOf(user);
  const groups = new Map(Object.values(G).map((g) => [g, []]));
  for (const [name, [lab, group, icon, detail]] of Object.entries(BUILTIN)) groups.get(group).push({ name, lab, icon, detail });
  for (const [name, a] of Object.entries(actions))
    groups.get(a.scope === "zen" ? G.page : G.desk).push({ name, lab: a.label || name, icon: a.icon || PK.meta.DESK_ICON[a.builtin] || "terminal", detail: a.detail, desk: a.scope !== "zen" });
  const GICON = { [G.scroll]: "mouse-scroll", [G.hints]: "cursor-click", [G.tabs]: "tabs", [G.find]: "magnifying-glass", [G.desk]: "monitor", [G.modes]: "keyboard", [G.page]: "globe" };
  const q = query.trim().toLowerCase();
  let shown = 0;
  for (const [g, list] of groups) {
    const rows = list.filter((x) => {
      if (!q) return true;
      const b = bindingsFor(user, x.name).map((k) => k + " " + PK.keyCaps(k).join("")).join(" ");
      return `${x.lab} ${x.name} ${x.detail || ""} ${b}`.toLowerCase().includes(q);
    });
    if (!rows.length) continue;
    root.append(h("span", { class: "cap sec grpname" }, ic(GICON[g] || "keyboard"), g.toUpperCase()));
    const card = h("div", { class: "card" });
    for (const x of rows) { card.append(keyRow(x)); shown++; }
    root.append(card);
  }
  if (!shown) root.append(h("div", { class: "empty" }, "Nothing matches."));
  root.append(h("div", { class: "note sec" }, "Click a key to change it, + to add one, × to remove. Keys with Ctrl or Alt work everywhere (even in text fields); plain keys work on the page when no field has focus."));
}
function keyRow(x) {
  const binds = bindingsFor(user, x.name);
  const dflt = defaultBindings(x.name);
  const changed = binds.slice().sort().join() !== dflt.slice().sort().join();
  const box = h("span", { class: "binds" });
  for (const k of binds) {
    box.append(h("span", { class: "bind" + (isGlobal(k) ? " g" : ""), title: isGlobal(k) ? "works everywhere" : "on the page" },
      h("span", { class: "caps", onclick: () => rebind(x, k) }, PK.keyCaps(k).map(kbd)),
      h("span", { class: "x", title: "Remove", onclick: () => commit((u) => setKey(u, k, ""), `Removed ${PK.keyCaps(k).join(" ")}`) }, "×")));
  }
  if (!binds.length) box.append(h("span", { class: "nok" }, "no key"));
  box.append(h("button", { class: "iconbtn", title: "Add a key", onclick: () => rebind(x, null) }, ic("plus")));
  box.append(h("button", { class: "iconbtn", title: "Back to the default keys", disabled: !changed,
    onclick: () => commit((u) => { for (const k of binds) setKey(u, k, ""); for (const k of dflt) setKey(u, k, x.name); }, "Reset") }, ic("arrow-counter-clockwise")));
  return h("div", { class: "kr" }, ic(x.icon), h("span", { class: "tn" }, h("span", {}, x.lab, x.desk ? " ●" : ""), x.detail ? h("small", {}, x.detail) : null), box);
}
function rebind(x, old) {
  record({
    title: old ? `${x.lab}: change ${PK.keyCaps(old).join(" ")}` : `${x.lab}: add a key`, action: x.name, replacing: old,
    onsave: (seq, c) => commit((u) => {
      if (old) setKey(u, old, "");
      for (const [k] of [...c.replace, ...c.blocks]) setKey(u, k, "");
      setKey(u, seq, x.name);
    }, `${PK.keyCaps(seq).join(" ")} → ${x.lab}`),
  });
}

// ------------------------------------------------------------------ Action menu
function renderMenu(root) {
  const { CHOICE } = PK.meta;
  const actions = actionsOf(user);
  const order = (S("chooserOrder") || Object.keys(CHOICE)).filter((a) => a !== "open" && (CHOICE[a] || actions[a]));
  const letters = mapOf(user, "chooser");
  const letterOf = (a) => Object.keys(letters).find((k) => letters[k] === a);
  const all = [...Object.keys(CHOICE).filter((a) => a !== "open"), ...Object.keys(actions).filter((a) => !CHOICE[a])];
  const hidden = all.filter((a) => !order.includes(a));
  const info = (a) => CHOICE[a] ? { lab: CHOICE[a][0], icon: CHOICE[a][1], desk: !!CHOICE[a][2] }
    : { lab: actions[a].label || a, icon: actions[a].icon || PK.meta.DESK_ICON[actions[a].builtin] || "terminal", desk: actions[a].scope !== "zen" };
  const setOrder = (o, msg) => commit((u) => { u.settings = { ...(u.settings || {}), chooserOrder: ["open", ...o] }; }, msg);
  const setLetter = (a, k) => commit((u) => {
    const cur = {};
    for (const [kk, v] of Object.entries(u.chooser || {})) cur[PK.canon(kk)] = v;
    for (const [kk, v] of Object.entries(mapOf(u, "chooser"))) if (v === a || kk === k) cur[kk] = (def.chooser && Object.keys(def.chooser).some((d) => PK.canon(d) === kk)) ? "" : undefined;
    for (const kk of Object.keys(cur)) if (cur[kk] === undefined) delete cur[kk];
    cur[k] = a;
    u.chooser = cur;
  }, `${PK.keyCaps(k).join("")} → ${info(a).lab}`);
  const askLetter = (a) => record({ title: `${info(a).lab}: menu letter`, action: a, single: true, onsave: (k) => {
    const other = letters[k];
    if (k === "<CR>" || k === "<Esc>") { errors = ["⏎ and Esc are taken by the menu itself."]; return render(); }
    setLetter(a, k).then(() => { if (other && other !== a) status = { ok: false, text: `${PK.keyCaps(k).join("")} moved from ${info(other).lab}` }; render(); });
  } });

  const card = h("div", { class: "card" });
  card.append(h("div", { class: "ar" }, kbd("⏎"), ic("arrow-square-out"), h("span", { class: "atx" }, h("span", { class: "an" }, "Open"), h("span", { class: "ad" }, "always first: follows the link as f does"))));
  order.forEach((a, i) => {
    const x = info(a), k = letterOf(a);
    card.append(h("div", { class: "ar" },
      h("span", { onclick: () => askLetter(a), title: "Change the letter" }, k ? kbd(PK.keyCaps(k).join("")) : h("span", { class: "nok" }, "set")),
      ic(x.icon), h("span", { class: "atx" }, h("span", { class: "an" }, x.lab, x.desk ? " ●" : ""), h("span", { class: "ad" }, CHOICE[a] ? "built in" : "your action")),
      h("button", { class: "iconbtn", disabled: i === 0, title: "Up", onclick: () => { const o = [...order]; [o[i - 1], o[i]] = [o[i], o[i - 1]]; setOrder(o, "Moved"); } }, ic("caret-up")),
      h("button", { class: "iconbtn", disabled: i === order.length - 1, title: "Down", onclick: () => { const o = [...order]; [o[i + 1], o[i]] = [o[i], o[i + 1]]; setOrder(o, "Moved"); } }, ic("caret-down")),
      sw(true, () => setOrder(order.filter((y) => y !== a), `${x.lab} hidden`))));
  });
  const card2 = h("div", { class: "card" });
  for (const a of hidden) {
    const x = info(a);
    card2.append(h("div", { class: "ar" }, h("span", { class: "nok" }, "—"), ic(x.icon),
      h("span", { class: "atx" }, h("span", { class: "an" }, x.lab), h("span", { class: "ad" }, CHOICE[a] ? "built in" : "your action")),
      sw(false, () => setOrder([...order, a], `${x.lab} shown`).then(() => { if (!letterOf(a)) askLetter(a); }))));
  }
  if (!hidden.length) card2.append(h("div", { class: "kr" }, h("span", { class: "tn" }, h("small", {}, "every row is in the menu"))));
  root.append(h("div", { class: "cols2" },
    h("div", {}, h("span", { class: "cap sec" }, "IN THE MENU, IN THIS ORDER"), card,
      h("div", { class: "note sec" }, "The menu opens when you type a hint's letters with Ctrl held, or after ; . Rows only show when they fit the target (mpv for media, wallpaper for images…). ● leaves the browser.")),
    h("div", {}, h("span", { class: "cap sec" }, "HIDDEN"), card2)));
}

// ------------------------------------------------------------------ Actions
function renderActions(root) {
  const actions = actionsOf(user);
  const q = query.trim().toLowerCase();
  const card = h("div", { class: "card" });
  const order = (S("chooserOrder") || []);
  for (const [name, a] of Object.entries(actions)) {
    if (q && !`${a.label} ${name} ${a.shell || ""} ${a.detail || ""}`.toLowerCase().includes(q)) continue;
    card.append(actionCard(name, a, order));
  }
  card.append(h("div", { class: "ar add", onclick: addAction }, ic("plus"),
    h("span", { class: "atx" }, h("span", { class: "an", style: "color:var(--soft)" }, "New action"), h("span", { class: "ad" }, "a shell line with placeholders"))));
  root.append(h("span", { class: "cap sec" }, "IN THE COMMAND BAR, ACTION MENU AND KEYS"), card,
    h("div", { class: "cap sec", style: "font-weight:500" }, "placeholders (shell-quoted for you): ",
      h("span", { style: "color:var(--accent)" }, "{url} {title} {selection} {file} {dir} {text}"),
      "  ·  $HOME works  ·  tests run on the last web page you had open"));
}
function setAction(name, patch, msg) {
  return commit((u) => { u.actions = { ...(u.actions || {}) }; u.actions[name] = { ...(u.actions[name] || {}), ...patch }; }, msg || "Saved");
}
function actionCard(name, a, order) {
  const isDef = !!def.actions[name];
  const overridden = isDef && user.actions?.[name] && JSON.stringify(user.actions[name]) !== JSON.stringify(def.actions[name]);
  const binds = bindingsFor(user, name);
  const open = openCards.has(name);
  const code = a.builtin && !a.shell ? `built in: ${a.builtin}` : a.shell || "";
  const toggle = () => { open ? openCards.delete(name) : openCards.add(name); renderBody(); };
  const sys = a.scope !== "zen";
  const edit = h("div", { class: "edit" },
    h("label", {}, "label", text(a.label || "", (v) => setAction(name, { label: v }), { cls: "full" })),
    h("label", {}, "detail", text(a.detail || "", (v) => setAction(name, { detail: v }), { cls: "full", placeholder: "shown under the label" })),
    a.builtin === "claude" ? h("label", {}, "draft", text(a.draft || "", (v) => setAction(name, { draft: v }), { cls: "full mono-acc", placeholder: "About this page: {title}\\n{url}\\n{quote}" })) : null,
    (!a.builtin || a.shell != null) ? h("label", {}, "shell", text(a.shell || "", (v) => setAction(name, { shell: v }), { cls: "full mono-acc", placeholder: "notify-send {title} {url}" })) : null,
    a.builtin ? h("div", { class: "note" }, a.builtin === "download" ? "Media links run the shell line (yt-dlp); other links download in Zen." :
      a.builtin === "mpv" ? "Runs the shell line; YouTube and other sites need yt-dlp installed." :
      a.builtin === "wallpaper" ? "The image is saved to the wallpapers folder first; {file} is its path." :
      a.builtin === "vault" ? "Writes a Markdown note into the vault folder (General)." :
      a.builtin === "saveImage" ? "Asks where to save through the island's file picker." : "Opens the island chat with the draft filled in.") : null,
    h("label", {}, "needs", text((a.requires || []).join(" "), (v) => setAction(name, { requires: v.split(/[\s,]+/).filter(Boolean) }), { cls: "full", placeholder: "programs that must be installed, e.g. mpv" })),
    h("div", { class: "tog" },
      h("span", {}, sw(a.palette !== false, (v) => setAction(name, { palette: v })), "in the command bar"),
      h("span", {}, sw(order.includes(name) && a.menu !== false, (v) => commit((u) => {
        const o = (u.settings?.chooserOrder || def.settings.chooserOrder).filter((x) => x !== name);
        if (v) o.push(name);
        u.settings = { ...(u.settings || {}), chooserOrder: o };
        u.actions = { ...(u.actions || {}) }; u.actions[name] = { ...(u.actions[name] || {}), menu: v };
      }, v ? "In the menu (give it a letter in Action menu)" : "Out of the menu")), "in the action menu"),
      h("span", {}, segm([["system", "System"], ["zen", "Zen"]], sys ? "system" : "zen", (v) => setAction(name, { scope: v })), "scope"),
      !a.builtin ? h("span", {}, sw(a.notify !== false, (v) => setAction(name, { notify: v ? { title: a.label, body: "{out}" } : false })), "island notification") : null),
    h("div", { class: "btns" },
      h("button", { class: "pbtn sm", onclick: async (e) => {
        const b = e.currentTarget; b.textContent = "Running…";
        try { const url = await PK.testAction(clone(a)); status = { ok: true, text: `Ran on ${url.replace(/^https?:\/\//, "").slice(0, 50)} · result on the island` }; }
        catch (err) { status = { ok: false, text: "Test failed: " + err.message }; }
        render();
      } }, ic("play"), "Test run"),
      isDef ? h("button", { class: "gbtn sm", disabled: !overridden, onclick: () => commit((u) => { u.actions = { ...(u.actions || {}) }; u.actions[name] = clone(def.actions[name]); }, "Reset") }, "Reset") : null,
      h("button", { class: "gbtn sm", onclick: () => commit((u) => {
        u.actions = { ...(u.actions || {}) };
        if (isDef) u.actions[name] = null; else delete u.actions[name];
        for (const k of bindingsFor(u, name)) setKey(u, k, "");
        if (u.settings?.chooserOrder) u.settings.chooserOrder = u.settings.chooserOrder.filter((x) => x !== name);
        for (const [k, v] of Object.entries(u.chooser || {})) if (v === name) delete u.chooser[k];
      }, `Removed ${a.label}`) }, ic("x"), "Remove")));
  return h("div", { class: "act" + (open ? " open" : "") },
    ic(a.icon || PK.meta.DESK_ICON[a.builtin] || "terminal", open),
    h("div", { class: "atx", onclick: toggle },
      h("span", { class: "top" }, h("span", { class: "an" }, a.label || name), h("span", { class: "ad" }, a.detail || "")),
      h("span", { class: "code" + (a.builtin && !a.shell ? " zen" : "") }, code)),
    h("span", { class: "meta", onclick: toggle },
      h("span", { class: "chip" + (sys ? " sys" : "") }, a.builtin ? "Built in" : "Shell"),
      binds.length ? h("span", { class: "binds" }, PK.keyCaps(binds[0]).map(kbd)) : h("span", { class: "nok" }, "no key")),
    edit);
}
function addAction() {
  const actions = actionsOf(user);
  let n = 1;
  while (actions["custom" + n]) n++;
  const name = "custom" + n;
  openCards.add(name);
  commit((u) => { u.actions = { ...(u.actions || {}) }; u.actions[name] = { label: "New action", detail: "", scope: "system", icon: "terminal", shell: "notify-send {title} {url}", notify: false }; }, "Added · give it a key in Keys");
}

// ------------------------------------------------------------------ Look
// [token, label, type, min, max, step]   (theme key = the css token without --pk-)
const TOKENS = [
  ["accent", "accent", "color"], ["fg", "text", "color"], ["soft", "text soft", "color"], ["muted", "text muted", "color"], ["faint", "text faint", "color"],
  ["on", "on (white state)", "color"], ["on-ink", "ink on white", "color"],
  ["frame", "notch", "color"], ["glass", "menus, palette, toasts", "color"], ["surface", "surface", "color"], ["selected", "selected row", "color"],
  ["field", "notch field", "color"], ["kbd", "key caps", "color"], ["scrim", "scrim over the page", "color"], ["side-bg", "side panel", "color"],
  ["r-surface", "radius · surfaces", "px", 0, 32, 1], ["r-control", "radius · rows", "px", 0, 24, 1], ["r-small", "radius · small", "px", 0, 16, 1], ["r-notch", "radius · notch", "px", 8, 32, 1],
  ["font", "font", "font"], ["size", "text size", "px", 11, 16, 0.5],
  ["hint-style", "hint style", "choice", ["pill", "badge"]], ["hint-case", "hint letters", "choice", ["uppercase", "none"]],
  ["hint-bg", "hint background", "color"], ["hint-fg", "hint text", "color"], ["hint-size", "hint text size", "px", 9, 16, 0.5], ["hint-h", "hint height", "px", 14, 28, 1],
  ["notch-cmd-w", "command bar width", "px", 480, 1100, 10], ["notch-find-w", "find width", "px", 300, 700, 10], ["side-w", "side panel width", "px", 280, 560, 10],
  ["speed", "animation speed ×", "num", 0, 3, 0.1],
  ["find-white-cur-bg", "find · white current", "color"], ["find-white-other-bg", "find · white others", "color"],
  ["find-orange-cur-bg", "find · orange current", "color"], ["find-orange-other-bg", "find · orange others", "color"],
];
const GROUPS = [["COLOURS", 0, 15], ["SHAPE AND TYPE", 15, 21], ["HINTS", 21, 27], ["SIZES AND MOTION", 27, 31], ["FIND HIGHLIGHT", 31, 35]];
function themeVal(k) { return user.theme && k in user.theme && user.theme[k] !== "" ? user.theme[k] : null; }
function defaultOf(k) { return k === "hint-style" ? "pill" : defTheme[k] || ""; }
const toHex = (v) => {   // for the colour picker: whatever CSS colour -> #rrggbb
  const c = document.createElementNS(XH, "canvas").getContext("2d");
  c.fillStyle = "#000"; c.fillStyle = v;
  const f = c.fillStyle, m = f.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  return m ? "#" + m.slice(1, 4).map((x) => (+x).toString(16).padStart(2, "0")).join("") : /^#[0-9a-f]{6}$/i.test(f) ? f : "#000000";
};
let preview = null;
function renderLook(root) {
  const left = h("div");
  for (const [gname, a, b] of GROUPS) {
    left.append(h("span", { class: "cap sec" }, gname));
    const card = h("div", { class: "card" });
    for (const t of TOKENS.slice(a, b)) card.append(tokenRow(t));
    left.append(card);
  }
  preview = buildPreview();
  root.append(h("div", { class: "cols2" }, left,
    h("div", { class: "sticky" }, h("span", { class: "cap sec" }, "PREVIEW"), preview,
      h("div", { class: "note sec" }, "Saved as \"theme\" in keys.json, on top of panacea-keys.css (which stays the default). × puts a token back."))));
  paintPreview();
}
function setTheme(k, v, msg) {
  return commit((u) => { u.theme = { ...(u.theme || {}) }; if (v === "" || v == null) delete u.theme[k]; else u.theme[k] = v; }, msg || `${k} saved`);
}
function tokenRow([k, lab, type, min, max, step]) {
  const cur = themeVal(k), shown = cur ?? defaultOf(k);
  const reset = h("button", { class: "iconbtn", title: "Back to the default", disabled: cur == null, onclick: () => setTheme(k, "", `${k} reset`) }, ic("x"));
  let controls = [];
  if (type === "color") {
    const dot = h("input", { type: "color", class: "swatch", value: toHex(resolve(shown)) });
    const t = text(shown, (v) => setTheme(k, v.trim()), { cls: "", check: (v) => CSS.supports("color", v) || /^var\(/.test(v) });
    t.style.width = "190px";
    dot.addEventListener("input", () => { t.value = dot.value; livePreview(k, dot.value); });
    dot.addEventListener("change", () => setTheme(k, dot.value));
    t.addEventListener("input", () => { if (CSS.supports("color", t.value)) livePreview(k, t.value); });
    controls = [dot, t];
  } else if (type === "px") {
    const n = parseFloat(shown) || min;
    const out = h("span", { class: "tv" }, `${n} px`);
    const r = h("input", { type: "range", min, max, step, value: n });
    r.addEventListener("input", () => { out.textContent = `${r.value} px`; livePreview(k, r.value + "px"); });
    r.addEventListener("change", () => setTheme(k, r.value + "px"));
    controls = [r, out];
  } else if (type === "num") {
    const n = parseFloat(shown);
    const out = h("span", { class: "tv" }, `${isFinite(n) ? n : 1}`);
    const r = h("input", { type: "range", min, max, step, value: isFinite(n) ? n : 1 });
    r.addEventListener("input", () => { out.textContent = r.value; livePreview(k, r.value); });
    r.addEventListener("change", () => setTheme(k, String(r.value)));
    controls = [r, out];
  } else if (type === "choice") {
    controls = [segm(min.map((v) => [v, v]), shown, (v) => setTheme(k, v === defaultOf(k) ? "" : v))];
  } else {
    const t = text(shown, (v) => setTheme(k, v.trim()), { cls: "" });
    t.style.width = "260px";
    controls = [t];
  }
  return h("div", { class: "kr" + (cur == null ? "" : "") }, h("span", { class: "tn" }, h("span", {}, lab), h("small", {}, k)), ...controls, reset);
}
function resolve(v) {   // var(--p-accent, #f76f53) -> #f76f53 (for the swatch)
  const m = String(v).match(/var\([^,]+,\s*([^)]+)\)/);
  return m ? m[1].trim() : v;
}
function buildPreview() {
  const P = (cls, kids, attrs = {}) => h("div", { class: cls, ...attrs }, kids);
  const kb = (t) => h("span", { class: "pk-kbd" }, t);
  const pi = (name) => h("span", { class: "pk-ic" }, String.fromCodePoint(PK.meta.ICON[name]));
  const hintA = h("div", { class: "pk-h", style: "left: 14px; top: 20px; animation: none" }, h("span", { class: "t" }, "s"), h("span", { class: "r" }, "a"));
  const hintB = h("div", { class: "pk-h n", style: "left: 190px; top: 20px; animation: none" }, h("span", { class: "t" }, ""), h("span", { class: "r" }, "sd"));
  const hintC = h("div", { class: "pk-h", style: "left: 300px; top: 20px; animation: none" }, h("span", { class: "t" }, "s"), h("span", { class: "r" }, "f"));
  const menu = P("pk-glass", [
    P("ah", [h("span", { class: "pk-cap" }, "LINK"), h("span", { class: "au" }, "wayfarer.dev/docs")]),
    P("am", [kb("⏎"), pi("arrow-square-out"), h("span", { class: "al" }, "Open")]),
    P("am sel", [kb("m"), pi("film-strip"), h("span", { class: "al" }, "Open in mpv"), h("i", { class: "pk-dot" })]),
    P("am", [kb("c"), pi("paper-plane-tilt"), h("span", { class: "al" }, "Send to Claude"), h("i", { class: "pk-dot" })]),
  ], { id: "pk-chooser" });
  menu.style.width = "250px";
  const notch = P("pk-notch", [P("field", [h("span", { class: "prompt" }, ":"), h("span", { style: "flex:1" }, "sa"), h("span", { class: "pk-cap" }, kb("⏎"), " run")])]);
  notch.style.setProperty("--pk-notch-w", "var(--pk-notch-find-w, 430px)");
  const toast = P("toast pk-glass", [pi("check-circle"), P("tx", [h("span", { class: "c1" }, "Copied URL · Zen"), h("span", { class: "c2" }, "wayfarer.dev/docs/configuration")])]);
  const rootEl = h("div", { id: "pk-root" }, h("div", { id: "pk-hints" }, hintA, hintB, hintC), menu, notch, h("div", { id: "pk-toasts" }, toast));
  const page = h("div", { class: "pv-page" }, "read ", h("u", {}, "the docs"), " or press ", h("u", {}, "a button"), " · ", h("u", {}, "Sign in"));
  return h("div", { class: "pv-wrap" }, page, rootEl);
}
function paintPreview() {
  if (!preview) return;
  for (const [k] of TOKENS) {
    if (k === "hint-style") continue;
    const v = themeVal(k);
    if (v != null) preview.style.setProperty("--pk-" + k, v); else preview.style.removeProperty("--pk-" + k);
  }
  preview.setAttribute("pk-hint-style", themeVal("hint-style") || "pill");
}
function livePreview(k, v) { preview?.style.setProperty("--pk-" + k, v); }

// ------------------------------------------------------------------ start
(async function () {
  if (!PK) {
    document.getElementById("main").append(h("div", { class: "empty" }, "Panacea keys isn't running in this window (about:config → panacea.keys.enabled, then restart Zen)."));
    return;
  }
  // the hint/menu/notch/toast look for the preview: the mod's own stylesheet
  document.head.append(h("link", { rel: "stylesheet", href: PathUtils.toFileURI(PK.paths.css) + "?v=" + Date.now() }));
  await load();
  render();
  // edits made by hand elsewhere: pick them up when the page comes back
  document.addEventListener("visibilitychange", async () => {
    if (document.hidden) return;
    try {
      const txt = await IOUtils.readUTF8(PK.paths.user);
      if (txt !== lastText && !document.querySelector(".scrim")) { user = JSON.parse(txt); lastText = txt; status = { ok: true, text: "Reloaded from keys.json" }; render(); }
    } catch (e) {}
  });
  window.addEventListener("hashchange", () => { const s = location.hash.slice(1); if (s && s !== section) { section = s; render(); } });
})();
