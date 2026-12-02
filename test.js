const assert = require("assert");
const fs = require("fs");
const vm = require("vm");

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
assert.strictEqual(Model.sessionBlocksCount(87 * 60, 90), 0); // 87m < 90m - 2m
assert.strictEqual(Model.sessionBlocksCount(88 * 60, 90), 1); // 88m >= 90m - 2m (2m grace)
assert.strictEqual(Model.sessionBlocksCount(180 * 60, 90), 2); // 180m = 2x Ultradian

const consHours = Model.calculateConsistency(history, 1800, {
    goalMode: "hours",
    targetHours: 1.0,
    weekendsEnabled: true
});
assert.strictEqual(consHours.goalStreak, 2); // Today (1h) + Yesterday (1h)
assert.strictEqual(consHours.weekDays.length, 7);

const consBlocks = Model.calculateConsistency(
    [{ id: "b1", tag: "Coding", duration: 180 * 60, timestamp: now.toISOString() }],
    88 * 60,
    { goalMode: "blocks", targetBlocks: 3, blockPreset: "ultradian", weekendsEnabled: false }
);
const todayIdx = (now.getDay() + 6) % 7;
assert.strictEqual(consBlocks.weekDays[todayIdx].blocks, 3); // 2 from 180m + 1 from 88m live

// Live session crossing midnight (00:30 local on Wednesday Oct 14, 2026, 90m live -> 60m Tue + 30m Wed)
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

// 6. Midnight session splitting (22:00 -> 01:00 = 2h day 1 + 1h day 2)
const afterMidnight = new Date(2026, 9, 14, 1, 0, 0); // 01:00 local time
const splitRecs = Model.splitSessionRecords(3 * 3600, afterMidnight, "Coding", "tracker");
assert.strictEqual(splitRecs.length, 2);
assert.strictEqual(splitRecs[0].duration, 3600);  // 00:00..01:00 on Oct 14
assert.strictEqual(splitRecs[0].fullDuration, 0);
assert.strictEqual(Model.dateKey(new Date(splitRecs[0].timestamp)), "2026-10-14");
assert.strictEqual(splitRecs[1].duration, 7200);  // 22:00..24:00 on Oct 13 (no 1s loss, primary segment)
assert.strictEqual(splitRecs[1].fullDuration, 3 * 3600);
assert.strictEqual(Model.dateKey(new Date(splitRecs[1].timestamp)), "2026-10-13");

// Verify that midnight-split sessions preserve blocks on the majority day & match today/all stats
const todayEarly = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 30, 0);
const cross90 = Model.splitSessionRecords(90 * 60, todayEarly, "Coding", "pomodoro");
assert.strictEqual(cross90.length, 2);
assert.strictEqual(cross90[0].fullDuration, 0);
assert.strictEqual(cross90[1].fullDuration, 90 * 60);
const crossBlocks = Model.calculateConsistency(cross90, 0, { goalMode: "blocks", targetBlocks: 1, blockPreset: "ultradian" });
assert.strictEqual(crossBlocks.weekDays[todayIdx].blocks, 0); // Only 30m today
if (todayIdx > 0) assert.strictEqual(crossBlocks.weekDays[todayIdx - 1].blocks, 1); // 60m yesterday gets the block
const crossTagAll = Model.aggregateTagStats(cross90, "all");
assert.strictEqual(crossTagAll.tags[0].sessionCount, 1);
const crossQual = Model.calculateSessionQuality(cross90, "all");
assert.strictEqual(crossQual.totalCount, 1);
assert.strictEqual(crossQual.totalSeconds, 90 * 60);
assert.strictEqual(crossQual.tiers[0].count, 1); // Classified as Deep (>= 50m)
assert.strictEqual(crossQual.tiers[1].count, 0);
assert.strictEqual(crossQual.tiers[2].count, 0);
const crossTagToday = Model.aggregateTagStats(cross90, "today");
const crossQualToday = Model.calculateSessionQuality(cross90, "today");
assert.strictEqual(crossTagToday.grandTotalSeconds, 30 * 60);
assert.strictEqual(crossTagToday.tags[0].sessionCount, 1);
assert.strictEqual(crossQualToday.totalSeconds, 30 * 60);
assert.strictEqual(crossQualToday.totalCount, 1);
assert.strictEqual(crossQualToday.tiers[0].seconds, 30 * 60);

// Also verify when majority of a midnight-split session is after midnight (30m yesterday + 60m today)
const todayOneAm = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 1, 0, 0);
const cross90TodayMaj = Model.splitSessionRecords(90 * 60, todayOneAm, "Coding", "pomodoro");
assert.strictEqual(cross90TodayMaj[0].fullDuration, 90 * 60);
assert.strictEqual(cross90TodayMaj[1].fullDuration, 0);
const crossBlocksTodayMaj = Model.calculateConsistency(cross90TodayMaj, 0, { goalMode: "blocks", targetBlocks: 1, blockPreset: "ultradian" });
assert.strictEqual(crossBlocksTodayMaj.weekDays[todayIdx].blocks, 1);
assert.strictEqual(Model.calculateSessionQuality(cross90TodayMaj, "week").totalCount, 1);
assert.strictEqual(Model.calculateSessionQuality(cross90TodayMaj, "today").totalSeconds, 60 * 60);

// 7. Rest-day streak bridging across weekends when weekendsEnabled is false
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

// 8. Deep Work Quality (Shallow <25m, Focused 25-50m, Deep >=50m)
const qualHist = [
    { id: "q1", tag: "Math", duration: 15 * 60, timestamp: now.toISOString() },   // Shallow (900s)
    { id: "q2", tag: "Coding", duration: 30 * 60, timestamp: now.toISOString() }, // Focused (1800s)
    { id: "q3", tag: "Physics", duration: 90 * 60, timestamp: now.toISOString() } // Deep (5400s)
];
const qual = Model.calculateSessionQuality(qualHist, "today");
assert.strictEqual(qual.totalCount, 3);
assert.strictEqual(qual.tiers[0].count, 1); // Deep
assert.strictEqual(qual.tiers[1].count, 1); // Focused
assert.strictEqual(qual.tiers[2].count, 1); // Shallow
assert.strictEqual(qual.deepPct, 67);

// 9. Storage permission protection & repair (0700 dir, 0600 data.json)
const { execFileSync } = require("child_process");
const os = require("os");
const path = require("path");
const barQml = fs.readFileSync(__dirname + "/BarWidget.qml", "utf8");
const cmdMatch = barQml.match(/command:\s*\["sh",\s*"-c",\s*"((?:[^"\\]|\\.)*)"/);
assert.ok(cmdMatch, "ensureDir shell command found in BarWidget.qml");
const shellCmd = JSON.parse(`"${cmdMatch[1]}"`);
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "study-tracker-test-"));
try {
    const freshDir = path.join(tmpRoot, "fresh", "study-tracker");
    const freshFile = path.join(freshDir, "data.json");
    const freshNotion = path.join(freshDir, "notion.json");
    execFileSync("sh", ["-c", `umask 022; ${shellCmd}`, "sh", freshDir, freshFile, freshNotion]);
    assert.strictEqual(fs.statSync(freshDir).mode & 0o777, 0o700);
    assert.strictEqual(fs.statSync(freshFile).mode & 0o777, 0o600);
    assert.strictEqual(fs.statSync(freshNotion).mode & 0o777, 0o600);

    const existingDir = path.join(tmpRoot, "existing");
    const existingFile = path.join(existingDir, "data.json");
    const existingNotion = path.join(existingDir, "notion.json");
    fs.mkdirSync(existingDir, 0o755);
    fs.chmodSync(existingDir, 0o755);
    fs.writeFileSync(existingFile, '{"history":[{"id":"1"}]}', { mode: 0o644 });
    fs.chmodSync(existingFile, 0o644);
    fs.writeFileSync(existingNotion, '{"token":"secret"}', { mode: 0o644 });
    fs.chmodSync(existingNotion, 0o644);
    execFileSync("sh", ["-c", `umask 022; ${shellCmd}`, "sh", existingDir, existingFile, existingNotion]);
    assert.strictEqual(fs.statSync(existingDir).mode & 0o777, 0o700);
    assert.strictEqual(fs.statSync(existingFile).mode & 0o777, 0o600);
    assert.strictEqual(fs.statSync(existingNotion).mode & 0o777, 0o600);
    assert.strictEqual(fs.readFileSync(existingFile, "utf8"), '{"history":[{"id":"1"}]}');
    assert.strictEqual(fs.readFileSync(existingNotion, "utf8"), '{"token":"secret"}');
} finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
}

// 10. Notion.js: ID extraction, schema inspection, payloads, and offline queue
const notionCode = fs.readFileSync(__dirname + "/Notion.js", "utf8");
const Notion = {};
vm.runInNewContext(notionCode, Notion);

assert.strictEqual(
    Notion.extractDatabaseId("https://www.notion.so/myws/Study-Log-0123456789abcdef0123456789abcdef?v=fedcba9876543210fedcba9876543210"),
    "01234567-89ab-cdef-0123-456789abcdef"
);
assert.strictEqual(
    Notion.extractDatabaseId("01234567-89AB-CDEF-0123-456789ABCDEF"),
    "01234567-89ab-cdef-0123-456789abcdef"
);
assert.strictEqual(Notion.extractDatabaseId("not-a-db-id"), "");

assert.strictEqual(Notion.sessionDepthLabel(22 * 60), "Shallow");
assert.strictEqual(Notion.sessionDepthLabel(23 * 60), "Focused");
assert.strictEqual(Notion.sessionDepthLabel(48 * 60), "Deep");
assert.strictEqual(Notion.formatSessionTitle("Math", 25 * 60), "Math · 25m");
assert.strictEqual(Notion.formatSessionTitle("Coding", 90 * 60), "Coding · 1h 30m");
assert.strictEqual(Notion.hexToNotionColor("#3b82f6"), "blue");
assert.strictEqual(Notion.hexToNotionColor("#ef4444"), "red");
assert.strictEqual(Notion.hexToNotionColor("#10b981"), "green");

// Schema inspection: Description uses title column by default; strictly additive missingPatch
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
assert.deepStrictEqual(Array.from(inspectedEmpty.missingNames), ["Tag", "Duration", "Confidence", "Depth", "Date"]);
assert.strictEqual(inspectedEmpty.missingPatch["Custom Note"], undefined);
assert.strictEqual(inspectedEmpty.missingPatch.Tag.select.options.length, 2);

const fullDb = {
    title: [{ plain_text: "My Study Log" }],
    properties: {
        Tag: { id: "p_tag", type: "select" },
        Duration: { id: "p_dur", type: "number" },
        Description: { id: "title", type: "title" },
        Confidence: { id: "p_conf", type: "select" },
        Depth: { id: "p_dep", type: "select" },
        Date: { id: "p_date", type: "date" }
    }
};
const inspectedFull = Notion.inspectDatabaseSchema(fullDb);
assert.strictEqual(inspectedFull.hasMissing, false);
assert.strictEqual(inspectedFull.descriptionIsTitle, true);

// User renames Description -> Notes (title) and deletes Depth in Notion
const modifiedDb = {
    title: [{ plain_text: "My Study Log" }],
    properties: {
        Tag: { id: "p_tag", type: "select" },
        Duration: { id: "p_dur", type: "number" },
        Notes: { id: "title", type: "title" },
        Confidence: { id: "p_conf", type: "select" },
        Date: { id: "p_date", type: "date" }
    }
};
const inspectedMod = Notion.inspectDatabaseSchema(modifiedDb, null, inspectedFull);
assert.strictEqual(inspectedMod.columns.description.exists, true);
assert.strictEqual(inspectedMod.columns.description.name, "Notes");
assert.strictEqual(inspectedMod.columns.depth.exists, false);

// Payload omits deleted Depth column, leaves title blank until annotated, and writes to renamed Notes title
const qItem = Notion.createQueueItem(50 * 60, new Date(2026, 9, 14, 0, 20, 0), "Math, Linear", "pomodoro");
const createPayload = Notion.buildCreatePagePayload("01234567-89ab-cdef-0123-456789abcdef", qItem, inspectedMod);
assert.deepStrictEqual(Array.from(createPayload.properties.Notes.title), []);
assert.strictEqual(createPayload.properties.Tag.select.name, "Math  Linear"); // comma sanitized
assert.strictEqual(createPayload.properties.Duration.number, 50);
assert.strictEqual(createPayload.properties.Depth, undefined); // omitted cleanly
assert.ok(createPayload.properties.Date.date.start && createPayload.properties.Date.date.end);

// Offline annotation merges into pending_create; synced annotation becomes pending_update and prunes after sync
let queue = [qItem];
queue = Notion.applyAnnotation(queue, qItem.id, "Eigenvalues ch. 4", "Getting There");
assert.strictEqual(queue[0].syncStatus, "pending_create");
assert.strictEqual(queue[0].annotated, true);
const offlineCreatePayload = Notion.buildCreatePagePayload("01234567-89ab-cdef-0123-456789abcdef", queue[0], inspectedMod);
assert.strictEqual(offlineCreatePayload.properties.Notes.title[0].text.content, "Eigenvalues ch. 4");
assert.strictEqual(offlineCreatePayload.properties.Confidence.select.name, "Getting There");
queue = Notion.markSyncResult(queue, qItem.id, { ok: true, pageId: "pg_1", wasCreate: true, includedAnnotation: true });
assert.strictEqual(queue.length, 0); // pruned once both synced and annotated

// Live auto-create -> user annotates later -> patch -> pruned
const qItem2 = Notion.createQueueItem(25 * 60, now, "Physics", "pomodoro");
let q2 = [qItem2];
q2 = Notion.markSyncResult(q2, qItem2.id, { ok: true, pageId: "pg_2", wasCreate: true, includedAnnotation: false });
assert.strictEqual(q2.length, 1);
assert.strictEqual(q2[0].syncStatus, "synced");
assert.strictEqual(Notion.nextPendingItem(q2), null);
q2 = Notion.applyAnnotation(q2, qItem2.id, "Kinematics", "Confident");
assert.strictEqual(q2[0].syncStatus, "pending_update");
const updPayload = Notion.buildUpdatePagePayload(q2[0], inspectedMod);
assert.strictEqual(updPayload.properties.Notes.title[0].text.content, "Kinematics");
assert.strictEqual(updPayload.properties.Confidence.select.name, "Confident");
q2 = Notion.markSyncResult(q2, qItem2.id, { ok: true, pageId: "pg_2", wasCreate: false });
assert.strictEqual(q2.length, 0);

// Failing item skipped by excludeIds in same sync pass
const qItem3 = Notion.createQueueItem(15 * 60, now, "Reading", "tracker");
let q3 = [qItem3];
q3 = Notion.markSyncResult(q3, qItem3.id, { ok: false, error: "Offline" });
assert.strictEqual(q3[0].syncStatus, "error");
assert.strictEqual(Notion.nextPendingItem(q3).id, qItem3.id);
assert.strictEqual(Notion.nextPendingItem(q3, { [qItem3.id]: true }), null);

// Page link detection + auto-create database payload (exact 6 columns in requested order)
assert.strictEqual(
    Notion.isPageNotDatabaseError(400, { message: "Provided ID x is a page, not a database. Use the retrieve page API instead" }, ""),
    true
);
assert.strictEqual(Notion.isPageNotDatabaseError(404, { message: "Could not find database" }, ""), false);
const createDbBody = Notion.buildCreateDatabasePayload("11111111-2222-3333-4444-555555555555", null, ["Math", "Coding"], (t) => Model.tagColor(t, null));
assert.strictEqual(createDbBody.parent.page_id, "11111111-2222-3333-4444-555555555555");
assert.strictEqual(createDbBody.is_inline, true);
assert.strictEqual(createDbBody.description, undefined);
assert.deepStrictEqual(Object.keys(createDbBody.properties), ["Tag", "Duration", "Description", "Confidence", "Depth", "Date"]);
assert.ok(createDbBody.properties.Description && createDbBody.properties.Description.title);
assert.ok(createDbBody.properties.Duration && createDbBody.properties.Duration.formula && createDbBody.properties.Duration.formula.expression.includes('prop("Date")'));
assert.strictEqual(createDbBody.properties.Session, undefined);
assert.strictEqual(createDbBody.properties.Tag.select.options.length, 2);
assert.strictEqual(createDbBody.properties.Confidence.select.options.length, 3);
assert.strictEqual(createDbBody.properties.Depth.select.options.length, 3);

// Formula Duration is read-only and omitted on POST /pages (computed by Notion from Date)
const formulaDb = {
    title: [{ plain_text: "Formula Log" }],
    properties: {
        Tag: { id: "p_tag", type: "select" },
        Duration: { id: "p_dur", type: "formula" },
        Description: { id: "title", type: "title" },
        Confidence: { id: "p_conf", type: "select" },
        Depth: { id: "p_dep", type: "select" },
        Date: { id: "p_date", type: "date" }
    }
};
const inspectedFormula = Notion.inspectDatabaseSchema(formulaDb);
assert.strictEqual(inspectedFormula.hasMissing, false);
assert.strictEqual(inspectedFormula.mismatches.length, 0);
const formulaCreate = Notion.buildCreatePagePayload("01234567-89ab-cdef-0123-456789abcdef", qItem, inspectedFormula);
assert.strictEqual(formulaCreate.properties.Duration, undefined);
assert.ok(formulaCreate.properties.Date.date.start && formulaCreate.properties.Date.date.end);

const calloutBody = Notion.buildTipCalloutPayload();
assert.strictEqual(calloutBody.children[0].type, "callout");
assert.strictEqual(calloutBody.children[0].callout.icon.emoji, "💡");
assert.ok(calloutBody.children[0].callout.rich_text[0].text.content.includes("Drag columns"));

// Empty update payload omits blank fields so Notion edits are never wiped
const partialUpd = Notion.buildUpdatePagePayload({ description: "", confidence: "Confident" }, inspectedMod);
assert.strictEqual(partialUpd.properties.Notes, undefined);
assert.strictEqual(partialUpd.properties.Confidence.select.name, "Confident");
const emptyUpd = Notion.buildUpdatePagePayload({ description: "", confidence: "" }, inspectedMod);
assert.deepStrictEqual(Object.keys(emptyUpd.properties), []);

// Annotating while POST /pages is in flight triggers follow-up pending_update
const inFlightItem = Notion.createQueueItem(25 * 60, now, "Math", "pomodoro");
let qInFlight = Notion.applyAnnotation([inFlightItem], inFlightItem.id, "Vectors", "Getting There");
qInFlight = Notion.markSyncResult(qInFlight, inFlightItem.id, {
    ok: true,
    pageId: "pg_inflight",
    wasCreate: true,
    includedAnnotation: false
});
assert.strictEqual(qInFlight.length, 1);
assert.strictEqual(qInFlight[0].syncStatus, "pending_update");
assert.strictEqual(qInFlight[0].pageId, "pg_inflight");

// dismissItem prunes synced items and keeps unsynced items queued with annotated=true
const syncedDismiss = Notion.markSyncResult([Notion.createQueueItem(20 * 60, now, "Coding", "tracker")], "x", { ok: true });
assert.strictEqual(syncedDismiss.length, 1);
const unsynced = Notion.createQueueItem(20 * 60, now, "Coding", "tracker");
let qDismiss = Notion.dismissItem([unsynced], unsynced.id);
assert.strictEqual(qDismiss.length, 1);
assert.strictEqual(qDismiss[0].annotated, true);
assert.strictEqual(qDismiss[0].syncStatus, "pending_create");
qDismiss = Notion.markSyncResult(qDismiss, unsynced.id, { ok: true, pageId: "pg_d", wasCreate: true, includedAnnotation: false });
assert.strictEqual(qDismiss.length, 0);

const syncedForDismiss = Notion.createQueueItem(20 * 60, now, "Coding", "tracker");
let qDismiss2 = Notion.markSyncResult([syncedForDismiss], syncedForDismiss.id, { ok: true, pageId: "pg_d2", wasCreate: true, includedAnnotation: false });
assert.strictEqual(Notion.dismissItem(qDismiss2, syncedForDismiss.id).length, 0);

// Legacy database with separate Session (title) + Description (rich_text)
const legacyDb = {
    title: [{ plain_text: "Legacy Log" }],
    properties: {
        Session: { id: "title", type: "title" },
        Tag: { id: "p_tag", type: "select" },
        Duration: { id: "p_dur", type: "number" },
        Description: { id: "p_desc", type: "rich_text" },
        Confidence: { id: "p_conf", type: "select" },
        Depth: { id: "p_dep", type: "select" },
        Date: { id: "p_date", type: "date" }
    }
};
const inspectedLegacy = Notion.inspectDatabaseSchema(legacyDb);
assert.strictEqual(inspectedLegacy.descriptionIsTitle, false);
assert.strictEqual(inspectedLegacy.hasMissing, false);
const legacyCreate = Notion.buildCreatePagePayload("01234567-89ab-cdef-0123-456789abcdef", {
    tag: "Physics",
    durationSeconds: 30 * 60,
    startIso: qItem.startIso,
    endIso: qItem.endIso,
    description: "Optics",
    confidence: "Confident"
}, inspectedLegacy);
assert.strictEqual(legacyCreate.properties.Session.title[0].text.content, "Physics · 30m");
assert.strictEqual(legacyCreate.properties.Description.rich_text[0].text.content, "Optics");
const legacyUpd = Notion.buildUpdatePagePayload({ description: "Optics ch. 2", confidence: "" }, inspectedLegacy);
assert.strictEqual(legacyUpd.properties.Description.rich_text[0].text.content, "Optics ch. 2");
assert.strictEqual(legacyUpd.properties.Confidence, undefined);

// parseNotionError formatting
assert.strictEqual(Notion.parseNotionError(0, ""), "Offline or network unreachable");
assert.ok(Notion.parseNotionError(401, '{"message":"API token is invalid."}').includes("Invalid Notion token"));
assert.ok(Notion.parseNotionError(404, '{"message":"Could not find database"}').includes("shared it"));
assert.ok(Notion.parseNotionError(429, "").includes("rate limit"));

console.log("All Model.js and Notion.js tests passed.");
