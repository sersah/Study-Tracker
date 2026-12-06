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
const storeQml = fs.readFileSync(__dirname + "/StudyTrackerStore.qml", "utf8");
const serviceQml = fs.readFileSync(__dirname + "/NotionSyncService.qml", "utf8");
const notionTabQml = fs.readFileSync(__dirname + "/NotionTab.qml", "utf8");
const panelQml = fs.readFileSync(__dirname + "/Panel.qml", "utf8");
const statsTabQml = fs.readFileSync(__dirname + "/StatsTab.qml", "utf8");
const colorPickerQml = fs.readFileSync(__dirname + "/ColorPicker.qml", "utf8");
const tagMenuQml = fs.readFileSync(__dirname + "/TagMenu.qml", "utf8");
const segmentedQml = fs.readFileSync(__dirname + "/Segmented.qml", "utf8");
const boundedFieldQml = fs.readFileSync(__dirname + "/BoundedTextField.qml", "utf8");
const qmldirTxt = fs.readFileSync(__dirname + "/qmldir", "utf8");

assert.ok(!barQml.includes("id: ensureDir"), "ensureDir moved out of BarWidget.qml into StudyTrackerStore.qml");
const storeCmdMatch = storeQml.match(/id:\s*ensureDir[\s\S]*?"sh",\s*"-c",\s*\n\s*"((?:[^"\\]|\\.)*)"/);
assert.ok(storeCmdMatch, "ensureDir shell command found in StudyTrackerStore.qml");
const storeShellCmd = JSON.parse(`"${storeCmdMatch[1]}"`);

const svcCmdMatch = serviceQml.match(/id:\s*ensureStorageProc[\s\S]*?"sh",\s*"-c",\s*\n\s*"((?:[^"\\]|\\.)*)"/);
assert.ok(svcCmdMatch, "ensureStorageProc shell command found in NotionSyncService.qml");
const svcShellCmd = JSON.parse(`"${svcCmdMatch[1]}"`);

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "study-tracker-test-"));
try {
    const freshDir = path.join(tmpRoot, "fresh", "study-tracker");
    const freshData = path.join(freshDir, "data.json");
    const freshNotion = path.join(freshDir, "notion.json");
    const freshQueue = path.join(freshDir, "notion-queue.json");
    execFileSync("sh", ["-c", `umask 022; ${storeShellCmd}`, "sh", freshDir, freshData]);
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
    execFileSync("sh", ["-c", `umask 022; ${storeShellCmd}`, "sh", existingDir, existingData]);
    execFileSync("sh", ["-c", `umask 022; ${svcShellCmd}`, "sh", existingDir, existingNotion, existingQueue]);
    assert.strictEqual(fs.statSync(existingDir).mode & 0o777, 0o700);
    assert.strictEqual(fs.statSync(existingData).mode & 0o777, 0o600);
    assert.strictEqual(fs.statSync(existingNotion).mode & 0o777, 0o600);
    assert.strictEqual(fs.statSync(existingQueue).mode & 0o777, 0o600);
    assert.strictEqual(fs.readFileSync(existingData, "utf8"), '{"history":[{"id":"1"}]}');
    assert.strictEqual(fs.readFileSync(existingNotion, "utf8"), '{"token":"secret"}');
    assert.strictEqual(fs.readFileSync(existingQueue, "utf8"), '{"queue":[]}');

    // Symlink rejection in ensureDir & ensureStorageProc without chmodding/truncating symlink targets
    const symDir = path.join(tmpRoot, "sym-check");
    fs.mkdirSync(symDir, 0o700);
    const victimFile = path.join(tmpRoot, "victim-ensure.txt");
    fs.writeFileSync(victimFile, "KEEP_ME", { mode: 0o644 });
    fs.chmodSync(victimFile, 0o644);
    const symData = path.join(symDir, "data.json");
    const symNotion = path.join(symDir, "notion.json");
    const symQueue = path.join(symDir, "notion-queue.json");
    fs.symlinkSync(victimFile, symData);
    fs.symlinkSync(victimFile, symNotion);
    let ensureDirFailed = false;
    try {
        execFileSync("sh", ["-c", storeShellCmd, "sh", symDir, symData], { stdio: "pipe" });
    } catch (e) {
        ensureDirFailed = (e.status !== 0);
    }
    assert.strictEqual(ensureDirFailed, true, "ensureDir rejects symlinked data.json");
    let ensureSvcFailed = false;
    try {
        execFileSync("sh", ["-c", svcShellCmd, "sh", symDir, symNotion, symQueue], { stdio: "pipe" });
    } catch (e) {
        ensureSvcFailed = (e.status !== 0);
    }
    assert.strictEqual(ensureSvcFailed, true, "ensureStorageProc rejects symlinked notion.json");
    assert.strictEqual(fs.readFileSync(victimFile, "utf8"), "KEEP_ME", "symlink target content untouched");
    assert.strictEqual(fs.statSync(victimFile).mode & 0o777, 0o644, "symlink target mode untouched");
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
    object: "database",
    id: authDb,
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
    object: "database",
    id: authDb,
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
    object: "database",
    id: authDb,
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
        targetGeneration: 1,
        statusMessage: "",
        statusIsError: false
    }, initialState || {});

    const requests = [];
    const scheduled = [];
    const diskWrites = [];
    const diskWriteJobs = [];
    const createdDatabases = [];
    let setupSucceededCount = 0;
    let watchdogActive = null;

    const saver = opts.deferSaves
        ? Notion.createSerializedSaveQueue({
            isReady: () => opts.storageReady !== false,
            skipsIdenticalWrites: Boolean(opts.skipsIdenticalWrites),
            waitForAbortExit: Boolean(opts.waitForAbortExit),
            writeText: (text, seq) => {
                diskWrites.push(text);
                const job = { seq, text, aborted: false };
                diskWriteJobs.push(job);
                return () => {
                    job.aborted = true;
                    return opts.abortReturns !== undefined ? opts.abortReturns : false;
                };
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
        bumpTargetGeneration: () => { st.targetGeneration += 1; },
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
        switchToCreatedDatabase: (newDbId, safeInput) => {
            createdDatabases.push({ id: newDbId, input: safeInput });
            st.enabled = false;
            st.databaseId = newDbId;
            st.schema = null;
            controller.invalidateSync(false);
        },
        onSetupSucceeded: () => {
            setupSucceededCount += 1;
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
                    st.enabled = false;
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
        createdDatabases,
        getSetupSucceededCount: () => setupSucceededCount,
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
            object: "list",
            has_more: false,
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
    h.requests[1].cb({ ok: true, status: 200, data: { object: "list", results: [], has_more: false }, error: "", oversized: false, uncertain: false });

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
        object: "database",
        id: authDb,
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
        hBad.requests[0].cb({ ok: true, status: 200, data: { object: "list", results: [badPage], has_more: false }, error: "", oversized: false, uncertain: false });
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
    h.saver.onWriteSucceeded(h.diskWriteJobs[0].seq);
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
    hFail.saver.onWriteFailed(hFail.diskWriteJobs[0].seq, "ENOSPC");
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
    hRevoke.saver.onWriteSucceeded(hRevoke.diskWriteJobs[0].seq);
    assert.strictEqual(hRevoke.requests.length, 0, "revoking consent mid-save blocks POST /pages after save confirms");

    const hSwitch = createSharedHarness(null, { deferSaves: true });
    const itemSwitch = Notion.createQueueItem(25 * 60, todayMidday, "Math", "pomodoro", authDb);
    hSwitch.st.queue = [itemSwitch];
    hSwitch.monitorA.syncQueue(false);
    hSwitch.monitorB.switchDatabase(otherDb);
    hSwitch.saver.onWriteSucceeded(hSwitch.diskWriteJobs[0].seq);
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
    hOverlap.saver.onWriteSucceeded(hOverlap.diskWriteJobs[0].seq);
    assert.strictEqual(hOverlap.requests.length, 0, "earlier save A completion MUST NOT prematurely trigger POST /pages");
    assert.strictEqual(hOverlap.diskWrites.length, 2, "save B starts only after save A finishes");
    assert.strictEqual(JSON.parse(hOverlap.diskWrites[1]).queue[0].createState, "uncertain");
    assert.strictEqual(JSON.parse(hOverlap.diskWrites[1]).queue[0].attemptedDatabaseId, authDb);

    // Save B completes -> NOW POST /pages is safely dispatched
    hOverlap.saver.onWriteSucceeded(hOverlap.diskWriteJobs[1].seq);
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
            object: "list",
            has_more: false,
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
        data: { object: "list", results: [], has_more: true }
    }, authDb, "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", "Sync ID");
    assert.strictEqual(partialEmptyRes.outcome, "inconclusive", "has_more:true with empty results and no cursor must not conclude absent");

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
            object: "list",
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
        bumpTargetGeneration: () => { hSetup.st.targetGeneration += 1; },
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
            object: "database",
            id: createdDbId,
            archived: false,
            in_trash: false,
            parent: { type: "page_id", page_id: authDb },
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

    // 7F: Token whitespace, request size cap, 100-tag cap, 409 uncertain, deterministicRecoveryId, and attemptedDatabaseId normalization
    assert.strictEqual(Notion.buildCurlConfig("GET", "/databases/" + authDb, null, "ntn_has space").ok, false, "rejects whitespace in token");
    assert.strictEqual(Notion.buildCurlConfig("POST", "/pages", { big: "x".repeat(Notion.MAX_REQUEST_BYTES + 10) }, "ntn_valid_tok").ok, false, "rejects oversized request payload");
    const manyTags = Array.from({ length: 150 }, (_, i) => "Tag_" + i);
    const tagColDef = Notion.buildColumnDefinition("tag", manyTags, () => "#3b82f6", "Date");
    assert.strictEqual(tagColDef.select.options.length, Notion.MAX_SEED_TAG_OPTIONS, "caps seedTags select options at Notion limit");
    const err409 = Notion.parseBoundedCurlOutput('{"message":"conflict_error"}\n__MKR__409__0__', "__MKR__", 262144, false);
    assert.strictEqual(err409.ok, false);
    assert.strictEqual(err409.uncertain, true, "HTTP 409 conflict is treated as uncertain so it reconciles before retry");
    const recId1 = Notion.deterministicRecoveryId("2026-10-14T12:00:00Z|1500|Math|pomodoro");
    const recId2 = Notion.deterministicRecoveryId("2026-10-14T12:00:00Z|1500|Math|pomodoro");
    const recIdOther = Notion.deterministicRecoveryId("2026-10-14T12:00:00Z|1800|Math|pomodoro");
    assert.strictEqual(recId1, recId2, "deterministicRecoveryId is stable across power-loss restarts");
    assert.notStrictEqual(recId1, recIdOther);
    assert.strictEqual(Notion.normalizeClientSessionId(recId1), recId1);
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
    assert.ok(!serviceQml.includes("notionConfigFile.setText("), "notion.json writes go through durable atomic fsync writer, not FileView.setText");
}

// --- SCENARIO 8: Comprehensive Regression Coverage for Audit Fixes (#14, #15, #16) ---
{
    // 8A: Unverified 200 POST /pages on manual retry (syncQueue(true)) stops pass cleanly without looping or second POST /pages
    for (const badCreateData of [
        { ok: true },
        { id: "66666666-7777-4888-8999-000000000000", archived: false, in_trash: false, parent: { type: "database_id", database_id: otherDb } },
        { id: "66666666-7777-4888-8999-000000000000", archived: true, in_trash: false, parent: { type: "database_id", database_id: authDb } }
    ]) {
        const hLoop = createSharedHarness();
        const itLoop = Notion.createQueueItem(25 * 60, todayMidday, "Math", "pomodoro", authDb);
        hLoop.st.queue = [itLoop];
        hLoop.monitorA.syncQueue(true); // manual retry pass (allowManual === true)
        assert.strictEqual(hLoop.requests.length, 1);
        assert.strictEqual(hLoop.requests[0].method, "POST");
        assert.strictEqual(hLoop.requests[0].path, "/pages");
        hLoop.requests[0].cb({
            ok: true,
            status: 200,
            data: badCreateData,
            error: "",
            oversized: false,
            uncertain: false
        });
        assert.strictEqual(hLoop.requests.length, 1, "unverified 200 POST /pages on manual retry stops pass with ZERO follow-up query or second POST /pages");
        assert.strictEqual(hLoop.st.syncInFlight, false, "syncInFlight cleared when stopping pass");
        assert.strictEqual(hLoop.st.queue[0].createState, "uncertain");
        assert.strictEqual(hLoop.st.queue[0].manualRetryOnly, true);
        assert.strictEqual(hLoop.st.queue[0].syncStatus, "error");
        assert.strictEqual(hLoop.st.queue[0].pageId, "");
    }

    // 8B: Consent toggle (invalidateSync(false)) during in-flight testConnection / setupColumns keeps targetGeneration unchanged -> no busy deadlock or orphaned DB
    {
        // testConnection + consent toggle mid-flight
        const hTc = createSharedHarness({ enabled: true });
        const initTargetGen = hTc.st.targetGeneration;
        const initSyncGen = hTc.st.syncGeneration;
        hTc.controller.testConnection();
        assert.strictEqual(hTc.st.busy, true);
        assert.strictEqual(hTc.requests.length, 1);
        assert.strictEqual(hTc.requests[0].method, "GET");
        assert.strictEqual(hTc.requests[0].path, `/databases/${authDb}`);

        // Toggle Notion Sync OFF while testConnection is in flight -> calls invalidateSync(false)
        hTc.monitorB.setConsent(false);
        assert.strictEqual(hTc.st.syncGeneration, initSyncGen + 1, "syncGeneration increments on consent toggle");
        assert.strictEqual(hTc.st.targetGeneration, initTargetGen, "targetGeneration stays unchanged on consent toggle");
        assert.strictEqual(hTc.requests[0].aborted, false, "in-flight testConnection is NOT aborted by consent toggle");
        assert.strictEqual(hTc.st.busy, true);

        // testConnection completes cleanly and clears busy
        hTc.requests[0].cb({ ok: true, status: 200, data: fullDb, error: "", oversized: false, uncertain: false });
        assert.strictEqual(hTc.st.busy, false, "testConnection clears busy=false after consent toggle");
        assert.strictEqual(hTc.st.statusIsError, false);
        assert.ok(hTc.st.statusMessage.includes("Turn on Notion Sync above"));

        // setupColumns POST /databases + consent toggle mid-flight
        const hSc = createSharedHarness({ enabled: true });
        const scTargetGen = hSc.st.targetGeneration;
        hSc.controller.setupColumns(["Math"], () => "#3b82f6");
        assert.strictEqual(hSc.st.busy, true);
        hSc.requests[0].cb({ ok: false, status: 400, data: { message: "Provided ID is a page, not a database." }, error: "is a page, not a database", oversized: false, uncertain: false });
        assert.strictEqual(hSc.requests.length, 2);
        assert.strictEqual(hSc.requests[1].method, "POST");
        assert.strictEqual(hSc.requests[1].path, "/databases");

        // Consent toggle while POST /databases is in flight
        hSc.monitorB.setConsent(false);
        assert.strictEqual(hSc.st.targetGeneration, scTargetGen, "targetGeneration stays unchanged during setupColumns");
        assert.strictEqual(hSc.requests[1].aborted, false, "in-flight POST /databases is NOT aborted by consent toggle");

        const newDbId = "88888888-9999-4aaa-8bbb-cccccccccccc";
        hSc.requests[1].cb({
            ok: true,
            status: 200,
            data: {
                object: "database",
                id: newDbId,
                archived: false,
                in_trash: false,
                parent: { type: "page_id", page_id: authDb },
                title: [{ plain_text: "Study Tracker" }],
                properties: fullDb.properties
            },
            error: "",
            oversized: false,
            uncertain: false
        });
        assert.strictEqual(hSc.st.busy, false, "setupColumns clears busy=false cleanly without deadlock");
        assert.strictEqual(hSc.st.statusIsError, false);
        assert.strictEqual(hSc.createdDatabases.length, 1, "created DB is NOT orphaned; switchToCreatedDatabase ran");
        assert.strictEqual(hSc.createdDatabases[0].id, newDbId);
        assert.strictEqual(hSc.getSetupSucceededCount(), 1);

        // Contrast: token/DB change calls invalidateSync(true) -> bumps targetGeneration, aborts setup, clears busy
        const hAbortSetup = createSharedHarness({ enabled: true });
        const tgBefore = hAbortSetup.st.targetGeneration;
        hAbortSetup.controller.testConnection();
        assert.strictEqual(hAbortSetup.st.busy, true);
        hAbortSetup.monitorB.changeToken("ntn_new_token");
        assert.strictEqual(hAbortSetup.st.targetGeneration, tgBefore + 1, "token change bumps targetGeneration");
        assert.strictEqual(hAbortSetup.requests[0].aborted, true, "token change aborts in-flight setup request");
        assert.strictEqual(hAbortSetup.st.busy, false, "token change clears busy");
        assert.strictEqual(hAbortSetup.st.enabled, false, "token change revokes sync consent");
    }

    // 8C: Fail-closed 200 JSON validation checks
    {
        assert.strictEqual(Notion.databaseMatchesId({}, authDb), false, "databaseMatchesId rejects empty object");
        assert.strictEqual(Notion.databaseMatchesId([], authDb), false, "databaseMatchesId rejects array");
        assert.strictEqual(Notion.databaseMatchesId({ id: "" }, authDb), false, "databaseMatchesId rejects empty id");
        assert.strictEqual(Notion.databaseMatchesId({ id: authDb }, authDb), false, "databaseMatchesId rejects missing properties");
        assert.strictEqual(Notion.databaseMatchesId({ id: authDb, properties: [] }, authDb), false, "databaseMatchesId rejects array properties");
        assert.strictEqual(Notion.databaseMatchesId({ id: authDb, object: "page", properties: {} }, authDb), false, "databaseMatchesId rejects non-database object");
        assert.strictEqual(Notion.databaseMatchesId({ id: authDb, object: "database", archived: true, properties: {} }, authDb), false, "databaseMatchesId rejects archived database");
        assert.strictEqual(Notion.databaseMatchesId({ id: authDb, object: "database", in_trash: true, properties: {} }, authDb), false, "databaseMatchesId rejects trashed database");
        assert.strictEqual(Notion.databaseMatchesId({ id: otherDb, object: "database", properties: {} }, authDb), false, "databaseMatchesId rejects mismatched database id");
        assert.strictEqual(Notion.databaseMatchesId(fullDb, authDb), true, "databaseMatchesId accepts valid active database");

        assert.strictEqual(Notion.pageBelongsToDatabase([], authDb), false, "pageBelongsToDatabase rejects array");
        assert.strictEqual(Notion.pageBelongsToDatabase({ parent: null }, authDb), false, "pageBelongsToDatabase rejects null parent");

        const arrParsed = Notion.parseBoundedCurlOutput("[]\n__M__200__0__", "__M__", 262144, false);
        assert.strictEqual(arrParsed.ok, false, "parseBoundedCurlOutput rejects JSON array on 200");
        assert.strictEqual(arrParsed.uncertain, true);
        const nullParsed = Notion.parseBoundedCurlOutput("null\n__M__200__0__", "__M__", 262144, false);
        assert.strictEqual(nullParsed.ok, false, "parseBoundedCurlOutput rejects JSON null on 200");
        assert.strictEqual(nullParsed.uncertain, true);

        const recCid = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
        assert.strictEqual(
            Notion.evaluateReconcileResponse({ ok: true, status: 200, oversized: false, data: { results: [] } }, authDb, recCid, "Sync ID").outcome,
            "inconclusive",
            "evaluateReconcileResponse rejects {results:[]} without object:'list' and has_more:false"
        );
        assert.strictEqual(
            Notion.evaluateReconcileResponse({ ok: true, status: 200, oversized: false, data: { object: "list", results: [] } }, authDb, recCid, "Sync ID").outcome,
            "inconclusive",
            "evaluateReconcileResponse rejects missing has_more:false"
        );
        assert.strictEqual(
            Notion.evaluateReconcileResponse({ ok: true, status: 200, oversized: false, data: { object: "page", results: [], has_more: false } }, authDb, recCid, "Sync ID").outcome,
            "inconclusive",
            "evaluateReconcileResponse rejects wrong object type"
        );
        assert.strictEqual(
            Notion.evaluateReconcileResponse({ ok: true, status: 200, oversized: false, data: { object: "list", results: [], has_more: false } }, authDb, recCid, "Sync ID").outcome,
            "absent",
            "evaluateReconcileResponse accepts object:'list' + has_more:false as absent"
        );
        const moreRes = Notion.evaluateReconcileResponse(
            { ok: true, status: 200, oversized: false, data: { object: "list", results: [], has_more: true, next_cursor: "cur_1" } },
            authDb,
            recCid,
            "Sync ID"
        );
        assert.strictEqual(moreRes.outcome, "more");
        assert.strictEqual(moreRes.nextCursor, "cur_1");

        // setupColumns rejects bad POST /databases responses
        const badCreatedDbs = [
            { object: "page", id: otherDb, properties: fullDb.properties },
            { object: "database", id: otherDb, archived: true, properties: fullDb.properties },
            { object: "database", id: otherDb, parent: { type: "page_id", page_id: "11111111-1111-4111-8111-111111111111" }, properties: fullDb.properties },
            { object: "database", id: otherDb, parent: { type: "page_id", page_id: authDb } } // missing properties
        ];
        for (const badCreated of badCreatedDbs) {
            const hBadPost = createSharedHarness({ enabled: true });
            hBadPost.controller.setupColumns(["Math"], () => "#3b82f6");
            hBadPost.requests[0].cb({ ok: false, status: 400, data: { message: "Provided ID is a page, not a database." }, error: "is a page, not a database", oversized: false, uncertain: false });
            hBadPost.requests[1].cb({ ok: true, status: 200, data: badCreated, error: "", oversized: false, uncertain: false });
            assert.strictEqual(hBadPost.st.busy, false);
            assert.strictEqual(hBadPost.st.statusIsError, true, "bad POST /databases response rejected");
            assert.strictEqual(hBadPost.createdDatabases.length, 0, "switchToCreatedDatabase not called for invalid POST /databases");
            assert.strictEqual(hBadPost.getSetupSucceededCount(), 0);
        }

        // setupColumns rejects POST /databases whose properties still miss Sync ID
        const hMissingAfterCreate = createSharedHarness({ enabled: true });
        hMissingAfterCreate.controller.setupColumns(["Math"], () => "#3b82f6");
        hMissingAfterCreate.requests[0].cb({ ok: false, status: 400, data: { message: "Provided ID is a page, not a database." }, error: "is a page, not a database", oversized: false, uncertain: false });
        hMissingAfterCreate.requests[1].cb({
            ok: true,
            status: 200,
            data: {
                object: "database",
                id: otherDb,
                archived: false,
                in_trash: false,
                parent: { type: "page_id", page_id: authDb },
                title: [{ plain_text: "Study Tracker" }],
                properties: emptyDb.properties
            },
            error: "",
            oversized: false,
            uncertain: false
        });
        assert.strictEqual(hMissingAfterCreate.st.busy, false);
        assert.strictEqual(hMissingAfterCreate.st.statusIsError, true, "POST /databases missing required columns sets statusIsError");
        assert.ok(hMissingAfterCreate.st.statusMessage.includes("missing columns"));
        assert.strictEqual(hMissingAfterCreate.getSetupSucceededCount(), 0);
        assert.strictEqual(hMissingAfterCreate.requests.length, 2, "does not send tip PATCH when created DB is missing columns");

        // setupColumns rejects wrong-id archived DB without issuing POST /databases
        const hWrongArchived = createSharedHarness({ enabled: true });
        hWrongArchived.controller.setupColumns(["Math"], () => "#3b82f6");
        hWrongArchived.requests[0].cb({
            ok: true,
            status: 200,
            data: {
                object: "database",
                id: otherDb,
                archived: true,
                parent: { type: "page_id", page_id: "11111111-2222-4333-8444-555555555555" }
            },
            error: "",
            oversized: false,
            uncertain: false
        });
        assert.strictEqual(hWrongArchived.st.busy, false);
        assert.strictEqual(hWrongArchived.st.statusIsError, true);
        assert.strictEqual(hWrongArchived.requests.length, 1, "wrong-id archived DB does NOT trigger POST /databases");

        // setupColumns rejects PATCH /databases/{id} returning invalid DB or still missing Sync ID
        const hBadPatch = createSharedHarness({ enabled: true, schema: null });
        hBadPatch.controller.setupColumns(["Math"], () => "#3b82f6");
        hBadPatch.requests[0].cb({ ok: true, status: 200, data: emptyDb, error: "", oversized: false, uncertain: false });
        assert.strictEqual(hBadPatch.requests.length, 2);
        assert.strictEqual(hBadPatch.requests[1].method, "PATCH");
        assert.strictEqual(hBadPatch.requests[1].path, `/databases/${authDb}`);
        hBadPatch.requests[1].cb({ ok: true, status: 200, data: {}, error: "", oversized: false, uncertain: false });
        assert.strictEqual(hBadPatch.st.busy, false);
        assert.strictEqual(hBadPatch.st.statusIsError, true, "PATCH returning {} rejected fail-closed");
        assert.strictEqual(hBadPatch.getSetupSucceededCount(), 0);

        const hStillMissingPatch = createSharedHarness({ enabled: true, schema: null });
        hStillMissingPatch.controller.setupColumns(["Math"], () => "#3b82f6");
        hStillMissingPatch.requests[0].cb({ ok: true, status: 200, data: emptyDb, error: "", oversized: false, uncertain: false });
        assert.strictEqual(hStillMissingPatch.requests[1].method, "PATCH");
        // PATCH returns DB still missing Sync ID
        const dbStillMissingSync = {
            object: "database",
            id: authDb,
            title: [{ plain_text: "My Study Log" }],
            properties: {
                Tag: { id: "p_tag", type: "select" },
                Duration: { id: "p_dur", type: "formula" },
                Description: { id: "title", type: "title" },
                Confidence: { id: "p_conf", type: "select" },
                Depth: { id: "p_dep", type: "select" },
                Date: { id: "p_date", type: "date" }
            }
        };
        hStillMissingPatch.requests[1].cb({ ok: true, status: 200, data: dbStillMissingSync, error: "", oversized: false, uncertain: false });
        assert.strictEqual(hStillMissingPatch.st.busy, false);
        assert.strictEqual(hStillMissingPatch.st.statusIsError, true, "PATCH still missing Sync ID fails");
        assert.ok(hStillMissingPatch.st.statusMessage.includes("Sync ID"));
        assert.strictEqual(hStillMissingPatch.getSetupSucceededCount(), 0);
    }

    // 8D: Reconciliation next_cursor pagination (multi-page find, multi-page absent, repeated cursor, missing cursor, MAX_RECONCILE_PAGES cap)
    {
        // Multi-page find across 3 pages -> adopts pageId without issuing POST /pages
        const hPagFind = createSharedHarness();
        const itPagFind = Notion.createQueueItem(30 * 60, todayMidday, "Math", "pomodoro", authDb, null, true);
        hPagFind.st.queue = [itPagFind];
        hPagFind.monitorA.syncQueue(false);
        assert.strictEqual(hPagFind.requests.length, 1);
        assert.strictEqual(hPagFind.requests[0].body.start_cursor, undefined);
        hPagFind.requests[0].cb({ ok: true, status: 200, data: { object: "list", results: [], has_more: true, next_cursor: "cur_p2" }, error: "", oversized: false, uncertain: false });
        assert.strictEqual(hPagFind.requests.length, 2);
        assert.strictEqual(hPagFind.requests[1].body.start_cursor, "cur_p2");
        hPagFind.requests[1].cb({ ok: true, status: 200, data: { object: "list", results: [], has_more: true, next_cursor: "cur_p3" }, error: "", oversized: false, uncertain: false });
        assert.strictEqual(hPagFind.requests.length, 3);
        assert.strictEqual(hPagFind.requests[2].body.start_cursor, "cur_p3");
        const foundPagId = "12121212-3434-4565-8787-909090909090";
        hPagFind.requests[2].cb({
            ok: true,
            status: 200,
            data: {
                object: "list",
                has_more: false,
                results: [{
                    id: foundPagId,
                    archived: false,
                    in_trash: false,
                    parent: { type: "database_id", database_id: authDb },
                    properties: { "Sync ID": { rich_text: [{ plain_text: itPagFind.clientSessionId }] } }
                }]
            },
            error: "",
            oversized: false,
            uncertain: false
        });
        assert.strictEqual(hPagFind.st.queue[0].pageId, foundPagId);
        assert.strictEqual(hPagFind.st.queue[0].syncStatus, "synced");
        assert.strictEqual(hPagFind.requests.filter((r) => r.path === "/pages").length, 0, "multi-page find NEVER calls POST /pages");

        // Multi-page absent -> proceeds safely to POST /pages
        const hPagAbs = createSharedHarness();
        const itPagAbs = Notion.createQueueItem(30 * 60, todayMidday, "Math", "pomodoro", authDb, null, true);
        hPagAbs.st.queue = [itPagAbs];
        hPagAbs.monitorA.syncQueue(false);
        hPagAbs.requests[0].cb({ ok: true, status: 200, data: { object: "list", results: [], has_more: true, next_cursor: "cur_a2" }, error: "", oversized: false, uncertain: false });
        assert.strictEqual(hPagAbs.requests.length, 2);
        assert.strictEqual(hPagAbs.requests[1].body.start_cursor, "cur_a2");
        hPagAbs.requests[1].cb({ ok: true, status: 200, data: { object: "list", results: [], has_more: false }, error: "", oversized: false, uncertain: false });
        assert.strictEqual(hPagAbs.requests.length, 3, "confirmed absent after pagination triggers safe POST /pages");
        assert.strictEqual(hPagAbs.requests[2].method, "POST");
        assert.strictEqual(hPagAbs.requests[2].path, "/pages");

        // Repeated cursor -> rejects and stops without POST /pages
        const hPagDup = createSharedHarness();
        const itPagDup = Notion.createQueueItem(30 * 60, todayMidday, "Math", "pomodoro", authDb, null, true);
        hPagDup.st.queue = [itPagDup];
        hPagDup.monitorA.syncQueue(false);
        hPagDup.requests[0].cb({ ok: true, status: 200, data: { object: "list", results: [], has_more: true, next_cursor: "loop_cur" }, error: "", oversized: false, uncertain: false });
        assert.strictEqual(hPagDup.requests.length, 2);
        hPagDup.requests[1].cb({ ok: true, status: 200, data: { object: "list", results: [], has_more: true, next_cursor: "loop_cur" }, error: "", oversized: false, uncertain: false });
        assert.strictEqual(hPagDup.requests.length, 2, "repeated cursor stops pagination without POST /pages");
        assert.strictEqual(hPagDup.st.queue[0].manualRetryOnly, true);
        assert.strictEqual(hPagDup.st.queue[0].createState, "uncertain");
        assert.ok(hPagDup.st.queue[0].lastError.includes("repeated pagination cursor"));

        // Missing cursor on has_more: true -> stops without POST /pages
        const hPagMiss = createSharedHarness();
        const itPagMiss = Notion.createQueueItem(30 * 60, todayMidday, "Math", "pomodoro", authDb, null, true);
        hPagMiss.st.queue = [itPagMiss];
        hPagMiss.monitorA.syncQueue(false);
        hPagMiss.requests[0].cb({ ok: true, status: 200, data: { object: "list", results: [], has_more: true, next_cursor: "" }, error: "", oversized: false, uncertain: false });
        assert.strictEqual(hPagMiss.requests.length, 1, "missing cursor stops without POST /pages");
        assert.strictEqual(hPagMiss.st.queue[0].manualRetryOnly, true);

        // Hard cap at MAX_RECONCILE_PAGES (8) -> stops after 8 pages without issuing 9th query or POST /pages
        const hPagCap = createSharedHarness();
        const itPagCap = Notion.createQueueItem(30 * 60, todayMidday, "Math", "pomodoro", authDb, null, true);
        hPagCap.st.queue = [itPagCap];
        hPagCap.monitorA.syncQueue(false);
        for (let p = 1; p <= Notion.MAX_RECONCILE_PAGES; p++) {
            assert.strictEqual(hPagCap.requests.length, p);
            hPagCap.requests[p - 1].cb({
                ok: true,
                status: 200,
                data: { object: "list", results: [], has_more: true, next_cursor: "cursor_" + p },
                error: "",
                oversized: false,
                uncertain: false
            });
        }
        assert.strictEqual(hPagCap.requests.length, Notion.MAX_RECONCILE_PAGES, "pagination stops at MAX_RECONCILE_PAGES");
        assert.strictEqual(hPagCap.st.queue[0].createState, "uncertain");
        assert.strictEqual(hPagCap.st.queue[0].manualRetryOnly, true);
        assert.ok(hPagCap.st.queue[0].lastError.includes("pagination limit"));
    }

    // 8E: createSerializedSaveQueue (re-entrant enqueue, 3-way coalescing, waitForAbortExit + onWriteExited, stale failed/timeout, abortAll)
    {
        // Re-entrant enqueue() from inside fireCallbacks() preserves buffered queued callbacks
        const writes = [];
        const events = [];
        const sq = Notion.createSerializedSaveQueue({
            isReady: () => true,
            writeText: (text, seq) => {
                writes.push({ seq, text });
                return () => false;
            },
            scheduleNext: (fn) => fn()
        });
        sq.enqueue("T1", (ok) => {
            events.push("cb1:" + ok);
            // Re-entrant enqueue while T2/cb2 is already buffered in queued!
            sq.enqueue("T3", (ok3) => events.push("cb3:" + ok3));
        });
        sq.enqueue("T2", (ok2) => events.push("cb2:" + ok2));
        assert.strictEqual(writes.length, 1);
        assert.strictEqual(writes[0].text, "T1");
        sq.onWriteSucceeded(writes[0].seq);
        assert.strictEqual(writes.length, 2, "second write launched with latest re-entrant text");
        assert.strictEqual(writes[1].text, "T3");
        sq.onWriteSucceeded(writes[1].seq);
        assert.deepStrictEqual(events, ["cb1:true", "cb2:true", "cb3:true"], "buffered cb2 is preserved when cb1 calls enqueue() re-entrantly");

        // 3-way coalescing invokes all buffered callbacks on single follow-up write
        const coalWrites = [];
        const coalHits = [];
        const sqCoal = Notion.createSerializedSaveQueue({
            isReady: () => true,
            writeText: (text, seq) => {
                coalWrites.push({ seq, text });
                return () => false;
            },
            scheduleNext: (fn) => fn()
        });
        sqCoal.enqueue("A", () => coalHits.push("A"));
        sqCoal.enqueue("B", () => coalHits.push("B"));
        sqCoal.enqueue("C", () => coalHits.push("C"));
        sqCoal.enqueue("D", () => coalHits.push("D"));
        assert.strictEqual(coalWrites.length, 1);
        sqCoal.onWriteSucceeded(coalWrites[0].seq);
        assert.strictEqual(coalWrites.length, 2);
        assert.strictEqual(coalWrites[1].text, "D");
        sqCoal.onWriteSucceeded(coalWrites[1].seq);
        assert.deepStrictEqual(coalHits, ["A", "B", "C", "D"]);

        // waitForAbortExit + onWriteExited blocks next write until aborted write exits; stale onWriteFailed & onWatchdogTimeout ignored
        const waitJobs = [];
        let activeWd = null;
        const waitCbs = [];
        const sqWait = Notion.createSerializedSaveQueue({
            isReady: () => true,
            waitForAbortExit: true,
            writeText: (text, seq) => {
                const j = { seq, text, aborted: false };
                waitJobs.push(j);
                return () => {
                    j.aborted = true;
                    return true; // async exit pending
                };
            },
            startWatchdog: (seq, onTimeout) => { activeWd = { seq, onTimeout }; },
            stopWatchdog: () => { activeWd = null; },
            scheduleNext: (fn) => fn()
        });
        sqWait.enqueue("W1", (ok, err) => waitCbs.push(["W1", ok, err]));
        sqWait.enqueue("W2", (ok, err) => waitCbs.push(["W2", ok, err]));
        assert.strictEqual(waitJobs.length, 1);
        const wSeq1 = waitJobs[0].seq;
        // Watchdog triggers abort on W1
        activeWd.onTimeout();
        assert.strictEqual(waitJobs[0].aborted, true);
        assert.strictEqual(waitJobs.length, 1, "waitForAbortExit blocks W2 until W1 process exits");
        assert.strictEqual(waitCbs.length, 1);
        assert.strictEqual(waitCbs[0][1], false);
        // Wrong seq onWriteExited ignored
        sqWait.onWriteExited(9999);
        assert.strictEqual(waitJobs.length, 1, "wrong seq onWriteExited does not unblock W2");
        // Now W1 exits -> W2 launches
        sqWait.onWriteExited(wSeq1);
        assert.strictEqual(waitJobs.length, 2, "onWriteExited(seq1) unblocks and launches W2");
        const wSeq2 = waitJobs[1].seq;
        // Stale onWriteFailed(seq1) and stale onWatchdogTimeout(seq1) are ignored while seq2 is in flight
        sqWait.onWriteFailed(wSeq1, "stale fail");
        sqWait.onWatchdogTimeout(wSeq1);
        assert.strictEqual(waitJobs[1].aborted, false, "stale seq1 watchdog timeout does not abort seq2");
        assert.strictEqual(waitCbs.length, 1, "stale seq1 failure does not fail seq2");
        sqWait.onWriteSucceeded(wSeq2);
        assert.strictEqual(waitCbs.length, 2);
        assert.deepStrictEqual(waitCbs[1], ["W2", true, ""]);

        // abortAll() aborts in-flight & queued callbacks cleanly
        const abortJobs = [];
        let abortWdActive = false;
        const abortResults = [];
        const sqAbort = Notion.createSerializedSaveQueue({
            isReady: () => true,
            waitForAbortExit: true,
            writeText: (text, seq) => {
                const j = { seq, text, aborted: false };
                abortJobs.push(j);
                return () => { j.aborted = true; return true; };
            },
            startWatchdog: () => { abortWdActive = true; },
            stopWatchdog: () => { abortWdActive = false; },
            scheduleNext: (fn) => fn()
        });
        sqAbort.enqueue("A1", (ok, err) => abortResults.push(["A1", ok, err]));
        sqAbort.enqueue("A2", (ok, err) => abortResults.push(["A2", ok, err]));
        sqAbort.abortAll();
        assert.strictEqual(abortJobs[0].aborted, true, "abortAll aborts in-flight write");
        assert.strictEqual(abortWdActive, false, "abortAll stops watchdog");
        assert.deepStrictEqual(abortResults, [["A1", false, "Aborted"], ["A2", false, "Aborted"]], "abortAll fails both in-flight and queued callbacks");
        sqAbort.onWriteSucceeded(abortJobs[0].seq);
        assert.strictEqual(abortResults.length, 2, "late completion after abortAll is ignored");
    }

    // 8F: sanitizeRemoteText (401 truncation <= 300 + control chars stripped, extractDbTitle <= 120, surrogate safety)
    {
        const rawControl = "  Hello\r\nWorld\t\x00\x07\x1b[31m!  ";
        const sanitized = Notion.sanitizeRemoteText(rawControl, 100);
        assert.strictEqual(/[\x00-\x1f\x7f]/.test(sanitized), false, "sanitizeRemoteText strips all control chars");
        assert.strictEqual(sanitized, "Hello World[31m!");
        assert.strictEqual(Notion.sanitizeRemoteText("ab😀cd", 3), "ab", "sanitizeRemoteText avoids unpaired high surrogate at cutoff");

        const hostile401 = Notion.parseNotionError(401, JSON.stringify({
            message: "Bad\r\nToken\x00\x07 " + "X".repeat(600)
        }));
        assert.ok(hostile401.length <= 300, "HTTP 401 error message truncated to <= 300 chars");
        assert.strictEqual(/[\x00-\x1f\x7f]/.test(hostile401), false, "HTTP 401 error message contains no control chars");
        assert.ok(hostile401.startsWith("Invalid Notion token"));

        const hostileTitle = Notion.extractDbTitle({
            title: [{ plain_text: "My\nEvil\x00Title " + "T".repeat(250) }]
        });
        assert.ok(hostileTitle.length <= 120, "extractDbTitle truncated to <= 120 chars");
        assert.strictEqual(/[\x00-\x1f\x7f]/.test(hostileTitle), false, "extractDbTitle strips control chars");
    }

    // 8G: resolveSyncIdColumn preserves exact whitespace in property key (e.g. "Sync ID ")
    {
        const dbWithSpaceSyncId = {
            object: "database",
            id: authDb,
            title: [{ plain_text: "Space Key DB" }],
            properties: {
                Tag: { id: "p_tag", type: "select" },
                Duration: { id: "p_dur", type: "formula" },
                Description: { id: "title", type: "title" },
                Confidence: { id: "p_conf", type: "select" },
                Depth: { id: "p_dep", type: "select" },
                Date: { id: "p_date", type: "date" },
                "Sync ID ": { id: "p_sid", type: "rich_text" }
            }
        };
        const inspectedWs = Notion.inspectDatabaseSchema(dbWithSpaceSyncId, null, inspectedFull);
        assert.strictEqual(Notion.resolveSyncIdColumn(inspectedWs), "Sync ID ", "resolveSyncIdColumn preserves trailing whitespace");
        const wsItem = Notion.createQueueItem(1500, todayMidday, "Math", "pomodoro", authDb);
        const wsCreate = Notion.buildCreatePagePayload(authDb, wsItem, inspectedWs);
        assert.strictEqual(wsCreate.properties["Sync ID "].rich_text[0].text.content, wsItem.clientSessionId);
        const wsQuery = Notion.buildReconcileQueryPayload("Sync ID ", wsItem.clientSessionId);
        assert.strictEqual(wsQuery.filter.property, "Sync ID ");
        const wsEval = Notion.evaluateReconcileResponse({
            ok: true,
            status: 200,
            oversized: false,
            data: {
                object: "list",
                has_more: false,
                results: [{
                    id: "aaaaaaaa-1111-4222-8333-444444444444",
                    archived: false,
                    in_trash: false,
                    parent: { type: "database_id", database_id: authDb },
                    properties: { "Sync ID ": { rich_text: [{ plain_text: wsItem.clientSessionId }] } }
                }]
            }
        }, authDb, wsItem.clientSessionId, "Sync ID ");
        assert.strictEqual(wsEval.outcome, "found");
        assert.strictEqual(Notion.resolveSyncIdColumn({ columns: { syncId: { exists: true, typeMatches: true, type: "rich_text", name: "   " } } }), "");
        assert.strictEqual(Notion.buildReconcileQueryPayload("   ", wsItem.clientSessionId), null);
    }

    // 8H: createQueueItem(..., true) creates createState: "uncertain" + attemptedDatabaseId (crash recovery always reconciles first)
    {
        const recCid = Notion.deterministicRecoveryId("no-lastSaved|1500|Math|pomodoro");
        const recItem = Notion.createQueueItem(1500, todayMidday, "Math", "pomodoro", authDb, recCid, true);
        assert.strictEqual(recItem.createState, "uncertain");
        assert.strictEqual(recItem.attemptedDatabaseId, authDb);
        assert.strictEqual(recItem.clientSessionId, recCid);
        assert.strictEqual(recItem.syncStatus, "pending_create");

        const hRec = createSharedHarness();
        hRec.st.queue = [recItem];
        hRec.monitorA.syncQueue(false);
        assert.strictEqual(hRec.requests.length, 1);
        assert.strictEqual(hRec.requests[0].method, "POST");
        assert.strictEqual(hRec.requests[0].path, `/databases/${authDb}/query`, "recovered uncertain item reconciles by Sync ID before any POST /pages");
    }

    // 8I: POST /pages 400 -> schema refresh -> retry; testConnection (DB + page + trashed); setupColumns (PATCH & archived-DB replacement)
    {
        // POST /pages HTTP 400 -> GET /databases/{id} schema refresh -> step() retry succeeds
        const h400 = createSharedHarness();
        const it400 = Notion.createQueueItem(25 * 60, todayMidday, "Math", "pomodoro", authDb);
        h400.st.queue = [it400];
        h400.monitorA.syncQueue(false);
        assert.strictEqual(h400.requests.length, 1);
        assert.strictEqual(h400.requests[0].path, "/pages");
        h400.requests[0].cb({ ok: false, status: 400, data: { message: "Depth is not a property" }, error: "Depth is not a property", oversized: false, uncertain: false });
        assert.strictEqual(h400.requests.length, 2, "HTTP 400 triggers schema refresh GET /databases/{id}");
        assert.strictEqual(h400.requests[1].method, "GET");
        assert.strictEqual(h400.requests[1].path, `/databases/${authDb}`);
        h400.requests[1].cb({ ok: true, status: 200, data: modifiedDb, error: "", oversized: false, uncertain: false });
        assert.strictEqual(h400.requests.length, 3, "schema refresh retries POST /pages cleanly");
        assert.strictEqual(h400.requests[2].method, "POST");
        assert.strictEqual(h400.requests[2].path, "/pages");
        assert.strictEqual(h400.requests[2].body.properties.Depth, undefined, "retried payload omits removed Depth column");
        assert.strictEqual(h400.requests[2].body.properties["Session Key"].rich_text[0].text.content, it400.clientSessionId);
        const okRetryPage = "abababab-1212-4343-8565-787878787878";
        h400.requests[2].cb({
            ok: true,
            status: 200,
            data: { id: okRetryPage, archived: false, in_trash: false, parent: { type: "database_id", database_id: authDb } },
            error: "",
            oversized: false,
            uncertain: false
        });
        assert.strictEqual(h400.st.queue[0].pageId, okRetryPage);
        assert.strictEqual(h400.st.queue[0].syncStatus, "synced");

        // testConnection: active DB, page, trashed page, trashed DB, and fail-closed {} preserving schema
        const hTestPage = createSharedHarness({ enabled: false });
        hTestPage.controller.testConnection();
        hTestPage.requests[0].cb({ ok: false, status: 400, data: { message: "Provided ID is a page, not a database." }, error: "is a page, not a database", oversized: false, uncertain: false });
        assert.strictEqual(hTestPage.requests[1].method, "GET");
        assert.strictEqual(hTestPage.requests[1].path, `/pages/${authDb}`);
        hTestPage.requests[1].cb({ ok: true, status: 200, data: { object: "page", id: authDb, archived: false, in_trash: false }, error: "", oversized: false, uncertain: false });
        assert.strictEqual(hTestPage.st.busy, false);
        assert.strictEqual(hTestPage.st.statusIsError, false);
        assert.ok(hTestPage.st.statusMessage.includes("Connected to page"));

        // Trashed page
        const hTrashPage = createSharedHarness({ enabled: false });
        hTrashPage.controller.testConnection();
        hTrashPage.requests[0].cb({ ok: false, status: 400, data: { message: "Provided ID is a page, not a database." }, error: "is a page, not a database", oversized: false, uncertain: false });
        hTrashPage.requests[1].cb({ ok: true, status: 200, data: { object: "page", id: authDb, archived: true, in_trash: true }, error: "", oversized: false, uncertain: false });
        assert.strictEqual(hTrashPage.st.busy, false);
        assert.strictEqual(hTrashPage.st.statusIsError, true);
        assert.ok(hTrashPage.st.statusMessage.includes("Trash"));

        // Trashed DB
        const hTrashDb = createSharedHarness({ enabled: false });
        hTrashDb.controller.testConnection();
        hTrashDb.requests[0].cb({ ok: true, status: 200, data: { object: "database", id: authDb, in_trash: true, properties: fullDb.properties }, error: "", oversized: false, uncertain: false });
        assert.strictEqual(hTrashDb.st.busy, false);
        assert.strictEqual(hTrashDb.st.statusIsError, true);
        assert.ok(hTrashDb.st.statusMessage.includes("Trash"));

        // Unexpected 200 {} in testConnection does NOT wipe existing schema
        const hBadTestDb = createSharedHarness({ enabled: false, schema: inspectedFull });
        hBadTestDb.controller.testConnection();
        hBadTestDb.requests[0].cb({ ok: true, status: 200, data: {}, error: "", oversized: false, uncertain: false });
        assert.strictEqual(hBadTestDb.st.busy, false);
        assert.strictEqual(hBadTestDb.st.statusIsError, true);
        assert.strictEqual(hBadTestDb.st.schema, inspectedFull, "unexpected 200 {} does not overwrite cached schema");

        // setupColumns: PATCH /databases/{id} adds missing columns and succeeds
        const hPatchOk = createSharedHarness({ enabled: false, schema: null });
        hPatchOk.controller.setupColumns(["Math"], () => "#3b82f6");
        hPatchOk.requests[0].cb({ ok: true, status: 200, data: emptyDb, error: "", oversized: false, uncertain: false });
        assert.strictEqual(hPatchOk.requests.length, 2);
        assert.strictEqual(hPatchOk.requests[1].method, "PATCH");
        assert.strictEqual(hPatchOk.requests[1].path, `/databases/${authDb}`);
        assert.ok(hPatchOk.requests[1].body.properties["Sync ID"].rich_text);
        hPatchOk.requests[1].cb({ ok: true, status: 200, data: fullDb, error: "", oversized: false, uncertain: false });
        assert.strictEqual(hPatchOk.st.busy, false);
        assert.strictEqual(hPatchOk.st.statusIsError, false);
        assert.ok(hPatchOk.st.statusMessage.includes("Ready!"));
        assert.strictEqual(hPatchOk.getSetupSucceededCount(), 1);

        // setupColumns: archived-DB replacement creates new DB under parent page
        const parentPageId = "11111111-2222-4333-8444-555555555555";
        const replDbId = "99999999-aaaa-4bbb-8ccc-dddddddddddd";
        const hRepl = createSharedHarness({ enabled: true });
        hRepl.controller.setupColumns(["Math"], () => "#3b82f6");
        hRepl.requests[0].cb({
            ok: true,
            status: 200,
            data: {
                object: "database",
                id: authDb,
                archived: true,
                in_trash: true,
                parent: { type: "page_id", page_id: parentPageId }
            },
            error: "",
            oversized: false,
            uncertain: false
        });
        assert.strictEqual(hRepl.requests.length, 2);
        assert.strictEqual(hRepl.requests[1].method, "POST");
        assert.strictEqual(hRepl.requests[1].path, "/databases");
        assert.strictEqual(hRepl.requests[1].body.parent.page_id, parentPageId);
        hRepl.requests[1].cb({
            ok: true,
            status: 200,
            data: {
                object: "database",
                id: replDbId,
                archived: false,
                in_trash: false,
                parent: { type: "page_id", page_id: parentPageId },
                title: [{ plain_text: "Study Tracker" }],
                properties: fullDb.properties
            },
            error: "",
            oversized: false,
            uncertain: false
        });
        assert.strictEqual(hRepl.st.busy, false);
        assert.strictEqual(hRepl.st.statusIsError, false);
        assert.ok(hRepl.st.statusMessage.includes("Created replacement"));
        assert.strictEqual(hRepl.createdDatabases.length, 1);
        assert.strictEqual(hRepl.createdDatabases[0].id, replDbId);
        assert.strictEqual(hRepl.getSetupSucceededCount(), 1);
        assert.strictEqual(hRepl.requests.length, 3);
        assert.strictEqual(hRepl.requests[2].method, "PATCH");
        assert.strictEqual(hRepl.requests[2].path, `/blocks/${parentPageId}/children`);
    }

    // 8J: Legacy queue migration merges & deduplicates into an ALREADY-EXISTING dedicated queue
    {
        const existingItem = Notion.createQueueItem(25 * 60, todayMidday, "Math", "pomodoro", authDb, "11111111-2222-4333-8444-555555555555");
        const existingSynced = Object.assign(
            Notion.createQueueItem(30 * 60, todayMidday, "Physics", "pomodoro", authDb, "22222222-3333-4444-8555-666666666666"),
            { pageId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", createState: "synced", syncStatus: "synced" }
        );
        const legacyOutstanding = {
            id: "legacy_missing_1",
            databaseId: authDb,
            tag: "Coding",
            mode: "tracker",
            durationSeconds: 1800,
            startIso: "2026-10-14T10:00:00+02:00",
            endIso: "2026-10-14T10:30:00+02:00",
            syncStatus: "pending_create",
            annotated: false
        };
        const legacyDupByCid = Object.assign({}, existingItem, { id: "legacy_different_id" });
        const legacyDupByPage = {
            id: "legacy_page_dup",
            databaseId: authDb,
            tag: "Physics",
            durationSeconds: 1800,
            pageId: existingSynced.pageId,
            syncStatus: "synced"
        };
        const legacyDupByFingerprint = {
            id: "legacy_fp_dup",
            databaseId: authDb,
            tag: "Coding",
            mode: "tracker",
            durationSeconds: 1800,
            startIso: "2026-10-14T10:00:00+02:00",
            endIso: "2026-10-14T10:30:00+02:00",
            syncStatus: "pending_create"
        };

        const merged = Notion.mergeLegacyQueue(
            [existingItem, existingSynced],
            [legacyOutstanding, legacyDupByCid, legacyDupByPage, legacyDupByFingerprint]
        );
        assert.strictEqual(merged.totalLegacy, 4);
        assert.strictEqual(merged.importedCount, 1, "imports outstanding legacy entry even when dedicated queue already exists");
        assert.strictEqual(merged.duplicateCount, 3, "deduplicates by clientSessionId, pageId, and content fingerprint");
        assert.strictEqual(merged.queue.length, 3);
        assert.ok(merged.queue.some((it) => it.id === "legacy_missing_1"), "outstanding legacy item preserved in merged queue");

        // Second pass against already-merged queue confirms 0 new imports and 100% deduplication
        const mergedAgain = Notion.mergeLegacyQueue(merged.queue, [legacyOutstanding, legacyDupByCid]);
        assert.strictEqual(mergedAgain.importedCount, 0);
        assert.strictEqual(mergedAgain.duplicateCount, 2);
        assert.strictEqual(mergedAgain.queue.length, 3);

        // Verify NotionSyncService.qml always merges and persists via _saveQueueToDisk before confirming legacy deletion
        assert.ok(serviceQml.includes("Notion.mergeLegacyQueue(service.queue, legacyQueue)"), "NotionSyncService merges legacy entries against existing queue");
        assert.ok(serviceQml.includes("service._runLegacyMigration("), "NotionSyncService uses shared durable _runLegacyMigration path");
        assert.ok(!/if \(service\._queueFileWasEmpty && \(!service\.queue/.test(serviceQml), "Legacy migration no longer skips non-empty dedicated queues");
    }
}

// =========================================================================
// 13. STATIC SECURITY & ARCHITECTURE AUDIT ASSERTIONS
// =========================================================================
assert.ok(qmldirTxt.includes("singleton NotionSyncService 1.0 NotionSyncService.qml"), "qmldir registers NotionSyncService singleton");
assert.ok(qmldirTxt.includes("singleton StudyTrackerStore 1.0 StudyTrackerStore.qml"), "qmldir registers StudyTrackerStore singleton");
assert.ok(/^pragma Singleton/m.test(serviceQml), "NotionSyncService.qml declares pragma Singleton");
assert.ok(/^pragma Singleton/m.test(storeQml), "StudyTrackerStore.qml declares pragma Singleton");
assert.ok(!/XMLHttpRequest/.test(barQml) && !/XMLHttpRequest/.test(storeQml) && !/XMLHttpRequest/.test(serviceQml), "No unbounded XMLHttpRequest remains");
assert.ok(!/notionRetryTimer|notionConfigFile|notionTargetGeneration|notionSyncInFlight/.test(barQml), "No per-widget Notion sync state/timers remain in BarWidget.qml");
assert.ok(barQml.includes("StudyTrackerStore"), "BarWidget.qml delegates to StudyTrackerStore");
assert.ok(!/\bFileView\b|id:\s*dataFile|id:\s*sessionTicker|id:\s*ensureDir/.test(barQml), "BarWidget.qml is a thin view with no local FileView/timers/ensureDir");
assert.ok(!serviceQml.includes("historyDataFile") && !serviceQml.includes("_flushHistoryPatches"), "NotionSyncService.qml no longer has historyDataFile or _flushHistoryPatches");
assert.ok(!serviceQml.includes("notionConfigFile.setText(") && !serviceQml.includes("notionQueueFile.setText("), "NotionSyncService.qml never calls FileView.setText()");
assert.ok(!storeQml.includes("dataFile.setText(") && storeQml.includes("atomicQueueWriteCmd") && storeQml.includes("onHistoryAnnotationApplied"), "StudyTrackerStore.qml owns serialized atomic data.json writes and historyAnnotationApplied persistence");
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
assert.ok(!/PATCH.*\/pages\//.test(stripComments(barQml)) && !/PATCH.*\/pages\//.test(stripComments(storeQml)) && !/PATCH.*\/pages\//.test(stripComments(serviceQml)) && !/PATCH.*\/pages\//.test(stripComments(notionCode)), "No PATCH /pages/{id} paths remain anywhere");
assert.ok(!/\bTextField\s*\{/.test(notionTabQml), "No raw TextField in NotionTab.qml");
assert.ok(!/\bTextField\s*\{/.test(colorPickerQml), "No raw TextField in ColorPicker.qml");
assert.ok(!/\bTextField\s*\{/.test(tagMenuQml), "No raw TextField in TagMenu.qml");
assert.ok(notionTabQml.includes("NotionSyncService"), "NotionTab.qml binds to shared NotionSyncService");
assert.ok(panelQml.includes("NotionSyncService"), "Panel.qml reads Notion counts from shared NotionSyncService");
assert.ok(notionTabQml.includes("width: Math.min(implicitWidth, Style.space(320))"), "NotionTab.qml caps PanelToolTip width");
assert.ok(notionTabQml.includes("_suppressCredentialCommit") && /NotionSyncService\.saveConfig\(\{\s*\n\s*token:\s*tokenField\.text,\s*\n\s*databaseInput:\s*dbField\.text,\s*\n\s*enabled:\s*wantEnabled/.test(notionTabQml), "NotionTab.qml uses single saveConfig on toggle");
assert.ok(/function paste\(\)\s*\{[\s\S]*?field\.forceActiveFocus\(\)[\s\S]*?field\.requestBoundedPaste\(false\)/.test(boundedFieldQml), "BoundedTextField.qml calls field.forceActiveFocus() in paste()");

// Zero bare animation durations (must use Style.duration(...)) across Panel, StatsTab, TagMenu, ColorPicker, Segmented
for (const [name, src] of [
    ["Panel.qml", panelQml],
    ["StatsTab.qml", statsTabQml],
    ["TagMenu.qml", tagMenuQml],
    ["ColorPicker.qml", colorPickerQml],
    ["Segmented.qml", segmentedQml]
]) {
    const bareMatch = stripComments(src).match(/\bduration:\s*\d+/);
    assert.strictEqual(bareMatch, null, `${name} must not have bare animation duration (${bareMatch && bareMatch[0]})`);
}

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
// 14. LIVE SUBPROCESS TEST: ATOMIC WRITER + REAL CURL PIPELINE
// =========================================================================
async function runRealCurlPipelineTests() {
    const httpPipeMatch = serviceQml.match(/readonly property string httpPipelineCmd:\s*([\s\S]*?)\n\n\s*\/\/ Constant POSIX sh atomic/);
    assert.ok(httpPipeMatch, "httpPipelineCmd found in NotionSyncService.qml");
    const httpPipeCmd = vm.runInNewContext(httpPipeMatch[1]);
    assert.ok(httpPipeCmd.startsWith("curl -q "), "curl disables ~/.curlrc via -q as its first flag");
    assert.ok(httpPipeCmd.includes("--proto =https") && httpPipeCmd.includes("--max-redirs 0") && httpPipeCmd.includes("-K -") && httpPipeCmd.includes("head -c"));

    // Verify atomicQueueWriteCmd via real subprocess execution (0600 mode, flock, exiting SIGTERM trap, symlink guard, conv=fsync,nocreat, mv -fT, parent-dir fsync)
    const atomicWriteMatch = serviceQml.match(/readonly property string atomicQueueWriteCmd:\s*([\s\S]*?)\n\n\s*Process \{/);
    assert.ok(atomicWriteMatch, "atomicQueueWriteCmd found in NotionSyncService.qml");
    const atomicWriteCmd = vm.runInNewContext(atomicWriteMatch[1]);
    assert.ok(
        atomicWriteCmd.includes("umask 077")
        && atomicWriteCmd.includes('[ ! -L "$dir" ]')
        && atomicWriteCmd.includes('[ ! -L "$1" ]')
        && atomicWriteCmd.includes('[ ! -L "$lock" ]')
        && atomicWriteCmd.includes('exec 9>>"$lock"')
        && atomicWriteCmd.includes('chmod 600 -- "$lock"')
        && atomicWriteCmd.includes("flock -w 4 9")
        && atomicWriteCmd.includes("trap 'exit 143' TERM")
        && atomicWriteCmd.includes('chmod 600 -- "$tmp"')
        && atomicWriteCmd.includes("conv=fsync,nocreat")
        && atomicWriteCmd.includes('mv -fT -- "$tmp" "$1"')
        && atomicWriteCmd.includes('sync -- "$dir"'),
        "atomicQueueWriteCmd enforces symlink guards, append flock, exiting traps, chmod 600, conv=fsync,nocreat, mv -fT, and dir sync"
    );
    assert.ok(atomicWriteCmd.indexOf("flock -w 4 9") < atomicWriteCmd.indexOf("mktemp"), "exclusive flock acquired before creating temp file");
    assert.ok(atomicWriteCmd.indexOf('chmod 600 -- "$tmp"') < atomicWriteCmd.indexOf("conv=fsync,nocreat"), "chmod 600 runs before dd conv=fsync,nocreat");
    assert.ok(atomicWriteCmd.indexOf('mv -fT -- "$tmp" "$1"') < atomicWriteCmd.indexOf('sync -- "$dir"'), "parent directory sync runs after mv -fT rename");
    const writeTmp = fs.mkdtempSync(path.join(os.tmpdir(), "study-tracker-atomic-"));
    const shimBin = fs.mkdtempSync(path.join(os.tmpdir(), "study-tracker-syncshim-"));
    try {
        const qFile = path.join(writeTmp, "notion-queue.json");
        const bigQueuePayload = JSON.stringify({
            queue: Array.from({ length: 120 }, (_, i) => ({ id: "nq_" + i, desc: "Note 🎯 " + "x".repeat(800) }))
        }, null, 2);
        execFileSync("timeout", ["-k", "1", "5s", "sh", "-c", atomicWriteCmd, "sh", qFile], { input: bigQueuePayload });
        assert.strictEqual(fs.statSync(qFile).mode & 0o777, 0o600, "atomic queue write enforces 0600 permissions");
        assert.strictEqual(fs.statSync(qFile + ".lock").mode & 0o777, 0o600, "lockfile enforces 0600 permissions");
        assert.strictEqual(fs.readFileSync(qFile, "utf8"), bigQueuePayload, "atomic queue write preserves large UTF-8 payload verbatim");
        assert.strictEqual(fs.readdirSync(writeTmp).filter((f) => f.includes(".tmp.")).length, 0, "no temporary files left behind after atomic rename");

        // Verify sync -- <parentDir> runs AFTER mv -fT has already renamed the new queue into place
        const syncLog = path.join(shimBin, "sync.log");
        const fakeSync = path.join(shimBin, "sync");
        const syncProbePayload = '{"queue":[{"id":"sync_probe","createState":"uncertain"}]}';
        fs.writeFileSync(
            fakeSync,
            `#!/bin/sh\nprintf '%s|%s\n' "$*" "$(cat '${qFile}')" > '${syncLog}'\nexec /usr/bin/sync "$@"\n`,
            { mode: 0o755 }
        );
        const shimEnv = Object.assign({}, process.env, { PATH: shimBin + ":" + process.env.PATH });
        execFileSync("timeout", ["-k", "1", "5s", "sh", "-c", atomicWriteCmd, "sh", qFile], { input: syncProbePayload, env: shimEnv });
        const recorded = fs.readFileSync(syncLog, "utf8").trim();
        assert.strictEqual(recorded, `-- ${writeTmp}|${syncProbePayload}`, "sync -- <parentDir> runs only after mv -fT commits the renamed file");

        // Failure case 1: parent directory sync failure must fail the write-ahead save (non-zero exit -> blocks POST /pages)
        fs.writeFileSync(fakeSync, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
        let dirSyncFailed = false;
        try {
            execFileSync("timeout", ["-k", "1", "5s", "sh", "-c", atomicWriteCmd, "sh", qFile], { input: '{"queue":[]}', env: shimEnv, stdio: "pipe" });
        } catch (e) {
            dirSyncFailed = (e.status !== 0);
        }
        assert.strictEqual(dirSyncFailed, true, "parent directory sync failure exits non-zero so write-ahead save is not acknowledged");

        // Failure case 2: read-only directory must exit non-zero and preserve existing file untouched
        execFileSync("timeout", ["-k", "1", "5s", "sh", "-c", atomicWriteCmd, "sh", qFile], { input: bigQueuePayload });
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

        // Failure case 3: timeout cleans up temporary file cleanly
        const timeoutDir = path.join(writeTmp, "to-check");
        fs.mkdirSync(timeoutDir, { mode: 0o700 });
        const timeoutCode = await new Promise((resolve, reject) => {
            const tp = spawn("timeout", ["-k", "1", "0.4s", "sh", "-c", atomicWriteCmd, "sh", path.join(timeoutDir, "notion-queue.json")]);
            tp.stdin.write("stalled-without-eof");
            tp.on("error", reject);
            tp.on("close", (code) => resolve(code));
        });
        assert.strictEqual(timeoutCode, 124, "stalled write times out cleanly");
        assert.deepStrictEqual(fs.readdirSync(timeoutDir).filter((f) => f.includes(".tmp.")), [], "timeout cleans up temporary queue file");

        // Failure case 4: live SIGTERM trap exits 143, deletes temp file, and leaves existing target untouched
        const termDir = path.join(writeTmp, "term-check");
        fs.mkdirSync(termDir, { mode: 0o700 });
        const termTarget = path.join(termDir, "notion-queue.json");
        fs.writeFileSync(termTarget, '{"queue":[{"id":"original"}]}', { mode: 0o600 });
        // 4a: Process-group SIGTERM (mirrors `timeout` killing sh + dd)
        const termExit = await new Promise((resolve, reject) => {
            const tp = spawn("sh", ["-c", atomicWriteCmd, "sh", termTarget], { detached: true });
            let sentTerm = false;
            const poll = setInterval(() => {
                if (!sentTerm && fs.readdirSync(termDir).some((f) => f.includes(".tmp."))) {
                    sentTerm = true;
                    clearInterval(poll);
                    try { process.kill(-tp.pid, "SIGTERM"); } catch (e) {}
                }
            }, 10);
            const safety = setTimeout(() => {
                clearInterval(poll);
                if (!sentTerm) {
                    sentTerm = true;
                    try { process.kill(-tp.pid, "SIGTERM"); } catch (e) {}
                }
            }, 2000);
            tp.stdin.write('{"queue":[{"id":"aborted-payload"}]}');
            tp.on("error", (e) => { clearInterval(poll); clearTimeout(safety); reject(e); });
            tp.on("close", (code, signal) => {
                clearInterval(poll);
                clearTimeout(safety);
                resolve({ code, signal });
            });
        });
        assert.strictEqual(termExit.code, 143, "process-group SIGTERM trap exits cleanly with status 143 (never continues into mv)");
        assert.deepStrictEqual(fs.readdirSync(termDir).filter((f) => f.includes(".tmp.")), [], "process-group SIGTERM trap deletes temporary file");
        assert.strictEqual(fs.readFileSync(termTarget, "utf8"), '{"queue":[{"id":"original"}]}', "process-group SIGTERM leaves existing target file untouched");

        // 4b: SIGTERM to sh right before dd completes (old non-exiting trap would continue into mv -f and overwrite target)
        const termExitRace = await new Promise((resolve, reject) => {
            const tp = spawn("sh", ["-c", atomicWriteCmd, "sh", termTarget]);
            let sentTerm = false;
            const poll = setInterval(() => {
                if (!sentTerm && fs.readdirSync(termDir).some((f) => f.includes(".tmp."))) {
                    sentTerm = true;
                    clearInterval(poll);
                    tp.kill("SIGTERM");
                    tp.stdin.end();
                }
            }, 10);
            const safety = setTimeout(() => {
                clearInterval(poll);
                if (!sentTerm) {
                    sentTerm = true;
                    tp.kill("SIGTERM");
                    tp.stdin.end();
                }
            }, 2000);
            tp.stdin.write('{"queue":[{"id":"aborted-race-payload"}]}');
            tp.on("error", (e) => { clearInterval(poll); clearTimeout(safety); reject(e); });
            tp.on("close", (code, signal) => {
                clearInterval(poll);
                clearTimeout(safety);
                resolve({ code, signal });
            });
        });
        assert.strictEqual(termExitRace.code, 143, "SIGTERM delivered to sh before mv exits 143 without overwriting target");
        assert.deepStrictEqual(fs.readdirSync(termDir).filter((f) => f.includes(".tmp.")), [], "SIGTERM race deletes temporary file");
        assert.strictEqual(fs.readFileSync(termTarget, "utf8"), '{"queue":[{"id":"original"}]}', "SIGTERM race leaves existing target file untouched");

        // Failure case 5: symlink rejection on lock, target, and parent dir (never truncates or chmods symlink target)
        const symAtomicDir = path.join(writeTmp, "sym-atomic");
        fs.mkdirSync(symAtomicDir, { mode: 0o700 });
        const symVictim = path.join(writeTmp, "victim-atomic.txt");
        fs.writeFileSync(symVictim, "DO_NOT_TRUNCATE_OR_CHMOD", { mode: 0o644 });
        fs.chmodSync(symVictim, 0o644);

        // 5a: symlink lockfile
        const lockSymTarget = path.join(symAtomicDir, "lock-test.json");
        fs.symlinkSync(symVictim, lockSymTarget + ".lock");
        let lockSymFailed = false;
        try {
            execFileSync("sh", ["-c", atomicWriteCmd, "sh", lockSymTarget], { input: '{"queue":[]}', stdio: "pipe" });
        } catch (e) {
            lockSymFailed = (e.status !== 0);
        }
        assert.strictEqual(lockSymFailed, true, "rejects symlinked lockfile");
        assert.strictEqual(fs.existsSync(lockSymTarget), false, "symlinked lockfile prevents writing target");
        assert.strictEqual(fs.readFileSync(symVictim, "utf8"), "DO_NOT_TRUNCATE_OR_CHMOD", "symlinked lockfile target NOT truncated");
        assert.strictEqual(fs.statSync(symVictim).mode & 0o777, 0o644, "symlinked lockfile target NOT chmodded");

        // 5b: symlink target file
        const targetSymFile = path.join(symAtomicDir, "target-test.json");
        fs.symlinkSync(symVictim, targetSymFile);
        let targetSymFailed = false;
        try {
            execFileSync("sh", ["-c", atomicWriteCmd, "sh", targetSymFile], { input: '{"queue":[]}', stdio: "pipe" });
        } catch (e) {
            targetSymFailed = (e.status !== 0);
        }
        assert.strictEqual(targetSymFailed, true, "rejects symlinked target file");
        assert.strictEqual(fs.readFileSync(symVictim, "utf8"), "DO_NOT_TRUNCATE_OR_CHMOD", "symlinked target file NOT modified");
        assert.strictEqual(fs.statSync(symVictim).mode & 0o777, 0o644, "symlinked target file mode NOT changed");

        // 5c: symlink parent directory
        const dirSymLink = path.join(writeTmp, "dir-link");
        fs.symlinkSync(symAtomicDir, dirSymLink);
        const dirSymFile = path.join(dirSymLink, "inside-link.json");
        let dirSymFailed = false;
        try {
            execFileSync("sh", ["-c", atomicWriteCmd, "sh", dirSymFile], { input: '{"queue":[]}', stdio: "pipe" });
        } catch (e) {
            dirSymFailed = (e.status !== 0);
        }
        assert.strictEqual(dirSymFailed, true, "rejects symlinked parent directory");
        assert.strictEqual(fs.existsSync(path.join(symAtomicDir, "inside-link.json")), false);
    } finally {
        fs.rmSync(writeTmp, { recursive: true, force: true });
        fs.rmSync(shimBin, { recursive: true, force: true });
    }

    // Adapt only protocol/socket flags for local Unix-socket test while preserving exact curl -q, -K -, and head -c logic
    const sockPath = path.join(os.tmpdir(), "study-tracker-curl-" + process.pid + "-" + Date.now() + ".sock");
    const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "study-tracker-curlrc-"));
    // Poison ~/.curlrc in fake HOME to prove live `curl -q` ignores user curlrc
    fs.writeFileSync(path.join(fakeHome, ".curlrc"), 'write-out = "POISONED_BY_CURLRC\\n"\n', { mode: 0o600 });
    const curlEnv = Object.assign({}, process.env, { HOME: fakeHome });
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
        // Derive localCmd directly from production httpPipelineCmd (only swapping HTTPS proto flags for local Unix socket)
        const localCmd = httpPipeCmd.replace('--proto =https --proto-redir =https', '--noproxy "*" --unix-socket "$3"');
        assert.ok(localCmd.startsWith("curl -q ") && localCmd.includes('--unix-socket "$3"'), "localCmd derived directly from production httpPipelineCmd");

        // Test A1: Real chunked 2 MB response through production httpPipelineCmd is hard-capped & detected as oversized
        const markerOver = Notion.makeResponseMarker();
        const cfgOver = [
            'url = "http://localhost/v1/oversized-chunked"',
            'request = "POST"',
            'header = "Authorization: Bearer ntn_test_tok"',
            'write-out = "\\n' + markerOver + '%{http_code}__%{exitcode}__"'
        ].join("\n") + "\n";

        const overOut = await new Promise((resolve, reject) => {
            const p = spawn("timeout", ["-k", "1", "5s", "sh", "-c", localCmd, "sh", String(Notion.MAX_RESPONSE_BYTES), String(Notion.MAX_STREAM_BYTES), sockPath], { env: curlEnv });
            let buf = "";
            let bytes = 0;
            let aborted = false;
            p.stdout.on("data", (d) => {
                if (aborted) return;
                bytes += d.length;
                if (bytes >= Notion.MAX_STREAM_BYTES) {
                    aborted = true;
                    buf = "";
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

        // Test A2: Exercise head -c + stream collector >= Notion.MAX_STREAM_BYTES abort path (matching NotionSyncService.qml)
        const overStreamOut = await new Promise((resolve, reject) => {
            const p = spawn("timeout", ["-k", "1", "5s", "sh", "-c", localCmd, "sh", String(4 * 1024 * 1024), String(Notion.MAX_STREAM_BYTES), sockPath], { env: curlEnv });
            let buf = "";
            let bytes = 0;
            let aborted = false;
            p.stdout.on("data", (d) => {
                if (aborted) return;
                bytes += d.length;
                if (bytes >= Notion.MAX_STREAM_BYTES) {
                    aborted = true;
                    buf = "";
                    p.kill();
                    return;
                }
                buf += d.toString("utf8");
            });
            p.on("error", reject);
            p.on("close", () => resolve({ buf, bytes, aborted }));
            p.stdin.end(cfgOver);
        });
        assert.strictEqual(overStreamOut.bytes, Notion.MAX_STREAM_BYTES, "head -c caps stream exactly at MAX_STREAM_BYTES");
        assert.strictEqual(overStreamOut.aborted, true, "stream collector aborts at >= MAX_STREAM_BYTES matching NotionSyncService.qml");
        const parsedOverStream = Notion.parseBoundedCurlOutput(overStreamOut.buf, markerOver, Notion.MAX_RESPONSE_BYTES, overStreamOut.aborted);
        assert.strictEqual(parsedOverStream.ok, false);
        assert.strictEqual(parsedOverStream.oversized, true);
        assert.strictEqual(parsedOverStream.uncertain, true);

        // Test B: Valid JSON with quotes, backslashes, newlines, $(id), and UTF-8 emoji round-trips losslessly through `curl -q -K -` (ignoring poisoned ~/.curlrc)
        const markerEcho = Notion.makeResponseMarker();
        const hostileDesc = 'Note "quoted" \\ slash\nline2 $(id) `uname` 🎯';
        const rawCfg = Notion.buildCurlConfig("POST", "/echo", { desc: hostileDesc }, "ntn_test_secret", markerEcho);
        assert.strictEqual(rawCfg.ok, true);
        const localEchoCfg = rawCfg.configText.replace("https://api.notion.com/v1", "http://localhost/v1");

        const echoOut = await new Promise((resolve, reject) => {
            const p = spawn("timeout", ["-k", "1", "5s", "sh", "-c", localCmd, "sh", String(Notion.MAX_RESPONSE_BYTES), String(Notion.MAX_STREAM_BYTES), sockPath], { env: curlEnv });
            let buf = "";
            p.stdout.on("data", (d) => { buf += d.toString("utf8"); });
            p.on("error", reject);
            p.on("close", () => resolve(buf));
            p.stdin.end(localEchoCfg);
        });

        assert.strictEqual(echoOut.includes("POISONED_BY_CURLRC"), false, "live curl -q ignores ~/.curlrc");
        const parsedEcho = Notion.parseBoundedCurlOutput(echoOut, markerEcho, Notion.MAX_RESPONSE_BYTES, false);
        assert.strictEqual(parsedEcho.ok, true);
        assert.strictEqual(parsedEcho.status, 200);
        assert.strictEqual(parsedEcho.data.auth, "Bearer ntn_test_secret");
        assert.strictEqual(parsedEcho.data.body.desc, hostileDesc, "payload with quotes, backslashes, newlines, and $(id) round-trips verbatim without shell expansion");
    } finally {
        await new Promise((resolve) => server.close(resolve));
        try { fs.unlinkSync(sockPath); } catch (e) {}
        fs.rmSync(fakeHome, { recursive: true, force: true });
    }
}

runRealCurlPipelineTests().then(() => {
    console.log("All Model.js, Notion.js, sync controller, reconciliation, and bounded HTTP tests passed.");
}).catch((err) => {
    console.error(err);
    process.exit(1);
});
