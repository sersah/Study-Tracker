import QtQuick
import Quickshell
import Quickshell.Io
import qs.Commons
import qs.Ui
import "Model.js" as Model
import "Notion.js" as Notion

BarWidget {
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

    // Notion Sync configuration (secrets stored separately in notion.json, mode 0600)
    property bool notionEnabled: false
    property string notionToken: ""
    property string notionDatabaseInput: ""
    property string notionDatabaseId: ""
    property int notionMinMinutes: Notion.DEFAULT_MIN_MINUTES
    property var notionColumnNames: Object.assign({}, Notion.DEFAULT_COLUMNS)
    property var notionSchema: null
    property var notionQueue: []
    property bool notionBusy: false
    property bool notionSyncInFlight: false
    property string notionStatusMessage: ""
    property bool notionStatusIsError: false
    signal notionSetupSucceeded()

    readonly property bool notionConfigured: root.notionToken.trim().length > 0 && root.notionDatabaseId.trim().length > 0
    readonly property int notionUnannotatedCount: {
        var n = 0
        var q = root.notionQueue || []
        for (var i = 0; i < q.length; i++) {
            if (q[i] && !q[i].annotated) n++
        }
        return n
    }
    readonly property int notionErrorCount: {
        var n = 0
        var q = root.notionQueue || []
        var dbId = root.notionDatabaseId
        for (var i = 0; i < q.length; i++) {
            var it = q[i]
            if (it && dbId && it.databaseId === dbId && it.syncStatus === "error") n++
        }
        return n
    }
    readonly property int notionPendingSyncCount: {
        var n = 0
        var q = root.notionQueue || []
        var dbId = root.notionDatabaseId
        for (var i = 0; i < q.length; i++) {
            var it = q[i]
            if (!it || !dbId || it.databaseId !== dbId || it.manualRetryOnly) continue
            if (it.syncStatus === "pending_create" || it.syncStatus === "pending_update" || it.syncStatus === "error") n++
        }
        return n
    }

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
    // Storage & Persistence
    // -------------------------------------------------------------------------
    readonly property string dataDir: Quickshell.env("HOME") + "/.local/share/study-tracker"
    readonly property string dataPath: dataDir + "/data.json"
    readonly property string notionConfigPath: dataDir + "/notion.json"
    property bool storageReady: false
    property bool notionConfigReady: false
    property bool notionSyncPendingAgain: false
    property bool notionSyncPendingManual: false
    property int notionTargetGeneration: 0
    property int notionActiveRequestId: 0
    property var recoveredPendingSession: null

    Process {
        id: ensureDir
        command: ["sh", "-c", "mkdir -m 700 -p \"$1\" && chmod 700 \"$1\" && (umask 077 && touch \"$2\") && chmod 600 \"$2\" && if [ -n \"$3\" ]; then (umask 077 && touch \"$3\") && chmod 600 \"$3\"; fi", "sh", root.dataDir, root.dataPath, root.notionConfigPath]
        onExited: function(exitCode) {
            if (exitCode === 0) {
                dataFile.path = root.dataPath
                notionConfigFile.path = root.notionConfigPath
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
                var content = text()
                var needsSave = false
                if (content && content.length > 0) {
                    var parsed = JSON.parse(content)
                    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
                        throw new Error("Root JSON value must be an object")
                    }
                    if (Array.isArray(parsed.history)) {
                        root.history = parsed.history
                    } else {
                        root.history = []
                        needsSave = true
                    }
                    if (Array.isArray(parsed.notionQueue)) {
                        root.notionQueue = Notion.pruneSyncedUnannotated(parsed.notionQueue)
                    }
                    if (parsed.pendingSession && parsed.pendingSession.duration >= 60) {
                        var pSess = parsed.pendingSession
                        var recDate = (parsed.lastSaved && !isNaN(new Date(parsed.lastSaved).getTime()))
                            ? new Date(parsed.lastSaved)
                            : new Date()
                        var recs = Model.splitSessionRecords(
                            pSess.duration,
                            recDate,
                            pSess.tag || "General",
                            pSess.mode || "pomodoro"
                        )
                        var restoredHistory = root.history.slice()
                        for (var r = recs.length - 1; r >= 0; r--) {
                            restoredHistory.unshift(recs[r])
                        }
                        root.history = restoredHistory
                        root.recoveredPendingSession = {
                            duration: pSess.duration,
                            endDate: recDate,
                            tag: pSess.tag || "General",
                            mode: pSess.mode || "pomodoro"
                        }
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
                root.maybeAutoSyncNotion()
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
            root.maybeAutoSyncNotion()
        }
    }

    FileView {
        id: notionConfigFile
        printErrors: false
        atomicWrites: true
        onLoaded: {
            try {
                var content = text()
                if (content && content.length > 0) {
                    var parsed = JSON.parse(content)
                    if (parsed && typeof parsed === "object") {
                        var loadedTargetChanged = false
                        if (typeof parsed.enabled === "boolean") root.notionEnabled = parsed.enabled
                        if (typeof parsed.token === "string") {
                            if (parsed.token !== root.notionToken) loadedTargetChanged = true
                            root.notionToken = parsed.token
                        }
                        if (typeof parsed.databaseInput === "string") root.notionDatabaseInput = parsed.databaseInput
                        var extracted = Notion.extractDatabaseId(parsed.databaseId || parsed.databaseInput || "")
                        if (extracted !== root.notionDatabaseId) loadedTargetChanged = true
                        root.notionDatabaseId = extracted
                        if (loadedTargetChanged) {
                            root.notionTargetGeneration += 1
                            if (root.notionBusy) {
                                root.notionBusy = false
                                root.notionActiveRequestId += 1
                            }
                        }
                        if (typeof parsed.minMinutes === "number" && parsed.minMinutes >= 1 && parsed.minMinutes <= 180) {
                            root.notionMinMinutes = Math.round(parsed.minMinutes)
                        }
                        if (parsed.columnNames && typeof parsed.columnNames === "object") {
                            root.notionColumnNames = Notion.normalizeColumnNames(parsed.columnNames)
                        }
                        if (parsed.schema && typeof parsed.schema === "object") {
                            root.notionSchema = parsed.schema
                        }
                    }
                }
                root.notionConfigReady = true
                root.maybeAutoSyncNotion()
            } catch (e) {
                console.warn("StudyTracker: notion.json read error, preserving file:", e)
                root.notionStatusIsError = true
                root.notionStatusMessage = "notion.json is corrupt — re-enter credentials to overwrite."
            }
        }
        onLoadFailed: function(error) {
            if (error !== FileViewError.FileNotFound) {
                console.warn("StudyTracker: notion.json read failed with error:", error)
                return
            }
            root.notionConfigReady = true
            root.maybeAutoSyncNotion()
        }
    }

    function saveToDisk() {
        if (!root.storageReady) return
        var payload = {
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
            notionQueue: root.notionQueue,
            pendingSession: (root.isStudySession && root.sessionDuration >= 60) ? {
                duration: root.sessionDuration,
                tag: root.activeTag || "General",
                mode: root.activeMode
            } : null,
            lastSaved: new Date().toISOString()
        }
        dataFile.setText(JSON.stringify(payload, null, 2))
    }

    function saveNotionConfigToDisk() {
        if (!root.notionConfigReady) return
        var payload = {
            enabled: root.notionEnabled,
            token: root.notionToken,
            databaseInput: root.notionDatabaseInput,
            databaseId: root.notionDatabaseId,
            minMinutes: root.notionMinMinutes,
            columnNames: root.notionColumnNames,
            schema: root.notionSchema
        }
        notionConfigFile.setText(JSON.stringify(payload, null, 2))
    }

    function saveNotionConfig(updates) {
        if (!updates) return
        // Allow explicit credential re-entry to recover from a corrupt notion.json
        if ((typeof updates.token === "string" && updates.token.trim().length > 0)
            || (typeof updates.databaseInput === "string" && updates.databaseInput.trim().length > 0)) {
            root.notionConfigReady = true
        }
        if (typeof updates.enabled === "boolean") {
            root.notionEnabled = updates.enabled
            if (root.notionEnabled && root.notionStatusMessage) {
                root.notionStatusMessage = root.notionStatusMessage.replace(" Turn on Notion Sync above to start logging.", "")
            }
        }
        var targetChanged = false
        if (typeof updates.token === "string") {
            var nextToken = updates.token.trim()
            if (nextToken !== root.notionToken) {
                root.notionToken = nextToken
                targetChanged = true
            }
        }
        if (typeof updates.databaseInput === "string") {
            root.notionDatabaseInput = updates.databaseInput.trim()
            var nextId = Notion.extractDatabaseId(root.notionDatabaseInput)
            if (nextId !== root.notionDatabaseId) {
                root.notionDatabaseId = nextId
                root.notionSchema = null
                targetChanged = true
                if (typeof updates.enabled !== "boolean") {
                    root.notionEnabled = false
                }
            }
        }
        if (targetChanged) {
            root.notionTargetGeneration += 1
            if (root.notionBusy) {
                root.notionBusy = false
                root.notionActiveRequestId += 1
                root.notionStatusIsError = false
                root.notionStatusMessage = ""
            }
        }
        if (typeof updates.minMinutes === "number") {
            root.notionMinMinutes = Math.max(1, Math.min(180, Math.round(updates.minMinutes)))
        }
        if (updates.columnNames && typeof updates.columnNames === "object") {
            root.notionColumnNames = Notion.normalizeColumnNames(updates.columnNames)
            root.notionSchema = null
        }
        root.saveNotionConfigToDisk()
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

    // -------------------------------------------------------------------------
    // Notion API Client & Offline Queue
    // -------------------------------------------------------------------------
    Component {
        id: notionTimeoutComp
        Timer {
            interval: 15000
            repeat: false
        }
    }

    function notionRequest(method, path, bodyObj, callback, tokenOverride) {
        var token = (typeof tokenOverride === "string" ? tokenOverride : root.notionToken).trim()
        if (!token) {
            callback(false, 0, null, "Notion integration token is missing")
            return
        }
        var xhr = new XMLHttpRequest()
        var done = false
        var timer = notionTimeoutComp.createObject(root)
        function finish(ok, status, data, err) {
            if (done) return
            done = true
            if (timer) {
                timer.stop()
                timer.destroy()
                timer = null
            }
            callback(ok, status, data, err)
        }
        if (timer) {
            timer.triggered.connect(function() {
                try { xhr.abort() } catch (e) {}
                finish(false, 0, null, "Notion request timed out")
            })
            timer.start()
        }
        xhr.open(method, Notion.API_BASE + path, true)
        xhr.setRequestHeader("Authorization", "Bearer " + token)
        xhr.setRequestHeader("Notion-Version", Notion.API_VERSION)
        xhr.setRequestHeader("Content-Type", "application/json")
        xhr.onreadystatechange = function() {
            if (xhr.readyState !== XMLHttpRequest.DONE || done) return
            var status = xhr.status || 0
            var text = xhr.responseText || ""
            var parsed = null
            try {
                if (text.length > 0) parsed = JSON.parse(text)
            } catch (e) {}
            if (status >= 200 && status < 300) {
                if (!parsed || typeof parsed !== "object") {
                    finish(false, status, null, "Unexpected response from Notion (possible captive portal or proxy)")
                } else {
                    finish(true, status, parsed, "")
                }
            } else {
                finish(false, status, parsed, Notion.parseNotionError(status, text))
            }
        }
        try {
            xhr.send(bodyObj ? JSON.stringify(bodyObj) : null)
        } catch (e) {
            finish(false, 0, null, "Network request failed: " + e)
        }
    }

    function applyInspectedSchema(dbData) {
        var inspected = Notion.inspectDatabaseSchema(
            dbData,
            root.notionColumnNames,
            root.notionSchema,
            root.recentTags,
            function(tag) { return Model.tagColor(tag, root.tagColors) }
        )
        root.notionSchema = inspected
        // Keep columnNames in sync when a tracked column was renamed in Notion
        var syncedNames = Object.assign({}, root.notionColumnNames)
        var changed = false
        for (var k in inspected.columns) {
            if (inspected.columns[k] && inspected.columns[k].exists && inspected.columns[k].typeMatches) {
                if (syncedNames[k] !== inspected.columns[k].name) {
                    syncedNames[k] = inspected.columns[k].name
                    changed = true
                }
            }
        }
        if (changed) root.notionColumnNames = syncedNames
        root.saveNotionConfigToDisk()
        return inspected
    }

    function notionTargetState(runId) {
        return {
            runId: runId,
            generation: root.notionTargetGeneration,
            databaseId: root.notionDatabaseId,
            token: root.notionToken.trim()
        }
    }

    function testNotionConnection() {
        if (root.notionBusy) return
        if (!root.notionToken.trim()) {
            root.notionStatusIsError = true
            root.notionStatusMessage = "Paste your Notion integration token first."
            return
        }
        if (!root.notionDatabaseId) {
            root.notionStatusIsError = true
            root.notionStatusMessage = "Invalid page or database link/ID."
            return
        }
        var bound = root.notionTargetState(++root.notionActiveRequestId)
        function isBound() {
            return Notion.isTargetBound(bound, root.notionTargetState(root.notionActiveRequestId))
        }
        root.notionBusy = true
        root.notionStatusIsError = false
        root.notionStatusMessage = "Checking connection…"
        root.notionRequest("GET", "/databases/" + bound.databaseId, null, function(ok, status, data, err) {
            if (!isBound()) return
            if (!ok) {
                if (Notion.isPageNotDatabaseError(status, data, err)) {
                    root.notionRequest("GET", "/pages/" + bound.databaseId, null, function(pOk, pStatus, pData, pErr) {
                        if (!isBound()) return
                        root.notionBusy = false
                        if (!pOk) {
                            root.notionStatusIsError = true
                            root.notionStatusMessage = pErr
                            return
                        }
                        if (pData && (pData.archived || pData.in_trash)) {
                            root.notionStatusIsError = true
                            root.notionStatusMessage = "This page is in Notion's Trash — restore it or paste an active page link."
                            return
                        }
                        root.notionStatusIsError = false
                        root.notionStatusMessage = "Connected to page — click Setup Database to create \"Study Tracker\" inside it."
                    }, bound.token)
                    return
                }
                root.notionBusy = false
                root.notionStatusIsError = true
                root.notionStatusMessage = err
                return
            }
            root.notionBusy = false
            if (data && (data.archived || data.in_trash)) {
                root.notionStatusIsError = true
                root.notionStatusMessage = "This database is in Notion's Trash. Click Setup Database to create a new one, or paste a page link."
                return
            }
            var inspected = root.applyInspectedSchema(data)
            if (inspected.mismatches.length > 0) {
                root.notionStatusIsError = true
                root.notionStatusMessage = "Connected to \"" + inspected.dbTitle + "\" — type mismatch: " + inspected.mismatches.join(", ")
            } else if (inspected.hasMissing) {
                root.notionStatusIsError = false
                root.notionStatusMessage = "Connected to \"" + inspected.dbTitle + "\" — missing: " + inspected.missingNames.join(", ") + ". Click Setup Database."
            } else {
                root.notionStatusIsError = false
                root.notionStatusMessage = "Connected to \"" + inspected.dbTitle + "\" — all 6 columns ready."
                    + (root.notionEnabled ? "" : " Turn on Notion Sync above to start logging.")
            }
        }, bound.token)
    }

    function setupNotionColumns() {
        if (root.notionBusy) return
        if (!root.notionConfigured) {
            root.notionStatusIsError = true
            root.notionStatusMessage = "Enter token and page or database link first."
            return
        }
        var bound = root.notionTargetState(++root.notionActiveRequestId)
        var boundColumns = Object.assign({}, root.notionColumnNames)
        function isBound() {
            return Notion.isTargetBound(bound, root.notionTargetState(root.notionActiveRequestId))
        }
        function createDatabaseInPage(parentPageId, isReplacement) {
            if (!isBound()) return
            root.notionStatusMessage = "Creating \"Study Tracker\" database in page…"
            var createBody = Notion.buildCreateDatabasePayload(
                parentPageId,
                boundColumns,
                root.recentTags,
                function(tag) { return Model.tagColor(tag, root.tagColors) }
            )
            root.notionRequest("POST", "/databases", createBody, function(cOk, cStatus, cData, cErr) {
                if (!isBound()) return
                root.notionBusy = false
                if (!cOk || !cData || !cData.id) {
                    root.notionStatusIsError = true
                    root.notionStatusMessage = cErr || "Failed to create database"
                    return
                }
                var newDbId = Notion.extractDatabaseId(cData.id) || String(cData.id)
                // Require fresh sync consent before logging to a newly created or replacement database
                root.notionEnabled = false
                root.notionDatabaseId = newDbId
                root.notionDatabaseInput = cData.url || newDbId
                root.notionSchema = null
                root.notionTargetGeneration += 1
                var created = root.applyInspectedSchema(cData)
                root.notionStatusIsError = false
                root.notionStatusMessage = (isReplacement ? "Created replacement \"" : "Created \"")
                    + created.dbTitle + "\" database with all 6 columns! Turn on Notion Sync above to start logging."
                root.notionSetupSucceeded()
                // Best-effort onboarding tip right below the inline database
                root.notionRequest("PATCH", "/blocks/" + parentPageId + "/children", Notion.buildTipCalloutPayload(), function() {}, bound.token)
            }, bound.token)
        }
        root.notionBusy = true
        root.notionStatusIsError = false
        root.notionStatusMessage = "Inspecting Notion target…"
        root.notionRequest("GET", "/databases/" + bound.databaseId, null, function(ok, status, data, err) {
            if (!isBound()) return
            if (!ok) {
                if (Notion.isPageNotDatabaseError(status, data, err)) {
                    createDatabaseInPage(bound.databaseId, false)
                    return
                }
                root.notionBusy = false
                root.notionStatusIsError = true
                root.notionStatusMessage = err
                return
            }
            if (data && (data.archived || data.in_trash)) {
                var parentPageId = (data.parent && data.parent.type === "page_id") ? Notion.extractDatabaseId(data.parent.page_id) : ""
                if (parentPageId) {
                    createDatabaseInPage(parentPageId, true)
                } else {
                    root.notionBusy = false
                    root.notionStatusIsError = true
                    root.notionStatusMessage = "This database is in Notion's Trash — paste a Notion page link and click Setup Database."
                }
                return
            }
            var inspected = root.applyInspectedSchema(data)
            if (!inspected.hasMissing) {
                root.notionBusy = false
                if (inspected.mismatches.length > 0) {
                    root.notionStatusIsError = true
                    root.notionStatusMessage = "Connected to \"" + inspected.dbTitle + "\" — type mismatch: " + inspected.mismatches.join(", ")
                    return
                }
                root.notionStatusIsError = false
                root.notionStatusMessage = "All 6 columns already exist in \"" + inspected.dbTitle + "\"."
                    + (root.notionEnabled ? "" : " Turn on Notion Sync above to start logging.")
                root.notionSetupSucceeded()
                return
            }
            root.notionStatusMessage = "Adding " + inspected.missingNames.join(", ") + "…"
            root.notionRequest("PATCH", "/databases/" + bound.databaseId, { properties: inspected.missingPatch }, function(pOk, pStatus, pData, pErr) {
                if (!isBound()) return
                root.notionBusy = false
                if (!pOk) {
                    root.notionStatusIsError = true
                    root.notionStatusMessage = pErr
                    return
                }
                var after = root.applyInspectedSchema(pData)
                if (after.mismatches.length > 0) {
                    root.notionStatusIsError = true
                    root.notionStatusMessage = "Added " + inspected.missingNames.length + " column(s), but type mismatch remains: " + after.mismatches.join(", ")
                    return
                }
                root.notionStatusIsError = false
                root.notionStatusMessage = "Ready! Added " + inspected.missingNames.length + " column(s) to \"" + after.dbTitle + "\"."
                    + (root.notionEnabled ? "" : " Turn on Notion Sync above to start logging.")
                root.notionSetupSucceeded()
            }, bound.token)
        }, bound.token)
    }

    Timer {
        id: notionRetryTimer
        interval: 60000
        repeat: true
        running: root.storageReady
            && root.notionConfigReady
            && root.notionEnabled
            && root.notionConfigured
            && root.notionPendingSyncCount > 0
            && !root.notionSyncInFlight
        onTriggered: root.syncNotionQueue()
    }

    function maybeAutoSyncNotion() {
        if (!root.storageReady || !root.notionConfigReady) return
        if (root.recoveredPendingSession) {
            var rec = root.recoveredPendingSession
            root.recoveredPendingSession = null
            root.enqueueNotionSession(rec.duration, rec.endDate, rec.tag, rec.mode)
        }
        if (root.notionEnabled && root.notionConfigured && root.notionPendingSyncCount > 0) {
            root.syncNotionQueue()
        }
    }

    function enqueueNotionSession(durationSeconds, endDate, tag, mode, skipSave) {
        if (!root.notionEnabled || !root.notionConfigured) return false
        if (durationSeconds < root.notionMinMinutes * 60) return false
        var item = Notion.createQueueItem(durationSeconds, endDate, tag, mode, root.notionDatabaseId)
        var next = (root.notionQueue || []).slice()
        next.unshift(item)
        root.notionQueue = next
        if (!skipSave) root.saveToDisk()
        root.syncNotionQueue()
        return true
    }

    function annotateNotionSession(id, description, confidence) {
        root.notionQueue = Notion.applyAnnotation(root.notionQueue, id, description, confidence)
        root.saveToDisk()
        root.syncNotionQueue()
    }

    function dismissNotionSession(id) {
        root.notionQueue = Notion.dismissItem(root.notionQueue, id)
        root.saveToDisk()
    }

    function discardNotionSession(id) {
        root.notionQueue = Notion.removeItem(root.notionQueue, id)
        root.saveToDisk()
    }

    function clearFailedNotionSessions() {
        var list = Array.isArray(root.notionQueue) ? root.notionQueue : []
        var out = []
        for (var i = 0; i < list.length; i++) {
            if (list[i] && !(list[i].annotated && list[i].syncStatus === "error")) {
                out.push(list[i])
            }
        }
        root.notionQueue = out
        root.saveToDisk()
    }

    function syncNotionQueue(includeManualOnly) {
        if (!root.notionEnabled || !root.notionConfigured) return
        var allowManual = Boolean(includeManualOnly)
        if (root.notionSyncInFlight) {
            root.notionSyncPendingAgain = true
            if (allowManual) root.notionSyncPendingManual = true
            return
        }
        var bound = root.notionTargetState(0)
        var startDbId = bound.databaseId
        var failedThisPass = Object.create(null)
        var schemaRefreshedThisPass = false
        function isSyncBound() {
            return root.notionEnabled
                && root.notionConfigured
                && Notion.isTargetBound(bound, root.notionTargetState(0))
        }
        function stopPass(allowFollowUp) {
            root.notionSyncInFlight = false
            var nextManual = root.notionSyncPendingManual
            root.notionSyncPendingManual = false
            if (allowFollowUp && root.notionSyncPendingAgain && root.notionEnabled && root.notionConfigured) {
                root.notionSyncPendingAgain = false
                Qt.callLater(function() { root.syncNotionQueue(nextManual) })
            } else {
                root.notionSyncPendingAgain = false
            }
        }
        function sendWrite(item, isCreate, hadAnnotation, method, path, payload) {
            root.notionRequest(method, path, payload, function(ok, status, data, err) {
                if (ok) {
                    var resPageId = isCreate ? Notion.extractDatabaseId(data && data.id) : item.pageId
                    root.notionQueue = Notion.markSyncResult(root.notionQueue, item.id, {
                        ok: true,
                        pageId: resPageId,
                        wasCreate: isCreate,
                        includedAnnotation: hadAnnotation
                    })
                    root.saveToDisk()
                    step()
                    return
                }
                if (status === 400 && !schemaRefreshedThisPass && isSyncBound()) {
                    schemaRefreshedThisPass = true
                    root.notionRequest("GET", "/databases/" + startDbId, null, function(sOk, sStatus, sData, sErr) {
                        if (sOk && sData && !sData.archived && !sData.in_trash && isSyncBound()) {
                            root.applyInspectedSchema(sData)
                            step()
                            return
                        }
                        failedThisPass[item.id] = true
                        var dbUnavailable = !isCreate && (sStatus === 404 || sStatus === 403 || (sOk && sData && (sData.archived || sData.in_trash)))
                        root.notionQueue = Notion.markSyncResult(root.notionQueue, item.id, {
                            ok: false,
                            retainLocally: dbUnavailable,
                            error: err
                        })
                        root.saveToDisk()
                        stopPass(false)
                    }, bound.token)
                    return
                }
                failedThisPass[item.id] = true
                var unverifiableUpdate = !isCreate && (status === 400 || status === 403 || status === 404)
                root.notionQueue = Notion.markSyncResult(root.notionQueue, item.id, {
                    ok: false,
                    retainLocally: unverifiableUpdate,
                    error: unverifiableUpdate
                        ? "Original Notion page cannot be accessed or verified — annotation kept locally."
                        : err
                })
                root.saveToDisk()
                if (status === 0 || status === 401 || status === 429 || (isCreate && status === 404)) {
                    stopPass(false)
                    return
                }
                step()
            }, bound.token)
        }
        function step() {
            if (!isSyncBound()) {
                stopPass(false)
                return
            }
            var item = Notion.nextPendingItem(root.notionQueue, failedThisPass, startDbId, allowManual)
            if (!item) {
                stopPass(true)
                return
            }
            root.notionSyncInFlight = true
            var isCreate = !item.pageId
            var hadAnnotation = Boolean((item.description && item.description.length > 0) || (item.confidence && item.confidence.length > 0))
            if (isCreate) {
                var createPayload = Notion.buildCreatePagePayload(startDbId, item, root.notionSchema, root.notionColumnNames)
                sendWrite(item, true, hadAnnotation, "POST", "/pages", createPayload)
                return
            }
            var cleanPageId = Notion.extractDatabaseId(item.pageId)
            if (!cleanPageId) {
                failedThisPass[item.id] = true
                root.notionQueue = Notion.markSyncResult(root.notionQueue, item.id, {
                    ok: false,
                    retainLocally: true,
                    error: "Saved Notion page ID is invalid — annotation kept locally."
                })
                root.saveToDisk()
                step()
                return
            }
            // Confirm the page still belongs to the authorized database before writing private annotations
            root.notionRequest("GET", "/pages/" + cleanPageId, null, function(pOk, pStatus, pData, pErr) {
                if (!isSyncBound()) {
                    stopPass(false)
                    return
                }
                if (!pOk) {
                    failedThisPass[item.id] = true
                    var unverifiable = (pStatus === 400 || pStatus === 403 || pStatus === 404)
                    root.notionQueue = Notion.markSyncResult(root.notionQueue, item.id, {
                        ok: false,
                        retainLocally: unverifiable,
                        error: unverifiable
                            ? "Original Notion page cannot be accessed or verified — annotation kept locally."
                            : pErr
                    })
                    root.saveToDisk()
                    if (pStatus === 0 || pStatus === 401 || pStatus === 429) {
                        stopPass(false)
                        return
                    }
                    step()
                    return
                }
                if (!Notion.pageBelongsToDatabase(pData, startDbId)) {
                    failedThisPass[item.id] = true
                    var movedMsg = (pData && (pData.archived || pData.in_trash))
                        ? "Notion page is in Trash — annotation kept locally."
                        : "Notion page moved out of the authorized database — annotation kept locally."
                    root.notionQueue = Notion.markSyncResult(root.notionQueue, item.id, {
                        ok: false,
                        retainLocally: true,
                        error: movedMsg
                    })
                    root.saveToDisk()
                    step()
                    return
                }
                var latest = null
                var curQ = root.notionQueue || []
                for (var qi = 0; qi < curQ.length; qi++) {
                    if (curQ[qi] && curQ[qi].id === item.id) { latest = curQ[qi]; break }
                }
                if (!latest || latest.pageId !== item.pageId) {
                    step()
                    return
                }
                var latestAnnotated = Boolean((latest.description && latest.description.length > 0) || (latest.confidence && latest.confidence.length > 0))
                var updatePayload = Notion.buildUpdatePagePayload(latest, root.notionSchema, root.notionColumnNames)
                if (latestAnnotated && Object.keys(updatePayload.properties || {}).length === 0) {
                    failedThisPass[item.id] = true
                    root.notionQueue = Notion.markSyncResult(root.notionQueue, item.id, {
                        ok: false,
                        retainLocally: true,
                        error: "No writable Description/Confidence columns in Notion — annotation kept locally."
                    })
                    root.saveToDisk()
                    step()
                    return
                }
                sendWrite(latest, false, latestAnnotated, "PATCH", "/pages/" + cleanPageId, updatePayload)
            }, bound.token)
        }
        step()
    }

    Component.onCompleted: {
        ensureDir.running = true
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
        var dur = root.sessionDuration
        var endDate = new Date()
        var tag = root.activeTag || "General"
        var mode = root.activeMode
        var records = Model.splitSessionRecords(dur, endDate, tag, mode)
        var nextHistory = root.history.slice()
        for (var i = records.length - 1; i >= 0; i--) {
            nextHistory.unshift(records[i])
        }
        root.history = nextHistory

        root.sessionDuration = 0

        var enqueued = root.enqueueNotionSession(dur, endDate, tag, mode, true)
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
            var cmd = ["notify-send", "--app-name=Study Tracker", "--icon=alarm-symbolic"]
            if (urgent) cmd.push("-u", "critical")
            cmd.push(title, body)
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

    WidgetButton {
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

        OpticalGlyph {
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
