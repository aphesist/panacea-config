#!/usr/bin/env bash
# Install these Panacea customisations into ~/.config. Run as YOUR USER:
#     bash install.sh
# Everything lands in the folders Panacea keeps across updates
# (hypr/custom, fish/custom, foot/custom.ini, panacea/scripts/custom);
# the two Panacea files that get patched (lock.qml, scripts/vault.sh) are
# re-patched automatically after every Panacea update.
# Files that already exist are backed up to ~/.local/state/panacea-config/backup-<time>/.
set -euo pipefail
[ "$(id -u)" -ne 0 ] || { echo "run as your user, not root"; exit 1; }
HERE="$(cd "$(dirname "$0")" && pwd)"
CFG="${XDG_CONFIG_HOME:-$HOME/.config}"
BK="$HOME/.local/state/panacea-config/backup-$(date +%Y%m%d-%H%M%S)"
say() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
[ -d "$CFG/panacea" ] || { echo "Panacea not found in $CFG/panacea - install Panacea first"; exit 1; }

put() {   # put <repo path> <destination>
    local src="$HERE/$1" dst="$2"
    if [ -e "$dst" ] && ! cmp -s "$src" "$dst"; then
        mkdir -p "$BK/$(dirname "${dst#$HOME/}")"; cp -a "$dst" "$BK/${dst#$HOME/}"
    fi
    install -Dm"$( [ -x "$src" ] && echo 755 || echo 644 )" "$src" "$dst"
}

say "Hyprland (hypr/custom)"
for f in "$HERE"/hypr/custom/*.lua "$HERE"/hypr/custom/*.conf "$HERE"/hypr/custom/bin/*; do
    put "${f#$HERE/}" "$CFG/${f#$HERE/}"
done

say "Panacea vault <-> Proton Pass bridge, fish, foot"
put panacea/scripts/custom/vault-proton.py "$CFG/panacea/scripts/custom/vault-proton.py"
put panacea/scripts/custom/mullvad_control.py "$CFG/panacea/scripts/custom/mullvad_control.py"
put panacea/scripts/custom/ask_claude.sh "$CFG/panacea/scripts/custom/ask_claude.sh"
put fish/custom/proton-pass.fish "$CFG/fish/custom/proton-pass.fish"
put foot/custom.ini "$CFG/foot/custom.ini"
mkdir -p "$CFG/environment.d"
printf 'PROTON_PASS_LINUX_KEYRING=dbus\nPROTON_PASS_DISABLE_TELEMETRY=1\n' > "$CFG/environment.d/60-proton-pass.conf"
printf 'XDG_SESSION_TYPE=wayland\n' > "$CFG/environment.d/50-session-type.conf"   # tty1 autologin sets none; Zen/Firefox need it for screen sharing

say "Text: Inter, grey antialiasing for the OLED, spring window animations"
put fontconfig/conf.d/10-oled-grayscale.conf "$CFG/fontconfig/conf.d/10-oled-grayscale.conf"
put systemd/user/panacea-shell.service.d/text-aa.conf "$CFG/systemd/user/panacea-shell.service.d/text-aa.conf"
pacman -Q inter-font >/dev/null 2>&1 || echo "  for the island's font: pkexec pacman -S inter-font"
grep -q 'custom.animations' "$CFG/hypr/custom/custom.lua" 2>/dev/null \
    || echo 'pcall(require, "custom.animations")   -- window animations as springs' >> "$CFG/hypr/custom/custom.lua"

say "Spotify theme (Spicetify)"
put spotify/spotify-flags.conf "$CFG/spotify-flags.conf"   # native Wayland: scales with the display
put electron/vesktop-flags.conf "$CFG/vesktop-flags.conf"  # Discord (Vesktop), same reason
put electron/obsidian-user-flags.conf "$CFG/obsidian/user-flags.conf"  # Obsidian, same reason
# Vesktop shows up as Discord: name and icon (Papirus' discord.svg, into the local hicolor theme),
# Discord tray and splash pictures (Vesktop's user assets)
put electron/vesktop.desktop "$HOME/.local/share/applications/vesktop.desktop"
[ -f /usr/share/icons/Papirus/64x64/apps/discord.svg ] && install -Dm644 /usr/share/icons/Papirus/64x64/apps/discord.svg "$HOME/.local/share/icons/hicolor/scalable/apps/discord.svg"
for f in tray trayUnread splash; do put "electron/vesktop-assets/$f" "$CFG/vesktop/userAssets/$f"; done
put electron/claude-desktop-flags.conf "$CFG/claude-desktop-flags.conf"  # Claude desktop: use GNOME Keyring on Hyprland
# Vesktop on a tiling WM: no minimum window size (fits a half tile), no window buttons
mkdir -p "$CFG/vesktop/settings"
V="$CFG/vesktop/settings.json"; [ -s "$V" ] || echo '{}' > "$V"
jq '.disableMinSize=true' "$V" > "$V.new" && cat "$V.new" > "$V" && rm "$V.new"
Q="$CFG/vesktop/settings/quickCss.css"
grep -qs "hide Discord's own window buttons" "$Q" || cat "$HERE/electron/vesktop-quickCss.css" >> "$Q"
for f in "$HERE"/spicetify/Themes/Panacea/*; do put "${f#$HERE/}" "$CFG/${f#$HERE/}"; done
if command -v spicetify >/dev/null && [ -w /opt/spotify ]; then
    spicetify config current_theme Panacea color_scheme Nothing inject_css 1 replace_colors 1 >/dev/null
    spicetify backup apply >/dev/null 2>&1 || spicetify apply >/dev/null 2>&1 || echo "  note: run 'spicetify backup apply' once Spotify has been opened"
else
    echo "  skipped: needs spicetify-cli and a writable /opt/spotify (see README)"
fi

say "mpv: Panacea look (uosc controls), video decoding on the Intel iGPU"
put mpv/mpv.conf "$CFG/mpv/mpv.conf"
put mpv/script-opts/uosc.conf "$CFG/mpv/script-opts/uosc.conf"
put mpv/scripts/panacea-island.lua "$CFG/mpv/scripts/panacea-island.lua"   # the island drives mpv (socket per pid, no on-screen controls in a window)
put environment.d/51-hwdec-intel.conf "$CFG/environment.d/51-hwdec-intel.conf"   # Qt video (island viewer) on VA-API: RTX stays asleep
if [ ! -f "$CFG/mpv/scripts/uosc/main.lua" ]; then
    t=$(mktemp -d)
    if curl -fsSL --max-time 60 -o "$t/uosc.zip" https://github.com/tomasklaen/uosc/releases/latest/download/uosc.zip \
       && unzip -q "$t/uosc.zip" -d "$t/x"; then
        mkdir -p "$CFG/mpv/scripts" "$CFG/mpv/fonts"
        cp -r "$t/x/scripts/uosc" "$CFG/mpv/scripts/"; cp "$t/x/fonts/"* "$CFG/mpv/fonts/"
        rm -f "$CFG/mpv/scripts/uosc/bin/ziggy-darwin" "$CFG/mpv/scripts/uosc/bin/ziggy-windows.exe"
    else echo "  skipped uosc (no download): mpv keeps its stock controls"; fi
    rm -rf "$t"
fi
command -v mpv >/dev/null && for m in video/mp4 video/x-matroska video/webm video/quicktime video/x-msvideo video/x-m4v video/ogg video/mpeg; do
    xdg-mime default mpv.desktop "$m"; done

say "Zen Browser: Panacea dark theme and rounder web-content corners (userChrome.css)"
ZEN="$CFG/zen"; ZP=""
if [ -f "$ZEN/installs.ini" ]; then ZP="$(sed -n 's/^Default=//p' "$ZEN/installs.ini" | head -1)"; fi
if [ -n "$ZP" ] && [ -d "$ZEN/$ZP" ]; then
    mkdir -p "$ZEN/$ZP/chrome"
    grep -qs "zen-webview-border-radius" "$ZEN/$ZP/chrome/userChrome.css" || cat "$HERE/zen/userChrome.css" >> "$ZEN/$ZP/chrome/userChrome.css"
    install -m 644 "$HERE/zen/panacea-dark.css" "$ZEN/$ZP/chrome/panacea-dark.css"
    install -m 644 "$HERE/zen/userContent.css" "$ZEN/$ZP/chrome/userContent.css"   # new-tab/blank pages
    grep -qs 'panacea-dark.css' "$ZEN/$ZP/chrome/userChrome.css" ||   # @import has to come first; edit in place
        python3 -c 'import sys; p=sys.argv[1]; t=open(p).read(); f=open(p,"r+"); f.write("@import \"panacea-dark.css\";  /* Panacea */\n"+t); f.close()' "$ZEN/$ZP/chrome/userChrome.css"
    while IFS= read -r line; do   # add each pref that's missing
        key="$(printf '%s' "$line" | sed -n 's/^user_pref("\([^"]*\)".*/\1/p')"
        [ -n "$key" ] && ! grep -qsF "\"$key\"" "$ZEN/$ZP/user.js" && printf '%s\n' "$line" >> "$ZEN/$ZP/user.js"
    done < "$HERE/zen/user.js"
    # the dock layout (url bar as an island-style notch at the bottom): the userChrome.js
    # loader (fx-autoconfig; root once, a pacman hook keeps it after Zen updates) + our script
    if [ ! -f /opt/zen-browser-bin/config.js ] && [ -d /opt/zen-browser-bin ]; then
        echo "  the dock needs the userChrome.js loader: installing it (asks for your password)"
        pkexec sh "$HERE/zen/loader/install-loader.sh" || echo "  loader skipped: the dock stays off"
    fi
    mkdir -p "$ZEN/$ZP/chrome/JS"
    cp -r "$HERE/zen/loader/utils" "$ZEN/$ZP/chrome/"
    install -m 644 "$HERE/zen/dock/panacea-dock.uc.js" "$ZEN/$ZP/chrome/JS/panacea-dock.uc.js"
    install -m 644 "$HERE/zen/dock/panacea-dock.css" "$ZEN/$ZP/chrome/panacea-dock.css"
    install -m 644 "$HERE/zen/sidebar/panacea-sidebar.uc.js" "$ZEN/$ZP/chrome/JS/panacea-sidebar.uc.js"   # extensions + settings in the sidebar footer
    install -m 644 "$HERE/zen/home/panacea-home.uc.js" "$ZEN/$ZP/chrome/JS/panacea-home.uc.js"   # the start / new-tab page (resource://panacea-home/)
    install -Dm 644 "$HERE/zen/home/index.html" "$ZEN/$ZP/chrome/home/index.html"
    # keyboard navigation (hints, command bar, find from the dock, help): the script, its page actors
    # and defaults, its look; chrome/keys.json is yours to edit (only created if missing; reloads live)
    install -Dm 644 "$HERE/zen/keys/panacea-keys.uc.js" "$ZEN/$ZP/chrome/JS/panacea-keys.uc.js"
    for f in "$HERE"/zen/keys/actors/*.sys.mjs "$HERE"/zen/keys/settings/* "$HERE/zen/keys/keys.default.json"; do
        install -Dm 644 "$f" "$ZEN/$ZP/chrome/JS/panacea-keys/$(basename "$f")"
    done
    install -m 644 "$HERE/zen/keys/panacea-keys.css" "$ZEN/$ZP/chrome/panacea-keys.css"
    [ -f "$ZEN/$ZP/chrome/keys.json" ] || install -m 644 "$HERE/zen/keys/keys.default.json" "$ZEN/$ZP/chrome/keys.json"
    rm -rf "$ZEN/$ZP/chrome/JS/panacea-scroll.uc.js" "$ZEN/$ZP/chrome/JS/PanaceaScroll"   # retired scroll nubs
    echo "  done - restart Zen to see it (dock off: about:config, panacea.zen.dock = false)"
else
    echo "  skipped: open Zen once to create its profile, then re-run"
fi

say "Claude desktop: Panacea theme"
if pacman -Q claude-desktop-extra >/dev/null 2>&1; then
    # claude-desktop-extra themes the whole app (Chat, Code, Cowork); applied live
    put claude-desktop/claude-desktop-extra.jsonc "$CFG/Claude/claude-desktop-extra.jsonc"
    echo "  installed - Ctrl+Shift+T in the app lists it as 'panacea'"
elif command -v claude >/dev/null; then
    # official app: themes reach only local Code sessions, via a Claude Code mod
    claude plugin marketplace add "$HERE/claude-desktop" >/dev/null 2>&1 || true
    claude plugin install panacea-look@panacea --scope user >/dev/null 2>&1 && echo "  installed (Code tab only) - open a new local Code session" || echo "  could not install (claude plugin install panacea-look@panacea)"
else
    echo "  skipped: neither claude-desktop-extra nor Claude Code is installed"
fi

say "settings.json overrides (PrtSc screenshot, dictation on Right Ctrl, lid binds, softer motion)"
S="$CFG/panacea/settings.json"
mkdir -p "$BK"; cp -a "$S" "$BK/settings.json"
jq -s '.[0] * .[1]' "$S" "$HERE/settings.overrides.json" > "$S.new" && cat "$S.new" > "$S" && rm "$S.new"

say "systemd user units (splash fix, re-patching after Panacea updates)"
for f in "$HERE"/systemd/user/*; do put "${f#$HERE/}" "$CFG/systemd/user/$(basename "$f")"; done
systemctl --user daemon-reload
systemctl --user enable --now panacea-vault-patch.path
systemctl --user disable --now hyprpaper-nosplash.path 2>/dev/null || true   # replaced by hyprpaper-conf
systemctl --user start panacea-wallpaper.service 2>/dev/null || true   # also started at login by bin/after-lock
systemctl --user start panacea-vault-patch.service || true

python3 -I "$CFG/hypr/custom/bin/vault-patch.py" || true

say "The island itself (Home, screens, design kit, file picker, settings) is panacea-island"
if [ -x "$HERE/../panacea-island/install.sh" ]; then bash "$HERE/../panacea-island/install.sh"
else echo "  not found next to this repo: git clone https://github.com/aphesist/panacea-island, then bash install.sh"; fi

say "Mullvad in the island (VPN page and country button control the mullvad CLI)"
systemctl --user enable --now panacea-vpn-patch.path
python3 -I "$CFG/hypr/custom/bin/vpn-patch.py" || echo "  VPN patch skipped - Mullvad keeps opening its app"

say "Password prompt in the island's style"
systemctl --user enable --now panacea-auth-patch.path
python3 -I "$CFG/hypr/custom/bin/auth-patch.py" || echo "  password prompt patch skipped - Panacea's own prompt stays"

say "Touchpad: three-finger swipe up/down = volume"
systemctl --user enable --now panacea-gesture-patch.path
python3 -I "$CFG/hypr/custom/bin/gesture-patch.py" || echo "  gesture patch skipped - Panacea's swipes stay as they were"

say "Claude tools: Settings > Claude page and the chat / ask-about-this shortcuts"
systemctl --user enable --now panacea-claude-tools-patch.path
python3 -I "$CFG/hypr/custom/bin/claude-tools-patch.py" || echo "  Claude settings patch skipped - the shortcuts still work with their defaults"

say "Patching lock.qml now (also re-done before every lock)"
python3 -I "$CFG/hypr/custom/bin/lock-patch.py" || echo "  lock patch skipped (see message above)"

hyprctl reload >/dev/null 2>&1 || true
echo
[ -d "$BK" ] && echo "Backups of replaced files: $BK"
cat <<'EOF'
Done. Still to do once (see README):
  - fingerprint unlock: the PAM file from galaxy-book3-ultra-linux/fingerprint/2-lock-screen-pam.sh
  - Proton Pass: install proton-pass-cli-bin, then  pass-cli login
  - island chat -> Claude: the panacea-claude-bridge repo
  - the island redesign: the panacea-island repo (run automatically if it sits next to this one)
EOF
