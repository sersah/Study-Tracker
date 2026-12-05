import QtQuick
import Quickshell
import Quickshell.Io
import qs.Commons
import qs.Ui as Ui
import "."
import "Model.js" as Model
import "Notion.js" as Notion

Ui.BarWidget {
    id: root
    moduleName: "io.github.sersah.study-tracker"

    // Timer modes & durations (in seconds)
    property string activeMode: "pomodoro" // "pomodoro" | "tracker"
    property string pomodoroPhase: "work"  // "work" | "shortBreak" | "longBreak"
    property int pomodoroWorkDuration: 1500       // 25m
    property int pomodoroShortBreakDuration: 300  // 5m
    property int pomodoroLongBreakDuration: 900   // 15m
    property int pomodoroCyclesTarget: 4          // 4 cycles
    property int pomodoroCyclesCompleted: 0

    property string activeTag: "Math"
    property var recentTags: ["Math", "Coding", "Physics", "Reading", "Research"]
    property var tagColors: ({})

    // Consistency Tracker settings
    property string goalMode: "hours"             // "hours" | "blocks"
    property real goalTargetHours: 4.0            // 0.5h .. 12.0h (step 0.5)
    property int goalTargetBlocks: 2              // 1 .. 8
    property string goalBlockPreset: "deepWork"   // "deepWork" (50m) | "ultradian" (90m)
    property bool goalWeekendsEnabled: false      // false = Mon-Fri (Sat/Sun Rest/Bonus), true = Mon-Sun

    property int remainingSeconds: 1500
    property int elapsedSeconds: 0
    property int sessionDuration: 0        // Seconds of running session
    property bool isRunning: false

    // Phase-end alert preferences & finished-overtime indicator
    property bool alarmSoundEnabled: true
    property bool stickyAlertsEnabled: true
    property string finishedAlertPhase: "" // "" | "work" | "shortBreak" | "longBreak"
    property double finishedAlertAtMs: 0
    property int finishedOvertimeSeconds: 0
    readonly property bool showingFinishedAlert: !root.isRunning && root.finishedAlertPhase.length > 0

    // True when timer is in an active study session (stopwatch or pomodoro work phase)
    readonly property bool isStudySession: (root.activeMode !== "pomodoro" || root.pomodoroPhase === "work")

    // Saved sessions: [ { id, tag, mode, duration, timestamp } ]
    property var history: []

    readonly property bool opened: panelLoader.item ? panelLoader.item.opened === true : false
    readonly property bool popoutSwitchClosing: panelLoader.item ? panelLoader.item.popoutSwitchClosing === true : false

    function open() { if (panelLoader.item) panelLoader.item.open() }
    function close() { if (panelLoader.item) panelLoader.item.close() }
    function toggle() { if (panelLoader.item) panelLoader.item.toggle() }
    function closeForPopoutSwitch() { if (panelLoader.item) panelLoader.item.closeForPopoutSwitch() }

    function injectPanel() {
        if (!panelLoader.item) return
        panelLoader.item.bar = root.bar
        panelLoader.item.anchorItem = button
        panelLoader.item.hostWidget = root
        panelLoader.item.rootWidget = root
    }

    implicitWidth: button.implicitWidth
    implicitHeight: button.implicitHeight

    onBarChanged: injectPanel()

    // -------------------------------------------------------------------------
    // Storage & Persistence (local timer/history only; Notion sync is owned by NotionSyncService)
    // -------------------------------------------------------------------------
    readonly property string dataDir: Quickshell.env("HOME") + "/.local/share/study-tracker"
    readonly property string dataPath: dataDir + "/data.json"
    property bool storageReady: false

    Process {
        id: ensureDir
        command: ["sh", "-c", "mkdir -m 700 -p \"$1\" && chmod 700 \"$1\" && (umask 077 && touch \"$2\") && chmod 600 \"$2\"", "sh", root.dataDir, root.dataPath]
        onExited: function(exitCode) {
            if (exitCode === 0) {
                dataFile.path = root.dataPath
            } else {
                console.warn("StudyTracker: failed to secure storage permissions (exit code " + exitCode + "), sessions will not be persisted.")
            }
        }
    }

    FileView {
        id: dataFile
        printErrors: false
        atomicWrites: true
        onLoaded: {
            try {
                const content = text()
                let needsSave = false
                if (content && content.length > 0) {
                    if (Notion.utf8ByteLength(content) > 10 * 1024 * 1024) {
                        throw new Error("data.json exceeds size limit")
                    }
                    const parsed = JSON.parse(content)
                    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
                        throw new Error("Root JSON value must be an object")
                    }
                    if (Array.isArray(parsed.history)) {
                        root.history = parsed.history
                    } else {
                        root.history = []
                        needsSave = true
                    }
                    if (Array.isArray(parsed.notionQueue) && parsed.notionQueue.length > 0) {
                        NotionSyncService.migrateLegacyQueue(parsed.notionQueue)
                        needsSave = true
                    }
                    if (parsed.pendingSession && parsed.pendingSession.duration >= 60) {
                        const pSess = parsed.pendingSession
                        const recDate = (parsed.lastSaved && !isNaN(new Date(parsed.lastSaved).getTime()))
                            ? new Date(parsed.lastSaved)
                            : new Date()
                        const clientSessionId = Notion.generateClientSessionId()
                        const recs = Model.splitSessionRecords(
                            pSess.duration,
                            recDate,
                            pSess.tag || "General",
                            pSess.mode || "pomodoro"
                        )
                        const restoredHistory = root.history.slice()
                        for (let r = recs.length - 1; r >= 0; r--) {
                            const recCopy = Object.assign({}, recs[r], { clientSessionId: clientSessionId })
                            restoredHistory.unshift(recCopy)
                        }
                        root.history = restoredHistory
                        const recoveryKey = String(parsed.lastSaved || recDate.toISOString())
                            + "|" + String(pSess.duration)
                            + "|" + String(pSess.tag || "General")
                            + "|" + String(pSess.mode || "pomodoro")
                        NotionSyncService.enqueueRecoveredSession(
                            recoveryKey,
                            pSess.duration,
                            recDate,
                            pSess.tag || "General",
                            pSess.mode || "pomodoro",
                            clientSessionId
                        )
                        needsSave = true
                    }
                    if (parsed.activeTag && String(parsed.activeTag).trim().length > 0) {
                        root.activeTag = String(parsed.activeTag).trim()
                    }
                    if (Array.isArray(parsed.recentTags) && parsed.recentTags.length > 0) {
                        root.recentTags = parsed.recentTags
                    }
                    if (parsed.tagColors && typeof parsed.tagColors === "object") {
                        root.tagColors = parsed.tagColors
                    }
                    if (parsed.pomodoroWorkDuration && Number(parsed.pomodoroWorkDuration) > 0)
                        root.pomodoroWorkDuration = Number(parsed.pomodoroWorkDuration)
                    if (parsed.pomodoroShortBreakDuration && Number(parsed.pomodoroShortBreakDuration) > 0)
                        root.pomodoroShortBreakDuration = Number(parsed.pomodoroShortBreakDuration)
                    if (Object.prototype.hasOwnProperty.call(parsed, "pomodoroLongBreakDuration") && !isNaN(Number(parsed.pomodoroLongBreakDuration)))
                        root.pomodoroLongBreakDuration = Math.max(0, Number(parsed.pomodoroLongBreakDuration))
                    if (parsed.pomodoroCyclesTarget && Number(parsed.pomodoroCyclesTarget) > 0)
                        root.pomodoroCyclesTarget = Number(parsed.pomodoroCyclesTarget)
                    if (parsed.goalMode === "blocks" || parsed.goalMode === "hours")
                        root.goalMode = parsed.goalMode
                    if (typeof parsed.goalTargetHours === "number" && parsed.goalTargetHours >= 0.5 && parsed.goalTargetHours <= 12)
                        root.goalTargetHours = Math.round(parsed.goalTargetHours * 2) / 2
                    if (typeof parsed.goalTargetBlocks === "number" && parsed.goalTargetBlocks >= 1 && parsed.goalTargetBlocks <= 8)
                        root.goalTargetBlocks = Math.round(parsed.goalTargetBlocks)
                    if (parsed.goalBlockPreset === "deepWork" || parsed.goalBlockPreset === "ultradian")
                        root.goalBlockPreset = parsed.goalBlockPreset
                    if (typeof parsed.goalWeekendsEnabled === "boolean")
                        root.goalWeekendsEnabled = parsed.goalWeekendsEnabled
                    if (typeof parsed.alarmSoundEnabled === "boolean")
                        root.alarmSoundEnabled = parsed.alarmSoundEnabled
                    if (typeof parsed.stickyAlertsEnabled === "boolean")
                        root.stickyAlertsEnabled = parsed.stickyAlertsEnabled
                    if (!root.isRunning && root.activeMode === "pomodoro") {
                        root.remainingSeconds = root.phaseDuration()
                    }
                } else {
                    root.history = []
                    needsSave = true
                }
                root.storageReady = true
                if (needsSave) {
                    root.saveToDisk()
                }
            } catch (e) {
                console.warn("StudyTracker: data.json read error, preserving file:", e)
                root.notify("Study Tracker Error", "data.json is corrupt! Sessions are NOT being saved.")
            }
        }
        onLoadFailed: function(error) {
            if (error !== FileViewError.FileNotFound) {
                console.warn("StudyTracker: data.json read failed with error:", error)
                root.notify("Study Tracker Error", "Could not read data.json: error " + error)
                return
            }
            root.history = []
            root.storageReady = true
            root.saveToDisk()
        }
    }

    function saveToDisk() {
        if (!root.storageReady) return
        const payload = {
            activeTag: root.activeTag,
            history: root.history,
            recentTags: root.recentTags,
            tagColors: root.tagColors,
            pomodoroWorkDuration: root.pomodoroWorkDuration,
            pomodoroShortBreakDuration: root.pomodoroShortBreakDuration,
            pomodoroLongBreakDuration: root.pomodoroLongBreakDuration,
            pomodoroCyclesTarget: root.pomodoroCyclesTarget,
            goalMode: root.goalMode,
            goalTargetHours: root.goalTargetHours,
            goalTargetBlocks: root.goalTargetBlocks,
            goalBlockPreset: root.goalBlockPreset,
            goalWeekendsEnabled: root.goalWeekendsEnabled,
            alarmSoundEnabled: root.alarmSoundEnabled,
            stickyAlertsEnabled: root.stickyAlertsEnabled,
            pendingSession: (root.isStudySession && root.sessionDuration >= 60) ? {
                duration: root.sessionDuration,
                tag: root.activeTag || "General",
                mode: root.activeMode
            } : null,
            lastSaved: new Date().toISOString()
        }
        dataFile.setText(JSON.stringify(payload, null, 2))
    }

    function setConsistencyConfig(updates) {
        if (!updates) return
        if (updates.goalMode === "hours" || updates.goalMode === "blocks")
            root.goalMode = updates.goalMode
        if (typeof updates.goalTargetHours === "number")
            root.goalTargetHours = Math.max(0.5, Math.min(12.0, Math.round(updates.goalTargetHours * 2) / 2))
        if (typeof updates.goalTargetBlocks === "number")
            root.goalTargetBlocks = Math.max(1, Math.min(8, Math.round(updates.goalTargetBlocks)))
        if (updates.goalBlockPreset === "deepWork" || updates.goalBlockPreset === "ultradian")
            root.goalBlockPreset = updates.goalBlockPreset
        if (typeof updates.goalWeekendsEnabled === "boolean")
            root.goalWeekendsEnabled = updates.goalWeekendsEnabled
        root.saveToDisk()
    }

    function setAlertConfig(updates) {
        if (!updates) return
        if (typeof updates.alarmSoundEnabled === "boolean")
            root.alarmSoundEnabled = updates.alarmSoundEnabled
        if (typeof updates.stickyAlertsEnabled === "boolean")
            root.stickyAlertsEnabled = updates.stickyAlertsEnabled
        root.saveToDisk()
    }

    // Read-only in-memory history mirror for local annotations persisted centrally by NotionSyncService
    Connections {
        target: NotionSyncService
        function onHistoryAnnotationApplied(clientSessionId, description, confidence) {
            if (!clientSessionId || !Array.isArray(root.history) || root.history.length === 0) return
            let changed = false
            const nextHistory = root.history.slice()
            for (let i = 0; i < nextHistory.length; i++) {
                const rec = nextHistory[i]
                if (rec && rec.clientSessionId === clientSessionId) {
                    nextHistory[i] = Object.assign({}, rec, {
                        description: description,
                        confidence: confidence
                    })
                    changed = true
                }
            }
            if (changed) {
                root.history = nextHistory
            }
        }
    }

    Component.onCompleted: {
        NotionSyncService.attachWidget(
            root,
            function() { return root.recentTags },
            function(tag) { return Model.tagColor(tag, root.tagColors) }
        )
        ensureDir.running = true
    }

    Component.onDestruction: {
        NotionSyncService.detachWidget(root)
    }

    // -------------------------------------------------------------------------
    // Session Ticker
    // -------------------------------------------------------------------------
    Timer {
        id: sessionTicker
        interval: 1000
        repeat: true
        running: root.isRunning
        onTriggered: {
            var finishedPomo = false
            if (root.isStudySession) {
                root.sessionDuration += 1
            }

            if (root.activeMode === "pomodoro") {
                if (root.remainingSeconds > 0) {
                    root.remainingSeconds -= 1
                }
                if (root.remainingSeconds <= 0) {
                    finishedPomo = true
                    root.handlePomodoroFinished()
                }
            } else {
                root.elapsedSeconds += 1
            }

            if (!finishedPomo && root.isStudySession && root.sessionDuration % 60 === 0) {
                root.saveToDisk()
            }
        }
    }

    Timer {
        id: overtimeTicker
        interval: 1000
        repeat: true
        running: root.showingFinishedAlert
        onTriggered: {
            var sec = root.finishedAlertAtMs > 0
                ? Math.max(0, Math.floor((Date.now() - root.finishedAlertAtMs) / 1000))
                : (root.finishedOvertimeSeconds + 1)
            if (sec >= 7200) {
                root.clearFinishedAlert()
            } else {
                root.finishedOvertimeSeconds = sec
            }
        }
    }

    function clearFinishedAlert() {
        if (root.finishedAlertPhase.length > 0 || root.finishedOvertimeSeconds > 0 || root.finishedAlertAtMs > 0) {
            root.finishedAlertPhase = ""
            root.finishedAlertAtMs = 0
            root.finishedOvertimeSeconds = 0
        }
    }

    // -------------------------------------------------------------------------
    // State Transitions & Actions
    // -------------------------------------------------------------------------
    function handlePomodoroFinished() {
        root.isRunning = false
        if (root.pomodoroPhase === "work") {
            root.pomodoroCyclesCompleted += 1
            if (root.sessionDuration > 0) {
                root.saveSessionRecord()
            }
            var target = root.pomodoroCyclesTarget > 0 ? root.pomodoroCyclesTarget : 4
            var nextIsLong = root.pomodoroLongBreakDuration > 0 && root.pomodoroCyclesCompleted % target === 0
            if (nextIsLong) {
                root.pomodoroPhase = "longBreak"
                root.remainingSeconds = root.pomodoroLongBreakDuration
            } else {
                root.pomodoroPhase = "shortBreak"
                root.remainingSeconds = root.pomodoroShortBreakDuration
            }
            root.finishedAlertPhase = "work"
            root.finishedAlertAtMs = Date.now()
            root.finishedOvertimeSeconds = 0
            root.playAlertSound("work")
            root.notify(
                "🎯 Focus Done!",
                nextIsLong ? "Time for a long break." : "Time for a break.",
                root.stickyAlertsEnabled
            )
        } else {
            var isLong = root.pomodoroPhase === "longBreak"
            root.finishedAlertPhase = root.pomodoroPhase
            root.finishedAlertAtMs = Date.now()
            root.finishedOvertimeSeconds = 0
            root.playAlertSound("break")
            root.notify(
                isLong ? "🛋️ Long Break Over!" : "☕ Break Over!",
                isLong ? "Recharged? Ready for a new focus cycle." : "Ready for your next focus block?",
                root.stickyAlertsEnabled
            )
            root.pomodoroPhase = "work"
            root.remainingSeconds = root.pomodoroWorkDuration
        }
    }

    function saveSessionRecord(skipSave) {
        if (root.sessionDuration <= 0) return false
        const dur = root.sessionDuration
        const endDate = new Date()
        const tag = root.activeTag || "General"
        const mode = root.activeMode
        const clientSessionId = Notion.generateClientSessionId()
        const records = Model.splitSessionRecords(dur, endDate, tag, mode)
        const nextHistory = root.history.slice()
        for (let i = records.length - 1; i >= 0; i--) {
            nextHistory.unshift(Object.assign({}, records[i], { clientSessionId: clientSessionId }))
        }
        root.history = nextHistory

        root.sessionDuration = 0

        const enqueued = NotionSyncService.enqueueSession(dur, endDate, tag, mode, clientSessionId)
        if (!skipSave) root.saveToDisk()
        return enqueued
    }

    function phaseDuration(phase) {
        var p = phase || root.pomodoroPhase
        if (p === "shortBreak") return root.pomodoroShortBreakDuration
        if (p === "longBreak") return root.pomodoroLongBreakDuration
        return root.pomodoroWorkDuration
    }

    function flushSession() {
        if (root.sessionDuration >= 60 && root.isStudySession) {
            root.saveSessionRecord()
        } else {
            root.sessionDuration = 0
        }
    }

    function resetTimer() {
        var wasIdleInBreak = !root.isRunning
            && root.activeMode === "pomodoro"
            && root.pomodoroPhase !== "work"
            && root.remainingSeconds === root.phaseDuration()
        root.isRunning = false
        root.clearFinishedAlert()
        root.flushSession()
        if (root.activeMode === "pomodoro") {
            if (wasIdleInBreak) root.pomodoroPhase = "work"
            root.remainingSeconds = root.phaseDuration()
        } else {
            root.elapsedSeconds = 0
        }
    }

    function toggleRunning() {
        var nextRunning = !root.isRunning
        if (nextRunning) root.clearFinishedAlert()
        root.isRunning = nextRunning
    }

    function setMode(mode) {
        if (root.activeMode === mode) return
        root.clearFinishedAlert()
        root.flushSession()
        root.isRunning = false
        root.activeMode = mode
        if (mode === "pomodoro") {
            root.pomodoroPhase = "work"
            root.remainingSeconds = root.phaseDuration()
        } else {
            root.elapsedSeconds = 0
        }
    }

    function syncRemainingWithPhase(oldPhaseTotal) {
        if (root.activeMode !== "pomodoro") return
        var nextTotal = root.phaseDuration()
        if (!root.isRunning && root.sessionDuration === 0 && root.remainingSeconds === oldPhaseTotal) {
            root.remainingSeconds = nextTotal
        } else if (root.remainingSeconds > nextTotal) {
            root.remainingSeconds = nextTotal
        }
    }

    function setPomodoroDuration(phase, seconds) {
        if (!seconds || seconds <= 0) return
        var oldTotal = root.phaseDuration()
        var sec = Math.round(seconds)
        if (phase === "work") root.pomodoroWorkDuration = sec
        else if (phase === "shortBreak") root.pomodoroShortBreakDuration = sec
        else if (phase === "longBreak") root.pomodoroLongBreakDuration = sec
        root.syncRemainingWithPhase(oldTotal)
        root.saveToDisk()
    }

    function setPomodoroPreset(workMin, shortBreakMin, longBreakMin) {
        var oldTotal = root.phaseDuration()
        root.pomodoroWorkDuration = Math.round(workMin * 60)
        root.pomodoroShortBreakDuration = Math.round(shortBreakMin * 60)
        root.pomodoroLongBreakDuration = Math.round((longBreakMin || 0) * 60)
        if (root.pomodoroLongBreakDuration <= 0 && root.pomodoroPhase === "longBreak") {
            root.pomodoroPhase = "shortBreak"
        }
        root.syncRemainingWithPhase(oldTotal)
        root.saveToDisk()
    }

    function addTag(tag, customColor) {
        var clean = String(tag).trim()
        if (clean.length === 0) return
        var hasColor = Boolean(customColor && String(customColor).trim().length > 0)
        var tags = root.recentTags.slice()
        var idx = -1
        for (var i = 0; i < tags.length; i++) {
            if (String(tags[i]).trim().toLowerCase() === clean.toLowerCase()) {
                idx = i
                clean = String(tags[i]).trim()
                break
            }
        }
        if (String(root.activeTag).trim().toLowerCase() === clean.toLowerCase() && idx !== -1 && !hasColor) return
        if (String(root.activeTag).trim().toLowerCase() !== clean.toLowerCase()) {
            if (root.sessionDuration >= 60 && root.isStudySession) {
                root.saveSessionRecord(true)
                if (root.activeMode === "pomodoro") {
                    if (root.pomodoroPhase === "work") root.remainingSeconds = root.pomodoroWorkDuration
                } else {
                    root.elapsedSeconds = 0
                }
            }
        }
        root.activeTag = clean
        if (idx === -1) {
            tags.unshift(clean)
            root.recentTags = tags
        }
        if (hasColor) {
            var c = String(customColor).trim()
            if (c.indexOf("#") !== 0) c = "#" + c
            var nextColors = Object.assign({}, root.tagColors)
            for (var ck in nextColors) {
                if (nextColors.hasOwnProperty(ck) && String(ck).trim().toLowerCase() === clean.toLowerCase()) {
                    delete nextColors[ck]
                }
            }
            nextColors[clean] = c
            root.tagColors = nextColors
        }
        root.saveToDisk()
    }

    function setTagColor(tag, colorHex, skipSave) {
        var clean = String(tag).trim()
        if (clean.length === 0) return
        var next = Object.assign({}, root.tagColors)
        for (var k in next) {
            if (next.hasOwnProperty(k) && String(k).trim().toLowerCase() === clean.toLowerCase()) {
                delete next[k]
            }
        }
        if (colorHex && String(colorHex).trim().length > 0) {
            var c = String(colorHex).trim()
            if (c.indexOf("#") !== 0) c = "#" + c
            next[clean] = c
        }
        root.tagColors = next
        if (!skipSave) root.saveToDisk()
    }

    function isListedTag(tag) {
        var clean = String(tag || "").trim().toLowerCase()
        if (clean.length === 0) return false
        var tags = root.recentTags || []
        for (var i = 0; i < tags.length; i++) {
            if (String(tags[i]).trim().toLowerCase() === clean) return true
        }
        return false
    }

    function recoverTag(tag) {
        var clean = String(tag || "").trim()
        if (clean.length === 0 || root.isListedTag(clean)) return
        var tags = root.recentTags.slice()
        tags.unshift(clean)
        root.recentTags = tags
        root.saveToDisk()
    }

    function removeTag(tag) {
        var clean = String(tag || "").trim()
        if (clean.length === 0) return

        // 1. Remove from recentTags (case-insensitive check)
        var tags = root.recentTags.slice()
        var idx = -1
        for (var i = 0; i < tags.length; i++) {
            if (String(tags[i]).trim().toLowerCase() === clean.toLowerCase()) {
                idx = i
                break
            }
        }
        if (idx !== -1) {
            tags.splice(idx, 1)
        }
        if (tags.length === 0) tags = ["General"]
        root.recentTags = tags

        // 2. If activeTag is this tag, save any running session (>=60s) and switch to first remaining tag
        if (String(root.activeTag).trim().toLowerCase() === clean.toLowerCase()) {
            if (root.sessionDuration >= 60 && root.isStudySession) {
                root.saveSessionRecord(true)
                if (root.activeMode === "pomodoro") {
                    if (root.pomodoroPhase === "work") root.remainingSeconds = root.pomodoroWorkDuration
                } else {
                    root.elapsedSeconds = 0
                }
            }
            root.activeTag = tags[0]
        }

        // 3. Persist to disk (history and custom tagColors are preserved for past statistics)
        root.saveToDisk()
    }

    readonly property string displayTime: {
        var total = (root.activeMode === "pomodoro") ? root.remainingSeconds : root.elapsedSeconds
        return Model.formatSeconds(total)
    }

    function notify(title, body, urgent) {
        try {
            const cmd = ["notify-send", "--app-name=Study Tracker", "--icon=alarm-symbolic"]
            if (urgent) cmd.push("-u", "critical")
            cmd.push("--", title, body)
            Quickshell.execDetached(cmd)
        } catch (e) {
            console.warn("StudyTracker notify error:", e)
        }
    }

    // Plays distinct sounds for focus-block end vs break end (short & long breaks share one sound)
    function playAlertSound(kind, force) {
        if (!force && !root.alarmSoundEnabled) return
        var base = "/usr/share/sounds/freedesktop/stereo/"
        var breakLocal = decodeURIComponent(Qt.resolvedUrl("sounds/break-end.ogg").toString().replace(/^(file|qs):\/\//, ""))
        var primary = (kind === "break") ? breakLocal : (base + "complete.oga")
        var fallback = base + "bell.oga"
        try {
            Quickshell.execDetached([
                "sh", "-c",
                "f=\"$1\"; [ -f \"$f\" ] || f=\"$2\"; [ -f \"$f\" ] || exit 0; if command -v pw-play >/dev/null 2>&1; then exec pw-play \"$f\"; elif command -v paplay >/dev/null 2>&1; then exec paplay \"$f\"; fi",
                "sh", primary, fallback
            ])
        } catch (e) {
            console.warn("StudyTracker sound error:", e)
        }
    }

    Loader {
        id: panelLoader
        active: true
        source: Qt.resolvedUrl("Panel.qml")
        visible: false
        onLoaded: {
            root.injectPanel()
            Qt.callLater(root.injectPanel)
        }
    }

    readonly property string finishedAlertText: {
        if (!root.showingFinishedAlert) return ""
        var elapsed = Model.formatSeconds(root.finishedOvertimeSeconds)
        var suffix = (root.finishedOvertimeSeconds >= 3600 ? (elapsed + " ago") : (elapsed + "min ago"))
        if (root.finishedAlertPhase === "work") return "🎯 Focus done · " + suffix
        if (root.finishedAlertPhase === "longBreak") return "🛋️ Long break over · " + suffix
        return "☕ Break over · " + suffix
    }

    readonly property real openPanelIndicatorWidth: {
        if (!root.isRunning && !root.showingFinishedAlert && typeof iconGlyph !== "undefined" && iconGlyph)
            return Math.max(Style.space(12), Math.round(iconGlyph.tightWidth))
        if (root.bar && root.bar.vertical)
            return Style.bar.iconSlot
        return button.labelWidth
    }

    Ui.WidgetButton {
        id: button
        anchors.fill: parent
        bar: root.bar
        labelVisible: root.isRunning || root.showingFinishedAlert
        fixedWidth: (root.bar && root.bar.vertical) ? -1 : ((root.isRunning || root.showingFinishedAlert) ? -1 : Style.bar.iconSlot)
        text: {
            if (root.showingFinishedAlert) {
                return root.finishedAlertText
            }
            if (!root.isRunning) {
                return "\uf19d"
            }
            if (root.activeMode === "pomodoro") {
                if (root.pomodoroPhase === "shortBreak") return "☕ " + root.displayTime
                if (root.pomodoroPhase === "longBreak") return "🛋️ " + root.displayTime
                return "🎯 " + root.displayTime + " · 🏷️ " + root.activeTag
            }
            return "󰔛 " + root.displayTime + " · 🏷️ " + root.activeTag
        }
        tooltipText: {
            if (root.showingFinishedAlert) {
                var ago = Model.formatDurationHuman(root.finishedOvertimeSeconds)
                var ended = root.finishedAlertPhase === "work"
                    ? "Focus block ended"
                    : (root.finishedAlertPhase === "longBreak" ? "Long break ended" : "Break ended")
                var nextAct = root.finishedAlertPhase === "work" ? "Start break" : "Start focus"
                return ended + " " + ago + " ago — Click: Open panel, Right-click: " + nextAct
            }
            var phaseName = root.activeMode !== "pomodoro"
                ? "Stopwatch"
                : (root.pomodoroPhase === "work" ? "Focus" : (root.pomodoroPhase === "longBreak" ? "Long Break" : "Break"))
            return "Study Tracker (" + phaseName + ") — Click: Open panel, Right-click: " + (root.isRunning ? "Pause" : "Start")
        }
        onPressed: function(buttonCode) {
            if (buttonCode === Qt.LeftButton) root.toggle()
            else if (buttonCode === Qt.RightButton) root.toggleRunning()
        }

        Ui.OpticalGlyph {
            id: iconGlyph
            visible: !root.isRunning && !root.showingFinishedAlert
            anchors.fill: parent
            text: "\uf19d"
            fontFamily: button.fontFamily
            fontSize: button.fontSize
            color: button.active && button.useActiveColor ? button.activeColor : button.foreground
        }
    }
}
