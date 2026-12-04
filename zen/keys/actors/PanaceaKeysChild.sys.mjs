// Panacea keys: the page side (one per frame). Reads keys in the page, scrolls, finds the hint
// targets and highlights find matches; everything that touches tabs, the chrome UI or the desktop
// goes to the chrome script (panacea-keys.uc.js) through PanaceaKeysParent.
// Part of panacea-config (zen/keys).

const CFG_KEY = "PanaceaKeys:config";
const STATE_KEY = "PanaceaKeys:state";

// local actions: run here, in the frame that has the keyboard
const LOCAL = new Set(["scrollDown", "scrollUp", "scrollLeft", "scrollRight", "scrollHalfDown",
  "scrollHalfUp", "scrollPageDown", "scrollPageUp", "scrollTop", "scrollBottom", "focusInput", "insertMode"]);

const EDITABLE_INPUT = /^(text|search|email|url|tel|password|number|date|datetime-local|month|time|week|color|)$/;

function deepActive(doc) {
  let a = doc.activeElement;
  while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
  return a;
}
function isEditable(el) {
  if (!el) return false;
  if (el.isContentEditable) return true;
  const t = el.localName;
  if (t === "textarea" || t === "select") return true;
  if (t === "input") return EDITABLE_INPUT.test((el.getAttribute("type") || "").toLowerCase()) && !el.readOnly && !el.disabled;
  // pdf.js and some editors use role=textbox on a div
  const role = el.getAttribute?.("role");
  return role === "textbox" || role === "combobox" || role === "searchbox";
}

// "<C-S-p>", "j", "G", "<Esc>", "<Space>"
function notation(e) {
  const k = e.key;
  if (!k || k === "Unidentified" || ["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock", "OS", "Super", "Hyper", "Dead", "Process"].includes(k)) return null;
  const named = { Escape: "Esc", Enter: "CR", " ": "Space", Tab: "Tab", Backspace: "BS", Delete: "Del",
    ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right", PageUp: "PageUp", PageDown: "PageDown",
    Home: "Home", End: "End", Insert: "Insert" };
  let base = named[k] || (k.length === 1 ? k : k);  // F1..F12 stay as they are
  const special = !!named[k] || k.length > 1;
  const mods = [];
  if (e.ctrlKey) mods.push("C");
  if (e.altKey) mods.push("A");
  if (e.metaKey) mods.push("M");
  if (mods.length) {
    if (base.length === 1) {
      if (e.shiftKey && /[a-z]/i.test(base)) mods.push("S");
      base = base.toLowerCase();
    } else if (e.shiftKey) mods.push("S");
    return `<${mods.join("-")}-${base}>`;
  }
  if (special) return e.shiftKey && base !== "Space" ? `<S-${base}>` : `<${base}>`;
  return base;
}

export class PanaceaKeysChild extends JSWindowActorChild {
  constructor() {
    super();
    this.seq = [];
    this.seqTimer = null;
    this.insert = false;          // explicit insert mode ("i")
    this.hold = null;             // continuous scroll while a key is held
    this.hints = [];              // last collected targets (WeakRefs)
    this.find = null;             // { ranges, index, query }
    this.findSheet = null;
    this.hovered = null;          // last image under the pointer (for wallpaper / save image)
    this.lastMode = "";
  }

  get cfg() { return Services.cpmm.sharedData.get(CFG_KEY) || null; }
  get state() { return Services.cpmm.sharedData.get(STATE_KEY) || {}; }

  disabledHere() {
    const cfg = this.cfg;
    if (!cfg || cfg.enabled === false) return true;
    let url = "";
    try { url = this.document.documentURI || ""; } catch (e) { return true; }
    // a subframe follows its top page
    try { if (this.browsingContext.parent) url = this.browsingContext.top.currentURI?.spec || url; } catch (e) {}
    for (const re of cfg.disabledOn || []) {
      try { if (new RegExp(re).test(url)) return true; } catch (e) {}
    }
    return false;
  }

  report(mode) {
    if (this.browsingContext.parent && mode === "normal" && this.lastMode === "") return;
    if (mode === this.lastMode) return;
    this.lastMode = mode;
    try { this.sendAsyncMessage("PK:mode", { mode }); } catch (e) {}
  }

  handleEvent(e) {
    switch (e.type) {
      case "keydown": return this.onKeyDown(e);
      case "keyup": return this.onKeyUp(e);
      case "focusin": case "focusout":
        if (this.disabledHere()) return;
        // after the focus settles
        this.contentWindow?.setTimeout(() => {
          try { this.report(this.insert || isEditable(deepActive(this.document)) ? "insert" : "normal"); } catch (err) {}
        }, 0);
        return;
      case "mouseover": {
        const t = e.target;
        if (t?.localName === "img" || t?.localName === "video") this.hovered = Cu.getWeakReference(t);
        return;
      }
      case "pagehide":
        this.stopHold();
        return;
    }
  }

  consume(e) { e.preventDefault(); e.stopImmediatePropagation(); }

  onKeyDown(e) {
    if (!e.isTrusted || e.isComposing || e.defaultPrevented) return;
    const cfg = this.cfg;
    if (!cfg || this.disabledHere()) return;
    const key = notation(e);
    if (!key) return;
    const st = this.state;
    // passthrough: only its own key, to leave it
    if (st.pass) {
      if (cfg.keys[key] === "passthrough") { this.consume(e); this.run("passthrough", e); }
      return;
    }
    if (this.insert) {
      if (key === "<Esc>") { this.consume(e); this.insert = false; this.report("normal"); }
      return;
    }
    const active = deepActive(this.document);
    if (isEditable(active)) {
      // insert mode: never take keys from a field; Esc also leaves it (the page still sees the Esc)
      if (key === "<Esc>" && cfg.settings.escBlurs !== false) {
        this.contentWindow.setTimeout(() => { try { active.blur(); this.report("normal"); } catch (err) {} }, 0);
      }
      return;
    }
    if (key === "<Esc>") {
      this.resetSeq();
      if (this.find && !this.browsingContext.parent) this.findClear();
      this.run("escape", e, true);
      return;   // the page keeps its Esc
    }
    // a key with Ctrl/Alt that isn't bound goes on to the browser
    this.seq.push(key);
    const s = this.seq.join("");
    const exact = cfg.keys[s];
    const longer = cfg.prefixes.includes(s);
    if (exact && !longer) { this.consume(e); this.resetSeq(); this.run(exact, e); return; }
    if (longer) {
      this.consume(e);
      this.contentWindow.clearTimeout(this.seqTimer);
      this.seqTimer = this.contentWindow.setTimeout(() => {
        const pend = this.seq.join(""); this.resetSeq();
        if (cfg.keys[pend]) this.run(cfg.keys[pend], null);
      }, cfg.settings.sequenceTimeout || 1200);
      return;
    }
    // no match: start again from this key alone
    const had = this.seq.length > 1;
    this.resetSeq();
    if (had) {
      const one = cfg.keys[key];
      if (one && !cfg.prefixes.includes(key)) { this.consume(e); this.run(one, e); }
      else if (cfg.prefixes.includes(key)) { this.consume(e); this.seq = [key]; }
    }
  }

  onKeyUp(e) {
    if (this.hold && e.key === this.hold.key) this.stopHold();
  }

  resetSeq() { this.seq = []; if (this.seqTimer) this.contentWindow?.clearTimeout(this.seqTimer); this.seqTimer = null; }

  run(action, e, quiet) {
    if (LOCAL.has(action)) { this.local(action, e); return; }
    if (action === "findNext" || action === "findPrev") {
      if (!this.browsingContext.parent && this.find) { this.findStep(action === "findNext" ? 1 : -1); return; }
    }
    let selection = "";
    try { selection = String(this.contentWindow.getSelection() || "").trim().slice(0, 20000); } catch (err) {}
    try { this.sendAsyncMessage("PK:run", { action, selection, quiet: !!quiet }); } catch (err) {}
  }

  // ------------------------------------------------------------------ scrolling
  scroller(vertical = true) {
    const win = this.contentWindow, doc = this.document;
    const can = (el) => {
      if (!el) return false;
      const cs = win.getComputedStyle(el);
      const ov = vertical ? cs.overflowY : cs.overflowX;
      const room = vertical ? el.scrollHeight - el.clientHeight : el.scrollWidth - el.clientWidth;
      return room > 4 && /(auto|scroll|overlay)/.test(ov);
    };
    // the focused element's scrollable ancestor (a chat pane you clicked into)
    let a = deepActive(doc);
    while (a && a !== doc.body && a !== doc.documentElement) {
      if (a.nodeType === 1 && can(a)) return a;
      a = a.parentElement || a.getRootNode?.().host;
    }
    const root = doc.scrollingElement || doc.documentElement;
    const rootRoom = vertical ? root.scrollHeight - win.innerHeight : root.scrollWidth - win.innerWidth;
    if (rootRoom > 4) {
      const cs = win.getComputedStyle(doc.body || root);
      if (!/hidden|clip/.test(vertical ? cs.overflowY : cs.overflowX) || doc.body === null) return root;
    }
    // apps that scroll an inner box: the biggest visible scrollable element
    let best = null, area = 0;
    const walker = doc.createTreeWalker(doc.body || root, 1);
    let n = 0;
    for (let el = walker.currentNode; el && n < 4000; el = walker.nextNode(), n++) {
      if (!can(el)) continue;
      const r = el.getBoundingClientRect();
      const w = Math.max(0, Math.min(r.right, win.innerWidth) - Math.max(r.left, 0));
      const h = Math.max(0, Math.min(r.bottom, win.innerHeight) - Math.max(r.top, 0));
      if (w * h > area) { area = w * h; best = el; }
    }
    return best || root;
  }

  scrollBy(dx, dy, smooth) {
    const el = this.scroller(dy !== 0);
    const behavior = smooth ? "smooth" : "instant";
    const doc = this.document;
    if (el === doc.scrollingElement || el === doc.documentElement) this.contentWindow.scrollBy({ left: dx, top: dy, behavior });
    else el.scrollBy({ left: dx, top: dy, behavior });
  }

  scrollTo(where) {
    const el = this.scroller(true);
    const doc = this.document;
    const smooth = this.cfg.settings.smoothScroll !== false ? "smooth" : "instant";
    const top = where === "top" ? 0 : (el === doc.scrollingElement || el === doc.documentElement ? el.scrollHeight : el.scrollHeight);
    if (el === doc.scrollingElement || el === doc.documentElement) this.contentWindow.scrollTo({ top, behavior: smooth });
    else el.scrollTo({ top, behavior: smooth });
  }

  startHold(key, dx, dy) {
    if (this.hold) return;
    const win = this.contentWindow;
    const el = this.scroller(dy !== 0);
    const doc = this.document;
    const target = el === doc.scrollingElement || el === doc.documentElement ? win : el;
    const speed = (this.cfg.settings.holdSpeed || 1400);   // px per second
    let last = 0;
    const step = (t) => {
      if (!this.hold) return;
      if (last) {
        const d = Math.min(50, t - last) / 1000 * speed;
        target.scrollBy({ left: Math.sign(dx) * d, top: Math.sign(dy) * d, behavior: "instant" });
      }
      last = t;
      this.hold.raf = win.requestAnimationFrame(step);
    };
    this.hold = { key, raf: win.requestAnimationFrame(step) };
  }
  stopHold() {
    if (!this.hold) return;
    try { this.contentWindow.cancelAnimationFrame(this.hold.raf); } catch (e) {}
    this.hold = null;
  }

  local(action, e) {
    const s = this.cfg.settings;
    const step = s.scrollStep || 80;
    const smooth = s.smoothScroll !== false;
    const vh = this.contentWindow.innerHeight;
    const dirs = { scrollDown: [0, step], scrollUp: [0, -step], scrollLeft: [-step, 0], scrollRight: [step, 0] };
    if (dirs[action]) {
      if (e?.repeat && smooth) { this.startHold(e.key, ...dirs[action]); return; }
      this.scrollBy(...dirs[action], smooth);
      return;
    }
    switch (action) {
      case "scrollHalfDown": return this.scrollBy(0, vh / 2, smooth);
      case "scrollHalfUp": return this.scrollBy(0, -vh / 2, smooth);
      case "scrollPageDown": return this.scrollBy(0, vh * 0.9, smooth);
      case "scrollPageUp": return this.scrollBy(0, -vh * 0.9, smooth);
      case "scrollTop": return this.scrollTo("top");
      case "scrollBottom": return this.scrollTo("bottom");
      case "insertMode": this.insert = true; this.report("insert"); return;
      case "focusInput": {
        const inputs = this.collect(true).filter((x) => x.kind === "input");
        const el = inputs[0]?.el;
        if (el) { el.focus(); try { el.select?.(); } catch (err) {} }
        else this.sendAsyncMessage("PK:toast", { text: "No text field on this page" });
      }
    }
  }

  // ------------------------------------------------------------------ hint targets
  // Collected in the top frame, walking open shadow roots and same-origin iframes.
  collect(inputsOnly) {
    const out = [];
    const seen = new Set();
    const top = this.contentWindow;
    const SEL = "a[href], area[href], button, input:not([type=hidden]), select, textarea, summary, img, video, audio[controls], " +
      "[contenteditable=''], [contenteditable=true], [role=button], [role=link], [role=tab], [role=menuitem], [role=checkbox], " +
      "[role=switch], [role=option], [role=radio], [role=textbox], [role=searchbox], [onclick], [tabindex]:not([tabindex='-1'])";
    const visit = (doc, ox, oy) => {
      const win = doc.defaultView;
      if (!win) return;
      const vw = top.innerWidth, vh = top.innerHeight;
      const roots = [doc];
      for (let i = 0; i < roots.length && i < 400; i++) {
        const root = roots[i];
        let list;
        try { list = root.querySelectorAll(SEL + ", iframe, frame, *"); } catch (e) { continue; }
        for (const el of list) {
          if (el.shadowRoot) roots.push(el.shadowRoot);
          if (el.localName === "iframe" || el.localName === "frame") {
            try {
              const d = el.contentDocument;
              if (d) {
                const r = el.getBoundingClientRect();
                const cs = win.getComputedStyle(el);
                visit(d, ox + r.left + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft),
                         oy + r.top + parseFloat(cs.borderTopWidth) + parseFloat(cs.paddingTop));
              }
            } catch (e) {}
            continue;
          }
          if (!el.matches(SEL) || seen.has(el)) continue;
          const kind = this.kindOf(el);
          if (!kind || (inputsOnly && kind !== "input")) continue;
          if (kind === "input" && inputsOnly && !isEditable(el)) continue;
          // an element inside a link or button the link already covers
          const parentHit = el.parentElement?.closest("a[href], button, [role=button], [role=link]");
          if (parentHit && seen.has(parentHit) && kind !== "input" && kind !== "video") continue;
          if (el.disabled) continue;
          let rect = null;
          for (const r of el.getClientRects()) {
            if (r.width < 3 || r.height < 3) continue;
            const x = r.left + ox, y = r.top + oy;
            if (x + r.width < 0 || y + r.height < 0 || x > vw || y > vh) continue;
            rect = { x, y, w: r.width, h: r.height, lx: r.left, ly: r.top };
            break;
          }
          if (!rect) continue;
          if (kind === "image" && (rect.w < 24 || rect.h < 24)) continue;
          try {
            if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
          } catch (e) {}
          if (!this.onTop(doc, el, rect)) continue;
          seen.add(el);
          out.push({ el, kind, rect });
        }
      }
    };
    try { visit(this.document, 0, 0); } catch (e) { console.error("panacea-keys collect", e); }
    out.sort((a, b) => (Math.round(a.rect.y / 8) - Math.round(b.rect.y / 8)) || (a.rect.x - b.rect.x));
    return out;
  }

  onTop(doc, el, r) {
    const pts = [[r.lx + r.w / 2, r.ly + r.h / 2], [r.lx + Math.min(6, r.w / 2), r.ly + Math.min(6, r.h / 2)],
                 [r.lx + r.w - Math.min(6, r.w / 2), r.ly + r.h - Math.min(6, r.h / 2)]];
    for (const [x, y] of pts) {
      let hit = null;
      try {
        hit = (el.getRootNode?.() || doc).elementFromPoint?.(x, y) || doc.elementFromPoint(x, y);
      } catch (e) { return true; }
      if (!hit) continue;
      if (hit === el || el.contains(hit) || hit.contains?.(el) && hit.localName === "label") return true;
      // a label for this control
      if (hit.localName === "label" && hit.control === el) return true;
    }
    return false;
  }

  kindOf(el) {
    const t = el.localName;
    if (t === "a" || t === "area") return el.querySelector?.("img, video") && !el.textContent.trim() ? "link" : "link";
    if (t === "img") return "image";
    if (t === "video" || t === "audio") return "video";
    if (t === "input") {
      const type = (el.getAttribute("type") || "").toLowerCase();
      if (["button", "submit", "reset", "image", "checkbox", "radio", "file", "range", "color"].includes(type)) return "button";
      return "input";
    }
    if (t === "textarea" || t === "select" || el.isContentEditable) return "input";
    const role = el.getAttribute("role");
    if (role === "textbox" || role === "searchbox") return "input";
    if (role === "link") return "link";
    return "button";
  }

  info(x) {
    const el = x.el;
    let href = "", src = "", text = "";
    try {
      if (el.localName === "a" || el.localName === "area") href = el.href || "";
      if (el.localName === "img") src = el.currentSrc || el.src || "";
      if (el.localName === "video" || el.localName === "audio") src = el.currentSrc || el.src || el.querySelector("source")?.src || "";
      if (!src && x.kind === "link") {
        const img = el.querySelector("img");
        if (img) src = img.currentSrc || img.src || "";
      }
      if (!href && el.closest) href = el.closest("a[href]")?.href || "";
      text = (el.getAttribute("aria-label") || el.innerText || el.value || el.alt || el.title || "").trim().replace(/\s+/g, " ").slice(0, 200);
    } catch (e) {}
    return { kind: x.kind, href, src, text, rect: { x: x.rect.x, y: x.rect.y, w: x.rect.w, h: x.rect.h } };
  }

  activate(id, how) {
    const ref = this.hints[id];
    const el = ref?.deref?.();
    if (!el || !el.isConnected) return false;
    const win = el.ownerDocument.defaultView;
    const kind = this.kindOf(el);
    try { el.ownerDocument.notifyUserGestureActivation(); } catch (e) {}
    if (kind === "input") {
      el.focus();
      try { if (el.localName !== "select" && !el.isContentEditable) el.select?.(); } catch (e) {}
      return true;
    }
    if (how === "focus") { el.focus(); return true; }
    if (how === "hover") {
      el.dispatchEvent(new win.MouseEvent("mouseover", { bubbles: true, view: win }));
      return true;
    }
    // a click as a mouse would make it (pages listen for mousedown/pointerdown too)
    const r = el.getBoundingClientRect();
    const opts = { bubbles: true, cancelable: true, composed: true, view: win, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0, buttons: 1 };
    try {
      for (const type of ["pointerover", "pointerenter", "mouseover", "pointerdown", "mousedown"]) {
        const E = type.startsWith("pointer") ? win.PointerEvent : win.MouseEvent;
        el.dispatchEvent(new E(type, { ...opts, pointerType: "mouse", isPrimary: true }));
      }
      if (el.focus && kind !== "link") el.focus({ preventScroll: true });
      for (const type of ["pointerup", "mouseup"]) {
        const E = type.startsWith("pointer") ? win.PointerEvent : win.MouseEvent;
        el.dispatchEvent(new E(type, { ...opts, buttons: 0, pointerType: "mouse", isPrimary: true }));
      }
      el.click();
    } catch (e) { try { el.click(); } catch (err) {} }
    return true;
  }

  // ------------------------------------------------------------------ find (top frame only)
  findStyle(colors) {
    const win = this.contentWindow;
    const wu = win.windowUtils;
    // white on a light page would vanish: the current match turns dark there
    let light = false;
    try {
      const bg = (el) => win.getComputedStyle(el).backgroundColor;
      let c = bg(this.document.body || this.document.documentElement);
      if (/rgba\(.*,\s*0\)$|transparent/.test(c)) c = bg(this.document.documentElement);
      const m = c.match(/\d+(\.\d+)?/g);
      if (m && !/rgba\(.*,\s*0\)$|transparent/.test(c)) light = (0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]) / 255 > 0.6;
      else light = !win.matchMedia("(prefers-color-scheme: dark)").matches && !this.document.documentElement.style.colorScheme?.includes("dark");
    } catch (e) {}
    const c = { ...colors };
    if (light && c.mode === "white") { c.curBg = c.curBgLight || "#1d1d1d"; c.curFg = c.curFgLight || "#ffffff"; c.otherBg = c.otherBgLight || "rgba(0,0,0,.16)"; }
    const css = `::highlight(pk-find) { background-color: ${c.otherBg} !important; color: ${c.otherFg || "inherit"} !important; }
::highlight(pk-find-cur) { background-color: ${c.curBg} !important; color: ${c.curFg} !important; }`;
    const uri = "data:text/css;charset=utf-8," + encodeURIComponent(css);
    if (this.findSheet === uri) return;
    if (this.findSheet) { try { wu.removeSheetUsingURIString(this.findSheet, wu.AUTHOR_SHEET); } catch (e) {} }
    try { wu.loadSheetUsingURIString(uri, wu.AUTHOR_SHEET); this.findSheet = uri; } catch (e) { console.error("panacea-keys find sheet", e); }
  }

  findRun(query, colors, backwards) {
    this.findClear(true);
    if (!query) return { count: 0, index: -1 };
    const win = this.contentWindow, doc = this.document;
    this.findStyle(colors);
    const smart = query !== query.toLowerCase();
    const needle = smart ? query : query.toLowerCase();
    const nodes = [];
    let text = "";
    const skip = new Set(["script", "style", "noscript", "template", "head", "title", "textarea", "select", "option"]);
    const walker = doc.createTreeWalker(doc.body || doc.documentElement, win.NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        const p = n.parentElement;
        if (!p || skip.has(p.localName)) return win.NodeFilter.FILTER_REJECT;
        if (!n.data.trim() && n.data.length < 2) return win.NodeFilter.FILTER_SKIP;
        return win.NodeFilter.FILTER_ACCEPT;
      },
    });
    const visCache = new Map();
    const visible = (p) => {
      if (visCache.has(p)) return visCache.get(p);
      let v = true;
      try { v = p.checkVisibility({ checkVisibilityCSS: true }); } catch (e) {}
      visCache.set(p, v);
      return v;
    };
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!visible(n.parentElement)) continue;
      nodes.push({ n, at: text.length });
      text += n.data;
      if (text.length > 4e6) break;
    }
    const hay = smart ? text : text.toLowerCase();
    const ranges = [];
    let j = 0;
    for (let i = hay.indexOf(needle); i >= 0 && ranges.length < 5000; i = hay.indexOf(needle, i + needle.length)) {
      while (j < nodes.length - 1 && nodes[j + 1].at <= i) j++;
      let k = j;
      const end = i + needle.length;
      while (k < nodes.length - 1 && nodes[k + 1].at < end) k++;
      const r = doc.createRange();
      try {
        r.setStart(nodes[j].n, i - nodes[j].at);
        r.setEnd(nodes[k].n, end - nodes[k].at);
        ranges.push(r);
      } catch (e) {}
    }
    if (!ranges.length) { this.find = { query, ranges: [], index: -1 }; return { count: 0, index: -1 }; }
    // start at the first match in view (or after it)
    let index = ranges.findIndex((r) => r.getBoundingClientRect().bottom > 0);
    if (index < 0) index = 0;
    if (backwards) {
      index = ranges.findLastIndex((r) => r.getBoundingClientRect().top < win.innerHeight);
      if (index < 0) index = ranges.length - 1;
    }
    this.find = { query, ranges, index, colors };
    try { win.CSS.highlights.set("pk-find", new win.Highlight(...ranges)); } catch (e) { console.error("panacea-keys highlight", e); }
    this.findShow();
    return { count: ranges.length, index };
  }

  findShow() {
    const f = this.find;
    if (!f || !f.ranges.length) return;
    const win = this.contentWindow;
    const r = f.ranges[f.index];
    try { win.CSS.highlights.set("pk-find-cur", new win.Highlight(r)); } catch (e) {}
    const b = r.getBoundingClientRect();
    if (b.top < 60 || b.bottom > win.innerHeight - 90 || b.left < 0 || b.right > win.innerWidth) {
      const el = r.startContainer.parentElement;
      el?.scrollIntoView({ block: "center", inline: "nearest", behavior: this.cfg?.settings.smoothScroll !== false ? "smooth" : "instant" });
    }
  }

  findStep(dir) {
    const f = this.find;
    if (!f || !f.ranges.length) {
      if (f?.query) this.sendAsyncMessage("PK:toast", { text: `No matches for “${f.query}”` });
      return { count: 0, index: -1 };
    }
    f.index = (f.index + dir + f.ranges.length) % f.ranges.length;
    this.findShow();
    try { this.sendAsyncMessage("PK:findpos", { count: f.ranges.length, index: f.index, query: f.query }); } catch (e) {}
    return { count: f.ranges.length, index: f.index };
  }

  findClear(keepQuery) {
    try { this.contentWindow.CSS.highlights.delete("pk-find"); this.contentWindow.CSS.highlights.delete("pk-find-cur"); } catch (e) {}
    if (!keepQuery) this.find = null;
  }

  findSelect() {
    const f = this.find;
    if (!f || !f.ranges.length) return;
    try {
      const sel = this.contentWindow.getSelection();
      sel.removeAllRanges();
      sel.addRange(f.ranges[f.index].cloneRange());
    } catch (e) {}
  }

  // ------------------------------------------------------------------ page context
  context() {
    const win = this.contentWindow, doc = this.document;
    let selection = "";
    try { selection = String(win.getSelection() || "").trim().slice(0, 20000); } catch (e) {}
    const meta = (n) => doc.querySelector(`meta[name="${n}"], meta[property="${n}"]`)?.content || "";
    let hovered = this.hovered?.get?.();
    if (hovered && !hovered.isConnected) hovered = null;
    let image = "";
    if (doc.contentType?.startsWith("image/")) image = doc.documentURI;
    else if (hovered?.localName === "img") image = hovered.currentSrc || hovered.src;
    else image = meta("og:image") ? "" : "";
    const video = doc.querySelector("video");
    let text = "";
    try {
      const main = doc.querySelector("article") || doc.querySelector("main") || doc.body;
      text = (main?.innerText || "").replace(/\n{3,}/g, "\n\n").trim().slice(0, 30000);
    } catch (e) {}
    return {
      url: doc.documentURI, title: doc.title, selection, image,
      ogImage: meta("og:image"), description: meta("description") || meta("og:description"),
      hasVideo: !!video, contentType: doc.contentType, text,
    };
  }

  // ------------------------------------------------------------------ messages from the chrome
  receiveMessage(msg) {
    const d = msg.data || {};
    switch (msg.name) {
      case "collect": {
        const list = this.collect(false);
        this.hints = list.map((x) => new WeakRef(x.el));
        return list.map((x) => this.info(x));
      }
      case "activate": return this.activate(d.id, d.how);
      case "context": return this.context();
      case "find": return this.findRun(d.query, d.colors, d.backwards);
      case "findStep": return this.findStep(d.dir);
      case "findClear": this.findClear(); return true;
      case "findSelect": this.findSelect(); return true;
      case "findState": return this.find ? { count: this.find.ranges.length, index: this.find.index, query: this.find.query } : null;
      case "local": this.local(d.action, null); return true;
      case "leaveInsert": {
        this.insert = false;
        const a = deepActive(this.document);
        if (isEditable(a)) a.blur();
        this.report("normal");
        return true;
      }
      case "mode": return this.insert || isEditable(deepActive(this.document)) ? "insert" : "normal";
    }
    return null;
  }

  didDestroy() { this.stopHold(); }
}
