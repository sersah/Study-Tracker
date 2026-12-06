import QtQuick
import QtQuick.Controls
import Quickshell.Io
import qs.Ui
import "Notion.js" as Notion

// TextField wrapper that intercepts native Qt paste (keyboard, middle-click,
// context menu) and performs an async byte- and duration-bounded clipboard read
// so large or stalled clipboards cannot block the shared shell.
TextField {
    id: field

    readonly property string clipboardReadCmd:
        "if [ -n \"${WAYLAND_DISPLAY:-}\" ] && command -v wl-paste >/dev/null 2>&1; then "
        + "if [ \"$1\" = \"primary\" ]; then wl-paste --primary --no-newline --type text 2>/dev/null; "
        + "else wl-paste --no-newline --type text 2>/dev/null; fi; "
        + "elif command -v xclip >/dev/null 2>&1; then "
        + "sel=clipboard; [ \"$1\" = \"primary\" ] && sel=primary; "
        + "xclip -o -selection \"$sel\" 2>/dev/null; "
        + "elif command -v xsel >/dev/null 2>&1; then "
        + "flag=-ob; [ \"$1\" = \"primary\" ] && flag=-op; "
        + "xsel \"$flag\" 2>/dev/null; "
        + "fi | head -c \"$2\""

    property bool _pasteActive: false
    property bool _pasteStreamDone: false
    property bool _pasteExited: false
    property int _pasteExitCode: -1
    property string _pasteText: ""

    Timer {
        id: pasteWatchdog
        interval: 2000
        repeat: false
        onTriggered: field.cancelBoundedPaste()
    }

    Process {
        id: clipboardPasteProc
        stdout: StdioCollector {
            waitForEnd: true
            onStreamFinished: {
                field._pasteText = String(text || "")
                field._pasteStreamDone = true
                field._tryFinishBoundedPaste()
            }
        }
        onExited: function(exitCode) {
            field._pasteExitCode = exitCode
            field._pasteExited = true
            field._tryFinishBoundedPaste()
        }
    }

    function cancelBoundedPaste() {
        pasteWatchdog.stop()
        _pasteActive = false
        _pasteStreamDone = false
        _pasteExited = false
        _pasteExitCode = -1
        _pasteText = ""
        if (clipboardPasteProc.running) clipboardPasteProc.running = false
    }

    function requestBoundedPaste(primary) {
        if (field.readOnly || clipboardPasteProc.running) return
        var maxLen = field.maximumLength > 0 ? field.maximumLength : 500
        var selLen = field.selectedText ? field.selectedText.length : 0
        var budget = Notion.boundedPasteByteLimit(field.text.length, selLen, maxLen)
        if (budget.maxBytes <= 0) return
        _pasteActive = true
        _pasteStreamDone = false
        _pasteExited = false
        _pasteExitCode = -1
        _pasteText = ""
        clipboardPasteProc.command = [
            "timeout", "-k", "0.5", "1s",
            "sh", "-c", field.clipboardReadCmd,
            "sh", primary ? "primary" : "clipboard", String(budget.maxBytes)
        ]
        clipboardPasteProc.running = true
        pasteWatchdog.restart()
    }

    function _tryFinishBoundedPaste() {
        if (!_pasteStreamDone || !_pasteExited) return
        pasteWatchdog.stop()
        var active = _pasteActive
        var exitCode = _pasteExitCode
        var raw = _pasteText
        _pasteActive = false
        _pasteStreamDone = false
        _pasteExited = false
        _pasteExitCode = -1
        _pasteText = ""
        if (!active || exitCode !== 0 || !field.activeFocus || !raw || raw.length === 0) return
        var maxLen = field.maximumLength > 0 ? field.maximumLength : 500
        var hasSel = field.selectedText && field.selectedText.length > 0
        var s0 = hasSel ? field.selectionStart : field.cursorPosition
        var s1 = hasSel ? field.selectionEnd : field.cursorPosition
        var applied = Notion.applyBoundedPaste(field.text, s0, s1, raw, maxLen)
        if (applied.inserted.length === 0) return
        if (s1 > s0) field.remove(s0, s1)
        field.insert(s0, applied.inserted)
    }

    function paste() {
        field.forceActiveFocus()
        field.requestBoundedPaste(false)
    }

    Keys.onPressed: function(event) {
        if (event.matches(StandardKey.Paste)
            || event.key === Qt.Key_Paste
            || (event.key === Qt.Key_Insert && (event.modifiers & Qt.ShiftModifier))
            || (event.key === Qt.Key_V && (event.modifiers & Qt.ControlModifier) && (event.modifiers & Qt.ShiftModifier))) {
            event.accepted = true
            field.requestBoundedPaste(false)
        }
    }

    MouseArea {
        anchors.fill: parent
        acceptedButtons: Qt.MiddleButton
        cursorShape: Qt.IBeamCursor
        onClicked: {
            field.forceActiveFocus()
            field.requestBoundedPaste(true)
        }
    }

    onVisibleChanged: if (!visible) cancelBoundedPaste()
    onActiveFocusChanged: if (!activeFocus) cancelBoundedPaste()
    Component.onDestruction: cancelBoundedPaste()
}
