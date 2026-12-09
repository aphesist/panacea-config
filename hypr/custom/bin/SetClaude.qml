import QtQuick
import QtQuick.Layouts
import Quickshell
import Quickshell.Io

// written by claude-tools-patch.py (panacea-config): Settings > Claude.
// The island chat's tools: Claude using your own Zen (Claudezilla), and
// "Ask Claude about this" (scripts/custom/ask_claude.sh). Everything here lives in
// settings.json; bridge.py and ask_claude.sh read it on every use, nothing restarts.
ColumnLayout {
    id: page

    property var sys
    property bool embedded: false          // inside Settings > AI: its "web" switch is there, not here
    property string zilla: "checking"      // on | off | missing | leak | noaddon | checking
    readonly property bool spaceMode: (page.sys.cfg.claudeBrowserMode || "space") !== "profile"

    // Space mode: is our add-on (claude-zen@aphesist) in your own Zen, and connected?
    // Profile mode (claude-zen-sandbox): Claude's own Zen connected? And the guard: none of
    // your own Zen profiles may have Claudezilla (bridge.py turns the browser off if one does).
    Process {
        id: pZilla
        command: ["sh", "-c", page.spaceMode
            ? "[ -f \"$HOME/.local/share/claudezilla/mcp/server.js\" ] || { echo missing; exit; }; " +
              "found=; for e in \"$HOME\"/.config/zen/*/extensions.json; do case \"$e\" in */zen/claude/*) continue;; esac; " +
              "jq -e '.addons[] | select(.id == \"claude-zen@aphesist\" and .active)' \"$e\" >/dev/null 2>&1 && found=1; done; " +
              "[ -n \"$found\" ] || { echo noaddon; exit; }; " +
              "[ -S \"${XDG_RUNTIME_DIR:-/tmp}/claudezilla.sock\" ] && echo on || echo off"
            : "[ -f \"$HOME/.local/share/claudezilla/mcp/server.js\" ] && [ -d \"$HOME/.config/zen/claude\" ] || { echo missing; exit; }; " +
              "for e in \"$HOME\"/.config/zen/*/extensions.json; do case \"$e\" in */zen/claude/*) continue;; esac; " +
              "jq -e '.addons[] | select((.id == \"claudezilla@boot.industries\" or .id == \"claude-zen@aphesist\") and (.pendingUninstall | not))' \"$e\" >/dev/null 2>&1 && { echo leak; exit; }; done; " +
              "[ -S \"${XDG_RUNTIME_DIR:-/tmp}/claudezilla.sock\" ] && echo on || echo off"]
        stdout: StdioCollector { onStreamFinished: page.zilla = text.trim() || "off" }
    }
    Timer { interval: 3000; repeat: true; running: page.visible; triggeredOnStart: true; onTriggered: pZilla.running = true }
    Process { id: pRun; property var argv: []; command: argv }
    function run(argv) { pRun.argv = argv; pRun.running = true; }

    component Note: Text {
        Layout.fillWidth: true
        wrapMode: Text.WordWrap
        color: page.sys.colMuted
        font { family: page.sys.fontBody; pixelSize: page.sys.fontSize - 2 }
    }

    // ------------------------------------------------------------- browser
    SetCard {
        sys: page.sys

        SetToggle {
            sys: page.sys
            visible: !page.embedded
            label: "Let Claude use the browser"
            sub: page.spaceMode ? "In a \"Claude\" Space of your own Zen, signed in as you. It only touches the tabs it opens there."
                                : "In a Zen profile of its own (claude-zen-sandbox): your Zen, its tabs and logins stay out of reach."
            on: page.sys.cfg.claudeBrowser
            onToggled: value => { page.sys.cfg.claudeBrowser = value; page.sys.saveCfg(); }
        }
        SetSelect {
            sys: page.sys
            visible: page.sys.cfg.claudeBrowser
            label: "Where"
            value: page.spaceMode ? "space" : "profile"
            options: [{ id: "space", text: "Claude Space" }, { id: "profile", text: "Own profile" }]
            onPicked: id => { page.sys.cfg.claudeBrowserMode = id; page.sys.saveCfg(); page.zilla = "checking"; }
        }
        Note {
            visible: page.sys.cfg.claudeBrowser && page.spaceMode
            text: "Its tabs open in the background in your \"Claude\" Space; switch there to watch. Your other tabs only when you ask, and listing or taking one over always shows a card."
        }
        SetSelect {
            sys: page.sys
            visible: page.sys.cfg.claudeBrowser
            label: "Ask before"
            value: page.sys.cfg.claudeBrowserAsk || "actions"
            options: [{ id: "actions", text: "Actions" }, { id: "all", text: "Everything" }, { id: "none", text: "Nothing" }]
            onPicked: id => { page.sys.cfg.claudeBrowserAsk = id; page.sys.saveCfg(); }
        }
        Note {
            visible: page.sys.cfg.claudeBrowser
            text: (page.sys.cfg.claudeBrowserAsk === "all")
                  ? "Every browser step shows an Allow/Deny card, even just reading a page."
                  : (page.sys.cfg.claudeBrowserAsk === "none")
                  ? "Claude clicks, types and opens pages without asking. Running JavaScript in pages stays off."
                  : "Reading pages and screenshots run freely; opening pages, clicks, typing and closing tabs show a card first."
        }
        SetSelect {
            sys: page.sys
            visible: page.sys.cfg.claudeBrowser && !page.spaceMode
            label: "Opens on"
            value: page.sys.cfg.claudeBrowserPlace || "desktop"
            options: [{ id: "desktop", text: "Desktop 10" }, { id: "hidden", text: "Hidden" }, { id: "current", text: "Current" }]
            // hypr/custom/zen-claude.lua reads it on reload; settings.json is written a moment later
            onPicked: id => { page.sys.cfg.claudeBrowserPlace = id; page.sys.saveCfg();
                              page.run(["sh", "-c", "sleep 0.6; hyprctl reload >/dev/null"]); }
        }
        Note {
            visible: page.sys.cfg.claudeBrowser && !page.spaceMode
            text: (page.sys.cfg.claudeBrowserPlace === "hidden") ? "Out of sight on a hidden workspace; Show brings it up."
                : (page.sys.cfg.claudeBrowserPlace === "current") ? "Opens wherever you are, like any window."
                : "Its own desktop (Super+0): go there to watch Claude work. It never pulls you away from what you're doing."
        }
        SetToggle {
            sys: page.sys
            visible: page.sys.cfg.claudeBrowser && !page.spaceMode
            label: "Start it when needed"
            sub: "Claude's Zen opens by itself the first time Claude uses the browser."
            on: page.sys.cfg.claudeBrowserAutostart
            onToggled: value => { page.sys.cfg.claudeBrowserAutostart = value; page.sys.saveCfg(); }
        }
        RowLayout {
            visible: page.sys.cfg.claudeBrowser
            Layout.fillWidth: true
            spacing: 10
            Rectangle {
                Layout.preferredWidth: 8; Layout.preferredHeight: 8; radius: 4
                color: page.zilla === "on" ? page.sys.colFg : (page.zilla === "missing" || page.zilla === "leak") ? page.sys.colCrit : page.sys.colMuted
            }
            Text {
                Layout.fillWidth: true
                wrapMode: Text.WordWrap
                color: page.zilla === "leak" ? page.sys.colFg : page.sys.colMuted
                font { family: page.sys.fontBody; pixelSize: page.sys.fontSize - 2 }
                text: page.spaceMode
                    ? (page.zilla === "on" ? "Connected to your Zen"
                       : page.zilla === "noaddon" ? "Add-on not installed in your Zen yet: run install.sh from claude-zen-sandbox"
                       : page.zilla === "missing" ? "Not set up: run install.sh from claude-zen-sandbox"
                       : page.zilla === "checking" ? "Checking…" : "Not connected: open Zen")
                    : page.zilla === "on" ? "Claude's Zen is running and connected"
                    : page.zilla === "leak" ? "Off for safety: your own Zen still has Claudezilla. Remove it there (about:addons)."
                    : page.zilla === "missing" ? "Not set up: run install.sh from claude-zen-sandbox"
                    : page.zilla === "checking" ? "Checking…"
                    : page.sys.cfg.claudeBrowserAutostart ? "Not running: it starts when Claude needs it" : "Not running"
            }
            SetButton {
                sys: page.sys
                visible: page.zilla === "off" && !page.spaceMode
                text: "Start"
                onClicked: page.run(["systemctl", "--user", "start", "zen-claude.service"])
            }
            SetButton {
                sys: page.sys
                text: "Show"
                visible: page.zilla === "on" && !page.spaceMode && page.sys.cfg.claudeBrowserPlace !== "current"
                onClicked: page.run(["hyprctl", "dispatch", page.sys.cfg.claudeBrowserPlace === "hidden"
                                     ? "hl.dsp.workspace.toggle_special(\"claude\")" : "hl.dsp.focus({ workspace = 10 })"])
            }
            SetButton {
                sys: page.sys
                visible: page.zilla === "on" && !page.spaceMode
                text: "Quit"
                onClicked: page.run(["systemctl", "--user", "stop", "zen-claude.service"])
            }
        }
    }

    // ------------------------------------------------------------- the chat's look
    // chat-patch.py (panacea-claude-bridge) reads these from their own small file; the chat
    // follows a change at once.
    FileView {
        id: chatUiFile
        path: Quickshell.env("HOME") + "/.config/panacea-claude/chat-ui.json"
        watchChanges: true; printErrors: false; blockLoading: true
        onFileChanged: reload()
        adapter: JsonAdapter { id: chatUi; property string cardStyle: "dark"; property string pickerStyle: "rich"; property string composerStyle: "stroke" }
    }
    SetCard {
        sys: page.sys

        Text {
            Layout.fillWidth: true
            text: "Chat"
            color: page.sys.colFg
            font { family: page.sys.fontBody; pixelSize: page.sys.fontSize - 1; bold: true }
        }
        ColumnLayout {   // a choice you can see: PkPictureChoice (ui/DESIGN.md "Choices")
            Layout.fillWidth: true; spacing: 10
            Text { text: "Approval cards"; color: page.sys.pk.fg; font { family: page.sys.pk.font; pixelSize: page.sys.pk.tBody } }
            PkPictureChoice {
                sys: page.sys
                value: chatUi.cardStyle
                options: [{ id: "dark", text: "Dark", swatch: page.sys.pk.raised, ink: page.sys.pk.fg },
                          { id: "light", text: "White", swatch: page.sys.pk.on, ink: page.sys.pk.onInk }]
                onPicked: id => { chatUi.cardStyle = id; chatUiFile.writeAdapter(); }
            }
        }
        Note {
            text: chatUi.cardStyle === "light" ? "Cards that need you (Allow / Deny) and command replies are white with black text: impossible to miss."
                                               : "Cards that need you sit in the chat's own dark grey, like everything else."
        }
        ColumnLayout {   // the message box: black with a hairline (Grok-like, on trial) or the grey fill
            Layout.fillWidth: true; spacing: 10
            Text { text: "Message box"; color: page.sys.pk.fg; font { family: page.sys.pk.font; pixelSize: page.sys.pk.tBody } }
            PkPictureChoice {
                sys: page.sys
                value: chatUi.composerStyle
                options: [{ id: "stroke", text: "Outline", swatch: page.sys.pk.bg, ink: page.sys.pk.soft, stroke: true },
                          { id: "fill", text: "Grey", swatch: page.sys.pk.surface, ink: page.sys.pk.soft }]
                onPicked: id => { chatUi.composerStyle = id; chatUiFile.writeAdapter(); }
            }
        }
        SetSelect {
            sys: page.sys
            label: "Command picker"
            value: chatUi.pickerStyle
            options: [{ id: "rich", text: "With details" }, { id: "simple", text: "Simple list" }]
            onPicked: id => { chatUi.pickerStyle = id; chatUiFile.writeAdapter(); }
        }
        Note {
            text: chatUi.pickerStyle === "simple" ? "Typing / shows one list, commands then skills, with what each does and the keys."
                                                  : "Typing / shows a short list, what the picked command does beside it, and the rest of its name in grey (Tab takes it)."
        }
    }

    // ------------------------------------------------------------- ask about this
    SetCard {
        sys: page.sys

        Text {
            Layout.fillWidth: true
            text: "Ask Claude about this"
            color: page.sys.colFg
            font { family: page.sys.fontBody; pixelSize: page.sys.fontSize - 1; bold: true }
        }
        Note {
            text: "Press " + (page.sys.cfg.bind_askClaude || "the shortcut") + " anywhere: the chat opens with what you selected, or a part of the screen you draw a box around."
        }
        SetSelect {
            sys: page.sys
            label: "Sends"
            value: page.sys.cfg.askSource || "auto"
            options: [{ id: "auto", text: "Selection first" }, { id: "region", text: "Screen area" }, { id: "selection", text: "Selection" }]
            onPicked: id => { page.sys.cfg.askSource = id; page.sys.saveCfg(); }
        }
        Note {
            text: (page.sys.cfg.askSource === "region") ? "Always lets you draw a box around part of the screen."
                : (page.sys.cfg.askSource === "selection") ? "Always sends the text you last selected (nothing happens without one)."
                : "Text you selected since the last time goes first; otherwise you draw a box around part of the screen."
        }
        SetSelect {
            sys: page.sys
            label: "Then"
            value: page.sys.cfg.askThen || "wait"
            options: [{ id: "wait", text: "Wait for me" }, { id: "explain", text: "Explain it" }]
            onPicked: id => { page.sys.cfg.askThen = id; page.sys.saveCfg(); }
        }
        Note {
            text: (page.sys.cfg.askThen === "explain") ? "Sends it straight away, asking Claude to explain it."
                : "Puts it in the message box so you can type your question."
        }
    }

    // ------------------------------------------------------------- shortcuts
    SetCard {
        sys: page.sys

        RowLayout {
            Layout.fillWidth: true
            spacing: 10
            ColumnLayout {
                Layout.fillWidth: true
                spacing: 2
                Text {
                    Layout.fillWidth: true
                    elide: Text.ElideRight
                    text: "Open the chat: " + (page.sys.cfg.bind_claudeChat || "off")
                    color: page.sys.colFg
                    font { family: page.sys.fontBody; pixelSize: page.sys.fontSize - 1 }
                }
                Text {
                    Layout.fillWidth: true
                    elide: Text.ElideRight
                    text: "Ask about this: " + (page.sys.cfg.bind_askClaude || "off")
                    color: page.sys.colFg
                    font { family: page.sys.fontBody; pixelSize: page.sys.fontSize - 1 }
                }
            }
            SetButton {
                sys: page.sys
                text: "Change"
                onClicked: page.run(["qs", "-p", Quickshell.env("HOME") + "/.config/panacea", "ipc", "call", "pill", "shortcuts"])
            }
        }
    }
}
