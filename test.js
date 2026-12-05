const assert = require("assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const vm = require("vm");
const { execFileSync, spawn } = require("child_process");

const code = fs.readFileSync(__dirname + "/Model.js", "utf8");
const Model = {};
vm.runInNewContext(code, Model);

// 1. Time & Date formatting
assert.strictEqual(Model.formatSeconds(0), "00:00");
assert.strictEqual(Model.formatSeconds(65), "01:05");
assert.strictEqual(Model.formatSeconds(3661), "1:01:01");
assert.strictEqual(Model.formatDurationHuman(0), "0 min");
assert.strictEqual(Model.formatDurationHuman(45), "45 sec");
assert.strictEqual(Model.formatDurationHuman(3600), "1 hr");
assert.strictEqual(Model.formatDurationHuman(5400), "1 hr 30 min");
assert.strictEqual(Model.formatHoursDecimal(5400), "1.5 hrs");

// 2. Color & HSV conversions
assert.deepStrictEqual(Array.from(Model.hexToRgb("#ff0000")), [255, 0, 0]);
assert.strictEqual(Model.hexToRgb("invalid"), null);
const hsv = Model.hexToHsv("#3b82f6");
assert.strictEqual(Model.hsvToHex(hsv[0], hsv[1], hsv[2]), "#3b82f6");
assert.strictEqual(Model.tagColor("Math", { Math: "#123456" }), "#123456");
assert.strictEqual(Model.tagColor("math", { Math: "#123456" }), "#123456");
assert.strictEqual(Model.tagColor("MATH", null), "#3b82f6");

// 3. Subject stats aggregation (including case-insensitive tag merging)
const now = new Date();
const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12, 0, 0);
const history = [
    { id: "1", tag: "Math", duration: 1800, timestamp: now.toISOString() },
    { id: "2", tag: "Physics", duration: 3600, timestamp: yesterday.toISOString() }
];

const todayStats = Model.aggregateTagStats(history, "today");
assert.strictEqual(todayStats.grandTotalSeconds, 1800);
assert.strictEqual(todayStats.tags.length, 1);
assert.strictEqual(todayStats.tags[0].tag, "Math");

const caseStats = Model.aggregateTagStats([
    { id: "c1", tag: "Math", duration: 1200, timestamp: now.toISOString() },
    { id: "c2", tag: "math", duration: 600, timestamp: yesterday.toISOString() }
], "all");
assert.strictEqual(caseStats.tags.length, 1);
assert.strictEqual(caseStats.tags[0].tag, "Math");
assert.strictEqual(caseStats.tags[0].totalSeconds, 1800);
assert.strictEqual(caseStats.tags[0].sessionCount, 2);

const weekStats = Model.aggregateTagStats(history, "week");
assert.strictEqual(weekStats.grandTotalSeconds, 5400);
assert.strictEqual(weekStats.tags[0].tag, "Physics");

// 4. Heatmap & Streak calculation
const hm = Model.buildHeatmap(history, now.getFullYear());
assert.strictEqual(hm.streakDays, 2);
assert.strictEqual(hm.todaySeconds, 1800);
assert.strictEqual(hm.totalSeconds, 5400);
assert.ok(hm.weeks.length >= 52 && hm.weeks.length <= 54);
assert.strictEqual(hm.weeks[0].length, 7);

// 5. Consistency Tracker (Hours & Blocks modes, 2m grace period, live session, Weekends & Streak)
assert.strictEqual(Model.blockPresetMinutes("ultradian"), 90);
assert.strictEqual(Model.blockPresetMinutes("deepWork"), 50);
assert.strictEqual(Model.blockPresetMinutes("unknown"), 50);
assert.strictEqual(Model.sessionBlocksCount(87 * 60, 90), 0);
assert.strictEqual(Model.sessionBlocksCount(88 * 60, 90), 1);
assert.strictEqual(Model.sessionBlocksCount(180 * 60, 90), 2);

const todayMidday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0);
const consHours = Model.calculateConsistency(history, 1800, {
    goalMode: "hours",
    targetHours: 1.0,
    weekendsEnabled: true,
    now: todayMidday
});
assert.strictEqual(consHours.goalStreak, 2);
assert.strictEqual(consHours.weekDays.length, 7);
assert.strictEqual(consHours.reqTotal30, 30);
assert.strictEqual(consHours.reqMet30, 2);
assert.strictEqual(consHours.hitRate30, Math.round((2 / 30) * 100));

const consBlocks = Model.calculateConsistency(
    [{ id: "b1", tag: "Coding", duration: 180 * 60, timestamp: todayMidday.toISOString() }],
    88 * 60,
    { goalMode: "blocks", targetBlocks: 3, blockPreset: "ultradian", weekendsEnabled: false, now: todayMidday }
);
const todayIdx = (todayMidday.getDay() + 6) % 7;
assert.strictEqual(consBlocks.weekDays[todayIdx].blocks, 3);

// Live session crossing midnight
const wedEarly = new Date(2026, 9, 14, 0, 30, 0);
const consLiveCross = Model.calculateConsistency([], 90 * 60, {
    goalMode: "blocks",
    targetBlocks: 1,
    blockPreset: "deepWork",
    weekendsEnabled: true,
    now: wedEarly
});
const wedIdx = (wedEarly.getDay() + 6) % 7;
assert.strictEqual(consLiveCross.weekDays[wedIdx - 1].seconds, 60 * 60);
assert.strictEqual(consLiveCross.weekDays[wedIdx - 1].blocks, 1);
assert.strictEqual(consLiveCross.weekDays[wedIdx].seconds, 30 * 60);
assert.strictEqual(consLiveCross.weekDays[wedIdx].blocks, 0);

// 6. Midnight session splitting
const afterMidnight = new Date(2026, 9, 14, 1, 0, 0);
const splitRecs = Model.splitSessionRecords(3 * 3600, afterMidnight, "Coding", "tracker");
assert.strictEqual(splitRecs.length, 2);
assert.strictEqual(splitRecs[0].duration, 3600);
assert.strictEqual(splitRecs[0].fullDuration, 0);
assert.strictEqual(Model.dateKey(new Date(splitRecs[0].timestamp)), "2026-10-14");
assert.strictEqual(splitRecs[1].duration, 7200);
assert.strictEqual(splitRecs[1].fullDuration, 3 * 3600);
assert.strictEqual(Model.dateKey(new Date(splitRecs[1].timestamp)), "2026-10-13");

const todayEarly = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 30, 0);
const cross90 = Model.splitSessionRecords(90 * 60, todayEarly, "Coding", "pomodoro");
assert.strictEqual(cross90.length, 2);
assert.strictEqual(cross90[0].fullDuration, 0);
assert.strictEqual(cross90[1].fullDuration, 90 * 60);
const crossBlocks = Model.calculateConsistency(cross90, 0, { goalMode: "blocks", targetBlocks: 1, blockPreset: "ultradian" });
assert.strictEqual(crossBlocks.weekDays[todayIdx].blocks, 0);
if (todayIdx > 0) assert.strictEqual(crossBlocks.weekDays[todayIdx - 1].blocks, 1);
const crossTagAll = Model.aggregateTagStats(cross90, "all");
assert.strictEqual(crossTagAll.tags[0].sessionCount, 1);
const crossQual = Model.calculateSessionQuality(cross90, "all");
assert.strictEqual(crossQual.totalCount, 1);
assert.strictEqual(crossQual.totalSeconds, 90 * 60);
assert.strictEqual(crossQual.tiers[0].count, 1);

const todayOneAm = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 1, 0, 0);
const cross90TodayMaj = Model.splitSessionRecords(90 * 60, todayOneAm, "Coding", "pomodoro");
assert.strictEqual(cross90TodayMaj[0].fullDuration, 90 * 60);
assert.strictEqual(cross90TodayMaj[1].fullDuration, 0);
const crossBlocksTodayMaj = Model.calculateConsistency(cross90TodayMaj, 0, { goalMode: "blocks", targetBlocks: 1, blockPreset: "ultradian" });
assert.strictEqual(crossBlocksTodayMaj.weekDays[todayIdx].blocks, 1);

// 7. Rest-day streak bridging across weekends
const streakHist = [];
let expectedRequiredStreak = 0;
for (let d = 1; d <= 5; d++) {
    const dt = new Date(now.getFullYear(), now.getMonth(), now.getDate() - d, 12, 0, 0);
    const dow = (dt.getDay() + 6) % 7;
    if (dow < 5) {
        streakHist.push({ id: "s_" + d, tag: "Math", duration: 4 * 3600, timestamp: dt.toISOString() });
        expectedRequiredStreak++;
    }
}
const bridged = Model.calculateConsistency(streakHist, 0, {
    goalMode: "hours",
    targetHours: 4.0,
    weekendsEnabled: false
});
assert.strictEqual(bridged.goalStreak, expectedRequiredStreak);

// 8. Deep Work Quality
const qualHist = [
    { id: "q1", tag: "Math", duration: 15 * 60, timestamp: now.toISOString() },
    { id: "q2", tag: "Coding", duration: 30 * 60, timestamp: now.toISOString() },
    { id: "q3", tag: "Physics", duration: 90 * 60, timestamp: now.toISOString() }
];
const qual = Model.calculateSessionQuality(qualHist, "today");
assert.strictEqual(qual.totalCount, 3);
assert.strictEqual(qual.tiers[0].count, 1);
assert.strictEqual(qual.tiers[1].count, 1);
assert.strictEqual(qual.tiers[2].count, 1);
assert.strictEqual(qual.deepPct, 67);

// 9. Storage permission protection & repair (0700 dir, 0600 data.json, notion.json, notion-queue.json)
const barQml = fs.readFileSync(__dirname + "/BarWidget.qml", "utf8");
const serviceQml = fs.readFileSync(__dirname + "/NotionSyncService.qml", "utf8");
const notionTabQml = fs.readFileSync(__dirname + "/NotionTab.qml", "utf8");
const panelQml = fs.readFileSync(__dirname + "/Panel.qml", "utf8");
const colorPickerQml = fs.readFileSync(__dirname + "/ColorPicker.qml", "utf8");
const tagMenuQml = fs.readFileSync(__dirname + "/TagMenu.qml", "utf8");
const boundedFieldQml = fs.readFileSync(__dirname + "/BoundedTextField.qml", "utf8");
const qmldirTxt = fs.readFileSync(__dirname + "/qmldir", "utf8");

const barCmdMatch = barQml.match(/command:\s*\["sh",\s*"-c",\s*"((?:[^"\\]|\\.)*)"/);
assert.ok(barCmdMatch, "ensureDir shell command found in BarWidget.qml");
const barShellCmd = JSON.parse(`"${barCmdMatch[1]}"`);

const svcCmdMatch = serviceQml.match(/"sh",\s*"-c",\s*\n\s*"((?:[^"\\]|\\.)*)"/);
assert.ok(svcCmdMatch, "ensureStorageProc shell command found in NotionSyncService.qml");
const svcShellCmd = JSON.parse(`"${svcCmdMatch[1]}"`);

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "study-tracker-test-"));
try {
    const freshDir = path.join(tmpRoot, "fresh", "study-tracker");
    const freshData = path.join(freshDir, "data.json");
    const freshNotion = path.join(freshDir, "notion.json");
    const freshQueue = path.join(freshDir, "notion-queue.json");
    execFileSync("sh", ["-c", `umask 022; ${barShellCmd}`, "sh", freshDir, freshData]);
    execFileSync("sh", ["-c", `umask 022; ${svcShellCmd}`, "sh", freshDir, freshNotion, freshQueue]);
    assert.strictEqual(fs.statSync(freshDir).mode & 0o777, 0o700);
    assert.strictEqual(fs.statSync(freshData).mode & 0o777, 0o600);
    assert.strictEqual(fs.statSync(freshNotion).mode & 0o777, 0o600);
    assert.strictEqual(fs.statSync(freshQueue).mode & 0o777, 0o600);

    const existingDir = path.join(tmpRoot, "existing");
    const existingData = path.join(existingDir, "data.json");
    const existingNotion = path.join(existingDir, "notion.json");
    const existingQueue = path.join(existingDir, "notion-queue.json");
    fs.mkdirSync(existingDir, 0o755);
    fs.chmodSync(existingDir, 0o755);
    fs.writeFileSync(existingData, '{"history":[{"id":"1"}]}', { mode: 0o644 });
    fs.chmodSync(existingData, 0o644);
    fs.writeFileSync(existingNotion, '{"token":"secret"}', { mode: 0o644 });
    fs.chmodSync(existingNotion, 0o644);
    fs.writeFileSync(existingQueue, '{"queue":[]}', { mode: 0o644 });
    fs.chmodSync(existingQueue, 0o644);
    execFileSync("sh", ["-c", `umask 022; ${barShellCmd}`, "sh", existingDir, existingData]);
    execFileSync("sh", ["-c", `umask 022; ${svcShellCmd}`, "sh", existingDir, existingNotion, existingQueue]);
    assert.strictEqual(fs.statSync(existingDir).mode & 0o777, 0o700);
    assert.strictEqual(fs.statSync(existingData).mode & 0o777, 0o600);
    assert.strictEqual(fs.statSync(existingNotion).mode & 0o777, 0o600);
    assert.strictEqual(fs.statSync(existingQueue).mode & 0o777, 0o600);
    assert.strictEqual(fs.readFileSync(existingData, "utf8"), '{"history":[{"id":"1"}]}');
    assert.strictEqual(fs.readFileSync(existingNotion, "utf8"), '{"token":"secret"}');
    assert.strictEqual(fs.readFileSync(existingQueue, "utf8"), '{"queue":[]}');
} finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
}

// 10. Notion.js: ID extraction, Sync ID schema inspection, payloads, and queue integrity
const notionCode = fs.readFileSync(__dirname + "/Notion.js", "utf8");
const Notion = {};
vm.runInNewContext(notionCode, Notion);

assert.strictEqual(Notion.buildUpdatePagePayload, undefined, "buildUpdatePagePayload must be removed");

const authDb = "01234567-89ab-cdef-0123-456789abcdef";
const otherDb = "fedcba98-7654-3210-fedc-ba9876543210";

assert.strictEqual(
    Notion.extractDatabaseId("https://www.notion.so/myws/Study-Log-0123456789abcdef0123456789abcdef?v=fedcba9876543210fedcba9876543210"),
    authDb
);
assert.strictEqual(Notion.extractDatabaseId("01234567-89AB-CDEF-0123-456789ABCDEF"), authDb);
assert.strictEqual(Notion.extractDatabaseId("not-a-db-id"), "");

assert.strictEqual(Notion.sessionDepthLabel(22 * 60), "Shallow");
assert.strictEqual(Notion.sessionDepthLabel(23 * 60), "Focused");
assert.strictEqual(Notion.sessionDepthLabel(48 * 60), "Deep");
assert.strictEqual(Notion.formatSessionTitle("Math", 25 * 60), "Math · 25m");
assert.strictEqual(Notion.formatSessionTitle("Coding", 90 * 60), "Coding · 1h 30m");
assert.strictEqual(Notion.hexToNotionColor("#3b82f6"), "blue");
assert.strictEqual(Notion.hexToNotionColor("#ef4444"), "red");
assert.strictEqual(Notion.hexToNotionColor("#10b981"), "green");

// Schema inspection includes Sync ID (rich_text) and is strictly additive
const emptyDb = {
    title: [{ plain_text: "My Study Log" }],
    properties: {
        Description: { id: "title", type: "title" },
        "Custom Note": { id: "c_custom", type: "checkbox" }
    }
};
const inspectedEmpty = Notion.inspectDatabaseSchema(emptyDb, null, null, ["Math", "Coding"], (t) => Model.tagColor(t, null));
assert.strictEqual(inspectedEmpty.dbTitle, "My Study Log");
assert.strictEqual(inspectedEmpty.titleProp, "Description");
assert.strictEqual(inspectedEmpty.descriptionIsTitle, true);
assert.strictEqual(inspectedEmpty.hasMissing, true);
assert.deepStrictEqual(Array.from(inspectedEmpty.missingNames), ["Tag", "Duration", "Confidence", "Depth", "Date", "Sync ID"]);
assert.strictEqual(inspectedEmpty.missingPatch["Custom Note"], undefined);
assert.deepStrictEqual(JSON.parse(JSON.stringify(inspectedEmpty.missingPatch["Sync ID"])), { rich_text: {} });

const fullDb = {
    title: [{ plain_text: "My Study Log" }],
    properties: {
        Tag: { id: "p_tag", type: "select" },
        Duration: { id: "p_dur", type: "number" },
        Description: { id: "title", type: "title" },
        Confidence: { id: "p_conf", type: "select" },
        Depth: { id: "p_dep", type: "select" },
        Date: { id: "p_date", type: "date" },
        "Sync ID": { id: "p_sid", type: "rich_text" }
    }
};
const inspectedFull = Notion.inspectDatabaseSchema(fullDb);
assert.strictEqual(inspectedFull.hasMissing, false);
assert.strictEqual(Notion.resolveSyncIdColumn(inspectedFull), "Sync ID");

// Renamed columns & missing Depth
const modifiedDb = {
    title: [{ plain_text: "My Study Log" }],
    properties: {
        Tag: { id: "p_tag", type: "select" },
        Duration: { id: "p_dur", type: "number" },
        Notes: { id: "title", type: "title" },
        Confidence: { id: "p_conf", type: "select" },
        Date: { id: "p_date", type: "date" },
        "Session Key": { id: "p_sid", type: "rich_text" }
    }
};
const inspectedMod = Notion.inspectDatabaseSchema(modifiedDb, null, inspectedFull);
assert.strictEqual(inspectedMod.columns.description.name, "Notes");
assert.strictEqual(inspectedMod.columns.syncId.name, "Session Key");
assert.strictEqual(Notion.resolveSyncIdColumn(inspectedMod), "Session Key");
assert.strictEqual(inspectedMod.columns.depth.exists, false);

// Create payload writes Sync ID & omits deleted Depth
const qItem = Notion.createQueueItem(50 * 60, new Date(2026, 9, 14, 0, 20, 0), "Math, Linear", "pomodoro", authDb);
assert.ok(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(qItem.clientSessionId));
assert.strictEqual(qItem.createState, "pending");
const createPayload = Notion.buildCreatePagePayload(authDb, qItem, inspectedMod);
assert.deepStrictEqual(Array.from(createPayload.properties.Notes.title), []);
assert.strictEqual(createPayload.properties.Tag.select.name, "Math  Linear");
assert.strictEqual(createPayload.properties.Duration.number, 50);
assert.strictEqual(createPayload.properties.Depth, undefined);
assert.strictEqual(createPayload.properties["Session Key"].rich_text[0].text.content, qItem.clientSessionId);

// Pre-create offline annotation merges into initial POST /pages and prunes on success
let queue = [qItem];
queue = Notion.applyAnnotation(queue, qItem.id, "Eigenvalues ch. 4", "Getting There");
assert.strictEqual(queue[0].syncStatus, "pending_create");
assert.strictEqual(queue[0].annotationLocalOnly, false);
const offlineCreatePayload = Notion.buildCreatePagePayload(authDb, queue[0], inspectedMod);
assert.strictEqual(offlineCreatePayload.properties.Notes.title[0].text.content, "Eigenvalues ch. 4");
assert.strictEqual(offlineCreatePayload.properties.Confidence.select.name, "Getting There");
queue = Notion.markSyncResult(queue, qItem.id, {
    ok: true,
    pageId: "11111111-2222-3333-4444-555555555555",
    wasCreate: true,
    includedAnnotation: true
});
assert.strictEqual(queue.length, 0);

// Create database payload includes all 7 columns (with Sync ID rich_text)
const createDbBody = Notion.buildCreateDatabasePayload("11111111-2222-3333-4444-555555555555", null, ["Math", "Coding"], (t) => Model.tagColor(t, null));
assert.deepStrictEqual(Object.keys(createDbBody.properties), ["Tag", "Duration", "Description", "Confidence", "Depth", "Date", "Sync ID"]);
assert.ok(createDbBody.properties["Sync ID"] && createDbBody.properties["Sync ID"].rich_text);

// 11. Regression coverage (prototype safety, midnight boundary, queue normalization)
assert.strictEqual(typeof Model.tagColor("constructor", {}), "string");
assert.strictEqual(Model.tagColor("toString", {}).startsWith("#"), true);
const protoStats = Model.aggregateTagStats([
    { id: "p1", tag: "__proto__", duration: 1200, timestamp: todayMidday.toISOString() },
    { id: "p2", tag: "constructor", duration: 1800, timestamp: todayMidday.toISOString() },
    { id: "p3", tag: "toString", duration: 600, timestamp: todayMidday.toISOString() }
], "all");
assert.strictEqual(({}).totalSeconds, undefined);
assert.strictEqual(protoStats.grandTotalSeconds, 3600);

const exactMid = new Date(2026, 9, 14, 0, 0, 0, 0);
assert.strictEqual(Model.splitSessionRecords(3600, exactMid, "Math", "pomodoro").length, 1);

// Legacy pending_update item with pageId is normalized to strictly local synced (never PATCHed)
const normalizedLegacy = Notion.normalizeQueue([
    {
        id: "old_upd",
        databaseId: authDb,
        tag: "Math",
        durationSeconds: 1800,
        pageId: "11111111-2222-3333-4444-555555555555",
        syncStatus: "pending_update",
        description: "Legacy note",
        confidence: "Confident",
        annotated: true
    }
]);
assert.strictEqual(normalizedLegacy[0].createState, "synced");
assert.strictEqual(normalizedLegacy[0].syncStatus, "synced");
assert.strictEqual(normalizedLegacy[0].annotationLocalOnly, true);
assert.strictEqual(Notion.nextPendingItem(normalizedLegacy, null, authDb, true), null);

// Bounded paste helpers & clipboard pipeline limits
assert.deepStrictEqual(Object.assign({}, Notion.boundedPasteByteLimit(500, 0, 500)), { room: 0, maxBytes: 0 });
assert.deepStrictEqual(Object.assign({}, Notion.boundedPasteByteLimit(500, 10, 500)), { room: 10, maxBytes: 104 });
assert.strictEqual(Notion.boundedPasteByteLimit(0, 0, 50000).maxBytes, 8192);
assert.strictEqual(Notion.applyBoundedPaste("", 0, 0, "x".repeat(10000), 256).text.length, 256);
assert.strictEqual(Notion.applyBoundedPaste("", 0, 0, "ab😀cd", 3).text, "ab");
assert.strictEqual(Notion.applyBoundedPaste("", 0, 0, "abc\uFFFD", 10).text, "abc");

const clipCmdBlock = boundedFieldQml.match(/readonly property string clipboardReadCmd:\s*([\s\S]*?)\n\n\s*property bool _pasteActive/);
assert.ok(clipCmdBlock, "clipboardReadCmd found in BoundedTextField.qml");
const clipShellCmd = vm.runInNewContext(clipCmdBlock[1]);
const clipTmp = fs.mkdtempSync(path.join(os.tmpdir(), "study-tracker-clip-"));
try {
    const fakeWlPaste = path.join(clipTmp, "wl-paste");
    fs.writeFileSync(fakeWlPaste, '#!/bin/sh\nyes "0123456789abcdef" | head -c 2097152\n', { mode: 0o755 });
    const env = Object.assign({}, process.env, {
        WAYLAND_DISPLAY: "wayland-test",
        PATH: clipTmp + ":" + process.env.PATH
    });
    const out = execFileSync("timeout", ["-k", "0.5", "1s", "sh", "-c", clipShellCmd, "sh", "clipboard", "256"], { env });
    assert.strictEqual(out.length, 256);

    fs.writeFileSync(fakeWlPaste, "#!/bin/sh\nsleep 10\n", { mode: 0o755 });
    let timedOutCode = 0;
    try {
        execFileSync("timeout", ["-k", "0.2", "0.3s", "sh", "-c", clipShellCmd, "sh", "clipboard", "256"], { env });
    } catch (e) {
        timedOutCode = e.status;
    }
    assert.strictEqual(timedOutCode, 124);
} finally {
    fs.rmSync(clipTmp, { recursive: true, force: true });
}

// =========================================================================
// 12. ARCHITECTURE VERIFICATION TESTS (5 REQUIRED SCENARIOS)
// =========================================================================

// Helper: creates a shared sync service harness simulating multi-monitor widgets
function createSharedHarness(initialState, options) {
    const opts = options || {};
    const st = Object.assign({
        enabled: true,
        token: "ntn_secret_token",
        databaseId: authDb,
        columnNames: Object.assign({}, Notion.DEFAULT_COLUMNS),
        schema: inspectedFull,
        queue: [],
        busy: false,
        syncInFlight: false,
        syncGeneration: 1,
        statusMessage: "",
        statusIsError: false
    }, initialState || {});

    const requests = [];
    const scheduled = [];
    const diskWrites = [];
    const diskWriteJobs = [];
    let watchdogActive = null;

    const saver = opts.deferSaves
        ? Notion.createSerializedSaveQueue({
            isReady: () => opts.storageReady !== false,
            skipsIdenticalWrites: Boolean(opts.skipsIdenticalWrites),
            writeText: (text, seq) => {
                diskWrites.push(text);
                const job = { seq, text, aborted: false };
                diskWriteJobs.push(job);
                return () => { job.aborted = true; };
            },
            startWatchdog: (seq, onTimeout) => { watchdogActive = { seq, onTimeout }; },
            stopWatchdog: () => { watchdogActive = null; },
            scheduleNext: (fn) => { scheduled.push(fn); }
        })
        : null;

    const controller = Notion.createSyncController({
        getState: () => Object.assign({}, st, {
            configured: st.token.trim().length > 0 && st.databaseId.trim().length > 0
        }),
        bumpGeneration: () => { st.syncGeneration += 1; },
        setBusy: (v) => { st.busy = Boolean(v); },
        setSyncInFlight: (v) => { st.syncInFlight = Boolean(v); },
        setStatus: (msg, isErr) => { st.statusMessage = msg; st.statusIsError = Boolean(isErr); },
        setQueue: (q) => {
            st.queue = q;
            if (saver) saver.enqueue(JSON.stringify({ queue: q }, null, 2));
        },
        setQueueMemoryOnly: (q) => {
            st.queue = q;
        },
        saveQueueConfirmed: (q, cb) => {
            st.queue = q;
            if (saver) {
                saver.enqueue(JSON.stringify({ queue: q }, null, 2), cb);
            } else {
                cb(true, "");
            }
        },
        applySchema: (dbData) => {
            const inspected = Notion.inspectDatabaseSchema(dbData, st.columnNames, st.schema);
            st.schema = inspected;
            return inspected;
        },
        switchToCreatedDatabase: (newDbId) => {
            st.enabled = false;
            st.databaseId = newDbId;
            st.schema = null;
            controller.invalidateSync(false);
        },
        request: (method, reqPath, bodyObj, tokenStr, cb) => {
            const entry = { method, path: reqPath, body: bodyObj, token: tokenStr, cb, aborted: false };
            requests.push(entry);
            return () => { entry.aborted = true; };
        },
        scheduleNext: (fn) => { scheduled.push(fn); }
    });

    // Two simulated monitor widgets sharing the exact same owner
    function makeMonitorProxy() {
        return {
            setConsent(enabled) {
                if (st.enabled !== enabled) {
                    st.enabled = enabled;
                    controller.invalidateSync(false);
                }
            },
            switchDatabase(newDbId) {
                if (st.databaseId !== newDbId) {
                    st.databaseId = newDbId;
                    st.schema = null;
                    st.enabled = false;
                    controller.invalidateSync(true);
                }
            },
            changeToken(newToken) {
                if (st.token !== newToken) {
                    st.token = newToken;
                    controller.invalidateSync(true);
                }
            },
            syncQueue(manual) { controller.syncQueue(manual); },
            annotate(id, desc, conf) {
                const target = st.queue.find((it) => it && it.id === id);
                const alreadyCreated = Boolean(target && (target.pageId || target.createState === "synced"));
                st.queue = Notion.applyAnnotation(st.queue, id, desc, conf);
                if (!alreadyCreated) controller.syncQueue(false);
            }
        };
    }

    return {
        st,
        requests,
        scheduled,
        diskWrites,
        diskWriteJobs,
        saver,
        getWatchdog: () => watchdogActive,
        controller,
        monitorA: makeMonitorProxy(),
        monitorB: makeMonitorProxy()
    };
}

// --- SCENARIO 1: Multi-instance shared sync owner (consent revoke & DB switch abort globally) ---
{
    const h = createSharedHarness();
    const item = Notion.createQueueItem(25 * 60, todayMidday, "Math", "pomodoro", authDb);
    h.st.queue = [item];

    // Monitor A starts sync -> POST /pages is in flight
    h.monitorA.syncQueue(false);
    assert.strictEqual(h.requests.length, 1);
    assert.strictEqual(h.requests[0].method, "POST");
    assert.strictEqual(h.requests[0].path, "/pages");
    assert.strictEqual(h.st.syncInFlight, true);
    const genBefore = h.st.syncGeneration;

    // Monitor B revokes consent while Monitor A's POST is in flight
    h.monitorB.setConsent(false);
    assert.strictEqual(h.st.syncGeneration, genBefore + 1, "syncGeneration increments on consent revocation");
    assert.strictEqual(h.requests[0].aborted, true, "in-flight request aborted immediately");
    assert.strictEqual(h.st.syncInFlight, false, "syncInFlight cleared immediately");

    // Even if the stale callback fires late, it must NOT mutate state or issue more requests
    const queueBeforeStaleCb = JSON.stringify(h.st.queue);
    h.requests[0].cb({ ok: true, status: 200, data: { id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" }, error: "", oversized: false, uncertain: false });
    assert.strictEqual(JSON.stringify(h.st.queue), queueBeforeStaleCb, "stale callback after consent revoke does not mutate queue");
    assert.strictEqual(h.requests.length, 1, "stale callback does not issue follow-up requests");

    // Re-enable consent, start a new sync, then Monitor B switches databaseId
    const h2 = createSharedHarness();
    const item2 = Notion.createQueueItem(25 * 60, todayMidday, "Physics", "pomodoro", authDb);
    h2.st.queue = [item2];
    h2.monitorA.syncQueue(false);
    assert.strictEqual(h2.requests.length, 1);
    const genBeforeDb = h2.st.syncGeneration;
    h2.monitorB.switchDatabase(otherDb);
    assert.strictEqual(h2.st.syncGeneration, genBeforeDb + 1, "syncGeneration increments on DB change");
    assert.strictEqual(h2.st.enabled, false, "switching DB revokes sync consent");
    assert.strictEqual(h2.requests[0].aborted, true, "DB switch aborts in-flight request across monitors");
    const qSnapshot = JSON.stringify(h2.st.queue);
    h2.requests[0].cb({ ok: true, status: 200, data: { id: "bbbbbbbb-cccc-dddd-eeee-ffffffffffff" }, error: "", oversized: false, uncertain: false });
    assert.strictEqual(JSON.stringify(h2.st.queue), qSnapshot, "stale callback after DB switch does not mutate queue");
    assert.strictEqual(h2.requests.length, 1);
}

// --- SCENARIO 2: Uncertain create -> reconcile finds committed page -> adopts pageId without second POST /pages ---
{
    const h = createSharedHarness();
    const item = Notion.createQueueItem(30 * 60, todayMidday, "Coding", "pomodoro", authDb);
    const stableClientId = item.clientSessionId;
    h.st.queue = [item];

    // First attempt: POST /pages leaves with write-ahead createState = "uncertain"
    h.monitorA.syncQueue(false);
    assert.strictEqual(h.requests.length, 1);
    assert.strictEqual(h.requests[0].method, "POST");
    assert.strictEqual(h.requests[0].path, "/pages");
    assert.strictEqual(h.requests[0].body.properties["Sync ID"].rich_text[0].text.content, stableClientId);
    assert.strictEqual(h.st.queue[0].createState, "uncertain", "write-ahead marks createState uncertain before ack");

    // Ambiguous failure (network timeout / 502) where Notion may have committed the page
    h.requests[0].cb({ ok: false, status: 502, data: null, error: "Notion API error (HTTP 502)", oversized: false, uncertain: true });
    assert.strictEqual(h.st.syncInFlight, false);
    assert.strictEqual(h.st.queue[0].createState, "uncertain");
    assert.strictEqual(h.st.queue[0].syncStatus, "error");
    assert.strictEqual(h.st.queue[0].pageId, "");

    // Retry pass MUST reconcile via POST /databases/{authDb}/query BEFORE any POST /pages
    h.monitorA.syncQueue(false);
    assert.strictEqual(h.requests.length, 2);
    assert.strictEqual(h.requests[1].method, "POST");
    assert.strictEqual(h.requests[1].path, `/databases/${authDb}/query`);
    assert.strictEqual(h.requests[1].body.page_size, 5);
    assert.strictEqual(h.requests[1].body.filter.property, "Sync ID");
    assert.strictEqual(h.requests[1].body.filter.rich_text.equals, stableClientId);

    // Reconciliation finds the committed active page in authDb
    const committedPageId = "12345678-1234-4321-abcd-1234567890ab";
    h.requests[1].cb({
        ok: true,
        status: 200,
        data: {
            results: [{
                id: committedPageId,
                archived: false,
                in_trash: false,
                parent: { type: "database_id", database_id: authDb },
                properties: {
                    "Sync ID": { rich_text: [{ plain_text: stableClientId }] }
                }
            }]
        },
        error: "",
        oversized: false,
        uncertain: false
    });

    assert.strictEqual(h.st.queue.length, 1);
    assert.strictEqual(h.st.queue[0].pageId, committedPageId, "adopted committed pageId");
    assert.strictEqual(h.st.queue[0].createState, "synced");
    assert.strictEqual(h.st.queue[0].syncStatus, "synced");
    const postPagesCalls = h.requests.filter((r) => r.method === "POST" && r.path === "/pages");
    assert.strictEqual(postPagesCalls.length, 1, "NEVER issued a second POST /pages when reconciliation found the page");
}

// --- SCENARIO 3: Uncertain create -> reconcile confirms absent -> safe retry succeeds; inconclusive stops ---
{
    const h = createSharedHarness();
    const item = Notion.createQueueItem(45 * 60, todayMidday, "Math", "pomodoro", authDb);
    const stableClientId = item.clientSessionId;
    h.st.queue = [item];

    // Pass 1: POST /pages fails with timeout (uncertain)
    h.monitorA.syncQueue(false);
    h.requests[0].cb({ ok: false, status: 0, data: null, error: "Notion request timed out", oversized: false, uncertain: true });
    assert.strictEqual(h.st.queue[0].createState, "uncertain");

    // Pass 2: reconciliation returns valid 200 with zero matches -> safe retry POST /pages proceeds
    h.monitorA.syncQueue(false);
    assert.strictEqual(h.requests[1].path, `/databases/${authDb}/query`);
    h.requests[1].cb({ ok: true, status: 200, data: { results: [] }, error: "", oversized: false, uncertain: false });

    assert.strictEqual(h.requests.length, 3, "safe retry POST /pages issued after confirmed-absent query");
    assert.strictEqual(h.requests[2].method, "POST");
    assert.strictEqual(h.requests[2].path, "/pages");
    assert.strictEqual(h.requests[2].body.properties["Sync ID"].rich_text[0].text.content, stableClientId);

    const createdPageId = "22222222-3333-4444-8555-666666666666";
    h.requests[2].cb({
        ok: true,
        status: 200,
        data: { id: createdPageId, archived: false, in_trash: false, parent: { type: "database_id", database_id: authDb } },
        error: "",
        oversized: false,
        uncertain: false
    });
    assert.strictEqual(h.st.queue[0].pageId, createdPageId);
    assert.strictEqual(h.st.queue[0].createState, "synced");
    assert.strictEqual(h.st.queue[0].syncStatus, "synced");

    // Inconclusive reconciliation (query returns 500 or Sync ID column missing) must NOT retry POST /pages
    const hInc = createSharedHarness();
    const itemInc = Notion.createQueueItem(20 * 60, todayMidday, "Reading", "tracker", authDb);
    itemInc.createState = "uncertain";
    itemInc.syncStatus = "error";
    hInc.st.queue = [itemInc];
    hInc.monitorA.syncQueue(false);
    assert.strictEqual(hInc.requests[0].path, `/databases/${authDb}/query`);
    hInc.requests[0].cb({ ok: false, status: 500, data: null, error: "Server error", oversized: false, uncertain: true });
    assert.strictEqual(hInc.requests.length, 1, "inconclusive reconcile NEVER issues POST /pages");
    assert.strictEqual(hInc.st.queue[0].createState, "uncertain");
    assert.strictEqual(hInc.st.queue[0].manualRetryOnly, true);

    // Missing Sync ID column in database schema -> must NOT blindly retry POST /pages
    const dbWithoutSyncId = {
        title: [{ plain_text: "Old DB" }],
        properties: {
            Tag: { id: "p_tag", type: "select" },
            Description: { id: "title", type: "title" },
            Date: { id: "p_date", type: "date" }
        }
    };
    const hNoCol = createSharedHarness({ schema: Notion.inspectDatabaseSchema(dbWithoutSyncId) });
    const itemNoCol = Notion.createQueueItem(20 * 60, todayMidday, "Reading", "tracker", authDb);
    itemNoCol.createState = "uncertain";
    itemNoCol.syncStatus = "error";
    hNoCol.st.queue = [itemNoCol];
    hNoCol.monitorA.syncQueue(false);
    // Refreshes GET /databases/{authDb} once to check if Sync ID exists now
    assert.strictEqual(hNoCol.requests[0].method, "GET");
    assert.strictEqual(hNoCol.requests[0].path, `/databases/${authDb}`);
    hNoCol.requests[0].cb({ ok: true, status: 200, data: dbWithoutSyncId, error: "", oversized: false, uncertain: false });
    assert.strictEqual(hNoCol.requests.length, 1, "missing Sync ID column NEVER issues blind POST /pages");
    assert.strictEqual(hNoCol.st.queue[0].createState, "uncertain");
    assert.strictEqual(hNoCol.st.queue[0].manualRetryOnly, true);
    assert.ok(hNoCol.st.queue[0].lastError.includes("Sync ID"));

    // --- EDGE CASE 3: DB-A timeout -> switch to DB-B -> no reconcile & no create in DB-B ---
    const hCross = createSharedHarness();
    const itemA = Notion.createQueueItem(25 * 60, todayMidday, "Math", "pomodoro", authDb);
    hCross.st.queue = [itemA];
    hCross.monitorA.syncQueue(false);
    assert.strictEqual(hCross.requests.length, 1);
    assert.strictEqual(hCross.st.queue[0].createState, "uncertain");
    assert.strictEqual(hCross.st.queue[0].attemptedDatabaseId, authDb, "write-ahead records attemptedDatabaseId");
    hCross.requests[0].cb({ ok: false, status: 0, data: null, error: "Notion request timed out", oversized: false, uncertain: true });
    assert.strictEqual(hCross.st.queue[0].attemptedDatabaseId, authDb, "attemptedDatabaseId preserved on uncertain failure");

    // Switch destination to DB-B and re-enable consent
    hCross.monitorB.switchDatabase(otherDb);
    hCross.st.schema = inspectedFull;
    hCross.monitorB.setConsent(true);
    hCross.monitorA.syncQueue(false);
    hCross.monitorA.syncQueue(true);
    assert.strictEqual(hCross.requests.length, 1, "switching DB-A -> DB-B issues ZERO reconcile or create requests in DB-B");

    // Even if databaseId were altered on disk while attemptedDatabaseId still points to DB-A, refuse reconcile/create
    hCross.st.queue[0].databaseId = otherDb;
    assert.strictEqual(Notion.nextPendingItem(hCross.st.queue, null, otherDb, true), null, "nextPendingItem skips mismatched attemptedDatabaseId");
    // Direct controller check if item reaches reconcileUncertain with mismatched attemptedDatabaseId
    const hCrossDirect = createSharedHarness({ databaseId: otherDb });
    const badUncertain = Notion.createQueueItem(25 * 60, todayMidday, "Math", "pomodoro", otherDb);
    badUncertain.createState = "uncertain";
    badUncertain.attemptedDatabaseId = authDb;
    assert.strictEqual(Notion.nextPendingItem([badUncertain], null, otherDb, true), null);

    // --- EDGE CASE 4A: Missing Sync ID column on initial create -> refuse POST /pages & no implicit PATCH ---
    const hInitNoCol = createSharedHarness({ schema: null });
    const itemInit = Notion.createQueueItem(25 * 60, todayMidday, "Physics", "pomodoro", authDb);
    hInitNoCol.st.queue = [itemInit];
    hInitNoCol.monitorA.syncQueue(false);
    assert.strictEqual(hInitNoCol.requests.length, 1);
    assert.strictEqual(hInitNoCol.requests[0].method, "GET");
    assert.strictEqual(hInitNoCol.requests[0].path, `/databases/${authDb}`);
    hInitNoCol.requests[0].cb({ ok: true, status: 200, data: dbWithoutSyncId, error: "", oversized: false, uncertain: false });
    assert.strictEqual(hInitNoCol.requests.length, 1, "missing Sync ID on initial create issues ZERO POST /pages and ZERO PATCH /databases");
    assert.strictEqual(hInitNoCol.st.queue[0].createState, "pending", "item stays pending since no POST /pages was sent");
    assert.strictEqual(hInitNoCol.st.queue[0].manualRetryOnly, true);
    assert.strictEqual(hInitNoCol.st.queue[0].syncStatus, "error");
    assert.ok(hInitNoCol.st.queue[0].lastError.includes("Setup Database"));

    // --- EDGE CASE 4B: Reconciliation rejects archived, trashed, or wrong-parent matched pages ---
    const badMatches = [
        { id: "12345678-1234-4321-abcd-1234567890ab", archived: true, in_trash: false, parent: { type: "database_id", database_id: authDb } },
        { id: "12345678-1234-4321-abcd-1234567890ab", archived: false, in_trash: true, parent: { type: "database_id", database_id: authDb } },
        { id: "12345678-1234-4321-abcd-1234567890ab", archived: false, in_trash: false, parent: { type: "database_id", database_id: otherDb } }
    ];
    for (const badPage of badMatches) {
        const hBad = createSharedHarness();
        const itBad = Notion.createQueueItem(20 * 60, todayMidday, "Math", "pomodoro", authDb);
        itBad.createState = "uncertain";
        itBad.attemptedDatabaseId = authDb;
        itBad.syncStatus = "error";
        hBad.st.queue = [itBad];
        hBad.monitorA.syncQueue(false);
        assert.strictEqual(hBad.requests[0].path, `/databases/${authDb}/query`);
        hBad.requests[0].cb({ ok: true, status: 200, data: { results: [badPage] }, error: "", oversized: false, uncertain: false });
        assert.strictEqual(hBad.requests.length, 1, "rejected reconcile match must not issue POST /pages");
        assert.strictEqual(hBad.st.queue[0].createState, "uncertain");
        assert.strictEqual(hBad.st.queue[0].manualRetryOnly, true);
        assert.strictEqual(hBad.st.queue[0].pageId, "");
    }
}

// --- SCENARIO 4: Bounded HTTP config & oversized chunked response abort ---
{
    // Validate curl -K - config builder (secrets in stdin, rejects control chars, NUL, bad markers & path traversal)
    const badTok = Notion.buildCurlConfig("GET", "/databases/" + authDb, null, "ntn_bad\nheader = \"X-Evil: 1\"");
    assert.strictEqual(badTok.ok, false, "rejects control characters in token");
    const nulTok = Notion.buildCurlConfig("GET", "/databases/" + authDb, null, "ntn_bad\0tok");
    assert.strictEqual(nulTok.ok, false, "rejects NUL in token");
    const badMarker = Notion.buildCurlConfig("GET", "/databases/" + authDb, null, "ntn_ok", "bad\nmarker");
    assert.strictEqual(badMarker.ok, false, "rejects control characters in response marker");
    const badPath = Notion.buildCurlConfig("GET", "/databases/../secret", null, "ntn_ok");
    assert.strictEqual(badPath.ok, false, "rejects path traversal");
    const goodCfg = Notion.buildCurlConfig("POST", "/pages", { a: 'quote " and \\ slash\nline2 $(id)' }, "ntn_valid_tok", "__MKR__");
    assert.strictEqual(goodCfg.ok, true);
    assert.ok(goodCfg.configText.includes('header = "Authorization: Bearer ntn_valid_tok"'));
    assert.ok(goodCfg.configText.includes('write-out = "\\n__MKR__%{http_code}__%{exitcode}__"'));
    assert.strictEqual(goodCfg.configText.split("\n").filter((l) => l.startsWith("data-raw = ")).length, 1, "data-raw stays on a single escaped config line");
    assert.strictEqual(Notion.escapeCurlConfigString("a\0b\rc\nd\te\\f\"g"), 'ab\\rc\\nd\\te\\\\f\\"g');

    // Unit tests for parseBoundedCurlOutput
    const okParsed = Notion.parseBoundedCurlOutput('{"id":"abc"}\n__MKR__200__0__', "__MKR__", 262144, false);
    assert.strictEqual(okParsed.ok, true);
    assert.strictEqual(okParsed.data.id, "abc");
    assert.strictEqual(okParsed.uncertain, false);

    const overCollector = Notion.parseBoundedCurlOutput("", "__MKR__", 262144, true);
    assert.strictEqual(overCollector.ok, false);
    assert.strictEqual(overCollector.oversized, true);
    assert.strictEqual(overCollector.uncertain, true);

    const overExit63 = Notion.parseBoundedCurlOutput("\n__MKR__200__63__", "__MKR__", 262144, false);
    assert.strictEqual(overExit63.ok, false);
    assert.strictEqual(overExit63.oversized, true);
    assert.strictEqual(overExit63.uncertain, true);

    const overTrunc = Notion.parseBoundedCurlOutput("a".repeat(262272), "__MKR__", 262144, false);
    assert.strictEqual(overTrunc.ok, false);
    assert.strictEqual(overTrunc.oversized, true);
    assert.strictEqual(overTrunc.uncertain, true);

    const timeoutRes = Notion.parseBoundedCurlOutput("\n__MKR__000__28__", "__MKR__", 262144, false);
    assert.strictEqual(timeoutRes.ok, false);
    assert.strictEqual(timeoutRes.uncertain, true);
    assert.ok(timeoutRes.error.includes("timed out"));

    const err400 = Notion.parseBoundedCurlOutput('{"message":"bad property"}\n__MKR__400__0__', "__MKR__", 262144, false);
    assert.strictEqual(err400.ok, false);
    assert.strictEqual(err400.uncertain, false, "400 is a definite rejection");

    // Oversized POST /pages response marks item uncertain and never blindly duplicates
    const hOver = createSharedHarness();
    const itemOver = Notion.createQueueItem(25 * 60, todayMidday, "Math", "pomodoro", authDb);
    hOver.st.queue = [itemOver];
    hOver.monitorA.syncQueue(false);
    hOver.requests[0].cb(overTrunc);
    assert.strictEqual(hOver.st.queue[0].createState, "uncertain");
    assert.strictEqual(hOver.st.queue[0].syncStatus, "error");
    assert.ok(hOver.st.queue[0].lastError.includes("size limit"));
}

// --- SCENARIO 5: Post-create annotations stay strictly local and NEVER issue PATCH /pages/{id} ---
{
    const h = createSharedHarness();
    const item = Notion.createQueueItem(25 * 60, todayMidday, "Physics", "pomodoro", authDb);
    h.st.queue = [item];

    // Create page in Notion
    h.monitorA.syncQueue(false);
    assert.strictEqual(h.requests.length, 1);
    const createdPageId = "33333333-4444-4555-8666-777777777777";
    h.requests[0].cb({
        ok: true,
        status: 200,
        data: { id: createdPageId, archived: false, in_trash: false, parent: { type: "database_id", database_id: authDb } },
        error: "",
        oversized: false,
        uncertain: false
    });
    assert.strictEqual(h.st.queue[0].createState, "synced");
    assert.strictEqual(h.st.queue[0].syncStatus, "synced");
    assert.strictEqual(h.st.queue[0].pageId, createdPageId);

    // User annotates AFTER create -> saved strictly locally, ZERO PATCH /pages/{id}
    h.monitorB.annotate(item.id, "Kinematics & momentum", "Confident");
    assert.strictEqual(h.st.queue.length, 1);
    assert.strictEqual(h.st.queue[0].annotated, true);
    assert.strictEqual(h.st.queue[0].annotationLocalOnly, true);
    assert.strictEqual(h.st.queue[0].syncStatus, "synced");
    assert.strictEqual(h.st.queue[0].createState, "synced");
    assert.strictEqual(h.st.queue[0].description, "Kinematics & momentum");
    assert.strictEqual(h.st.queue[0].confidence, "Confident");
    assert.strictEqual(h.requests.length, 1, "post-create annotation issued ZERO HTTP requests");

    // Even manual syncQueue(true) must NEVER issue PATCH /pages/{id}
    h.monitorA.syncQueue(true);
    assert.strictEqual(h.requests.length, 1, "manual syncQueue(true) never patches synced pages");
    assert.strictEqual(h.requests.some((r) => r.method === "PATCH" && r.path.startsWith("/pages/")), false);

    // Annotating WHILE POST /pages is in flight also keeps the post-hoc note local (no PATCH)
    const hRace = createSharedHarness();
    const itemRace = Notion.createQueueItem(25 * 60, todayMidday, "Math", "pomodoro", authDb);
    hRace.st.queue = [itemRace];
    hRace.monitorA.syncQueue(false);
    // User annotates while create (without annotation) is in flight
    hRace.st.queue = Notion.applyAnnotation(hRace.st.queue, itemRace.id, "In-flight note", "Getting There");
    hRace.requests[0].cb({
        ok: true,
        status: 200,
        data: { id: "44444444-5555-4666-8777-888888888888", archived: false, in_trash: false, parent: { type: "database_id", database_id: authDb } },
        error: "",
        oversized: false,
        uncertain: false
    });
    assert.strictEqual(hRace.st.queue.length, 1);
    assert.strictEqual(hRace.st.queue[0].syncStatus, "synced");
    assert.strictEqual(hRace.st.queue[0].annotationLocalOnly, true);
    assert.strictEqual(hRace.st.queue[0].description, "In-flight note");
    assert.strictEqual(hRace.requests.length, 1, "in-flight annotation does NOT trigger PATCH /pages/{id}");
}

// --- SCENARIO 6: Confirmed Write-Ahead Persistence Before POST /pages ---
{
    // 6A: POST /pages is NOT called while write-ahead save is pending; IS called only after save confirms ok === true
    const h = createSharedHarness(null, { deferSaves: true });
    const item = Notion.createQueueItem(25 * 60, todayMidday, "Math", "pomodoro", authDb);
    h.st.queue = [item];

    h.monitorA.syncQueue(false);
    assert.strictEqual(h.diskWrites.length, 1, "write-ahead disk write started");
    const persistedBeforePost = JSON.parse(h.diskWrites[0]).queue[0];
    assert.strictEqual(persistedBeforePost.createState, "uncertain");
    assert.strictEqual(persistedBeforePost.attemptedDatabaseId, authDb);
    assert.strictEqual(persistedBeforePost.clientSessionId, item.clientSessionId);
    assert.strictEqual(h.requests.length, 0, "POST /pages MUST NOT fire before disk save confirms");
    assert.strictEqual(h.st.syncInFlight, true);

    // Confirm disk write -> NOW POST /pages is dispatched
    h.saver.onWriteSucceeded();
    assert.strictEqual(h.requests.length, 1, "POST /pages fires once write-ahead save confirms ok === true");
    assert.strictEqual(h.requests[0].method, "POST");
    assert.strictEqual(h.requests[0].path, "/pages");
    h.requests[0].cb({
        ok: true,
        status: 200,
        data: { id: "55555555-6666-4777-8888-999999999999", archived: false, in_trash: false, parent: { type: "database_id", database_id: authDb } },
        error: "",
        oversized: false,
        uncertain: false
    });
    assert.strictEqual(h.st.queue[0].syncStatus, "synced");

    // 6B: Write-ahead save failure (ok === false) aborts before POST /pages, reverts to pending, releases sync lock
    const hFail = createSharedHarness(null, { deferSaves: true });
    const itemFail = Notion.createQueueItem(25 * 60, todayMidday, "Physics", "pomodoro", authDb);
    hFail.st.queue = [itemFail];
    hFail.monitorA.syncQueue(false);
    assert.strictEqual(hFail.diskWrites.length, 1);
    assert.strictEqual(hFail.requests.length, 0);
    hFail.saver.onWriteFailed("ENOSPC");
    assert.strictEqual(hFail.requests.length, 0, "save failure issues ZERO HTTP requests");
    assert.strictEqual(hFail.st.queue[0].createState, "pending", "unpersisted uncertain transition reverted to pending");
    assert.strictEqual(hFail.st.queue[0].attemptedDatabaseId, "", "attemptedDatabaseId cleared since POST /pages was never sent");
    assert.strictEqual(hFail.st.queue[0].syncStatus, "error");
    assert.ok(hFail.st.queue[0].lastError.includes("Could not save local sync state"));
    assert.strictEqual(hFail.st.syncInFlight, false, "sync lock released cleanly on save failure");

    // Also verify watchdog timeout releases lock cleanly without issuing POST /pages
    const hWd = createSharedHarness(null, { deferSaves: true });
    const itemWd = Notion.createQueueItem(25 * 60, todayMidday, "Coding", "pomodoro", authDb);
    hWd.st.queue = [itemWd];
    hWd.monitorA.syncQueue(false);
    assert.ok(hWd.getWatchdog(), "save watchdog armed");
    hWd.getWatchdog().onTimeout();
    assert.strictEqual(hWd.requests.length, 0, "watchdog timeout never calls POST /pages");
    assert.strictEqual(hWd.st.queue[0].createState, "pending");
    assert.strictEqual(hWd.st.queue[0].attemptedDatabaseId, "");
    assert.strictEqual(hWd.st.syncInFlight, false, "sync lock released cleanly on save watchdog timeout");

    // 6C: Consent revocation OR DB switch while write-ahead save is in flight prevents POST /pages even after ok === true
    const hRevoke = createSharedHarness(null, { deferSaves: true });
    const itemRevoke = Notion.createQueueItem(25 * 60, todayMidday, "Math", "pomodoro", authDb);
    hRevoke.st.queue = [itemRevoke];
    hRevoke.monitorA.syncQueue(false);
    assert.strictEqual(hRevoke.diskWrites.length, 1);
    assert.strictEqual(hRevoke.requests.length, 0);
    hRevoke.monitorB.setConsent(false);
    assert.strictEqual(hRevoke.st.syncInFlight, false);
    hRevoke.saver.onWriteSucceeded();
    assert.strictEqual(hRevoke.requests.length, 0, "revoking consent mid-save blocks POST /pages after save confirms");

    const hSwitch = createSharedHarness(null, { deferSaves: true });
    const itemSwitch = Notion.createQueueItem(25 * 60, todayMidday, "Math", "pomodoro", authDb);
    hSwitch.st.queue = [itemSwitch];
    hSwitch.monitorA.syncQueue(false);
    hSwitch.monitorB.switchDatabase(otherDb);
    hSwitch.saver.onWriteSucceeded();
    assert.strictEqual(hSwitch.requests.length, 0, "switching DB mid-save blocks POST /pages after save confirms");

    // 6D: Overlapping queue saves NEVER let an earlier save completion prematurely trigger POST /pages
    const hOverlap = createSharedHarness(null, { deferSaves: true });
    const itemOverlap = Notion.createQueueItem(25 * 60, todayMidday, "Reading", "pomodoro", authDb);
    hOverlap.st.queue = [itemOverlap];
    // Earlier save A (e.g. from enqueueSession writing createState: "pending") is still in flight
    hOverlap.saver.enqueue(JSON.stringify({ queue: hOverlap.st.queue }, null, 2));
    assert.strictEqual(hOverlap.diskWrites.length, 1);
    assert.strictEqual(JSON.parse(hOverlap.diskWrites[0]).queue[0].createState, "pending");

    // Now syncQueue starts write-ahead save B (createState: "uncertain") while save A is still in flight
    hOverlap.monitorA.syncQueue(false);
    assert.strictEqual(hOverlap.diskWrites.length, 1, "save B waits for save A to finish (serialized)");
    assert.strictEqual(hOverlap.requests.length, 0);

    // Save A completes -> MUST NOT trigger POST /pages; instead starts save B
    hOverlap.saver.onWriteSucceeded();
    assert.strictEqual(hOverlap.requests.length, 0, "earlier save A completion MUST NOT prematurely trigger POST /pages");
    assert.strictEqual(hOverlap.diskWrites.length, 2, "save B starts only after save A finishes");
    assert.strictEqual(JSON.parse(hOverlap.diskWrites[1]).queue[0].createState, "uncertain");
    assert.strictEqual(JSON.parse(hOverlap.diskWrites[1]).queue[0].attemptedDatabaseId, authDb);

    // Save B completes -> NOW POST /pages is safely dispatched
    hOverlap.saver.onWriteSucceeded();
    assert.strictEqual(hOverlap.requests.length, 1, "POST /pages fires only after write-ahead save B confirms");
    assert.strictEqual(hOverlap.requests[0].method, "POST");
    assert.strictEqual(hOverlap.requests[0].path, "/pages");

    // 6E: Identical-text edge case (when transport skips identical writes): confirms asynchronously without wedging
    const hIdent = createSharedHarness(null, { deferSaves: true, skipsIdenticalWrites: true });
    const itemIdent = Notion.createQueueItem(25 * 60, todayMidday, "Math", "pomodoro", authDb);
    itemIdent.createState = "uncertain";
    itemIdent.attemptedDatabaseId = authDb;
    hIdent.st.queue = [itemIdent];
    // Simulate that this exact JSON is already confirmed on disk
    hIdent.saver.markLoadedText(JSON.stringify({ queue: hIdent.st.queue }, null, 2));
    let identConfirmed = false;
    hIdent.saver.enqueue(JSON.stringify({ queue: hIdent.st.queue }, null, 2), (ok) => { identConfirmed = ok; });
    assert.strictEqual(hIdent.diskWrites.length, 0, "identical text avoids no-op FileView.setText");
    assert.strictEqual(hIdent.scheduled.length, 1);
    hIdent.scheduled.shift()();
    assert.strictEqual(identConfirmed, true, "identical already-confirmed text confirms asynchronously");

    // 6F: Real atomic fsync transport (skipsIdenticalWrites: false) ALWAYS writes & confirms on disk
    const hAlwaysWrite = createSharedHarness(null, { deferSaves: true, skipsIdenticalWrites: false });
    hAlwaysWrite.saver.markLoadedText('{"queue":[]}');
    let alwaysConfirmed = false;
    hAlwaysWrite.saver.enqueue('{"queue":[]}', (ok) => { alwaysConfirmed = ok; });
    assert.strictEqual(hAlwaysWrite.diskWrites.length, 1, "atomic fsync writer writes even identical text to confirm disk writability");
    hAlwaysWrite.saver.onWriteSucceeded(hAlwaysWrite.diskWriteJobs[0].seq);
    assert.strictEqual(alwaysConfirmed, true);
}

// --- SCENARIO 7: Deep API, Sequence-Bound Save, Reconciliation & Setup Hardening ---
{
    // 7A: Stale completion from timed-out Write #1 MUST NOT falsely confirm Write #2 or fire POST /pages
    const hStale = createSharedHarness(null, { deferSaves: true });
    const itemStale = Notion.createQueueItem(25 * 60, todayMidday, "Math", "pomodoro", authDb);
    hStale.st.queue = [itemStale];
    // Write #1: enqueueSession pending write starts and hangs past watchdog
    hStale.saver.enqueue(JSON.stringify({ queue: hStale.st.queue }, null, 2));
    assert.strictEqual(hStale.diskWriteJobs.length, 1);
    const seq1 = hStale.diskWriteJobs[0].seq;
    hStale.getWatchdog().onTimeout();
    assert.strictEqual(hStale.diskWriteJobs[0].aborted, true, "watchdog timeout aborts stalled Write #1 process");

    // Write #2: syncQueue write-ahead save ("uncertain") starts
    hStale.monitorA.syncQueue(false);
    assert.strictEqual(hStale.diskWriteJobs.length, 2);
    const seq2 = hStale.diskWriteJobs[1].seq;
    assert.notStrictEqual(seq1, seq2);
    assert.strictEqual(hStale.requests.length, 0);

    // Delayed completion of Write #1 arrives while Write #2 is in flight -> MUST BE IGNORED
    hStale.saver.onWriteSucceeded(seq1);
    assert.strictEqual(hStale.requests.length, 0, "stale seq1 completion MUST NOT confirm Write #2 or fire POST /pages");

    // Only seq2 completion unlocks POST /pages
    hStale.saver.onWriteSucceeded(seq2);
    assert.strictEqual(hStale.requests.length, 1, "seq2 completion unlocks POST /pages");
    assert.strictEqual(hStale.requests[0].method, "POST");
    assert.strictEqual(hStale.requests[0].path, "/pages");

    // 7B: Reconciliation rejects missing Sync ID property & rejects has_more:true empty results; recovers on 400 rename
    const missingPropRes = Notion.evaluateReconcileResponse({
        ok: true,
        status: 200,
        oversized: false,
        data: {
            results: [{
                id: "12345678-1234-4321-abcd-1234567890ab",
                archived: false,
                in_trash: false,
                parent: { type: "database_id", database_id: authDb },
                properties: {}
            }]
        }
    }, authDb, "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", "Sync ID");
    assert.strictEqual(missingPropRes.outcome, "inconclusive", "missing Sync ID property must not be treated as found");

    const partialEmptyRes = Notion.evaluateReconcileResponse({
        ok: true,
        status: 200,
        oversized: false,
        data: { results: [], has_more: true }
    }, authDb, "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", "Sync ID");
    assert.strictEqual(partialEmptyRes.outcome, "inconclusive", "has_more:true with empty results must not conclude absent");

    // Renamed Sync ID column -> 400 on query refreshes schema via cached property ID and finds committed page
    const hRename = createSharedHarness();
    const itemRen = Notion.createQueueItem(25 * 60, todayMidday, "Math", "pomodoro", authDb);
    itemRen.createState = "uncertain";
    itemRen.attemptedDatabaseId = authDb;
    itemRen.syncStatus = "error";
    hRename.st.queue = [itemRen];
    hRename.monitorA.syncQueue(false);
    assert.strictEqual(hRename.requests[0].path, `/databases/${authDb}/query`);
    hRename.requests[0].cb({ ok: false, status: 400, data: { message: "Could not find property Sync ID" }, error: "bad prop", oversized: false, uncertain: false });
    assert.strictEqual(hRename.requests.length, 2, "400 during reconcile refreshes database schema once");
    assert.strictEqual(hRename.requests[1].method, "GET");
    assert.strictEqual(hRename.requests[1].path, `/databases/${authDb}`);
    hRename.requests[1].cb({ ok: true, status: 200, data: modifiedDb, error: "", oversized: false, uncertain: false });
    assert.strictEqual(hRename.requests.length, 3, "re-queries with renamed Sync ID column");
    assert.strictEqual(hRename.requests[2].body.filter.property, "Session Key");
    const renPageId = "99999999-1111-4222-8333-444444444444";
    hRename.requests[2].cb({
        ok: true,
        status: 200,
        data: {
            results: [{
                id: renPageId,
                archived: false,
                in_trash: false,
                parent: { type: "database_id", database_id: authDb },
                properties: { "Session Key": { rich_text: [{ plain_text: itemRen.clientSessionId }] } }
            }],
            has_more: false
        },
        error: "",
        oversized: false,
        uncertain: false
    });
    assert.strictEqual(hRename.st.queue[0].pageId, renPageId);
    assert.strictEqual(hRename.st.queue[0].syncStatus, "synced");

    // 7C: Schema cleared while saveQueueConfirmed is in flight -> refuses POST /pages (never omits Sync ID)
    const hDrift = createSharedHarness(null, { deferSaves: true });
    const itemDrift = Notion.createQueueItem(25 * 60, todayMidday, "Math", "pomodoro", authDb);
    hDrift.st.queue = [itemDrift];
    hDrift.monitorA.syncQueue(false);
    assert.strictEqual(hDrift.diskWriteJobs.length, 1);
    hDrift.st.schema = null;
    hDrift.saver.onWriteSucceeded(hDrift.diskWriteJobs[0].seq);
    assert.strictEqual(hDrift.requests.length, 0, "refuses POST /pages if Sync ID schema disappeared before dispatch");
    assert.strictEqual(hDrift.st.queue[0].syncStatus, "error");
    assert.strictEqual(hDrift.st.queue[0].manualRetryOnly, true);

    // 7D: POST /pages returning wrong parent or archived page -> kept uncertain, never falsely marked synced
    const hBadCreate = createSharedHarness();
    const itemBadCreate = Notion.createQueueItem(25 * 60, todayMidday, "Math", "pomodoro", authDb);
    hBadCreate.st.queue = [itemBadCreate];
    hBadCreate.monitorA.syncQueue(false);
    hBadCreate.requests[0].cb({
        ok: true,
        status: 200,
        data: { id: "66666666-7777-4888-8999-000000000000", archived: false, in_trash: false, parent: { type: "database_id", database_id: otherDb } },
        error: "",
        oversized: false,
        uncertain: false
    });
    assert.strictEqual(hBadCreate.st.queue[0].pageId, "", "wrong-parent POST /pages response is rejected");
    assert.strictEqual(hBadCreate.st.queue[0].createState, "uncertain");
    assert.strictEqual(hBadCreate.st.queue[0].manualRetryOnly, true);

    // 7E: setupColumns validates created DB id/url and tracks tip PATCH abort handle
    const createdInputs = [];
    const hSetup = createSharedHarness({ databaseId: authDb, enabled: true });
    const setupCtrl = Notion.createSyncController({
        getState: () => Object.assign({}, hSetup.st, { configured: true }),
        bumpGeneration: () => { hSetup.st.syncGeneration += 1; },
        setBusy: (v) => { hSetup.st.busy = Boolean(v); },
        setSyncInFlight: (v) => { hSetup.st.syncInFlight = Boolean(v); },
        setStatus: (msg, isErr) => { hSetup.st.statusMessage = msg; hSetup.st.statusIsError = Boolean(isErr); },
        setQueue: (q) => { hSetup.st.queue = q; },
        applySchema: (d) => Notion.inspectDatabaseSchema(d, hSetup.st.columnNames, null),
        switchToCreatedDatabase: (id, inp) => {
            createdInputs.push({ id, inp });
            hSetup.st.enabled = false;
            hSetup.st.databaseId = id;
            hSetup.st.schema = null;
            setupCtrl.invalidateSync(false);
        },
        request: (method, reqPath, bodyObj, tokenStr, cb) => {
            const entry = { method, path: reqPath, body: bodyObj, token: tokenStr, cb, aborted: false };
            hSetup.requests.push(entry);
            return () => { entry.aborted = true; };
        },
        scheduleNext: (fn) => fn()
    });
    setupCtrl.setupColumns(["Math"], () => "#3b82f6");
    // Page-not-database response triggers POST /databases
    hSetup.requests[0].cb({ ok: false, status: 400, data: { message: "Provided ID is a page, not a database." }, error: "is a page, not a database", oversized: false, uncertain: false });
    assert.strictEqual(hSetup.requests[1].method, "POST");
    assert.strictEqual(hSetup.requests[1].path, "/databases");
    // Return mismatched URL containing otherDb while id is createdDbId -> safeInput MUST ignore mismatched URL!
    const createdDbId = "77777777-8888-4999-8aaa-bbbbbbbbbbbb";
    hSetup.requests[1].cb({
        ok: true,
        status: 200,
        data: {
            id: createdDbId,
            url: "https://www.notion.so/wrong-" + otherDb.replace(/-/g, ""),
            title: [{ plain_text: "Study Tracker" }],
            properties: fullDb.properties
        },
        error: "",
        oversized: false,
        uncertain: false
    });
    assert.strictEqual(createdInputs.length, 1);
    assert.strictEqual(createdInputs[0].id, createdDbId);
    assert.strictEqual(createdInputs[0].inp, createdDbId, "mismatched cRes.data.url UUID is discarded in favor of validated DB ID");
    assert.strictEqual(hSetup.requests.length, 3);
    assert.strictEqual(hSetup.requests[2].method, "PATCH");
    assert.strictEqual(hSetup.requests[2].path, `/blocks/${authDb}/children`);
    setupCtrl.invalidateSync(true);
    assert.strictEqual(hSetup.requests[2].aborted, true, "best-effort tip PATCH is tracked and aborted on invalidation/teardown");

    // 7F: Token whitespace, request size cap, 100-tag cap, and attemptedDatabaseId normalization
    assert.strictEqual(Notion.buildCurlConfig("GET", "/databases/" + authDb, null, "ntn_has space").ok, false, "rejects whitespace in token");
    assert.strictEqual(Notion.buildCurlConfig("POST", "/pages", { big: "x".repeat(Notion.MAX_REQUEST_BYTES + 10) }, "ntn_valid_tok").ok, false, "rejects oversized request payload");
    const manyTags = Array.from({ length: 150 }, (_, i) => "Tag_" + i);
    const tagColDef = Notion.buildColumnDefinition("tag", manyTags, () => "#3b82f6", "Date");
    assert.strictEqual(tagColDef.select.options.length, Notion.MAX_SEED_TAG_OPTIONS, "caps seedTags select options at Notion limit");
    const normStalePending = Notion.normalizeQueue([{
        id: "stale_p",
        databaseId: authDb,
        attemptedDatabaseId: authDb,
        createState: "pending",
        syncStatus: "pending_create",
        tag: "Math",
        durationSeconds: 1500
    }]);
    assert.strictEqual(normStalePending[0].createState, "uncertain", "non-empty attemptedDatabaseId without pageId always normalizes to uncertain");
}

// =========================================================================
// 13. STATIC SECURITY & ARCHITECTURE AUDIT ASSERTIONS
// =========================================================================
assert.ok(qmldirTxt.includes("singleton NotionSyncService 1.0 NotionSyncService.qml"), "qmldir registers NotionSyncService singleton");
assert.ok(/^pragma Singleton/m.test(serviceQml), "NotionSyncService.qml declares pragma Singleton");
assert.ok(!/XMLHttpRequest/.test(barQml) && !/XMLHttpRequest/.test(serviceQml), "No unbounded XMLHttpRequest remains");
assert.ok(!/notionRetryTimer|notionConfigFile|notionTargetGeneration|notionSyncInFlight/.test(barQml), "No per-widget Notion sync state/timers remain in BarWidget.qml");
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
assert.ok(!/PATCH.*\/pages\//.test(stripComments(barQml)) && !/PATCH.*\/pages\//.test(stripComments(serviceQml)) && !/PATCH.*\/pages\//.test(stripComments(notionCode)), "No PATCH /pages/{id} paths remain anywhere");
assert.ok(!/\bTextField\s*\{/.test(notionTabQml), "No raw TextField in NotionTab.qml");
assert.ok(!/\bTextField\s*\{/.test(colorPickerQml), "No raw TextField in ColorPicker.qml");
assert.ok(!/\bTextField\s*\{/.test(tagMenuQml), "No raw TextField in TagMenu.qml");
assert.ok(notionTabQml.includes("NotionSyncService"), "NotionTab.qml binds to shared NotionSyncService");
assert.ok(panelQml.includes("NotionSyncService"), "Panel.qml reads Notion counts from shared NotionSyncService");
// Multi-monitor data.json write race guard: BarWidget only mirrors in memory; NotionSyncService is the sole writer
const mirrorHandler = barQml.match(/function onHistoryAnnotationApplied[\s\S]*?\n    \}/);
assert.ok(mirrorHandler && !mirrorHandler[0].includes("saveToDisk"), "BarWidget.onHistoryAnnotationApplied is read-only (never calls saveToDisk)");
assert.ok(serviceQml.includes("id: historyDataFile") && serviceQml.includes("_flushHistoryPatches"), "NotionSyncService centralizes data.json annotation writes");

// Every Text element in NotionTab.qml must declare textFormat: Text.PlainText
{
    const ntLines = notionTabQml.split("\n");
    for (let i = 0; i < ntLines.length; i++) {
        if (/\bText\s*\{/.test(ntLines[i])) {
            const block = ntLines.slice(i, i + 18).join("\n");
            assert.ok(/textFormat:\s*Text\.PlainText/.test(block), `NotionTab.qml:${i + 1} Text missing Text.PlainText`);
        }
    }
}

// =========================================================================
// 14. LIVE SUBPROCESS TEST: REAL CURL PIPELINE BOUNDED CHUNKED RESPONSE
// =========================================================================
async function runRealCurlPipelineTests() {
    const httpPipeMatch = serviceQml.match(/readonly property string httpPipelineCmd:\s*([\s\S]*?)\n\n\s*\/\/ Constant POSIX sh atomic/);
    assert.ok(httpPipeMatch, "httpPipelineCmd found in NotionSyncService.qml");
    const httpPipeCmd = vm.runInNewContext(httpPipeMatch[1]);
    assert.ok(httpPipeCmd.startsWith("curl -q "), "curl disables ~/.curlrc via -q as its first flag");
    assert.ok(httpPipeCmd.includes("--proto =https") && httpPipeCmd.includes("--max-redirs 0") && httpPipeCmd.includes("-K -") && httpPipeCmd.includes("head -c"));

    // Verify atomicQueueWriteCmd via real subprocess execution (0600 mode, fsync, atomic replace, and failure exit code)
    const atomicWriteMatch = serviceQml.match(/readonly property string atomicQueueWriteCmd:\s*([\s\S]*?)\n\n\s*Process \{/);
    assert.ok(atomicWriteMatch, "atomicQueueWriteCmd found in NotionSyncService.qml");
    const atomicWriteCmd = vm.runInNewContext(atomicWriteMatch[1]);
    assert.ok(atomicWriteCmd.includes("umask 077") && atomicWriteCmd.includes("conv=fsync") && atomicWriteCmd.includes("chmod 600") && atomicWriteCmd.includes("mv -f"));
    const writeTmp = fs.mkdtempSync(path.join(os.tmpdir(), "study-tracker-atomic-"));
    try {
        const qFile = path.join(writeTmp, "notion-queue.json");
        const bigQueuePayload = JSON.stringify({
            queue: Array.from({ length: 120 }, (_, i) => ({ id: "nq_" + i, desc: "Note 🎯 " + "x".repeat(800) }))
        }, null, 2);
        execFileSync("timeout", ["-k", "1", "5s", "sh", "-c", atomicWriteCmd, "sh", qFile], { input: bigQueuePayload });
        assert.strictEqual(fs.statSync(qFile).mode & 0o777, 0o600, "atomic queue write enforces 0600 permissions");
        assert.strictEqual(fs.readFileSync(qFile, "utf8"), bigQueuePayload, "atomic queue write preserves large UTF-8 payload verbatim");
        assert.strictEqual(fs.readdirSync(writeTmp).length, 1, "no temporary files left behind after atomic rename");

        // Failure case: read-only directory must exit non-zero and preserve existing file untouched
        fs.chmodSync(writeTmp, 0o500);
        let writeFailed = false;
        try {
            execFileSync("timeout", ["-k", "1", "5s", "sh", "-c", atomicWriteCmd, "sh", qFile], { input: '{"queue":[]}', stdio: "pipe" });
        } catch (e) {
            writeFailed = (e.status !== 0);
        } finally {
            fs.chmodSync(writeTmp, 0o700);
        }
        assert.strictEqual(writeFailed, true, "atomic queue write exits non-zero when directory is unwritable");
        assert.strictEqual(fs.readFileSync(qFile, "utf8"), bigQueuePayload, "failed atomic write preserves previous queue file intact");
    } finally {
        fs.rmSync(writeTmp, { recursive: true, force: true });
    }

    // Adapt only protocol/socket flags for local Unix-socket test while preserving exact -K - and head -c logic
    const sockPath = path.join(os.tmpdir(), "study-tracker-curl-" + process.pid + "-" + Date.now() + ".sock");
    try { fs.unlinkSync(sockPath); } catch (e) {}

    const server = http.createServer((req, res) => {
        let body = "";
        req.on("data", (c) => { body += c; });
        req.on("end", () => {
            if (req.url === "/v1/oversized-chunked") {
                // Chunked transfer encoding WITHOUT Content-Length (bypasses curl --max-filesize!)
                res.writeHead(200, { "Content-Type": "application/json", "Transfer-Encoding": "chunked" });
                const chunk = "A".repeat(65536);
                let sent = 0;
                const push = () => {
                    if (sent >= 32 || res.destroyed) {
                        try { res.end(); } catch (e) {}
                        return;
                    }
                    sent++;
                    if (res.write(chunk)) setImmediate(push);
                    else res.once("drain", push);
                };
                push();
                return;
            }
            if (req.url === "/v1/echo") {
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify({
                    method: req.method,
                    auth: req.headers.authorization,
                    body: JSON.parse(body)
                }));
                return;
            }
            res.writeHead(404, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ message: "Not found" }));
        });
    });

    await new Promise((resolve) => server.listen(sockPath, resolve));
    try {
        // Test A: Real chunked 2 MB response without Content-Length is hard-capped & aborted cleanly
        const localCmd = `curl -sS --no-buffer --noproxy "*" --unix-socket "$3" --max-redirs 0 --connect-timeout 5 --max-time 5 --max-filesize "$1" -K - 2>/dev/null | head -c "$2"`;
        const markerOver = Notion.makeResponseMarker();
        const cfgOver = [
            'url = "http://localhost/v1/oversized-chunked"',
            'request = "POST"',
            'header = "Authorization: Bearer ntn_test_tok"',
            'write-out = "\\n' + markerOver + '%{http_code}__%{exitcode}__"'
        ].join("\n") + "\n";

        const overOut = await new Promise((resolve, reject) => {
            const p = spawn("timeout", ["-k", "1", "5s", "sh", "-c", localCmd, "sh", String(Notion.MAX_RESPONSE_BYTES), String(Notion.MAX_STREAM_BYTES), sockPath]);
            let buf = "";
            let bytes = 0;
            let aborted = false;
            p.stdout.on("data", (d) => {
                bytes += d.length;
                if (bytes > Notion.MAX_STREAM_BYTES) {
                    aborted = true;
                    p.kill();
                    return;
                }
                buf += d.toString("utf8");
            });
            p.on("error", reject);
            p.on("close", () => resolve({ buf, bytes, aborted }));
            p.stdin.end(cfgOver);
        });

        assert.ok(overOut.bytes <= Notion.MAX_STREAM_BYTES, "stream collector never exceeded MAX_STREAM_BYTES");
        const parsedOver = Notion.parseBoundedCurlOutput(overOut.buf, markerOver, Notion.MAX_RESPONSE_BYTES, overOut.aborted);
        assert.strictEqual(parsedOver.ok, false);
        assert.strictEqual(parsedOver.oversized, true, "chunked 2 MB response without Content-Length detected as oversized");
        assert.strictEqual(parsedOver.uncertain, true);

        // Test B: Valid JSON with quotes, backslashes, newlines, $(id), and UTF-8 emoji round-trips losslessly through curl -K -
        const markerEcho = Notion.makeResponseMarker();
        const hostileDesc = 'Note "quoted" \\ slash\nline2 $(id) `uname` 🎯';
        const rawCfg = Notion.buildCurlConfig("POST", "/echo", { desc: hostileDesc }, "ntn_test_secret", markerEcho);
        assert.strictEqual(rawCfg.ok, true);
        const localEchoCfg = rawCfg.configText.replace("https://api.notion.com/v1", "http://localhost/v1");

        const echoOut = await new Promise((resolve, reject) => {
            const p = spawn("timeout", ["-k", "1", "5s", "sh", "-c", localCmd, "sh", String(Notion.MAX_RESPONSE_BYTES), String(Notion.MAX_STREAM_BYTES), sockPath]);
            let buf = "";
            p.stdout.on("data", (d) => { buf += d.toString("utf8"); });
            p.on("error", reject);
            p.on("close", () => resolve(buf));
            p.stdin.end(localEchoCfg);
        });

        const parsedEcho = Notion.parseBoundedCurlOutput(echoOut, markerEcho, Notion.MAX_RESPONSE_BYTES, false);
        assert.strictEqual(parsedEcho.ok, true);
        assert.strictEqual(parsedEcho.status, 200);
        assert.strictEqual(parsedEcho.data.auth, "Bearer ntn_test_secret");
        assert.strictEqual(parsedEcho.data.body.desc, hostileDesc, "payload with quotes, backslashes, newlines, and $(id) round-trips verbatim without shell expansion");
    } finally {
        await new Promise((resolve) => server.close(resolve));
        try { fs.unlinkSync(sockPath); } catch (e) {}
    }
}

runRealCurlPipelineTests().then(() => {
    console.log("All Model.js, Notion.js, sync controller, reconciliation, and bounded HTTP tests passed.");
}).catch((err) => {
    console.error(err);
    process.exit(1);
});
