// Notion.js - Pure logic & payload builders for Study Tracker Notion sync

var API_BASE = "https://api.notion.com/v1";
var API_VERSION = "2022-06-28";
var DEFAULT_MIN_MINUTES = 10;
var MAX_SYNCED_UNANNOTATED = 50;

var COLUMN_ORDER = ["tag", "duration", "description", "confidence", "depth", "date"];

var DEFAULT_COLUMNS = {
    tag: "Tag",
    duration: "Duration",
    description: "Description",
    confidence: "Confidence",
    depth: "Depth",
    date: "Date"
};

var COLUMN_TYPES = {
    tag: "select",
    duration: "formula",
    description: "title",
    confidence: "select",
    depth: "select",
    date: "date"
};

var CONFIDENCE_OPTIONS = [
    { name: "Needs Review", color: "red" },
    { name: "Getting There", color: "yellow" },
    { name: "Confident", color: "green" }
];

var DEPTH_OPTIONS = [
    { name: "Deep", color: "purple" },
    { name: "Focused", color: "blue" },
    { name: "Shallow", color: "gray" }
];

function pad2(n) {
    return n < 10 ? "0" + n : "" + n;
}

// Formats a Date as ISO 8601 with local timezone offset so Notion Calendar shows local times
function toLocalIsoString(d) {
    var date = (d instanceof Date) ? d : new Date(d);
    if (isNaN(date.getTime())) return new Date().toISOString();
    var offMin = -date.getTimezoneOffset();
    var sign = offMin >= 0 ? "+" : "-";
    var absOff = Math.abs(offMin);
    var offH = pad2(Math.floor(absOff / 60));
    var offM = pad2(absOff % 60);
    return date.getFullYear() + "-" + pad2(date.getMonth() + 1) + "-" + pad2(date.getDate())
        + "T" + pad2(date.getHours()) + ":" + pad2(date.getMinutes()) + ":" + pad2(date.getSeconds())
        + sign + offH + ":" + offM;
}

function formatTimeShort(isoStr) {
    var d = new Date(isoStr);
    if (isNaN(d.getTime())) return "";
    return pad2(d.getHours()) + ":" + pad2(d.getMinutes());
}

function formatDurationCompact(totalSeconds) {
    var mins = Math.max(1, Math.round((totalSeconds || 0) / 60));
    var h = Math.floor(mins / 60);
    var m = mins % 60;
    if (h > 0) return m > 0 ? (h + "h " + m + "m") : (h + "h");
    return mins + "m";
}

function formatSessionTitle(tag, durationSeconds) {
    var cleanTag = String(tag || "General").trim() || "General";
    return cleanTag + " · " + formatDurationCompact(durationSeconds);
}

// Matches Model.js calculateSessionQuality grace thresholds (23m Focused, 48m Deep)
function sessionDepthLabel(durationSeconds) {
    var dur = Math.max(0, Math.floor(durationSeconds || 0));
    if (dur >= 48 * 60) return "Deep";
    if (dur >= 23 * 60) return "Focused";
    return "Shallow";
}

// Notion select option names cannot contain commas
function sanitizeSelectName(name) {
    var s = String(name || "General").replace(/,/g, " ").trim();
    return s.length > 0 ? s.slice(0, 100) : "General";
}

function hexToNotionColor(hex) {
    if (!hex || typeof hex !== "string") return "blue";
    var clean = hex.replace("#", "").trim();
    if (clean.length === 3) {
        clean = clean.charAt(0) + clean.charAt(0) + clean.charAt(1) + clean.charAt(1) + clean.charAt(2) + clean.charAt(2);
    }
    if (clean.length !== 6) return "blue";
    var num = parseInt(clean, 16);
    if (isNaN(num)) return "blue";
    var r = ((num >> 16) & 255) / 255;
    var g = ((num >> 8) & 255) / 255;
    var b = (num & 255) / 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b);
    var d = max - min;
    var s = max === 0 ? 0 : d / max;
    if (s < 0.28 || max < 0.25) return "gray";
    var h = 0;
    if (d > 0) {
        if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
        else if (max === g) h = ((b - r) / d + 2) * 60;
        else h = ((r - g) / d + 4) * 60;
    }
    if (h < 15 || h >= 340) return "red";
    if (h < 38) return max < 0.65 ? "brown" : "orange";
    if (h < 70) return "yellow";
    if (h < 175) return "green";
    if (h < 250) return "blue";
    if (h < 295) return "purple";
    return "pink";
}

// Accepts raw 32-hex ID, dashed UUID, or full Notion database URL (strips ?v= view ID first)
function extractDatabaseId(input) {
    var raw = String(input || "").trim();
    if (!raw) return "";
    var noQuery = raw.split("?")[0].split("#")[0];
    var dashed = noQuery.match(/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})/);
    if (dashed) return dashed[1].toLowerCase();
    var hexMatches = noQuery.match(/[0-9a-fA-F]{32}/g);
    if (hexMatches && hexMatches.length > 0) {
        var h = hexMatches[hexMatches.length - 1].toLowerCase();
        return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20);
    }
    return "";
}

function normalizeColumnNames(custom) {
    var res = {};
    for (var k in DEFAULT_COLUMNS) {
        var v = custom && typeof custom[k] === "string" ? custom[k].trim() : "";
        res[k] = v.length > 0 ? v : DEFAULT_COLUMNS[k];
    }
    return res;
}

function extractDbTitle(dbResponse) {
    if (!dbResponse || !Array.isArray(dbResponse.title)) return "";
    var out = "";
    for (var i = 0; i < dbResponse.title.length; i++) {
        out += (dbResponse.title[i] && dbResponse.title[i].plain_text) ? dbResponse.title[i].plain_text : "";
    }
    return out.trim();
}

// Inspects GET /v1/databases/{id} response; strictly additive missingPatch never overwrites user columns
function inspectDatabaseSchema(dbResponse, columnNames, prevSchema, seedTags, tagColorFn) {
    var names = normalizeColumnNames(columnNames);
    var props = (dbResponse && dbResponse.properties && typeof dbResponse.properties === "object")
        ? dbResponse.properties
        : {};
    var prevIds = (prevSchema && prevSchema.propertyIds && typeof prevSchema.propertyIds === "object")
        ? prevSchema.propertyIds
        : {};

    var hasOwn = Object.prototype.hasOwnProperty;
    var titleProp = "";
    var titleId = "";
    var propById = Object.create(null);
    var propByLowerName = Object.create(null);

    for (var pName in props) {
        if (!hasOwn.call(props, pName)) continue;
        var p = props[pName];
        if (!p) continue;
        if (p.id) propById[p.id] = { name: pName, prop: p };
        propByLowerName[pName.toLowerCase()] = { name: pName, prop: p };
        if (p.type === "title") {
            titleProp = pName;
            titleId = p.id || "";
        }
    }

    var columns = {};
    var propertyIds = {};
    var missingNames = [];
    var mismatches = [];
    var missingPatch = {};
    var descriptionIsTitle = true;

    for (var i = 0; i < COLUMN_ORDER.length; i++) {
        var key = COLUMN_ORDER[i];
        var desiredName = names[key];

        if (key === "description") {
            // Prefer Description as the database's title column; also support legacy rich_text Description
            var richFound = null;
            if (hasOwn.call(props, desiredName) && props[desiredName] && props[desiredName].type === "rich_text") {
                richFound = { name: desiredName, prop: props[desiredName] };
            } else if (propByLowerName[desiredName.toLowerCase()] && propByLowerName[desiredName.toLowerCase()].prop.type === "rich_text") {
                richFound = propByLowerName[desiredName.toLowerCase()];
            } else if (hasOwn.call(prevIds, "description") && prevIds.description && propById[prevIds.description] && propById[prevIds.description].prop.type === "rich_text") {
                richFound = propById[prevIds.description];
            }

            if (richFound) {
                descriptionIsTitle = false;
                columns.description = {
                    name: richFound.name,
                    id: richFound.prop.id || "",
                    exists: true,
                    type: "rich_text",
                    typeMatches: true
                };
                if (richFound.prop.id) propertyIds.description = richFound.prop.id;
            } else if (titleProp) {
                descriptionIsTitle = true;
                columns.description = {
                    name: titleProp,
                    id: titleId,
                    exists: true,
                    type: "title",
                    typeMatches: true
                };
                if (titleId) propertyIds.description = titleId;
            } else {
                descriptionIsTitle = true;
                columns.description = { name: desiredName, id: "", exists: false, type: "", typeMatches: false };
                missingNames.push(desiredName);
                missingPatch[desiredName] = { title: {} };
            }
            continue;
        }

        var expectedType = COLUMN_TYPES[key];

        // 1. Exact or case-insensitive name match; 2. Fallback to cached property ID if user renamed it in Notion
        var found = null;
        if (hasOwn.call(props, desiredName) && props[desiredName]) {
            found = { name: desiredName, prop: props[desiredName] };
        } else if (propByLowerName[desiredName.toLowerCase()]) {
            found = propByLowerName[desiredName.toLowerCase()];
        } else if (hasOwn.call(prevIds, key) && prevIds[key] && propById[prevIds[key]]
            && (propById[prevIds[key]].prop.type === expectedType || (key === "duration" && propById[prevIds[key]].prop.type === "number"))) {
            found = propById[prevIds[key]];
        }

        if (found) {
            var matchesType = (key === "duration")
                ? (found.prop.type === "formula" || found.prop.type === "number")
                : (found.prop.type === expectedType);
            columns[key] = {
                name: found.name,
                id: found.prop.id || "",
                exists: true,
                type: found.prop.type,
                typeMatches: matchesType
            };
            if (found.prop.id) propertyIds[key] = found.prop.id;
            if (!matchesType) {
                mismatches.push(found.name + " (is " + found.prop.type + ", expected " + expectedType + ")");
            }
        } else {
            columns[key] = {
                name: desiredName,
                id: "",
                exists: false,
                type: "",
                typeMatches: false
            };
            missingNames.push(desiredName);
            missingPatch[desiredName] = buildColumnDefinition(key, seedTags, tagColorFn, names.date);
        }
    }

    // Ensure a newly added Duration formula references the resolved Date column name (even if renamed)
    if (missingPatch[names.duration] && columns.date && columns.date.name) {
        missingPatch[names.duration] = buildColumnDefinition("duration", seedTags, tagColorFn, columns.date.name);
    }

    return {
        dbTitle: extractDbTitle(dbResponse) || "Notion Database",
        titleProp: titleProp || names.description,
        titleId: titleId,
        descriptionIsTitle: descriptionIsTitle,
        columns: columns,
        propertyIds: propertyIds,
        missingNames: missingNames,
        mismatches: mismatches,
        missingPatch: missingPatch,
        hasMissing: missingNames.length > 0
    };
}

// Notion Formula 2.0: formats Date start→end cleanly as "2h", "1h 30m", or "25m"
function buildDurationFormula(dateColName) {
    var col = String(dateColName || DEFAULT_COLUMNS.date).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    return 'let(m, round(dateBetween(dateEnd(prop("' + col + '")), dateStart(prop("' + col + '")), "seconds") / 60), '
        + 'if(empty(prop("' + col + '")) or m <= 0, "", '
        + 'let(h, floor(m / 60), let(r, mod(m, 60), '
        + 'if(h > 0, if(r > 0, format(h) + "h " + format(r) + "m", format(h) + "h"), format(r) + "m")))))';
}

function buildColumnDefinition(key, seedTags, tagColorFn, dateColName) {
    if (key === "tag") {
        var opts = [];
        var seen = Object.create(null);
        if (Array.isArray(seedTags)) {
            for (var i = 0; i < seedTags.length; i++) {
                var clean = sanitizeSelectName(seedTags[i]);
                var lk = clean.toLowerCase();
                if (!seen[lk]) {
                    seen[lk] = true;
                    var hex = (typeof tagColorFn === "function") ? tagColorFn(seedTags[i]) : "";
                    opts.push({ name: clean, color: hexToNotionColor(hex) });
                }
            }
        }
        return { select: { options: opts } };
    }
    if (key === "duration") return { formula: { expression: buildDurationFormula(dateColName) } };
    if (key === "description") return { title: {} };
    if (key === "confidence") return { select: { options: CONFIDENCE_OPTIONS } };
    if (key === "depth") return { select: { options: DEPTH_OPTIONS } };
    if (key === "date") return { date: {} };
    return { rich_text: {} };
}

function isPageNotDatabaseError(status, data, errMsg) {
    if (status !== 400) return false;
    var msg = ((data && data.message) ? String(data.message) : String(errMsg || "")).toLowerCase();
    return msg.indexOf("is a page, not a database") !== -1;
}

function buildCreateDatabasePayload(pageId, columnNames, seedTags, tagColorFn) {
    var names = normalizeColumnNames(columnNames);
    var props = {};
    for (var i = 0; i < COLUMN_ORDER.length; i++) {
        var key = COLUMN_ORDER[i];
        props[names[key]] = buildColumnDefinition(key, seedTags, tagColorFn, names.date);
    }
    return {
        parent: { type: "page_id", page_id: pageId },
        is_inline: true,
        title: [{ type: "text", text: { content: "Study Tracker" } }],
        properties: props
    };
}

function buildTipCalloutPayload() {
    return {
        children: [{
            object: "block",
            type: "callout",
            callout: {
                rich_text: [{
                    type: "text",
                    text: {
                        content: "Tip: Drag columns into any order you like (e.g. Tag, Duration, Description, Confidence, Depth, Date). You can freely reorder, rename, or add custom columns without breaking sync — delete this note anytime."
                    }
                }],
                icon: { type: "emoji", emoji: "💡" },
                color: "gray_background"
            }
        }]
    };
}

function resolveColumnForWrite(key, schema, columnNames) {
    if (schema && schema.columns && schema.columns[key]) {
        var col = schema.columns[key];
        if (!col.exists || !col.typeMatches) return "";
        return col.name;
    }
    var names = normalizeColumnNames(columnNames);
    return names[key] || "";
}

function buildCreatePagePayload(databaseId, entry, schema, columnNames) {
    var names = normalizeColumnNames(columnNames);
    var descIsTitle = (!schema || schema.descriptionIsTitle !== false);
    var titleProp = (schema && schema.titleProp) ? schema.titleProp : names.description;
    var props = {};

    var tagCol = resolveColumnForWrite("tag", schema, columnNames);
    if (tagCol) {
        props[tagCol] = { select: { name: sanitizeSelectName(entry.tag) } };
    }

    // Formula Duration is read-only (auto-computed from Date); only write Duration for legacy Number databases
    var durCol = resolveColumnForWrite("duration", schema, columnNames);
    if (durCol && schema && schema.columns && schema.columns.duration && schema.columns.duration.type === "number") {
        props[durCol] = { number: Math.max(1, Math.round((entry.durationSeconds || 0) / 60)) };
    }

    var desc = String(entry.description || "").trim().slice(0, 2000);
    if (descIsTitle) {
        props[titleProp] = {
            title: desc.length > 0 ? [{ text: { content: desc } }] : []
        };
    } else {
        props[titleProp] = {
            title: [{ text: { content: formatSessionTitle(entry.tag, entry.durationSeconds) } }]
        };
        var descCol = resolveColumnForWrite("description", schema, columnNames);
        if (descCol && desc.length > 0) {
            props[descCol] = { rich_text: [{ text: { content: desc } }] };
        }
    }

    var confCol = resolveColumnForWrite("confidence", schema, columnNames);
    if (confCol && entry.confidence && String(entry.confidence).trim().length > 0) {
        props[confCol] = { select: { name: String(entry.confidence).trim() } };
    }

    var depthCol = resolveColumnForWrite("depth", schema, columnNames);
    if (depthCol) {
        props[depthCol] = { select: { name: sessionDepthLabel(entry.durationSeconds) } };
    }

    var dateCol = resolveColumnForWrite("date", schema, columnNames);
    if (dateCol && entry.startIso) {
        var dateVal = { start: entry.startIso };
        if (entry.endIso && entry.endIso !== entry.startIso) {
            dateVal.end = entry.endIso;
        }
        props[dateCol] = { date: dateVal };
    }

    return {
        parent: { database_id: databaseId },
        properties: props
    };
}

function buildUpdatePagePayload(entry, schema, columnNames) {
    var names = normalizeColumnNames(columnNames);
    var descIsTitle = (!schema || schema.descriptionIsTitle !== false);
    var props = {};

    var desc = String(entry.description || "").trim().slice(0, 2000);
    if (desc.length > 0) {
        if (descIsTitle) {
            var titleProp = (schema && schema.titleProp) ? schema.titleProp : names.description;
            props[titleProp] = { title: [{ text: { content: desc } }] };
        } else {
            var descCol = resolveColumnForWrite("description", schema, columnNames);
            if (descCol) {
                props[descCol] = { rich_text: [{ text: { content: desc } }] };
            }
        }
    }

    var conf = String(entry.confidence || "").trim();
    if (conf.length > 0) {
        var confCol = resolveColumnForWrite("confidence", schema, columnNames);
        if (confCol) {
            props[confCol] = { select: { name: conf } };
        }
    }

    return { properties: props };
}

// Queue helpers (pure, return new arrays for clean QML property change notifications)
function createQueueItem(durationSeconds, endDate, tag, mode, databaseId) {
    var dur = Math.max(60, Math.floor(durationSeconds || 0));
    var end = (endDate instanceof Date) ? new Date(endDate.getTime()) : new Date(endDate);
    if (isNaN(end.getTime())) end = new Date();
    var start = new Date(end.getTime() - dur * 1000);
    return {
        id: "nq_" + end.getTime() + "_" + Math.floor(Math.random() * 10000),
        databaseId: String(databaseId || "").trim(),
        tag: String(tag || "General").trim() || "General",
        mode: mode || "pomodoro",
        durationSeconds: dur,
        startIso: toLocalIsoString(start),
        endIso: toLocalIsoString(end),
        description: "",
        confidence: "",
        pageId: "",
        syncStatus: "pending_create", // "pending_create" | "pending_update" | "synced" | "error"
        lastError: "",
        annotated: false,
        createdAt: end.toISOString()
    };
}

function cloneItem(it) {
    return Object.assign({}, it);
}

function applyAnnotation(queue, id, description, confidence) {
    var list = Array.isArray(queue) ? queue : [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
        var item = list[i];
        if (!item) continue;
        if (item.id === id) {
            var next = cloneItem(item);
            next.description = String(description || "").trim();
            next.confidence = String(confidence || "").trim();
            next.annotated = true;
            next.manualRetryOnly = false;
            next.lastError = "";
            next.syncStatus = next.pageId ? "pending_update" : "pending_create";
            out.push(next);
        } else {
            out.push(item);
        }
    }
    return out;
}

function dismissItem(queue, id) {
    var list = Array.isArray(queue) ? queue : [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
        var item = list[i];
        if (!item) continue;
        if (item.id === id) {
            if (item.syncStatus === "synced" && item.pageId) {
                continue; // Already safely in Notion, prune locally
            }
            var next = cloneItem(item);
            next.annotated = true;
            out.push(next);
        } else {
            out.push(item);
        }
    }
    return out;
}

function removeItem(queue, id) {
    var list = Array.isArray(queue) ? queue : [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
        if (list[i] && list[i].id !== id) out.push(list[i]);
    }
    return out;
}

function pruneSyncedUnannotated(queue, maxSynced) {
    var list = Array.isArray(queue) ? queue : [];
    var limit = (typeof maxSynced === "number" && maxSynced >= 0) ? Math.floor(maxSynced) : MAX_SYNCED_UNANNOTATED;
    var out = [];
    var syncedCount = 0;
    for (var i = 0; i < list.length; i++) {
        var item = list[i];
        if (!item) continue;
        if (item.syncStatus === "synced" && !item.annotated) {
            if (syncedCount >= limit) continue;
            syncedCount++;
        }
        out.push(item);
    }
    return out;
}

function markSyncResult(queue, id, result) {
    var list = Array.isArray(queue) ? queue : [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
        var item = list[i];
        if (!item) continue;
        if (item.id === id) {
            var next = cloneItem(item);
            var hasPageId = Boolean((result && result.pageId) || next.pageId);
            if (result && result.ok && (!result.wasCreate || hasPageId)) {
                if (result.pageId) next.pageId = result.pageId;
                next.manualRetryOnly = false;
                next.lastError = "";
                // If the user annotated/dismissed while a create was in flight, follow up with an update
                var needsFollowUp = Boolean(result.wasCreate && next.annotated && (next.description.length > 0 || next.confidence.length > 0) && !result.includedAnnotation);
                next.syncStatus = needsFollowUp ? "pending_update" : "synced";
                if (next.syncStatus === "synced" && next.annotated) {
                    continue; // Both synced and annotated/dismissed -> prune
                }
            } else {
                if (result && result.retainLocally) {
                    next.annotated = false;
                    next.manualRetryOnly = true;
                }
                next.syncStatus = "error";
                next.lastError = (result && result.error)
                    ? String(result.error)
                    : ((result && result.ok && result.wasCreate) ? "Notion did not return a page ID" : "Sync failed");
            }
            out.push(next);
        } else {
            out.push(item);
        }
    }
    return pruneSyncedUnannotated(out, MAX_SYNCED_UNANNOTATED);
}

function nextPendingItem(queue, excludeIds, databaseId, includeManualOnly) {
    var list = Array.isArray(queue) ? queue : [];
    var checkDb = (databaseId !== undefined && databaseId !== null);
    var targetDb = checkDb ? String(databaseId).trim() : "";
    for (var i = 0; i < list.length; i++) {
        var it = list[i];
        if (!it || (excludeIds && excludeIds[it.id])) continue;
        if (!includeManualOnly && it.manualRetryOnly) continue;
        if (checkDb && (!it.databaseId || it.databaseId !== targetDb)) continue;
        if (it.syncStatus === "pending_create" || it.syncStatus === "pending_update" || it.syncStatus === "error") {
            return it;
        }
    }
    return null;
}

function parseNotionError(status, responseText) {
    if (status === 0) return "Offline or network unreachable";
    if (status === 429) return "Notion rate limit reached — will retry";
    var parsed = null;
    try {
        if (responseText) parsed = JSON.parse(responseText);
    } catch (e) {}
    if (parsed && parsed.message) {
        if (status === 401) return "Invalid Notion token (" + parsed.message + ")";
        if (status === 404) return "Page or database not found — make sure you shared it with your integration";
        return parsed.message;
    }
    if (status === 401) return "Invalid Notion integration token";
    if (status === 404) return "Page or database not found or integration not connected";
    return "Notion API error (HTTP " + status + ")";
}

function isTargetBound(bound, current) {
    if (!bound || !current) return false;
    return bound.runId === current.runId
        && bound.generation === current.generation
        && String(bound.databaseId || "") === String(current.databaseId || "")
        && String(bound.token || "").trim() === String(current.token || "").trim();
}

function pageBelongsToDatabase(pageData, expectedDatabaseId) {
    if (!pageData || typeof pageData !== "object") return false;
    if (pageData.archived === true || pageData.in_trash === true) return false;
    if (!pageData.parent || pageData.parent.type !== "database_id") return false;
    var expected = extractDatabaseId(expectedDatabaseId);
    var actual = extractDatabaseId(pageData.parent.database_id);
    return expected.length > 0 && actual === expected;
}

function boundedPasteByteLimit(currentLength, selectionLength, maxLength) {
    var limit = (typeof maxLength === "number" && maxLength > 0) ? Math.floor(maxLength) : 500;
    var curLen = Math.max(0, Math.floor(currentLength || 0));
    var selLen = Math.max(0, Math.min(curLen, Math.floor(selectionLength || 0)));
    var room = Math.max(0, limit - (curLen - selLen));
    if (room <= 0) return { room: 0, maxBytes: 0 };
    return {
        room: room,
        maxBytes: Math.min(8192, Math.max(64, room * 4 + 64))
    };
}

function applyBoundedPaste(currentText, selStart, selEnd, pastedText, maxLength) {
    var cur = String(currentText || "");
    var limit = (typeof maxLength === "number" && maxLength > 0) ? Math.floor(maxLength) : 500;
    var s0 = Math.max(0, Math.min(cur.length, Math.min(selStart, selEnd)));
    var s1 = Math.max(0, Math.min(cur.length, Math.max(selStart, selEnd)));
    var room = Math.max(0, limit - (cur.length - (s1 - s0)));
    var clean = String(pastedText || "")
        .replace(/\0/g, "")
        .replace(/\r\n|\r|\n/g, " ");
    if (clean.length > room) {
        clean = clean.slice(0, room);
        // Never leave an unpaired high surrogate at the truncation boundary
        if (clean.length > 0) {
            var lastCode = clean.charCodeAt(clean.length - 1);
            if (lastCode >= 0xD800 && lastCode <= 0xDBFF) {
                clean = clean.slice(0, -1);
            }
        }
    } else if (clean.length > 0 && clean.charCodeAt(clean.length - 1) === 0xFFFD) {
        clean = clean.slice(0, -1);
    }
    return {
        text: cur.slice(0, s0) + clean + cur.slice(s1),
        cursorPosition: s0 + clean.length,
        inserted: clean
    };
}
