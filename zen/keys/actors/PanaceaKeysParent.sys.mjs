// Panacea keys: the chrome side of the page actor. Hands every message to the window's
// PanaceaKeys object (panacea-keys.uc.js), which owns the mode, the UI and the actions.
// Part of panacea-config (zen/keys).

export class PanaceaKeysParent extends JSWindowActorParent {
  receiveMessage(msg) {
    let browser = null;
    try { browser = this.browsingContext.top.embedderElement; } catch (e) {}
    const win = browser?.ownerDocument?.defaultView;
    // the window seen from this module is an Xray: its expandos live on wrappedJSObject
    const pk = win?.wrappedJSObject?.PanaceaKeys || win?.PanaceaKeys;
    if (!pk) return null;
    try { return pk.onMessage(msg.name, msg.data || {}, browser, this); }
    catch (e) { console.error("panacea-keys parent", e); return null; }
  }
}
