pragma Singleton

import QtQuick
import Quickshell
import Quickshell.Io
import "Model.js" as Model
import "Notion.js" as Notion

// Single shared Notion sync owner across all BarWidget instances (all monitors).
// Owns credentials, sync consent, syncGeneration, queue persistence, retry timer,
// bounded HTTP transport, and uncertain-create reconciliation.
Singleton {
    id: service

    // Reactive Notion configuration & sync state
    property bool enabled: false
    property string token: ""
    property string databaseInput: ""
    property string databaseId: ""
    property int minMinutes: Notion.DEFAULT_MIN_MINUTES
    property var columnNames: Object.assign({}, Notion.DEFAULT_COLUMNS)
    property var schema: null
    property var queue: []
    property bool configReady: false
    property bool queueReady: false
    property bool busy: false
    property bool syncInFlight: false
    property string statusMessage: ""
    property bool statusIsError: false
    property int syncGeneration: 0
    property int targetGeneration: 0

    // Multi-monitor lifecycle tracking
    property int activeWidgetCount: 0
    property bool _storageInitialized: false
    property bool _storageSecured: false
    property var _controller: null
    property var _queueSaver: null
    property var _configSaver: null
    property var _recoveredSessionKeys: ({})
    property var _pendingRecoveredSessions: []
    property var _legacyQueueToMigrate: null
    property var _legacyMigrationCallbacks: []
    property bool _queueFileWasEmpty: false
    property var _widgetProviders: []

    signal setupSucceeded()
    signal historyAnnotationApplied(string clientSessionId, string description, string confidence)

    readonly property bool configured: service.token.trim().length > 0 && service.databaseId.trim().length > 0

    readonly property int unannotatedCount: {
        let n = 0
        const q = service.queue || []
        for (let i = 0; i < q.length; i++) {
            if (q[i] && !q[i].annotated) n++
        }
        return n
    }

    readonly property int errorCount: {
        let n = 0
        const q = service.queue || []
        const dbId = service.databaseId
        for (let i = 0; i < q.length; i++) {
            const it = q[i]
            if (!it || it.pageId || it.createState === "synced") continue
            if (dbId && it.databaseId === dbId && it.syncStatus === "error") n++
        }
        return n
    }

    readonly property int pendingSyncCount: {
        let n = 0
        const q = service.queue || []
        const dbId = service.databaseId
        for (let i = 0; i < q.length; i++) {
            const it = q[i]
            if (!it || it.pageId || it.createState === "synced") continue
            if (it.createState === "uncertain" && it.attemptedDatabaseId && it.attemptedDatabaseId !== dbId) continue
            if (!dbId || it.databaseId !== dbId || it.manualRetryOnly) continue
            if (it.syncStatus === "pending_create" || it.syncStatus === "error") n++
        }
        return n
    }

    readonly property var localAnnotatedItems: {
        const out = []
        const q = service.queue || []
        for (let i = 0; i < q.length; i++) {
            const it = q[i]
            if (it && it.syncStatus === "synced" && it.annotated && it.annotationLocalOnly
                && ((it.description && it.description.length > 0) || (it.confidence && it.confidence.length > 0))) {
                out.push(it)
            }
        }
        return out
    }

    // -------------------------------------------------------------------------
    // Storage (0700 dir, 0600 files owned exclusively by this singleton)
    // -------------------------------------------------------------------------
    readonly property string dataDir: Quickshell.env("HOME") + "/.local/share/study-tracker"
    readonly property string configPath: dataDir + "/notion.json"
    readonly property string queuePath: dataDir + "/notion-queue.json"

    // Constant POSIX sh pipeline: -q disables ~/.curlrc so user config cannot weaken
    // TLS/redirects or alter output; secrets/URL/body pass only via curl -K - stdin.
    // head -c enforces a hard byte cap even on chunked responses without Content-Length.
    readonly property string httpPipelineCmd:
        "curl -q -sS --no-buffer --proto =https --proto-redir =https --max-redirs 0 "
        + "--connect-timeout 10 --max-time 15 --max-filesize \"$1\" -K - 2>/dev/null "
        + "| head -c \"$2\""

    // Constant POSIX sh atomic write-ahead pipeline for notion-queue.json, notion.json, and data.json:
    // symlink checks + umask 077 + append lockfile + exclusive flock + same-dir mktemp +
    // exiting signal traps + chmod 600 + dd conv=fsync,nocreat + atomic mv -fT + parent-dir fsync.
    readonly property string atomicQueueWriteCmd:
        "umask 077 && dir=$(dirname -- \"$1\") && lock=\"$1.lock\" && "
        + "[ ! -L \"$dir\" ] && [ ! -L \"$1\" ] && [ ! -L \"$lock\" ] && "
        + "exec 9>>\"$lock\" && chmod 600 -- \"$lock\" && flock -w 4 9 && "
        + "tmp=$(mktemp -- \"$1.tmp.XXXXXX\") && "
        + "trap 'rm -f -- \"$tmp\"' EXIT && trap 'exit 129' HUP && trap 'exit 130' INT && trap 'exit 143' TERM && "
        + "chmod 600 -- \"$tmp\" && "
        + "dd of=\"$tmp\" conv=fsync,nocreat status=none && "
        + "mv -fT -- \"$tmp\" \"$1\" && "
        + "trap - EXIT HUP INT TERM && "
        + "sync -- \"$dir\""

    Process {
        id: ensureStorageProc
        command: [
            "sh", "-c",
            "[ ! -L \"$1\" ] && [ ! -L \"$2\" ] && [ ! -L \"$3\" ] && mkdir -m 700 -p -- \"$1\" && [ ! -L \"$1\" ] && chmod 700 -- \"$1\" && (umask 077 && touch -- \"$2\" \"$3\") && [ ! -L \"$2\" ] && [ ! -L \"$3\" ] && chmod 600 -- \"$2\" \"$3\"",
            "sh", service.dataDir, service.configPath, service.queuePath
        ]
        onExited: function(exitCode) {
            if (exitCode === 0) {
                service._storageSecured = true
                notionConfigFile.path = service.configPath
                notionQueueFile.path = service.queuePath
            } else {
                service._storageSecured = false
                console.warn("StudyTracker: failed to secure Notion storage permissions (exit code " + exitCode + ")")
                service.statusIsError = true
                service.statusMessage = "Could not secure Notion storage permissions."
            }
        }
    }

    FileView {
        id: notionConfigFile
        printErrors: false
        atomicWrites: true
        onLoaded: {
            try {
                const content = text()
                if (content && content.length > 0) {
                    if (Notion.utf8ByteLength(content) > Notion.MAX_CONFIG_FILE_BYTES) {
                        throw new Error("notion.json exceeds size limit")
                    }
                    const parsed = JSON.parse(content)
                    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
                        throw new Error("notion.json root value must be an object")
                    }
                    let consentChanged = false
                    let targetChanged = false
                    if (typeof parsed.enabled === "boolean") {
                        if (parsed.enabled !== service.enabled) consentChanged = true
                        service.enabled = parsed.enabled
                    }
                    if (typeof parsed.token === "string") {
                        const nextTok = parsed.token.trim()
                        if (nextTok !== service.token) targetChanged = true
                        service.token = nextTok
                    }
                    if (typeof parsed.databaseInput === "string") {
                        service.databaseInput = parsed.databaseInput
                    }
                    const extracted = Notion.extractDatabaseId(parsed.databaseId || parsed.databaseInput || "")
                    if (extracted !== service.databaseId) targetChanged = true
                    service.databaseId = extracted
                    if (consentChanged || targetChanged) {
                        service._ensureController().invalidateSync(targetChanged)
                    }
                    if (typeof parsed.minMinutes === "number" && parsed.minMinutes >= 1 && parsed.minMinutes <= 180) {
                        service.minMinutes = Math.round(parsed.minMinutes)
                    }
                    if (parsed.columnNames && typeof parsed.columnNames === "object") {
                        service.columnNames = Notion.normalizeColumnNames(parsed.columnNames)
                    }
                    if (parsed.schema && typeof parsed.schema === "object") {
                        service.schema = parsed.schema
                    }
                }
                service.configReady = true
                service._onStorageReady()
            } catch (e) {
                console.warn("StudyTracker: notion.json read error, preserving file:", e)
                service.statusIsError = true
                service.statusMessage = "notion.json is corrupt — re-enter credentials to overwrite."
            }
        }
        onLoadFailed: function(error) {
            if (error !== FileViewError.FileNotFound) {
                console.warn("StudyTracker: notion.json read failed with error:", error)
                return
            }
            service.configReady = true
            service._onStorageReady()
        }
    }

    FileView {
        id: notionQueueFile
        printErrors: false
        atomicWrites: true
        onLoaded: {
            try {
                const content = text()
                if (content && content.length > 0) {
                    if (Notion.utf8ByteLength(content) > Notion.MAX_QUEUE_FILE_BYTES) {
                        throw new Error("notion-queue.json exceeds size limit")
                    }
                    const parsed = JSON.parse(content)
                    if (Array.isArray(parsed)) {
                        service.queue = Notion.normalizeQueue(parsed)
                        service._queueFileWasEmpty = false
                    } else if (parsed && typeof parsed === "object" && Array.isArray(parsed.queue)) {
                        service.queue = Notion.normalizeQueue(parsed.queue)
                        service._queueFileWasEmpty = false
                    } else {
                        throw new Error("notion-queue.json has unexpected format")
                    }
                } else {
                    service.queue = []
                    service._queueFileWasEmpty = true
                }
                service.queueReady = true
                service._ensureQueueSaver().markLoadedText(content || "")
                service._applyPendingLegacyMigration()
                service._onStorageReady()
            } catch (e) {
                console.warn("StudyTracker: notion-queue.json read error, preserving file:", e)
                service.statusIsError = true
                service.statusMessage = "notion-queue.json is corrupt — preserving file."
            }
        }
        onLoadFailed: function(error) {
            if (error !== FileViewError.FileNotFound) {
                console.warn("StudyTracker: notion-queue.json read failed with error:", error)
                return
            }
            service.queue = []
            service._queueFileWasEmpty = true
            service.queueReady = true
            service._ensureQueueSaver().markLoadedText(null)
            service._applyPendingLegacyMigration()
            service._onStorageReady()
        }
    }

    // Per-write sequence-bound atomic fsync writer for notion-queue.json and notion.json.
    // Eliminates FileView stale-signal/dropped-write races and guarantees full disk durability.
    Component {
        id: atomicQueueWriteComp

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
                    const saver = job.targetSaver || service._ensureQueueSaver()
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
                    const saver = job.targetSaver || service._ensureQueueSaver()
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
        id: queueSaveWatchdog
        interval: 8000
        repeat: false
        property int pendingSeq: 0
        property var onTimeoutCb: null
        onTriggered: {
            const cb = queueSaveWatchdog.onTimeoutCb
            queueSaveWatchdog.onTimeoutCb = null
            queueSaveWatchdog.pendingSeq = 0
            if (typeof cb === "function") cb()
        }
    }

    Timer {
        id: configSaveWatchdog
        interval: 8000
        repeat: false
        property int pendingSeq: 0
        property var onTimeoutCb: null
        onTriggered: {
            const cb = configSaveWatchdog.onTimeoutCb
            configSaveWatchdog.onTimeoutCb = null
            configSaveWatchdog.pendingSeq = 0
            if (typeof cb === "function") cb()
        }
    }

    // -------------------------------------------------------------------------
    // Bounded HTTP Request Component (Process + curl -K - + streaming byte cap)
    // -------------------------------------------------------------------------
    Component {
        id: boundedRequestComp

        QtObject {
            id: req

            property string httpPipelineCmd: ""
            property string configText: ""
            property string marker: ""
            property var callback: null
            property string buffer: ""
            property int bytesCollected: 0
            property bool finished: false
            property bool aborted: false
            property bool oversizedAborted: false
            property bool timedOut: false
            property bool procExited: false
            property bool destroyedQueued: false

            property Timer cleanupFallbackTimer: Timer {
                interval: 2500
                repeat: false
                onTriggered: req.cleanup()
            }

            property Timer watchdog: Timer {
                interval: (Notion.REQUEST_TIMEOUT_SEC + 3) * 1000
                repeat: false
                onTriggered: {
                    if (req.finished || req.aborted) return
                    req.timedOut = true
                    req.complete({
                        ok: false,
                        status: 0,
                        data: null,
                        error: "Notion request timed out",
                        oversized: false,
                        uncertain: true
                    })
                }
            }

            property Process proc: Process {
                stdinEnabled: true
                onStarted: {
                    if (req.aborted || req.finished) {
                        running = false
                        return
                    }
                    if (stdinEnabled) {
                        write(req.configText)
                        req.configText = ""
                        stdinEnabled = false
                    }
                }
                stdout: SplitParser {
                    splitMarker: ""
                    onRead: function(chunk) {
                        if (req.aborted || req.finished || req.oversizedAborted) return
                        const s = String(chunk || "")
                        req.bytesCollected += Notion.utf8ByteLength(s)
                        if (req.bytesCollected >= Notion.MAX_STREAM_BYTES) {
                            req.oversizedAborted = true
                            req.buffer = ""
                            if (req.proc.running) req.proc.running = false
                            return
                        }
                        req.buffer += s
                    }
                }
                onExited: function(exitCode) {
                    req.procExited = true
                    req.cleanupFallbackTimer.stop()
                    if (req.aborted || req.finished) {
                        req.cleanup()
                        return
                    }
                    Qt.callLater(function() {
                        if (req.aborted || req.finished) {
                            req.cleanup()
                            return
                        }
                        if (req.timedOut) {
                            req.complete({
                                ok: false,
                                status: 0,
                                data: null,
                                error: "Notion request timed out",
                                oversized: false,
                                uncertain: true
                            })
                            return
                        }
                        if (exitCode === 124 && !req.oversizedAborted && req.buffer.length === 0) {
                            req.complete({
                                ok: false,
                                status: 0,
                                data: null,
                                error: "Notion request timed out",
                                oversized: false,
                                uncertain: true
                            })
                            return
                        }
                        const parsed = Notion.parseBoundedCurlOutput(
                            req.buffer,
                            req.marker,
                            Notion.MAX_RESPONSE_BYTES,
                            req.oversizedAborted
                        )
                        req.complete(parsed)
                    })
                }
            }

            function start() {
                proc.command = [
                    "timeout", "-k", "1", String(Notion.REQUEST_TIMEOUT_SEC + 2) + "s",
                    "sh", "-c", req.httpPipelineCmd,
                    "sh", String(Notion.MAX_RESPONSE_BYTES), String(Notion.MAX_STREAM_BYTES)
                ]
                watchdog.start()
                proc.running = true
            }

            function abort() {
                if (aborted) return
                aborted = true
                finished = true
                configText = ""
                buffer = ""
                callback = null
                watchdog.stop()
                if (proc.running && !procExited) {
                    proc.running = false
                    cleanupFallbackTimer.restart()
                } else {
                    cleanup()
                }
            }

            function complete(result) {
                if (finished || aborted) return
                finished = true
                watchdog.stop()
                const cb = callback
                callback = null
                configText = ""
                buffer = ""
                const wasRunning = proc.running && !procExited
                if (wasRunning) {
                    proc.running = false
                }
                if (typeof cb === "function") cb(result)
                if (wasRunning && !procExited) {
                    cleanupFallbackTimer.restart()
                } else {
                    cleanup()
                }
            }

            function cleanup() {
                if (destroyedQueued) return
                destroyedQueued = true
                cleanupFallbackTimer.stop()
                Qt.callLater(function() {
                    try { req.destroy() } catch (e) {}
                })
            }
        }
    }

    function _dispatchHttpRequest(method, path, bodyObj, tokenStr, callback) {
        const cfg = Notion.buildCurlConfig(method, path, bodyObj, tokenStr)
        if (!cfg.ok) {
            Qt.callLater(function() {
                callback({
                    ok: false,
                    status: 0,
                    data: null,
                    error: cfg.error,
                    oversized: false,
                    uncertain: false
                })
            })
            return function() {}
        }
        const reqObj = boundedRequestComp.createObject(service, {
            httpPipelineCmd: service.httpPipelineCmd,
            configText: cfg.configText,
            marker: cfg.marker,
            callback: callback
        })
        if (!reqObj) {
            Qt.callLater(function() {
                callback({
                    ok: false,
                    status: 0,
                    data: null,
                    error: "Could not start HTTP request",
                    oversized: false,
                    uncertain: false
                })
            })
            return function() {}
        }
        reqObj.start()
        return function() { reqObj.abort() }
    }

    // -------------------------------------------------------------------------
    // Single Shared Retry Timer
    // -------------------------------------------------------------------------
    Timer {
        id: retryTimer
        interval: 60000
        repeat: true
        running: service.activeWidgetCount > 0
            && service.configReady
            && service.queueReady
            && service.enabled
            && service.configured
            && service.pendingSyncCount > 0
            && !service.syncInFlight
        onTriggered: service.syncQueue(false)
    }

    // -------------------------------------------------------------------------
    // Controller Wiring
    // -------------------------------------------------------------------------
    function _currentSeedTags() {
        const list = service._widgetProviders || []
        for (let i = list.length - 1; i >= 0; i--) {
            if (list[i] && typeof list[i].seedTags === "function") {
                try {
                    const tags = list[i].seedTags()
                    if (Array.isArray(tags)) return tags
                } catch (e) {}
            }
        }
        return []
    }

    function _currentTagColorFn() {
        const list = service._widgetProviders || []
        for (let i = list.length - 1; i >= 0; i--) {
            if (list[i] && typeof list[i].tagColor === "function") {
                const fn = list[i].tagColor
                return function(tag) {
                    try { return fn(tag) } catch (e) { return Model.tagColor(tag, null) }
                }
            }
        }
        return function(tag) { return Model.tagColor(tag, null) }
    }

    function _applyInspectedSchema(dbData) {
        const seedTags = service._currentSeedTags()
        const tagColorFn = service._currentTagColorFn()
        const inspected = Notion.inspectDatabaseSchema(
            dbData,
            service.columnNames,
            service.schema,
            seedTags,
            tagColorFn
        )
        service.schema = inspected
        const syncedNames = Object.assign({}, service.columnNames)
        let changed = false
        for (const k in inspected.columns) {
            if (!Object.prototype.hasOwnProperty.call(inspected.columns, k)) continue
            if (inspected.columns[k] && inspected.columns[k].exists && inspected.columns[k].typeMatches) {
                if (syncedNames[k] !== inspected.columns[k].name) {
                    syncedNames[k] = inspected.columns[k].name
                    changed = true
                }
            }
        }
        if (changed) service.columnNames = syncedNames
        service._saveConfigToDisk()
        return inspected
    }

    function _ensureController() {
        if (service._controller) return service._controller
        service._controller = Notion.createSyncController({
            getState: function() {
                return {
                    enabled: service.enabled,
                    configured: service.configured,
                    token: service.token,
                    databaseId: service.databaseId,
                    columnNames: service.columnNames,
                    schema: service.schema,
                    queue: service.queue,
                    busy: service.busy,
                    syncInFlight: service.syncInFlight,
                    syncGeneration: service.syncGeneration,
                    targetGeneration: service.targetGeneration
                }
            },
            bumpGeneration: function() {
                service.syncGeneration += 1
            },
            bumpTargetGeneration: function() {
                service.targetGeneration += 1
            },
            setBusy: function(v) {
                service.busy = Boolean(v)
            },
            setSyncInFlight: function(v) {
                service.syncInFlight = Boolean(v)
            },
            setStatus: function(msg, isErr) {
                service.statusMessage = String(msg || "")
                service.statusIsError = Boolean(isErr)
            },
            setQueue: function(nextQueue) {
                service.queue = nextQueue
                service._saveQueueToDisk()
            },
            setQueueMemoryOnly: function(nextQueue) {
                service.queue = nextQueue
            },
            saveQueueConfirmed: function(nextQueue, cb) {
                service.queue = nextQueue
                service._saveQueueToDisk(cb)
            },
            applySchema: function(dbData) {
                return service._applyInspectedSchema(dbData)
            },
            switchToCreatedDatabase: function(newDbId, newInput) {
                service.enabled = false
                service.databaseId = newDbId
                service.databaseInput = newInput
                service.schema = null
                service._ensureController().invalidateSync(false)
                service._saveConfigToDisk()
            },
            request: function(method, path, bodyObj, tokenStr, cb) {
                return service._dispatchHttpRequest(method, path, bodyObj, tokenStr, cb)
            },
            scheduleNext: function(fn) {
                Qt.callLater(fn)
            },
            onSetupSucceeded: function() {
                service.setupSucceeded()
            }
        })
        return service._controller
    }

    // -------------------------------------------------------------------------
    // Widget Lifecycle & Persistence Helpers
    // -------------------------------------------------------------------------
    function attachWidget(widgetRef, seedTagsProvider, tagColorProvider) {
        service.activeWidgetCount += 1
        const next = (service._widgetProviders || []).slice()
        next.push({ ref: widgetRef, seedTags: seedTagsProvider, tagColor: tagColorProvider })
        service._widgetProviders = next
        if (!service._storageInitialized) {
            service._storageInitialized = true
            ensureStorageProc.running = true
        }
    }

    function detachWidget(widgetRef) {
        const list = service._widgetProviders || []
        const next = []
        for (let i = 0; i < list.length; i++) {
            if (list[i] && list[i].ref !== widgetRef) next.push(list[i])
        }
        service._widgetProviders = next
        service.activeWidgetCount = Math.max(0, service.activeWidgetCount - 1)
        if (service.activeWidgetCount === 0 && service._controller) {
            service._controller.invalidateSync(true)
        }
    }

    function _ensureConfigSaver() {
        if (service._configSaver) return service._configSaver
        service._configSaver = Notion.createSerializedSaveQueue({
            isReady: function() { return service._storageSecured && service.configReady },
            skipsIdenticalWrites: false,
            waitForAbortExit: true,
            writeText: function(text, seq) {
                if (!service._storageSecured || !service.configReady) {
                    Qt.callLater(function() {
                        service._ensureConfigSaver().onWriteFailed(seq, "Local config storage is not ready")
                    })
                    return null
                }
                const jobObj = atomicQueueWriteComp.createObject(service, {
                    seq: seq,
                    targetPath: service.configPath,
                    payloadText: text,
                    writeCmd: service.atomicQueueWriteCmd,
                    targetSaver: service._configSaver
                })
                if (!jobObj) {
                    Qt.callLater(function() {
                        service._ensureConfigSaver().onWriteFailed(seq, "Could not start atomic config write")
                    })
                    return null
                }
                jobObj.start()
                return function() { return jobObj.abort() }
            },
            startWatchdog: function(seq, onTimeout) {
                configSaveWatchdog.pendingSeq = seq
                configSaveWatchdog.onTimeoutCb = onTimeout
                configSaveWatchdog.restart()
            },
            stopWatchdog: function() {
                configSaveWatchdog.stop()
                configSaveWatchdog.pendingSeq = 0
                configSaveWatchdog.onTimeoutCb = null
            },
            scheduleNext: function(fn) {
                Qt.callLater(fn)
            }
        })
        return service._configSaver
    }

    function _saveConfigToDisk(callback) {
        const wrappedCb = function(ok, err) {
            if (!ok) {
                console.warn("StudyTracker: failed to save notion.json:", err)
                service.statusIsError = true
                service.statusMessage = "Failed to save Notion settings to disk"
                    + (err ? (" (" + String(err) + ")") : "") + "."
            }
            if (typeof callback === "function") {
                try { callback(ok, err) } catch (e) {}
            }
        }
        if (!service._storageSecured || !service.configReady) {
            Qt.callLater(function() {
                wrappedCb(false, "Local config storage is not ready")
            })
            return
        }
        const payload = {
            enabled: service.enabled,
            token: service.token,
            databaseInput: service.databaseInput,
            databaseId: service.databaseId,
            minMinutes: service.minMinutes,
            columnNames: service.columnNames,
            schema: service.schema
        }
        service._ensureConfigSaver().enqueue(JSON.stringify(payload, null, 2), wrappedCb)
    }

    function _ensureQueueSaver() {
        if (service._queueSaver) return service._queueSaver
        service._queueSaver = Notion.createSerializedSaveQueue({
            isReady: function() { return service._storageSecured && service.queueReady },
            skipsIdenticalWrites: false,
            waitForAbortExit: true,
            writeText: function(text, seq) {
                if (!service._storageSecured || !service.queueReady) {
                    Qt.callLater(function() {
                        service._ensureQueueSaver().onWriteFailed(seq, "Local queue storage is not ready")
                    })
                    return null
                }
                const jobObj = atomicQueueWriteComp.createObject(service, {
                    seq: seq,
                    targetPath: service.queuePath,
                    payloadText: text,
                    writeCmd: service.atomicQueueWriteCmd,
                    targetSaver: service._queueSaver
                })
                if (!jobObj) {
                    Qt.callLater(function() {
                        service._ensureQueueSaver().onWriteFailed(seq, "Could not start atomic queue write")
                    })
                    return null
                }
                jobObj.start()
                return function() { return jobObj.abort() }
            },
            startWatchdog: function(seq, onTimeout) {
                queueSaveWatchdog.pendingSeq = seq
                queueSaveWatchdog.onTimeoutCb = onTimeout
                queueSaveWatchdog.restart()
            },
            stopWatchdog: function() {
                queueSaveWatchdog.stop()
                queueSaveWatchdog.pendingSeq = 0
                queueSaveWatchdog.onTimeoutCb = null
            },
            scheduleNext: function(fn) {
                Qt.callLater(fn)
            }
        })
        return service._queueSaver
    }

    function _saveQueueToDisk(callback) {
        const text = JSON.stringify({ queue: service.queue }, null, 2)
        service._ensureQueueSaver().enqueue(text, callback)
    }

    Component.onDestruction: {
        queueSaveWatchdog.stop()
        configSaveWatchdog.stop()
        if (service._controller) {
            service._controller.invalidateSync(true)
        }
    }

    function _fireLegacyMigrationCallbacks(ok) {
        const cbs = service._legacyMigrationCallbacks || []
        service._legacyMigrationCallbacks = []
        for (let i = 0; i < cbs.length; i++) {
            if (typeof cbs[i] === "function") {
                try { cbs[i](Boolean(ok)) } catch (e) {}
            }
        }
    }

    function _runLegacyMigration(legacyQueue, onDone) {
        if (!service._storageSecured || !service.queueReady) {
            Qt.callLater(function() {
                if (typeof onDone === "function") {
                    try { onDone(false) } catch (e) {}
                }
            })
            return
        }
        const merged = Notion.mergeLegacyQueue(service.queue, legacyQueue)
        if (merged.totalLegacy === 0) {
            Qt.callLater(function() {
                if (typeof onDone === "function") {
                    try { onDone(true) } catch (e) {}
                }
            })
            return
        }
        if (merged.importedCount > 0) {
            service.queue = merged.queue
            service._queueFileWasEmpty = false
        }
        // Always confirm the dedicated queue (containing all imported or deduplicated
        // legacy entries) is durably persisted on disk before clearing legacy entries.
        service._saveQueueToDisk(function(ok) {
            if (typeof onDone === "function") {
                try { onDone(Boolean(ok)) } catch (e) {}
            }
        })
    }

    // One-time migration from legacy data.json notionQueue into dedicated notion-queue.json.
    // Imports/deduplicates against any existing dedicated queue and invokes onConfirmed(true)
    // ONLY after the dedicated queue containing those entries is durably saved on disk.
    function migrateLegacyQueue(legacyQueue, onConfirmed) {
        if (!Array.isArray(legacyQueue) || legacyQueue.length === 0) {
            if (typeof onConfirmed === "function") {
                Qt.callLater(function() {
                    try { onConfirmed(true) } catch (e) {}
                })
            }
            return
        }
        if (!service._storageSecured || !service.queueReady) {
            const existing = Array.isArray(service._legacyQueueToMigrate) ? service._legacyQueueToMigrate : []
            service._legacyQueueToMigrate = existing.concat(legacyQueue)
            if (typeof onConfirmed === "function") {
                const nextCbs = (service._legacyMigrationCallbacks || []).slice()
                nextCbs.push(onConfirmed)
                service._legacyMigrationCallbacks = nextCbs
            }
            return
        }
        service._runLegacyMigration(legacyQueue, onConfirmed)
    }

    function _applyPendingLegacyMigration() {
        const legacy = service._legacyQueueToMigrate
        service._legacyQueueToMigrate = null
        if (!Array.isArray(legacy) || legacy.length === 0) {
            service._fireLegacyMigrationCallbacks(true)
            return
        }
        service._runLegacyMigration(legacy, function(ok) {
            service._fireLegacyMigrationCallbacks(Boolean(ok))
        })
    }

    function _onStorageReady() {
        if (!service.configReady || !service.queueReady) return
        if (service._pendingRecoveredSessions.length > 0) {
            const pending = service._pendingRecoveredSessions.slice()
            service._pendingRecoveredSessions = []
            for (let i = 0; i < pending.length; i++) {
                const rec = pending[i]
                service.enqueueSession(rec.duration, rec.endDate, rec.tag, rec.mode, rec.clientSessionId, true)
            }
        }
        if (service.enabled && service.configured && service.pendingSyncCount > 0) {
            service.syncQueue(false)
        }
    }

    // Deduplicates crash-recovered sessions and always marks them createState:"uncertain"
    // so Sync ID reconciliation runs before any POST /pages.
    function enqueueRecoveredSession(recoveryKey, durationSeconds, endDate, tag, mode, clientSessionId) {
        const key = String(recoveryKey || "")
        if (key && service._recoveredSessionKeys[key]) return false
        if (key) {
            const nextKeys = Object.assign({}, service._recoveredSessionKeys)
            nextKeys[key] = true
            service._recoveredSessionKeys = nextKeys
        }
        if (!service.configReady || !service.queueReady) {
            const list = service._pendingRecoveredSessions.slice()
            list.push({
                duration: durationSeconds,
                endDate: endDate,
                tag: tag,
                mode: mode,
                clientSessionId: clientSessionId || ""
            })
            service._pendingRecoveredSessions = list
            return true
        }
        return service.enqueueSession(durationSeconds, endDate, tag, mode, clientSessionId, true)
    }

    // -------------------------------------------------------------------------
    // Public Actions (called by StudyTrackerStore, BarWidget, Panel, NotionTab)
    // -------------------------------------------------------------------------
    function saveConfig(updates) {
        if (!updates) return
        let recoveredFromCorrupt = false
        // Allow explicit credential re-entry to recover from a corrupt notion.json once storage is secured
        if (service._storageSecured && !service.configReady
            && ((typeof updates.token === "string" && updates.token.trim().length > 0)
                || (typeof updates.databaseInput === "string" && updates.databaseInput.trim().length > 0))) {
            service.configReady = true
            recoveredFromCorrupt = true
            if (service.statusIsError && service.statusMessage.indexOf("notion.json is corrupt") !== -1) {
                service.statusIsError = false
                service.statusMessage = ""
            }
        }
        let consentChanged = false
        let targetChanged = false
        let anyChanged = recoveredFromCorrupt
        if (typeof updates.enabled === "boolean") {
            if (updates.enabled !== service.enabled) {
                consentChanged = true
                anyChanged = true
            }
            service.enabled = updates.enabled
            if (service.enabled && service.statusMessage) {
                service.statusMessage = service.statusMessage.replace(" Turn on Notion Sync above to start logging.", "")
            }
        }
        if (typeof updates.token === "string") {
            const nextToken = updates.token.trim()
            if (nextToken !== service.token) {
                service.token = nextToken
                targetChanged = true
                anyChanged = true
                if (typeof updates.enabled !== "boolean" && service.enabled) {
                    service.enabled = false
                    consentChanged = true
                }
            }
        }
        if (typeof updates.databaseInput === "string") {
            const nextInput = updates.databaseInput.trim()
            if (nextInput !== service.databaseInput) anyChanged = true
            service.databaseInput = nextInput
            const nextId = Notion.extractDatabaseId(service.databaseInput)
            if (nextId !== service.databaseId) {
                service.databaseId = nextId
                service.schema = null
                targetChanged = true
                anyChanged = true
                if (typeof updates.enabled !== "boolean" && service.enabled) {
                    service.enabled = false
                    consentChanged = true
                }
            }
        }
        if (typeof updates.minMinutes === "number") {
            const nextMin = Math.max(1, Math.min(180, Math.round(updates.minMinutes)))
            if (nextMin !== service.minMinutes) {
                service.minMinutes = nextMin
                anyChanged = true
            }
        }
        if (updates.columnNames && typeof updates.columnNames === "object") {
            const nextCols = Notion.normalizeColumnNames(updates.columnNames)
            const curCols = Notion.normalizeColumnNames(service.columnNames)
            let colsChanged = false
            for (let i = 0; i < Notion.COLUMN_ORDER.length; i++) {
                const key = Notion.COLUMN_ORDER[i]
                if (nextCols[key] !== curCols[key]) {
                    colsChanged = true
                    break
                }
            }
            if (colsChanged) {
                service.columnNames = nextCols
                service.schema = null
                targetChanged = true
                anyChanged = true
            }
        }
        if (consentChanged || targetChanged) {
            service._ensureController().invalidateSync(targetChanged)
        }
        if (anyChanged) {
            service._saveConfigToDisk()
        }
        if (recoveredFromCorrupt) {
            service._onStorageReady()
        }
    }

    function testConnection() {
        service._ensureController().testConnection()
    }

    function setupColumns(seedTags, tagColorFn) {
        const tags = Array.isArray(seedTags) ? seedTags : service._currentSeedTags()
        const colorFn = (typeof tagColorFn === "function") ? tagColorFn : service._currentTagColorFn()
        service._ensureController().setupColumns(tags, colorFn)
    }

    function enqueueSession(durationSeconds, endDate, tag, mode, clientSessionId, startUncertain) {
        if (!service.enabled || !service.configured) return false
        if (durationSeconds < service.minMinutes * 60) return false
        const cleanCid = Notion.normalizeClientSessionId(clientSessionId)
        if (cleanCid) {
            const cur = service.queue || []
            for (let i = 0; i < cur.length; i++) {
                if (cur[i] && cur[i].clientSessionId === cleanCid) return false
            }
        }
        const item = Notion.createQueueItem(
            durationSeconds,
            endDate,
            tag,
            mode,
            service.databaseId,
            cleanCid || clientSessionId,
            Boolean(startUncertain)
        )
        const next = (service.queue || []).slice()
        next.unshift(item)
        service.queue = next
        service._saveQueueToDisk()
        service.syncQueue(false)
        return true
    }

    function annotateSession(id, description, confidence) {
        let targetItem = null
        const curQ = service.queue || []
        for (let i = 0; i < curQ.length; i++) {
            if (curQ[i] && curQ[i].id === id) {
                targetItem = curQ[i]
                break
            }
        }
        const alreadyCreated = Boolean(targetItem && (targetItem.pageId || targetItem.createState === "synced"))
        service.queue = Notion.applyAnnotation(service.queue, id, description, confidence)
        service._saveQueueToDisk()
        if (targetItem && targetItem.clientSessionId) {
            const cleanId = String(targetItem.clientSessionId)
            const cleanDesc = String(description || "").trim().slice(0, 2000)
            const cleanConf = String(confidence || "").trim()
            service.historyAnnotationApplied(cleanId, cleanDesc, cleanConf)
        }
        // Only trigger Notion sync for pre-create items; post-create annotations stay strictly local
        if (!alreadyCreated) {
            service.syncQueue(false)
        }
    }

    function dismissSession(id) {
        service.queue = Notion.dismissItem(service.queue, id)
        service._saveQueueToDisk()
    }

    function discardSession(id) {
        service.queue = Notion.removeItem(service.queue, id)
        service._saveQueueToDisk()
    }

    function clearFailedSessions() {
        const list = Array.isArray(service.queue) ? service.queue : []
        const out = []
        for (let i = 0; i < list.length; i++) {
            if (list[i] && !(list[i].annotated && !list[i].pageId && list[i].syncStatus === "error")) {
                out.push(list[i])
            }
        }
        service.queue = out
        service._saveQueueToDisk()
    }

    function syncQueue(includeManualOnly) {
        service._ensureController().syncQueue(Boolean(includeManualOnly))
    }
}
