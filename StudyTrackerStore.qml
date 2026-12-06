pragma Singleton

import QtQuick
import Quickshell
import Quickshell.Io
import "."
import "Model.js" as Model
import "Notion.js" as Notion

// Single shared study timer, settings, history, and data.json persistence owner
// across all per-monitor BarWidget instances.
// Eliminates multi-monitor split-brain state, monitor-hotplug premature recovery,
// and unlocked data.json read-modify-write races.
Singleton {
    id: store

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
    property string sessionClientId: ""    // Stable clientSessionId for the in-progress study session
    property bool isRunning: false

    // Phase-end alert preferences & finished-overtime indicator
    property bool alarmSoundEnabled: true
    property bool stickyAlertsEnabled: true
    property string finishedAlertPhase: "" // "" | "work" | "shortBreak" | "longBreak"
    property double finishedAlertAtMs: 0
    property int finishedOvertimeSeconds: 0
    readonly property bool showingFinishedAlert: !store.isRunning && store.finishedAlertPhase.length > 0

    // True when timer is in an active study session (stopwatch or pomodoro work phase)
    readonly property bool isStudySession: (store.activeMode !== "pomodoro" || store.pomodoroPhase === "work")

    // Saved sessions: [ { id, tag, mode, duration, timestamp, clientSessionId?, description?, confidence? } ]
    property var history: []

    readonly property string displayTime: {
        var total = (store.activeMode === "pomodoro") ? store.remainingSeconds : store.elapsedSeconds
        return Model.formatSeconds(total)
    }

    readonly property string finishedAlertText: {
        if (!store.showingFinishedAlert) return ""
        var elapsed = Model.formatSeconds(store.finishedOvertimeSeconds)
        var suffix = (store.finishedOvertimeSeconds >= 3600 ? (elapsed + " ago") : (elapsed + "min ago"))
        if (store.finishedAlertPhase === "work") return "🎯 Focus done · " + suffix
        if (store.finishedAlertPhase === "longBreak") return "🛋️ Long break over · " + suffix
        return "☕ Break over · " + suffix
    }

    // -------------------------------------------------------------------------
    // Storage & Durable Serialized Persistence (0700 dir, 0600 data.json)
    // -------------------------------------------------------------------------
    readonly property string dataDir: Quickshell.env("HOME") + "/.local/share/study-tracker"
    readonly property string dataPath: dataDir + "/data.json"
    property bool storageReady: false
    property bool _initialized: false
    property bool _storageSecured: false
    property int activeWidgetCount: 0
    property var _dataSaver: null
    property var _legacyNotionQueue: null

    Process {
        id: ensureDir
        command: [
            "sh", "-c",
            "[ ! -L \"$1\" ] && [ ! -L \"$2\" ] && mkdir -m 700 -p -- \"$1\" && [ ! -L \"$1\" ] && chmod 700 -- \"$1\" && (umask 077 && touch -- \"$2\") && [ ! -L \"$2\" ] && chmod 600 -- \"$2\"",
            "sh", store.dataDir, store.dataPath
        ]
        onExited: function(exitCode) {
            if (exitCode === 0) {
                store._storageSecured = true
                dataFile.path = store.dataPath
            } else {
                store._storageSecured = false
                console.warn("StudyTracker: failed to secure storage permissions (exit code " + exitCode + "), sessions will not be persisted.")
                store.notify("Study Tracker Error", "Could not secure storage permissions. Sessions will not be saved.")
            }
        }
    }

    // Read-only startup loader for data.json (loaded ONCE per process; all writes go through atomicWriteComp).
    FileView {
        id: dataFile
        printErrors: false
        onLoaded: {
            try {
                const content = text()
                let needsSave = false
                let legacyQueueToMigrate = null
                if (content && content.length > 0) {
                    if (Notion.utf8ByteLength(content) > 10 * 1024 * 1024) {
                        throw new Error("data.json exceeds size limit")
                    }
                    const parsed = JSON.parse(content)
                    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
                        throw new Error("Root JSON value must be an object")
                    }
                    if (Array.isArray(parsed.history)) {
                        store.history = parsed.history
                    } else {
                        store.history = []
                        needsSave = true
                    }
                    if (Array.isArray(parsed.notionQueue) && parsed.notionQueue.length > 0) {
                        // Preserve legacy notionQueue in data.json until NotionSyncService confirms durable migration
                        store._legacyNotionQueue = parsed.notionQueue.slice()
                        legacyQueueToMigrate = parsed.notionQueue.slice()
                    }
                    if (parsed.pendingSession && typeof parsed.pendingSession === "object") {
                        const pSess = parsed.pendingSession
                        const rawDur = Math.floor(Number(pSess.duration) || 0)
                        if (isFinite(rawDur) && rawDur >= 60) {
                            const clampedDur = Math.max(60, Math.min(86400, rawDur))
                            const hasValidLastSaved = Boolean(parsed.lastSaved && !isNaN(new Date(parsed.lastSaved).getTime()))
                            const recDate = hasValidLastSaved ? new Date(parsed.lastSaved) : new Date()
                            // Deterministic key even when lastSaved is missing (never mix wall-clock Date() into recoveryKey)
                            const stableTimePart = hasValidLastSaved ? String(parsed.lastSaved) : "no-lastSaved"
                            const recoveryKey = stableTimePart
                                + "|" + String(clampedDur)
                                + "|" + String(pSess.tag || "General")
                                + "|" + String(pSess.mode || "pomodoro")
                            const clientSessionId = Notion.normalizeClientSessionId(pSess.clientSessionId)
                                || Notion.deterministicRecoveryId(recoveryKey)
                            const recs = Model.splitSessionRecords(
                                clampedDur,
                                recDate,
                                pSess.tag || "General",
                                pSess.mode || "pomodoro"
                            )
                            const restoredHistory = store.history.slice()
                            for (let r = recs.length - 1; r >= 0; r--) {
                                const recCopy = Object.assign({}, recs[r], { clientSessionId: clientSessionId })
                                restoredHistory.unshift(recCopy)
                            }
                            store.history = restoredHistory
                            NotionSyncService.enqueueRecoveredSession(
                                recoveryKey,
                                clampedDur,
                                recDate,
                                pSess.tag || "General",
                                pSess.mode || "pomodoro",
                                clientSessionId
                            )
                            needsSave = true
                        }
                    }
                    if (parsed.activeTag && String(parsed.activeTag).trim().length > 0) {
                        store.activeTag = String(parsed.activeTag).trim()
                    }
                    if (Array.isArray(parsed.recentTags) && parsed.recentTags.length > 0) {
                        store.recentTags = parsed.recentTags
                    }
                    if (parsed.tagColors && typeof parsed.tagColors === "object" && !Array.isArray(parsed.tagColors)) {
                        store.tagColors = parsed.tagColors
                    }
                    if (parsed.pomodoroWorkDuration && Number(parsed.pomodoroWorkDuration) > 0)
                        store.pomodoroWorkDuration = Number(parsed.pomodoroWorkDuration)
                    if (parsed.pomodoroShortBreakDuration && Number(parsed.pomodoroShortBreakDuration) > 0)
                        store.pomodoroShortBreakDuration = Number(parsed.pomodoroShortBreakDuration)
                    if (Object.prototype.hasOwnProperty.call(parsed, "pomodoroLongBreakDuration") && !isNaN(Number(parsed.pomodoroLongBreakDuration)))
                        store.pomodoroLongBreakDuration = Math.max(0, Number(parsed.pomodoroLongBreakDuration))
                    if (parsed.pomodoroCyclesTarget && Number(parsed.pomodoroCyclesTarget) > 0)
                        store.pomodoroCyclesTarget = Number(parsed.pomodoroCyclesTarget)
                    if (parsed.goalMode === "blocks" || parsed.goalMode === "hours")
                        store.goalMode = parsed.goalMode
                    if (typeof parsed.goalTargetHours === "number" && parsed.goalTargetHours >= 0.5 && parsed.goalTargetHours <= 12)
                        store.goalTargetHours = Math.round(parsed.goalTargetHours * 2) / 2
                    if (typeof parsed.goalTargetBlocks === "number" && parsed.goalTargetBlocks >= 1 && parsed.goalTargetBlocks <= 8)
                        store.goalTargetBlocks = Math.round(parsed.goalTargetBlocks)
                    if (parsed.goalBlockPreset === "deepWork" || parsed.goalBlockPreset === "ultradian")
                        store.goalBlockPreset = parsed.goalBlockPreset
                    if (typeof parsed.goalWeekendsEnabled === "boolean")
                        store.goalWeekendsEnabled = parsed.goalWeekendsEnabled
                    if (typeof parsed.alarmSoundEnabled === "boolean")
                        store.alarmSoundEnabled = parsed.alarmSoundEnabled
                    if (typeof parsed.stickyAlertsEnabled === "boolean")
                        store.stickyAlertsEnabled = parsed.stickyAlertsEnabled
                    if (!store.isRunning && store.activeMode === "pomodoro") {
                        store.remainingSeconds = store.phaseDuration()
                    }
                } else {
                    store.history = []
                    needsSave = true
                }
                store.storageReady = true
                store._ensureDataSaver().markLoadedText(content || "")
                if (needsSave) {
                    store.saveToDisk()
                }
                if (legacyQueueToMigrate && legacyQueueToMigrate.length > 0) {
                    NotionSyncService.migrateLegacyQueue(legacyQueueToMigrate, function(confirmed) {
                        if (confirmed && store._legacyNotionQueue) {
                            store._legacyNotionQueue = null
                            store.saveToDisk()
                        }
                    })
                }
            } catch (e) {
                console.warn("StudyTracker: data.json read error, preserving file:", e)
                store.notify("Study Tracker Error", "data.json is corrupt! Sessions are NOT being saved.")
            }
        }
        onLoadFailed: function(error) {
            if (error !== FileViewError.FileNotFound) {
                console.warn("StudyTracker: data.json read failed with error:", error)
                store.notify("Study Tracker Error", "Could not read data.json: error " + error)
                return
            }
            store.history = []
            store.storageReady = true
            store._ensureDataSaver().markLoadedText(null)
            store.saveToDisk()
        }
    }

    // Per-write sequence-bound atomic flock+fsync writer for data.json.
    Component {
        id: atomicWriteComp

        QtObject {
            id: job

            property int seq: 0
            property string targetPath: ""
            property string payloadText: ""
            property string writeCmd: ""
            property var targetSaver: null
            property bool done: false
            property bool aborted: false
            property bool procExited: false
            property bool destroyedQueued: false

            property Timer cleanupFallbackTimer: Timer {
                interval: 2500
                repeat: false
                onTriggered: job.cleanup()
            }

            property Process proc: Process {
                stdinEnabled: true
                onStarted: {
                    if (job.aborted || job.done) {
                        running = false
                        return
                    }
                    if (stdinEnabled) {
                        write(job.payloadText)
                        job.payloadText = ""
                        stdinEnabled = false
                    }
                }
                onExited: function(exitCode) {
                    job.procExited = true
                    job.cleanupFallbackTimer.stop()
                    if (job.aborted || job.done) {
                        job.cleanup()
                        return
                    }
                    job.done = true
                    const saver = job.targetSaver || store._ensureDataSaver()
                    if (exitCode === 0) {
                        saver.onWriteSucceeded(job.seq)
                    } else {
                        console.warn("StudyTracker: atomic write failed for " + job.targetPath + " (exit code " + exitCode + ")")
                        saver.onWriteFailed(job.seq, "disk write error " + exitCode)
                    }
                    job.cleanup()
                }
            }

            function start() {
                proc.command = [
                    "timeout", "-k", "1", "5s",
                    "sh", "-c", job.writeCmd,
                    "sh", job.targetPath
                ]
                proc.running = true
            }

            function abort() {
                if (aborted) return false
                aborted = true
                done = true
                payloadText = ""
                if (proc.running && !procExited) {
                    proc.running = false
                    cleanupFallbackTimer.restart()
                    return true
                }
                cleanup()
                return false
            }

            function cleanup() {
                if (destroyedQueued) return
                destroyedQueued = true
                cleanupFallbackTimer.stop()
                if (aborted) {
                    const saver = job.targetSaver || store._ensureDataSaver()
                    if (saver && typeof saver.onWriteExited === "function") {
                        saver.onWriteExited(job.seq)
                    }
                }
                Qt.callLater(function() {
                    try { job.destroy() } catch (e) {}
                })
            }
        }
    }

    Timer {
        id: dataSaveWatchdog
        interval: 8000
        repeat: false
        property int pendingSeq: 0
        property var onTimeoutCb: null
        onTriggered: {
            const cb = dataSaveWatchdog.onTimeoutCb
            dataSaveWatchdog.onTimeoutCb = null
            dataSaveWatchdog.pendingSeq = 0
            if (typeof cb === "function") cb()
        }
    }

    function _ensureDataSaver() {
        if (store._dataSaver) return store._dataSaver
        store._dataSaver = Notion.createSerializedSaveQueue({
            isReady: function() { return store._storageSecured && store.storageReady },
            skipsIdenticalWrites: false,
            waitForAbortExit: true,
            writeText: function(text, seq) {
                if (!store._storageSecured || !store.storageReady) {
                    Qt.callLater(function() {
                        store._ensureDataSaver().onWriteFailed(seq, "Local data storage is not ready")
                    })
                    return null
                }
                const jobObj = atomicWriteComp.createObject(store, {
                    seq: seq,
                    targetPath: store.dataPath,
                    payloadText: text,
                    writeCmd: NotionSyncService.atomicQueueWriteCmd,
                    targetSaver: store._dataSaver
                })
                if (!jobObj) {
                    Qt.callLater(function() {
                        store._ensureDataSaver().onWriteFailed(seq, "Could not start atomic data write")
                    })
                    return null
                }
                jobObj.start()
                return function() { return jobObj.abort() }
            },
            startWatchdog: function(seq, onTimeout) {
                dataSaveWatchdog.pendingSeq = seq
                dataSaveWatchdog.onTimeoutCb = onTimeout
                dataSaveWatchdog.restart()
            },
            stopWatchdog: function() {
                dataSaveWatchdog.stop()
                dataSaveWatchdog.pendingSeq = 0
                dataSaveWatchdog.onTimeoutCb = null
            },
            scheduleNext: function(fn) {
                Qt.callLater(fn)
            }
        })
        return store._dataSaver
    }

    function saveToDisk(callback) {
        const wrappedCb = function(ok, err) {
            if (!ok) {
                console.warn("StudyTracker: failed to save data.json:", err)
            }
            if (typeof callback === "function") {
                try { callback(ok, err) } catch (e) {}
            }
        }
        if (!store._storageSecured || !store.storageReady) {
            if (typeof callback === "function") {
                Qt.callLater(function() {
                    wrappedCb(false, "Local data storage is not ready")
                })
            }
            return
        }
        const payload = {
            activeTag: store.activeTag,
            history: store.history,
            recentTags: store.recentTags,
            tagColors: store.tagColors,
            pomodoroWorkDuration: store.pomodoroWorkDuration,
            pomodoroShortBreakDuration: store.pomodoroShortBreakDuration,
            pomodoroLongBreakDuration: store.pomodoroLongBreakDuration,
            pomodoroCyclesTarget: store.pomodoroCyclesTarget,
            goalMode: store.goalMode,
            goalTargetHours: store.goalTargetHours,
            goalTargetBlocks: store.goalTargetBlocks,
            goalBlockPreset: store.goalBlockPreset,
            goalWeekendsEnabled: store.goalWeekendsEnabled,
            alarmSoundEnabled: store.alarmSoundEnabled,
            stickyAlertsEnabled: store.stickyAlertsEnabled,
            pendingSession: (store.isStudySession && store.sessionDuration >= 60) ? {
                duration: store.sessionDuration,
                tag: store.activeTag || "General",
                mode: store.activeMode,
                clientSessionId: store.sessionClientId
            } : null,
            lastSaved: new Date().toISOString()
        }
        if (Array.isArray(store._legacyNotionQueue) && store._legacyNotionQueue.length > 0) {
            payload.notionQueue = store._legacyNotionQueue
        }
        store._ensureDataSaver().enqueue(JSON.stringify(payload, null, 2), wrappedCb)
    }

    // Single centralized owner for local history annotations: updates memory and writes via
    // the sole serialized atomic+flock data.json writer (zero race with session/settings saves).
    Connections {
        target: NotionSyncService
        function onHistoryAnnotationApplied(clientSessionId, description, confidence) {
            if (!clientSessionId || !Array.isArray(store.history) || store.history.length === 0) return
            let changed = false
            const nextHistory = store.history.slice()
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
                store.history = nextHistory
                store.saveToDisk()
            }
        }
    }

    // -------------------------------------------------------------------------
    // Multi-Monitor Widget Lifecycle
    // -------------------------------------------------------------------------
    function attachWidget(widgetRef) {
        store.activeWidgetCount += 1
        if (!store._initialized) {
            store._initialized = true
            ensureDir.running = true
        }
        NotionSyncService.attachWidget(
            widgetRef,
            function() { return store.recentTags },
            function(tag) { return Model.tagColor(tag, store.tagColors) }
        )
    }

    function detachWidget(widgetRef) {
        store.activeWidgetCount = Math.max(0, store.activeWidgetCount - 1)
        if (store.activeWidgetCount === 0 && store.isStudySession && store.sessionDuration >= 60) {
            store.saveToDisk()
        }
        NotionSyncService.detachWidget(widgetRef)
    }

    Component.onDestruction: {
        dataSaveWatchdog.stop()
        sessionTicker.stop()
        overtimeTicker.stop()
    }

    // -------------------------------------------------------------------------
    // Session & Overtime Tickers (single instance shared across all monitors)
    // -------------------------------------------------------------------------
    Timer {
        id: sessionTicker
        interval: 1000
        repeat: true
        running: store.isRunning
        onTriggered: {
            var finishedPomo = false
            if (store.isStudySession) {
                if (!store.sessionClientId) {
                    store.sessionClientId = Notion.generateClientSessionId()
                }
                store.sessionDuration += 1
            }

            if (store.activeMode === "pomodoro") {
                if (store.remainingSeconds > 0) {
                    store.remainingSeconds -= 1
                }
                if (store.remainingSeconds <= 0) {
                    finishedPomo = true
                    store.handlePomodoroFinished()
                }
            } else {
                store.elapsedSeconds += 1
            }

            if (!finishedPomo && store.isStudySession && store.sessionDuration % 60 === 0) {
                store.saveToDisk()
            }
        }
    }

    Timer {
        id: overtimeTicker
        interval: 1000
        repeat: true
        running: store.showingFinishedAlert
        onTriggered: {
            var sec = store.finishedAlertAtMs > 0
                ? Math.max(0, Math.floor((Date.now() - store.finishedAlertAtMs) / 1000))
                : (store.finishedOvertimeSeconds + 1)
            if (sec >= 7200) {
                store.clearFinishedAlert()
            } else {
                store.finishedOvertimeSeconds = sec
            }
        }
    }

    function clearFinishedAlert() {
        if (store.finishedAlertPhase.length > 0 || store.finishedOvertimeSeconds > 0 || store.finishedAlertAtMs > 0) {
            store.finishedAlertPhase = ""
            store.finishedAlertAtMs = 0
            store.finishedOvertimeSeconds = 0
        }
    }

    // -------------------------------------------------------------------------
    // State Transitions & Actions
    // -------------------------------------------------------------------------
    function setConsistencyConfig(updates) {
        if (!updates) return
        if (updates.goalMode === "hours" || updates.goalMode === "blocks")
            store.goalMode = updates.goalMode
        if (typeof updates.goalTargetHours === "number")
            store.goalTargetHours = Math.max(0.5, Math.min(12.0, Math.round(updates.goalTargetHours * 2) / 2))
        if (typeof updates.goalTargetBlocks === "number")
            store.goalTargetBlocks = Math.max(1, Math.min(8, Math.round(updates.goalTargetBlocks)))
        if (updates.goalBlockPreset === "deepWork" || updates.goalBlockPreset === "ultradian")
            store.goalBlockPreset = updates.goalBlockPreset
        if (typeof updates.goalWeekendsEnabled === "boolean")
            store.goalWeekendsEnabled = updates.goalWeekendsEnabled
        store.saveToDisk()
    }

    function setAlertConfig(updates) {
        if (!updates) return
        if (typeof updates.alarmSoundEnabled === "boolean")
            store.alarmSoundEnabled = updates.alarmSoundEnabled
        if (typeof updates.stickyAlertsEnabled === "boolean")
            store.stickyAlertsEnabled = updates.stickyAlertsEnabled
        store.saveToDisk()
    }

    function handlePomodoroFinished() {
        store.isRunning = false
        if (store.pomodoroPhase === "work") {
            store.pomodoroCyclesCompleted += 1
            if (store.sessionDuration > 0) {
                store.saveSessionRecord()
            }
            const target = store.pomodoroCyclesTarget > 0 ? store.pomodoroCyclesTarget : 4
            const nextIsLong = store.pomodoroLongBreakDuration > 0 && store.pomodoroCyclesCompleted % target === 0
            if (nextIsLong) {
                store.pomodoroPhase = "longBreak"
                store.remainingSeconds = store.pomodoroLongBreakDuration
            } else {
                store.pomodoroPhase = "shortBreak"
                store.remainingSeconds = store.pomodoroShortBreakDuration
            }
            store.finishedAlertPhase = "work"
            store.finishedAlertAtMs = Date.now()
            store.finishedOvertimeSeconds = 0
            store.playAlertSound("work")
            store.notify(
                "🎯 Focus Done!",
                nextIsLong ? "Time for a long break." : "Time for a break.",
                store.stickyAlertsEnabled
            )
        } else {
            const isLong = store.pomodoroPhase === "longBreak"
            store.finishedAlertPhase = store.pomodoroPhase
            store.finishedAlertAtMs = Date.now()
            store.finishedOvertimeSeconds = 0
            store.playAlertSound("break")
            store.notify(
                isLong ? "🛋️ Long Break Over!" : "☕ Break Over!",
                isLong ? "Recharged? Ready for a new focus cycle." : "Ready for your next focus block?",
                store.stickyAlertsEnabled
            )
            store.pomodoroPhase = "work"
            store.remainingSeconds = store.pomodoroWorkDuration
        }
    }

    function saveSessionRecord(skipSave) {
        if (store.sessionDuration <= 0) return false
        const dur = store.sessionDuration
        const endDate = new Date()
        const tag = store.activeTag || "General"
        const mode = store.activeMode
        const clientSessionId = Notion.normalizeClientSessionId(store.sessionClientId)
            || Notion.generateClientSessionId()
        const records = Model.splitSessionRecords(dur, endDate, tag, mode)
        const nextHistory = store.history.slice()
        for (let i = records.length - 1; i >= 0; i--) {
            nextHistory.unshift(Object.assign({}, records[i], { clientSessionId: clientSessionId }))
        }
        store.history = nextHistory

        store.sessionDuration = 0
        store.sessionClientId = ""

        const enqueued = NotionSyncService.enqueueSession(dur, endDate, tag, mode, clientSessionId)
        if (!skipSave) store.saveToDisk()
        return enqueued
    }

    function phaseDuration(phase) {
        var p = phase || store.pomodoroPhase
        if (p === "shortBreak") return store.pomodoroShortBreakDuration
        if (p === "longBreak") return store.pomodoroLongBreakDuration
        return store.pomodoroWorkDuration
    }

    function flushSession() {
        if (store.sessionDuration >= 60 && store.isStudySession) {
            store.saveSessionRecord()
        } else {
            store.sessionDuration = 0
            store.sessionClientId = ""
        }
    }

    function resetTimer() {
        var wasIdleInBreak = !store.isRunning
            && store.activeMode === "pomodoro"
            && store.pomodoroPhase !== "work"
            && store.remainingSeconds === store.phaseDuration()
        store.isRunning = false
        store.clearFinishedAlert()
        store.flushSession()
        if (store.activeMode === "pomodoro") {
            if (wasIdleInBreak) store.pomodoroPhase = "work"
            store.remainingSeconds = store.phaseDuration()
        } else {
            store.elapsedSeconds = 0
        }
    }

    function toggleRunning() {
        var nextRunning = !store.isRunning
        if (nextRunning) store.clearFinishedAlert()
        store.isRunning = nextRunning
    }

    function setMode(mode) {
        if (store.activeMode === mode) return
        store.clearFinishedAlert()
        store.flushSession()
        store.isRunning = false
        store.activeMode = mode
        if (mode === "pomodoro") {
            store.pomodoroPhase = "work"
            store.remainingSeconds = store.phaseDuration()
        } else {
            store.elapsedSeconds = 0
        }
    }

    function syncRemainingWithPhase(oldPhaseTotal) {
        if (store.activeMode !== "pomodoro") return
        var nextTotal = store.phaseDuration()
        if (!store.isRunning && store.sessionDuration === 0 && store.remainingSeconds === oldPhaseTotal) {
            store.remainingSeconds = nextTotal
        } else if (store.remainingSeconds > nextTotal) {
            store.remainingSeconds = nextTotal
        }
    }

    function setPomodoroDuration(phase, seconds) {
        if (!seconds || seconds <= 0) return
        var oldTotal = store.phaseDuration()
        var sec = Math.round(seconds)
        if (phase === "work") store.pomodoroWorkDuration = sec
        else if (phase === "shortBreak") store.pomodoroShortBreakDuration = sec
        else if (phase === "longBreak") store.pomodoroLongBreakDuration = sec
        store.syncRemainingWithPhase(oldTotal)
        store.saveToDisk()
    }

    function setPomodoroPreset(workMin, shortBreakMin, longBreakMin) {
        var oldTotal = store.phaseDuration()
        store.pomodoroWorkDuration = Math.round(workMin * 60)
        store.pomodoroShortBreakDuration = Math.round(shortBreakMin * 60)
        store.pomodoroLongBreakDuration = Math.round((longBreakMin || 0) * 60)
        if (store.pomodoroLongBreakDuration <= 0 && store.pomodoroPhase === "longBreak") {
            store.pomodoroPhase = "shortBreak"
        }
        store.syncRemainingWithPhase(oldTotal)
        store.saveToDisk()
    }

    function addTag(tag, customColor) {
        let clean = String(tag).trim()
        if (clean.length === 0) return
        const hasColor = Boolean(customColor && String(customColor).trim().length > 0)
        const tags = store.recentTags.slice()
        let idx = -1
        for (let i = 0; i < tags.length; i++) {
            if (String(tags[i]).trim().toLowerCase() === clean.toLowerCase()) {
                idx = i
                clean = String(tags[i]).trim()
                break
            }
        }
        if (String(store.activeTag).trim().toLowerCase() === clean.toLowerCase() && idx !== -1 && !hasColor) return
        if (String(store.activeTag).trim().toLowerCase() !== clean.toLowerCase()) {
            if (store.sessionDuration >= 60 && store.isStudySession) {
                store.saveSessionRecord(true)
                if (store.activeMode === "pomodoro") {
                    if (store.pomodoroPhase === "work") store.remainingSeconds = store.pomodoroWorkDuration
                } else {
                    store.elapsedSeconds = 0
                }
            }
        }
        store.activeTag = clean
        if (idx === -1) {
            tags.unshift(clean)
            store.recentTags = tags
        }
        if (hasColor) {
            let c = String(customColor).trim()
            if (c.indexOf("#") !== 0) c = "#" + c
            const nextColors = Object.assign({}, store.tagColors)
            for (const ck in nextColors) {
                if (Object.prototype.hasOwnProperty.call(nextColors, ck) && String(ck).trim().toLowerCase() === clean.toLowerCase()) {
                    delete nextColors[ck]
                }
            }
            nextColors[clean] = c
            store.tagColors = nextColors
        }
        store.saveToDisk()
    }

    function setTagColor(tag, colorHex, skipSave) {
        const clean = String(tag).trim()
        if (clean.length === 0) return
        const next = Object.assign({}, store.tagColors)
        for (const k in next) {
            if (Object.prototype.hasOwnProperty.call(next, k) && String(k).trim().toLowerCase() === clean.toLowerCase()) {
                delete next[k]
            }
        }
        if (colorHex && String(colorHex).trim().length > 0) {
            let c = String(colorHex).trim()
            if (c.indexOf("#") !== 0) c = "#" + c
            next[clean] = c
        }
        store.tagColors = next
        if (!skipSave) store.saveToDisk()
    }

    function isListedTag(tag) {
        const clean = String(tag || "").trim().toLowerCase()
        if (clean.length === 0) return false
        const tags = store.recentTags || []
        for (let i = 0; i < tags.length; i++) {
            if (String(tags[i]).trim().toLowerCase() === clean) return true
        }
        return false
    }

    function recoverTag(tag) {
        const clean = String(tag || "").trim()
        if (clean.length === 0 || store.isListedTag(clean)) return
        const tags = store.recentTags.slice()
        tags.unshift(clean)
        store.recentTags = tags
        store.saveToDisk()
    }

    function removeTag(tag) {
        const clean = String(tag || "").trim()
        if (clean.length === 0) return

        // 1. Remove from recentTags (case-insensitive check)
        let tags = store.recentTags.slice()
        let idx = -1
        for (let i = 0; i < tags.length; i++) {
            if (String(tags[i]).trim().toLowerCase() === clean.toLowerCase()) {
                idx = i
                break
            }
        }
        if (idx !== -1) {
            tags.splice(idx, 1)
        }
        if (tags.length === 0) tags = ["General"]
        store.recentTags = tags

        // 2. If activeTag is this tag, save any running session (>=60s) and switch to first remaining tag
        if (String(store.activeTag).trim().toLowerCase() === clean.toLowerCase()) {
            if (store.sessionDuration >= 60 && store.isStudySession) {
                store.saveSessionRecord(true)
                if (store.activeMode === "pomodoro") {
                    if (store.pomodoroPhase === "work") store.remainingSeconds = store.pomodoroWorkDuration
                } else {
                    store.elapsedSeconds = 0
                }
            }
            store.activeTag = tags[0]
        }

        // 3. Persist to disk (history and custom tagColors are preserved for past statistics)
        store.saveToDisk()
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
        if (!force && !store.alarmSoundEnabled) return
        var base = "/usr/share/sounds/freedesktop/stereo/"
        var breakLocal = decodeURIComponent(Qt.resolvedUrl("sounds/break-end.ogg").toString().replace(/^(file|qs):\/\//, ""))
        var primary = (kind === "break") ? breakLocal : (base + "complete.oga")
        var fallback = base + "bell.oga"
        try {
            Quickshell.execDetached([
                "sh", "-c",
                "f=\"$1\"; [ -f \"$f\" ] || f=\"$2\"; [ -f \"$f\" ] || exit 0; if command -v pw-play >/dev/null 2>&1; then exec timeout -k 1 5s pw-play -- \"$f\"; elif command -v paplay >/dev/null 2>&1; then exec timeout -k 1 5s paplay -- \"$f\"; fi",
                "sh", primary, fallback
            ])
        } catch (e) {
            console.warn("StudyTracker sound error:", e)
        }
    }
}
