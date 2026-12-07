#!/usr/bin/env python3
"""The island's vault <-> Proton Pass (Proton Pass is the source of truth).

Called instead of scripts/vault.sh (patched by ~/.config/hypr/custom/bin/vault-patch.py),
with the same interface:
    load   stdin: password             stdout: JSON array [{id,label,login,pw,at,url}]
    save   stdin: password, then JSON
    wipe   (passed through to the original)
Exit codes: 0 ok, 1 error, 2 wrong password  (same as vault.sh), and for save:
            3 some logins could not be saved to Proton Pass (the local copy was written)
            4 Proton Pass unreachable: saved to the local copy only
The last stderr line starting with "vault-proton: " is a short reason the island can show.

load: verifies the password against the local encrypted file (original vault.sh), then
      returns your Proton Pass logins from every vault, minus the ones you hid on the island,
      plus local entries that never reached Proton (they are created on the next save).
      If Proton is unreachable, the local copy.
save: new entries -> created in the default vault (the password goes via stdin), changed
      entries -> updated, removed entries -> HIDDEN on the island only (pass-cli can only
      delete permanently; delete in the Proton apps instead). Every new login's id is recorded
      right after it is created, so a later failure never makes a duplicate. The list is always
      saved to the local encrypted file too (offline copy).
      Note: `pass-cli item update` has no stdin/template input (2.7.1), so a CHANGED password
      (edited in the vault page) goes on its argv; new logins never do.

Only IDs are stored unencrypted (map/hidden/loaded files); never secrets.
"""
import datetime, json, os, pathlib, shutil, subprocess, sys, time

HOME = pathlib.Path.home()
ORIG = HOME / ".config/panacea/scripts/vault.sh"
DATA = pathlib.Path(os.environ.get("PANACEA_VAULT_DATA", HOME / ".local/share/panacea"))
MAP = DATA / "proton-map.json"        # island id -> "pp:<share>:<item>"
HIDDEN = DATA / "proton-hidden.json"  # pp ids hidden on the island
LOADED = DATA / "proton-loaded.json"  # pp ids shown at the last load
DEFAULT_VAULT = "Personal"

EXIT_PARTIAL, EXIT_OFFLINE = 3, 4

ENV = dict(os.environ, PROTON_PASS_LINUX_KEYRING="dbus", PROTON_PASS_DISABLE_TELEMETRY="1",
           PANACEA_VAULT_ORIG="1")


def say(msg):
    print(f"vault-proton: {msg}", file=sys.stderr, flush=True)


def jload(p, default):
    try:
        return json.loads(p.read_text())
    except Exception:
        return default


def jsave(p, obj):
    DATA.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(obj))
    os.chmod(tmp, 0o600)
    os.replace(tmp, p)


def orig(action, stdin_text):
    r = subprocess.run(["bash", str(ORIG), action], input=stdin_text, capture_output=True,
                       text=True, env=ENV)
    return r.returncode, r.stdout


def pc(*args, stdin=None):
    if not shutil.which("pass-cli"):
        raise RuntimeError("pass-cli is not installed")
    r = subprocess.run(["pass-cli", *args], input=stdin, capture_output=True, text=True,
                       env=ENV, timeout=60)
    if r.returncode != 0:
        raise RuntimeError(f"pass-cli {args[0]} {args[1] if len(args) > 1 else ''}: "
                           + (r.stderr.strip().splitlines() or [f"failed (exit {r.returncode})"])[-1])
    return r.stdout


def fmt_time(mt):
    """Proton's modify_time: ISO text now ("2025-09-04T21:59:27"), epoch seconds before."""
    if not mt:
        return ""
    try:
        if isinstance(mt, (int, float)) or str(mt).isdigit():
            t = datetime.datetime.fromtimestamp(int(mt))
        else:
            t = datetime.datetime.fromisoformat(str(mt).replace("Z", "+00:00"))
            if t.tzinfo is not None:
                t = t.astimezone()
        return t.strftime("%d.%m.%Y %H:%M")
    except (TypeError, ValueError, OverflowError, OSError):
        return str(mt)


def proton_logins():
    """{pp_id: {label, login, login_field, pw, url, at}} for all vaults."""
    out, vaults = {}, json.loads(pc("vault", "list", "--output", "json"))["vaults"]
    for v in vaults:
        items = json.loads(pc("item", "list", "--share-id", v["share_id"], "--filter-type", "login",
                              "--filter-state", "active", "--show-secrets", "--output", "json"))
        for it in items.get("items", []):
            c = it.get("content") or {}
            login = (c.get("content") or {}).get("Login") or {}
            user, email = login.get("username") or "", login.get("email") or ""
            out[f"pp:{it['share_id']}:{it['id']}"] = {
                "label": c.get("title") or it.get("title") or "",
                "login": user or email,
                "login_field": "username" if user or not email else "email",
                "pw": login.get("password") or "",
                "url": (login.get("urls") or [""])[0],
                "at": fmt_time(it.get("modify_time")),
            }
    return out, vaults


def share_titles(share):
    """{item_id: title} of the share's active logins: no secrets, one cheap listing."""
    items = json.loads(pc("item", "list", "--share-id", share, "--filter-type", "login",
                          "--filter-state", "active", "--sort-by", "created-desc",
                          "--output", "json")).get("items", [])
    return {it["id"]: it.get("title") or "" for it in items}


def do_load(pw):
    code, local = orig("load", pw + "\n")
    if code != 0:
        return code                                   # wrong password / error: same as before
    try:
        logins, _ = proton_logins()
    except Exception as e:
        say(f"Proton Pass unreachable, using the local copy ({e})")
        sys.stdout.write(local)
        return 0
    hidden, idmap = set(jload(HIDDEN, [])), jload(MAP, {})
    entries = [{"id": pid, "label": d["label"], "login": d["login"], "pw": d["pw"],
                "at": d["at"], "url": d["url"]}
               for pid, d in logins.items() if pid not in hidden]
    # saved while Proton was unreachable: keep them, the next save creates them there
    try:
        pending = [e for e in json.loads(local or "[]")
                   if isinstance(e, dict) and not str(e.get("id", "")).startswith("pp:")
                   and e.get("id") not in idmap and e.get("pw")]
    except ValueError:
        pending = []
    pending = [e for e in pending                    # already there (created, id not recorded)
               if not any(d["pw"] == e["pw"] and d["label"] == (e.get("label") or "Untitled")
                          for d in logins.values())]
    entries.sort(key=lambda e: e["label"].lower())
    jsave(LOADED, [e["id"] for e in entries])
    sys.stdout.write(json.dumps(pending + entries, ensure_ascii=False))
    return 0


def is_email(s):
    return "@" in s and " " not in s


def create(e, share, logins):
    """Create one login in Proton; -> its pp id, or None if it can't be told apart."""
    login, title = e.get("login", ""), e.get("label") or "Untitled"
    # already there (an earlier run created it but couldn't record it, or it came from the
    # Proton apps): adopt it instead of making a duplicate
    for pid, d in logins.items():
        if d["pw"] == e.get("pw") and (d["label"] == title or (login and d["login"] == login)):
            return pid
    tmpl = {"title": title,
            "username": None if is_email(login) else (login or None),
            "email": login if is_email(login) else None,
            "password": e.get("pw") or None, "totp_uri": None,
            "urls": [e["url"]] if e.get("url") else [], "extra_fields": []}
    before = share_titles(share)
    pc("item", "create", "login", "--share-id", share, "--from-template", "-",
       stdin=json.dumps(tmpl))
    new = {i: t for i, t in share_titles(share).items() if i not in before}
    named = [i for i, t in new.items() if t == title]
    pick = named[0] if len(named) == 1 else next(iter(new)) if len(new) == 1 else None
    return f"pp:{share}:{pick}" if pick else None


def do_save(pw, body):
    entries = json.loads(body)
    if not isinstance(entries, list):
        say("bad input (not a list)")
        return 1
    idmap, hidden, loaded = jload(MAP, {}), set(jload(HIDDEN, [])), set(jload(LOADED, []))

    def local_copy():
        code, _ = orig("save", pw + "\n" + json.dumps(entries, ensure_ascii=False))
        if code != 0:
            say(f"the local copy could not be written (vault.sh exit {code})")
        return code

    try:
        logins, vaults = proton_logins()
        share = next((v["share_id"] for v in vaults if v["name"] == DEFAULT_VAULT),
                     vaults[0]["share_id"] if vaults else None)
        if not share:
            raise RuntimeError("no vault in Proton Pass")
    except Exception as e:                           # offline / not logged in / no pass-cli
        code = local_copy()
        if code != 0:
            return 1
        say(f"Proton Pass unreachable, saved on this computer only ({e})")
        return EXIT_OFFLINE                          # new entries sync on the next online save

    present, failed = set(), []
    for e in entries:
        label = e.get("label") or "Untitled"
        pid = e["id"] if str(e.get("id", "")).startswith("pp:") else idmap.get(e.get("id"))
        try:
            if pid and pid in logins:                # existing: update changed fields
                present.add(pid)
                cur, fields = logins[pid], []
                if e.get("label", "") != cur["label"]:
                    fields.append(f"title={e.get('label', '')}")
                if e.get("login", "") != cur["login"]:
                    fields.append(f"{cur['login_field']}={e.get('login', '')}")
                if e.get("pw", "") != cur["pw"]:
                    fields.append(f"password={e.get('pw', '')}")   # no stdin option in pass-cli
                if fields:
                    _, s, i = pid.split(":", 2)
                    args = ["item", "update", "--share-id", s, "--item-id", i]
                    for f in fields:
                        args += ["--field", f]
                    pc(*args)
            elif pid:                                # mapped but gone from Proton: deleted there
                present.add(pid)
            else:                                    # new on the island: create in Proton
                new = create(e, share, logins)
                if new:
                    idmap[e["id"]] = new
                    jsave(MAP, idmap)                # now, not at the end: no duplicate on a retry
                    present.add(new)
                else:                                # created; the next save adopts it (create())
                    say(f'"{label}": created, but its id could not be found yet')
        except Exception as ex:
            msg = str(ex)
            if e.get("pw"):
                msg = msg.replace(str(e["pw"]), "***")   # never echo a password
            failed.append(f'"{label}": {msg}')

    hidden |= (loaded - present)                     # removed on the island -> hide only
    jsave(MAP, idmap)
    jsave(HIDDEN, sorted(hidden))
    jsave(LOADED, sorted(present))
    code = local_copy()
    if failed:
        for f in failed[:-1]:
            say(f"not saved to Proton Pass: {f}")
        say(failed[-1] + ("; a copy is on this computer" if code == 0 else "; the local copy failed too"))
        return EXIT_PARTIAL if code == 0 else 1
    return 0 if code == 0 else 1


def main():
    action = sys.argv[1] if len(sys.argv) > 1 else ""
    if action not in ("load", "save"):
        os.execvpe("bash", ["bash", str(ORIG), *sys.argv[1:]], ENV)
    pw = sys.stdin.readline().rstrip("\n")
    try:
        return do_load(pw) if action == "load" else do_save(pw, sys.stdin.read())
    except Exception as e:
        say(str(e))
        return 1


if __name__ == "__main__":
    sys.exit(main())
