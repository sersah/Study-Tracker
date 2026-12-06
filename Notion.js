// Notion.js - Pure logic, payload builders, bounded HTTP helpers, and sync controller for Study Tracker

var API_BASE = "https://api.notion.com/v1";
var API_VERSION = "2022-06-28";
var DEFAULT_MIN_MINUTES = 10;
var MAX_SYNCED_UNANNOTATED = 50;
var MAX_LOCAL_ANNOTATED = 100;
var MAX_RESPONSE_BYTES = 262144; // 256 KB hard response body cap
var MAX_STREAM_BYTES = 262272;   // 256 KB body + 128 B trailer headroom
var MAX_REQUEST_BYTES = 65536;   // 64 KB hard request JSON cap
var MAX_SEED_TAG_OPTIONS = 100;  // Notion select property cap
var CONNECT_TIMEOUT_SEC = 10;
var REQUEST_TIMEOUT_SEC = 15;
var MAX_CONFIG_FILE_BYTES = 524288;  // 512 KB cap for notion.json
var MAX_QUEUE_FILE_BYTES = 2097152;  // 2 MB cap for notion-queue.json
var MAX_RECONCILE_PAGES = 8;         // Hard cap on paginated reconciliation queries

var COLUMN_ORDER = ["tag", "duration", "description", "confidence", "depth", "date", "syncId"];

var DEFAULT_COLUMNS = {
    tag: "Tag",
    duration: "Duration",
    description: "Description",
    confidence: "Confidence",
    depth: "Depth",
    date: "Date",
    syncId: "Sync ID"
};

var COLUMN_TYPES = {
    tag: "select",
    duration: "formula",
    description: "title",
    confidence: "select",
    depth: "select",
    date: "date",
    syncId: "rich_text"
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

function generateClientSessionId() {
    var hex = "0123456789abcdef";
    var parts = [8, 4, 4, 4, 12];
    var out = [];
    for (var p = 0; p < parts.length; p++) {
        var seg = "";
        for (var i = 0; i < parts[p]; i++) {
            var r = Math.floor(Math.random() * 16);
            if (p === 2 && i === 0) r = 4; // UUID v4
            else if (p === 3 && i === 0) r = (r & 0x3) | 0x8; // RFC 4122 variant
            seg += hex.charAt(r);
        }
        out.push(seg);
    }
    return out.join("-");
}

function normalizeClientSessionId(id) {
    if (typeof id !== "string") return "";
    var clean = id.trim();
    if (clean.length < 8 || clean.length > 128) return "";
    if (/[\x00-\x1f\x7f]/.test(clean)) return "";
    return clean;
}

// Deterministic fallback ID for legacy pendingSession crash recovery so repeated
// power-loss restarts before data.json flushes never mint a fresh Sync ID.
function deterministicRecoveryId(key) {
    var s = String(key || "");
    if (!s) return generateClientSessionId();
    var h1 = 0x811c9dc5;
    var h2 = 0x9e3779b9;
    for (var i = 0; i < s.length; i++) {
        var c = s.charCodeAt(i);
        h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
        h2 = Math.imul(h2 ^ ((c + i) & 0xff), 0x85ebca6b) >>> 0;
    }
    var p1 = ("00000000" + h1.toString(16)).slice(-8);
    var p2 = ("00000000" + h2.toString(16)).slice(-8);
    var h3 = Math.imul(h1 ^ 0xa5a5a5a5, 0x01000193) >>> 0;
    var h4 = Math.imul(h2 ^ 0x5a5a5a5a, 0x85ebca6b) >>> 0;
    var p3 = ("00000000" + h3.toString(16)).slice(-8);
    var p4 = ("00000000" + h4.toString(16)).slice(-8);
    return "rec-" + p1 + "-" + p2 + "-" + p3 + "-" + p4;
}

function normalizeColumnNames(custom) {
    var res = {};
    for (var k in DEFAULT_COLUMNS) {
        if (!Object.prototype.hasOwnProperty.call(DEFAULT_COLUMNS, k)) continue;
        var v = custom && typeof custom[k] === "string" ? custom[k].trim() : "";
        res[k] = v.length > 0 ? v : DEFAULT_COLUMNS[k];
    }
    return res;
}

function sanitizeRemoteText(str, maxLen) {
    var clean = String(str === undefined || str === null ? "" : str)
        .replace(/[\r\n]+/g, " ")
        .replace(/[\x00-\x1f\x7f]/g, "")
        .trim();
    var limit = (typeof maxLen === "number" && maxLen > 0) ? Math.floor(maxLen) : 0;
    if (limit > 0 && clean.length > limit) {
        clean = clean.slice(0, limit);
        var lastCode = clean.charCodeAt(clean.length - 1);
        if (lastCode >= 0xD800 && lastCode <= 0xDBFF) {
            clean = clean.slice(0, -1);
        }
        clean = clean.trim();
    }
    return clean;
}

function extractDbTitle(dbResponse) {
    if (!dbResponse || !Array.isArray(dbResponse.title)) return "";
    var out = "";
    for (var i = 0; i < dbResponse.title.length; i++) {
        out += (dbResponse.title[i] && dbResponse.title[i].plain_text) ? dbResponse.title[i].plain_text : "";
    }
    return sanitizeRemoteText(out, 120);
}

function extractRichTextPlain(propObj) {
    if (!propObj || !Array.isArray(propObj.rich_text)) return "";
    var out = "";
    for (var i = 0; i < propObj.rich_text.length; i++) {
        var span = propObj.rich_text[i];
        if (!span) continue;
        if (typeof span.plain_text === "string") out += span.plain_text;
        else if (span.text && typeof span.text.content === "string") out += span.text.content;
    }
    return out;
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
                missingNames.push(sanitizeRemoteText(desiredName, 120) || DEFAULT_COLUMNS.description);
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
                var safeColName = sanitizeRemoteText(found.name, 120) || sanitizeRemoteText(desiredName, 120) || DEFAULT_COLUMNS[key];
                var safePropType = sanitizeRemoteText(found.prop.type, 64) || "unknown";
                mismatches.push(safeColName + " (is " + safePropType + ", expected " + expectedType + ")");
            }
        } else {
            columns[key] = {
                name: desiredName,
                id: "",
                exists: false,
                type: "",
                typeMatches: false
            };
            missingNames.push(sanitizeRemoteText(desiredName, 120) || DEFAULT_COLUMNS[key]);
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
            for (var i = 0; i < seedTags.length && opts.length < MAX_SEED_TAG_OPTIONS; i++) {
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
    if (key === "syncId") return { rich_text: {} };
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
                        content: "Tip: Drag columns into any order you like (e.g. Tag, Duration, Description, Confidence, Depth, Date). You can hide the Sync ID column in your view — it prevents duplicate entries during retries. Delete this note anytime."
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

function resolveSyncIdColumn(schema) {
    if (!schema || !schema.columns || !schema.columns.syncId) return "";
    var col = schema.columns.syncId;
    if (!col.exists || !col.typeMatches || col.type !== "rich_text") return "";
    var rawName = String(col.name || "");
    return rawName.trim().length > 0 ? rawName : "";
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

    var syncIdCol = resolveColumnForWrite("syncId", schema, columnNames);
    var cleanClientId = normalizeClientSessionId(entry.clientSessionId);
    if (syncIdCol && cleanClientId) {
        props[syncIdCol] = { rich_text: [{ text: { content: cleanClientId } }] };
    }

    return {
        parent: { database_id: databaseId },
        properties: props
    };
}

function normalizeReconcileCursor(cursor) {
    if (typeof cursor !== "string") return "";
    var clean = cursor.trim();
    if (clean.length === 0 || clean.length > 256) return "";
    if (/[\x00-\x1f\x7f]/.test(clean)) return "";
    return clean;
}

function buildReconcileQueryPayload(syncIdColName, clientSessionId, startCursor) {
    var col = String(syncIdColName || "");
    var cleanId = normalizeClientSessionId(clientSessionId);
    if (!col.trim() || !cleanId) return null;
    var payload = {
        filter: {
            property: col,
            rich_text: { equals: cleanId }
        },
        page_size: 5
    };
    if (startCursor !== undefined && startCursor !== null && startCursor !== "") {
        var cleanCursor = normalizeReconcileCursor(startCursor);
        if (!cleanCursor) return null;
        payload.start_cursor = cleanCursor;
    }
    return payload;
}

function evaluateReconcileResponse(res, expectedDatabaseId, clientSessionId, syncIdColName) {
    var cleanId = normalizeClientSessionId(clientSessionId);
    var colName = String(syncIdColName || "");
    if (!cleanId) {
        return { outcome: "inconclusive", pageId: "", nextCursor: "", error: "Missing session sync ID" };
    }
    if (!colName.trim()) {
        return { outcome: "inconclusive", pageId: "", nextCursor: "", error: "Missing Sync ID column name" };
    }
    if (!res || !res.ok || res.status !== 200 || res.oversized
        || !res.data || typeof res.data !== "object" || Array.isArray(res.data)
        || !Array.isArray(res.data.results)) {
        return {
            outcome: "inconclusive",
            pageId: "",
            nextCursor: "",
            error: (res && res.error) ? String(res.error) : "Could not verify whether session exists in Notion"
        };
    }
    if (res.data.results.length === 0) {
        if (res.data.object !== "list") {
            return {
                outcome: "inconclusive",
                pageId: "",
                nextCursor: "",
                error: "Unexpected Notion query response format"
            };
        }
        // Notion filtered queries can return an empty page with has_more: true; follow next_cursor or fail closed
        if (res.data.has_more === true) {
            var nextCursor = normalizeReconcileCursor(res.data.next_cursor);
            if (!nextCursor) {
                return {
                    outcome: "inconclusive",
                    pageId: "",
                    nextCursor: "",
                    error: "Notion query returned incomplete paginated results without a valid cursor"
                };
            }
            return {
                outcome: "more",
                pageId: "",
                nextCursor: nextCursor,
                error: ""
            };
        }
        if (res.data.has_more === false) {
            return { outcome: "absent", pageId: "", nextCursor: "", error: "" };
        }
        return {
            outcome: "inconclusive",
            pageId: "",
            nextCursor: "",
            error: "Notion query response did not confirm whether more results exist"
        };
    }
    var lastError = "Matching Notion page could not be verified in the authorized database";
    for (var i = 0; i < res.data.results.length; i++) {
        var page = res.data.results[i];
        if (!pageBelongsToDatabase(page, expectedDatabaseId)) {
            lastError = "Matching Notion page could not be verified in the authorized database";
            continue;
        }
        var pageId = extractDatabaseId(page && page.id);
        if (!pageId) {
            lastError = "Matching Notion page returned an invalid page ID";
            continue;
        }
        if (!page.properties || typeof page.properties !== "object" || Array.isArray(page.properties)
            || !Object.prototype.hasOwnProperty.call(page.properties, colName)) {
            lastError = "Reconciliation response omitted the Sync ID property";
            continue;
        }
        var foundSyncId = extractRichTextPlain(page.properties[colName]).trim();
        if (foundSyncId !== cleanId) {
            lastError = "Reconciliation response did not match session sync ID";
            continue;
        }
        return { outcome: "found", pageId: pageId, nextCursor: "", error: "" };
    }
    return {
        outcome: "inconclusive",
        pageId: "",
        nextCursor: "",
        error: lastError
    };
}

// -------------------------------------------------------------------------
// Bounded HTTP Helpers (curl -K - via stdin, hard byte cap, zero token argv)
// -------------------------------------------------------------------------
function utf8ByteLength(str) {
    var s = String(str || "");
    var bytes = 0;
    for (var i = 0; i < s.length; i++) {
        var code = s.charCodeAt(i);
        if (code < 0x80) {
            bytes += 1;
        } else if (code < 0x800) {
            bytes += 2;
        } else if (code >= 0xD800 && code <= 0xDBFF && i + 1 < s.length) {
            var next = s.charCodeAt(i + 1);
            if (next >= 0xDC00 && next <= 0xDFFF) {
                bytes += 4;
                i++;
            } else {
                bytes += 3;
            }
        } else {
            bytes += 3;
        }
    }
    return bytes;
}

function escapeCurlConfigString(str) {
    return String(str || "")
        .replace(/\0/g, "")
        .replace(/\\/g, "\\\\")
        .replace(/"/g, '\\"')
        .replace(/\r/g, "\\r")
        .replace(/\n/g, "\\n")
        .replace(/\t/g, "\\t");
}

function isValidNotionPath(path) {
    if (typeof path !== "string") return false;
    if (path.length < 2 || path.length > 256) return false;
    if (path.indexOf("..") !== -1) return false;
    return /^\/[A-Za-z0-9/_-]+$/.test(path);
}

function isValidToken(token) {
    if (typeof token !== "string") return false;
    var clean = token.trim();
    if (clean.length === 0 || clean.length > 512) return false;
    return /^[\x21-\x7e]+$/.test(clean);
}

function makeResponseMarker() {
    var r1 = Math.floor(Math.random() * 1000000000).toString(36);
    var r2 = (Date.now() % 1000000000).toString(36);
    return "__ST_NOTION_END_" + r1 + "_" + r2 + "__";
}

function isValidResponseMarker(marker) {
    return typeof marker === "string" && /^[A-Za-z0-9_]{4,80}$/.test(marker);
}

function buildCurlConfig(method, path, bodyObj, token, marker) {
    var m = String(method || "").toUpperCase();
    if (m !== "GET" && m !== "POST" && m !== "PATCH") {
        return { ok: false, error: "Unsupported HTTP method" };
    }
    if (!isValidNotionPath(path)) {
        return { ok: false, error: "Invalid Notion API path" };
    }
    if (!isValidToken(token)) {
        return { ok: false, error: "Notion integration token is missing or invalid" };
    }
    var cleanToken = String(token).trim();
    var mkr = marker ? String(marker) : makeResponseMarker();
    if (!isValidResponseMarker(mkr)) {
        return { ok: false, error: "Invalid response marker" };
    }
    var lines = [
        'url = "' + escapeCurlConfigString(API_BASE + path) + '"',
        'request = "' + m + '"',
        "connect-timeout = " + CONNECT_TIMEOUT_SEC,
        "max-time = " + REQUEST_TIMEOUT_SEC,
        'header = "Authorization: Bearer ' + escapeCurlConfigString(cleanToken) + '"',
        'header = "Notion-Version: ' + API_VERSION + '"',
        'header = "Content-Type: application/json"'
    ];
    if (bodyObj !== null && bodyObj !== undefined) {
        var json = JSON.stringify(bodyObj);
        if (typeof json !== "string" || /[\r\n\0]/.test(json)) {
            return { ok: false, error: "Invalid request payload" };
        }
        if (utf8ByteLength(json) > MAX_REQUEST_BYTES) {
            return { ok: false, error: "Request payload exceeds size limit" };
        }
        lines.push('data-raw = "' + escapeCurlConfigString(json) + '"');
    }
    lines.push('write-out = "\\n' + escapeCurlConfigString(mkr) + '%{http_code}__%{exitcode}__"');
    return {
        ok: true,
        marker: mkr,
        configText: lines.join("\n") + "\n"
    };
}

function isUncertainHttpOutcome(status, curlExitCode, oversized, parseError) {
    if (oversized || parseError) return true;
    if (curlExitCode !== 0) return true;
    if (status === 0 || status === 408 || status === 409 || status >= 500) return true;
    return false;
}

function parseBoundedCurlOutput(rawText, marker, maxBodyBytes, abortedOversized) {
    var limit = (typeof maxBodyBytes === "number" && maxBodyBytes > 0) ? Math.floor(maxBodyBytes) : MAX_RESPONSE_BYTES;
    if (abortedOversized) {
        return {
            ok: false,
            status: 0,
            data: null,
            error: "Notion response exceeded size limit",
            oversized: true,
            uncertain: true
        };
    }
    var raw = String(rawText || "");
    var mkr = String(marker || "");
    var idx = mkr.length > 0 ? raw.lastIndexOf(mkr) : -1;
    if (idx === -1) {
        if (utf8ByteLength(raw) >= limit) {
            return {
                ok: false,
                status: 0,
                data: null,
                error: "Notion response exceeded size limit",
                oversized: true,
                uncertain: true
            };
        }
        if (raw.length === 0) {
            return {
                ok: false,
                status: 0,
                data: null,
                error: "Offline or network unreachable",
                oversized: false,
                uncertain: true
            };
        }
        return {
            ok: false,
            status: 0,
            data: null,
            error: "Incomplete or truncated response from Notion",
            oversized: false,
            uncertain: true
        };
    }

    var trailer = raw.slice(idx + mkr.length);
    var match = trailer.match(/^(\d{3})__(\d+)__$/);
    if (!match) {
        return {
            ok: false,
            status: 0,
            data: null,
            error: "Incomplete or truncated response from Notion",
            oversized: utf8ByteLength(raw) >= limit,
            uncertain: true
        };
    }

    var bodyEnd = (idx > 0 && raw.charAt(idx - 1) === "\n") ? (idx - 1) : idx;
    var body = raw.slice(0, bodyEnd);
    var httpStatus = parseInt(match[1], 10);
    var curlExit = parseInt(match[2], 10);

    if (curlExit === 63 || utf8ByteLength(body) > limit) {
        return {
            ok: false,
            status: httpStatus,
            data: null,
            error: "Notion response exceeded size limit",
            oversized: true,
            uncertain: true
        };
    }
    if (curlExit === 28) {
        return {
            ok: false,
            status: 0,
            data: null,
            error: "Notion request timed out",
            oversized: false,
            uncertain: true
        };
    }
    if (curlExit !== 0) {
        return {
            ok: false,
            status: 0,
            data: null,
            error: "Offline or network unreachable",
            oversized: false,
            uncertain: true
        };
    }

    var parsed = null;
    try {
        if (body.length > 0) parsed = JSON.parse(body);
    } catch (e) {}

    if (httpStatus >= 200 && httpStatus < 300) {
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            return {
                ok: false,
                status: httpStatus,
                data: null,
                error: "Unexpected response from Notion (possible captive portal or proxy)",
                oversized: false,
                uncertain: true
            };
        }
        return {
            ok: true,
            status: httpStatus,
            data: parsed,
            error: "",
            oversized: false,
            uncertain: false
        };
    }

    return {
        ok: false,
        status: httpStatus,
        data: parsed,
        error: parseNotionError(httpStatus, body),
        oversized: false,
        uncertain: isUncertainHttpOutcome(httpStatus, 0, false, false)
    };
}

// -------------------------------------------------------------------------
// Queue Helpers (pure, return new arrays for clean QML property updates)
// -------------------------------------------------------------------------
function createQueueItem(durationSeconds, endDate, tag, mode, databaseId, clientSessionId, startUncertain) {
    var dur = Math.max(60, Math.floor(durationSeconds || 0));
    var end = (endDate instanceof Date) ? new Date(endDate.getTime()) : new Date(endDate);
    if (isNaN(end.getTime())) end = new Date();
    var start = new Date(end.getTime() - dur * 1000);
    var uncertainStart = (startUncertain === true);
    return {
        id: "nq_" + end.getTime() + "_" + Math.floor(Math.random() * 10000),
        clientSessionId: normalizeClientSessionId(clientSessionId) || generateClientSessionId(),
        databaseId: String(databaseId || "").trim(),
        attemptedDatabaseId: uncertainStart ? (extractDatabaseId(databaseId) || "") : "",
        tag: String(tag || "General").trim() || "General",
        mode: mode || "pomodoro",
        durationSeconds: dur,
        startIso: toLocalIsoString(start),
        endIso: toLocalIsoString(end),
        description: "",
        confidence: "",
        pageId: "",
        createState: uncertainStart ? "uncertain" : "pending", // "pending" | "uncertain" | "synced"
        syncStatus: "pending_create", // "pending_create" | "synced" | "error"
        annotationLocalOnly: false,
        manualRetryOnly: false,
        lastError: "",
        annotated: false,
        createdAt: end.toISOString()
    };
}

function cloneItem(it) {
    return Object.assign({}, it);
}

function normalizeQueueItem(raw) {
    if (!raw || typeof raw !== "object") return null;
    var next = cloneItem(raw);
    next.id = String(next.id || ("nq_" + Date.now() + "_" + Math.floor(Math.random() * 10000)));
    next.clientSessionId = normalizeClientSessionId(next.clientSessionId) || generateClientSessionId();
    next.databaseId = extractDatabaseId(next.databaseId) || "";
    next.attemptedDatabaseId = extractDatabaseId(next.attemptedDatabaseId) || "";
    next.tag = String(next.tag || "General").trim() || "General";
    next.mode = String(next.mode || "pomodoro");
    next.durationSeconds = Math.max(60, Math.floor(Number(next.durationSeconds) || 60));
    next.startIso = String(next.startIso || "");
    next.endIso = String(next.endIso || "");
    next.description = String(next.description || "").trim().slice(0, 2000);
    next.confidence = String(next.confidence || "").trim();
    next.pageId = extractDatabaseId(next.pageId) || "";
    next.annotated = Boolean(next.annotated);
    next.manualRetryOnly = Boolean(next.manualRetryOnly);
    next.lastError = sanitizeRemoteText(next.lastError, 500);
    next.createdAt = String(next.createdAt || "");

    // Post-create pages are never patched via Notion API; legacy pending_update items stay local
    if (next.pageId.length > 0) {
        next.createState = "synced";
        next.syncStatus = "synced";
        next.manualRetryOnly = false;
        next.lastError = "";
        var hasNote = next.description.length > 0 || next.confidence.length > 0;
        next.annotationLocalOnly = Boolean(next.annotationLocalOnly || hasNote);
    } else {
        // Any recorded attemptedDatabaseId without a pageId MUST reconcile before retrying
        if (next.attemptedDatabaseId.length > 0) {
            next.createState = "uncertain";
        } else if (next.createState !== "pending" && next.createState !== "uncertain") {
            next.createState = "pending";
        }
        if (next.createState === "uncertain" && !next.attemptedDatabaseId && next.databaseId) {
            next.attemptedDatabaseId = next.databaseId;
        }
        if (next.syncStatus !== "pending_create" && next.syncStatus !== "error") {
            next.syncStatus = "pending_create";
        }
        next.annotationLocalOnly = false;
    }
    return next;
}

function normalizeQueue(queue) {
    var list = Array.isArray(queue) ? queue : [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
        var norm = normalizeQueueItem(list[i]);
        if (norm) out.push(norm);
    }
    return pruneSyncedUnannotated(out, MAX_SYNCED_UNANNOTATED, MAX_LOCAL_ANNOTATED);
}

function legacyEntryFingerprint(it) {
    if (!it || !it.startIso || !it.endIso) return "";
    return String(it.databaseId || "") + "|" + String(it.tag || "") + "|"
        + String(it.durationSeconds || 0) + "|" + String(it.startIso) + "|" + String(it.endIso);
}

// Merges legacy data.json notionQueue items into an existing dedicated queue without
// losing outstanding entries when notion-queue.json already exists.
function mergeLegacyQueue(existingQueue, legacyQueue) {
    var base = Array.isArray(existingQueue) ? existingQueue.slice() : [];
    var rawLegacy = Array.isArray(legacyQueue) ? legacyQueue : [];
    var seenIds = Object.create(null);
    var seenClientIds = Object.create(null);
    var seenPageIds = Object.create(null);
    var seenFingerprints = Object.create(null);

    for (var i = 0; i < base.length; i++) {
        var cur = base[i];
        if (!cur || typeof cur !== "object") continue;
        if (cur.id) seenIds[String(cur.id)] = true;
        var curCid = normalizeClientSessionId(cur.clientSessionId);
        if (curCid) seenClientIds[curCid] = true;
        var curPid = extractDatabaseId(cur.pageId);
        if (curPid) seenPageIds[curPid] = true;
        var curFp = legacyEntryFingerprint(cur);
        if (curFp) seenFingerprints[curFp] = true;
    }

    var importedCount = 0;
    var duplicateCount = 0;
    var totalLegacy = 0;
    for (var j = 0; j < rawLegacy.length; j++) {
        var raw = rawLegacy[j];
        if (!raw || typeof raw !== "object") continue;
        var rawCid = normalizeClientSessionId(raw.clientSessionId);
        var norm = normalizeQueueItem(raw);
        if (!norm) continue;
        totalLegacy += 1;
        var fp = legacyEntryFingerprint(norm);
        var isDup = Boolean(
            (norm.id && seenIds[norm.id])
            || (rawCid && seenClientIds[rawCid])
            || (norm.pageId && seenPageIds[norm.pageId])
            || (fp && seenFingerprints[fp])
        );
        if (isDup) {
            duplicateCount += 1;
            continue;
        }
        base.push(norm);
        if (norm.id) seenIds[norm.id] = true;
        if (norm.clientSessionId) seenClientIds[norm.clientSessionId] = true;
        if (norm.pageId) seenPageIds[norm.pageId] = true;
        if (fp) seenFingerprints[fp] = true;
        importedCount += 1;
    }

    return {
        queue: importedCount > 0 ? pruneSyncedUnannotated(base, MAX_SYNCED_UNANNOTATED, MAX_LOCAL_ANNOTATED) : base,
        importedCount: importedCount,
        duplicateCount: duplicateCount,
        totalLegacy: totalLegacy
    };
}

// Write-ahead transition before POST /pages leaves: guarantees crash or ambiguous failure triggers reconciliation
function markCreateAttemptStarted(queue, id, databaseId) {
    var list = Array.isArray(queue) ? queue : [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
        var item = list[i];
        if (!item) continue;
        if (item.id === id && !item.pageId) {
            var next = cloneItem(item);
            if (!normalizeClientSessionId(next.clientSessionId)) {
                next.clientSessionId = generateClientSessionId();
            }
            var targetDb = databaseId || next.databaseId || "";
            next.attemptedDatabaseId = extractDatabaseId(targetDb) || String(targetDb).trim();
            next.createState = "uncertain";
            next.lastError = "";
            out.push(next);
        } else {
            out.push(item);
        }
    }
    return out;
}

function applyAnnotation(queue, id, description, confidence) {
    var list = Array.isArray(queue) ? queue : [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
        var item = list[i];
        if (!item) continue;
        if (item.id === id) {
            var next = cloneItem(item);
            next.description = String(description || "").trim().slice(0, 2000);
            next.confidence = String(confidence || "").trim();
            next.annotated = true;
            // Once a Notion page exists, annotations are kept strictly local (never PATCH /pages/{id})
            if (next.pageId || next.createState === "synced") {
                next.createState = "synced";
                next.syncStatus = "synced";
                next.annotationLocalOnly = true;
                next.manualRetryOnly = false;
                next.lastError = "";
            } else {
                next.annotationLocalOnly = false;
                next.manualRetryOnly = false;
                next.lastError = "";
                next.syncStatus = "pending_create";
                if (next.createState !== "uncertain") {
                    next.createState = "pending";
                }
            }
            out.push(next);
        } else {
            out.push(item);
        }
    }
    return pruneSyncedUnannotated(out, MAX_SYNCED_UNANNOTATED, MAX_LOCAL_ANNOTATED);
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

function pruneSyncedUnannotated(queue, maxSynced, maxLocalAnnotated) {
    var list = Array.isArray(queue) ? queue : [];
    var unannotatedLimit = (typeof maxSynced === "number" && maxSynced >= 0) ? Math.floor(maxSynced) : MAX_SYNCED_UNANNOTATED;
    var localLimit = (typeof maxLocalAnnotated === "number" && maxLocalAnnotated >= 0) ? Math.floor(maxLocalAnnotated) : MAX_LOCAL_ANNOTATED;
    var out = [];
    var syncedUnannotatedCount = 0;
    var localAnnotatedCount = 0;
    for (var i = 0; i < list.length; i++) {
        var item = list[i];
        if (!item) continue;
        if (item.syncStatus === "synced" && !item.annotated) {
            if (syncedUnannotatedCount >= unannotatedLimit) continue;
            syncedUnannotatedCount++;
        } else if (item.syncStatus === "synced" && item.annotated && item.annotationLocalOnly) {
            if (localAnnotatedCount >= localLimit) continue;
            localAnnotatedCount++;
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
            var cleanPageId = extractDatabaseId((result && result.pageId) || next.pageId);
            if (result && result.ok && cleanPageId) {
                next.pageId = cleanPageId;
                next.createState = "synced";
                next.syncStatus = "synced";
                next.manualRetryOnly = false;
                next.lastError = "";
                var hasAnnotation = Boolean((next.description && next.description.length > 0) || (next.confidence && next.confidence.length > 0));
                if (next.annotated && hasAnnotation && !result.includedAnnotation) {
                    // User annotated while POST /pages was in flight or before reconciliation adopted an existing page.
                    // Never issue PATCH /pages/{id}; retain the annotation locally only.
                    next.annotationLocalOnly = true;
                } else if (next.annotated) {
                    continue; // Synced (with annotation included or dismissed without note) -> prune
                }
            } else {
                if (result && result.ok && result.wasCreate && !cleanPageId) {
                    // Ambiguous 2xx without a valid page ID: must reconcile before any retry
                    next.createState = "uncertain";
                    next.manualRetryOnly = true;
                    next.syncStatus = "error";
                    next.lastError = "Notion did not return a valid page ID — kept local to avoid duplicates.";
                } else {
                    if (result && result.uncertain) {
                        next.createState = "uncertain";
                    } else if (result && (result.definiteRejection || result.confirmedAbsent)) {
                        next.createState = "pending";
                        next.attemptedDatabaseId = "";
                    }
                    if (result && result.manualRetryOnly) {
                        next.manualRetryOnly = true;
                    }
                    next.syncStatus = "error";
                    next.lastError = (result && result.error)
                        ? (sanitizeRemoteText(result.error, 500) || "Sync failed")
                        : "Sync failed";
                }
            }
            out.push(next);
        } else {
            out.push(item);
        }
    }
    return pruneSyncedUnannotated(out, MAX_SYNCED_UNANNOTATED, MAX_LOCAL_ANNOTATED);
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
        if (checkDb && it.createState === "uncertain" && it.attemptedDatabaseId && it.attemptedDatabaseId !== targetDb) continue;
        // Post-create items are never sent to Notion again (zero PATCH /pages/{id})
        if (it.pageId || it.createState === "synced") continue;
        if (it.syncStatus === "pending_create" || it.syncStatus === "error") {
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
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && parsed.message) {
        var cleanMsg = sanitizeRemoteText(parsed.message, 300);
        if (status === 401) {
            return cleanMsg
                ? sanitizeRemoteText("Invalid Notion token (" + cleanMsg + ")", 300)
                : "Invalid Notion integration token";
        }
        if (status === 404) return "Page or database not found — make sure you shared it with your integration";
        if (cleanMsg) return cleanMsg;
    }
    if (status === 401) return "Invalid Notion integration token";
    if (status === 404) return "Page or database not found or integration not connected";
    return "Notion API error (HTTP " + status + ")";
}

function isTargetBound(bound, current) {
    if (!bound || !current) return false;
    var boundTargetGen = (bound.targetGeneration !== undefined) ? bound.targetGeneration : bound.generation;
    var currentTargetGen = (current.targetGeneration !== undefined) ? current.targetGeneration : current.generation;
    return bound.runId === current.runId
        && boundTargetGen === currentTargetGen
        && String(bound.databaseId || "") === String(current.databaseId || "")
        && String(bound.token || "").trim() === String(current.token || "").trim();
}

function isSyncTargetBound(bound, current) {
    if (!bound || !current || !current.enabled) return false;
    var db = String(current.databaseId || "").trim();
    var tok = String(current.token || "").trim();
    if (!db || !tok) return false;
    return bound.generation === current.generation
        && String(bound.databaseId || "").trim() === db
        && String(bound.token || "").trim() === tok;
}

function databaseMatchesId(dbData, expectedDatabaseId) {
    if (!dbData || typeof dbData !== "object" || Array.isArray(dbData)) return false;
    if (dbData.object !== undefined && dbData.object !== "database") return false;
    if (dbData.archived === true || dbData.in_trash === true) return false;
    var expected = extractDatabaseId(expectedDatabaseId);
    if (!expected) return false;
    if (extractDatabaseId(dbData.id) !== expected) return false;
    if (!dbData.properties || typeof dbData.properties !== "object" || Array.isArray(dbData.properties)) return false;
    return true;
}

function pageBelongsToDatabase(pageData, expectedDatabaseId) {
    if (!pageData || typeof pageData !== "object" || Array.isArray(pageData)) return false;
    if (pageData.archived === true || pageData.in_trash === true) return false;
    if (!pageData.parent || typeof pageData.parent !== "object" || pageData.parent.type !== "database_id") return false;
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

// -------------------------------------------------------------------------
// Serialized Disk Persistence Coordinator (sequence-bound atomic writes)
// -------------------------------------------------------------------------
function createSerializedSaveQueue(deps) {
    var inFlight = null;
    var queued = null;
    var lastConfirmedText = null;
    var seqCounter = 0;
    var exitingSeq = 0;
    var skipsIdentical = Boolean(deps && deps.skipsIdenticalWrites);
    var waitForAbortExit = Boolean(deps && deps.waitForAbortExit);

    function fireCallbacks(list, ok, err) {
        if (!Array.isArray(list) || list.length === 0) return;
        for (var i = 0; i < list.length; i++) {
            var fn = list[i];
            if (typeof fn === "function") {
                try { fn(ok, err); } catch (e) {}
            }
        }
    }

    function launchNext() {
        if (inFlight || exitingSeq || !queued) return;
        var nextJob = queued;
        queued = null;
        if (!deps.isReady()) {
            var failCbs = nextJob.callbacks;
            deps.scheduleNext(function() {
                fireCallbacks(failCbs, false, "Local queue storage is not ready");
            });
            return;
        }
        // Only bypass identical writes when backed by a transport (like FileView) that
        // drops identical setText() without emitting saved. Real atomic fsync writers
        // always write and confirm directly against disk.
        if (skipsIdentical && lastConfirmedText !== null && nextJob.text === lastConfirmedText) {
            var okCbs = nextJob.callbacks;
            deps.scheduleNext(function() {
                fireCallbacks(okCbs, true, "");
                launchNext();
            });
            return;
        }
        var seq = ++seqCounter;
        inFlight = {
            seq: seq,
            text: nextJob.text,
            callbacks: nextJob.callbacks,
            abort: null
        };
        if (typeof deps.startWatchdog === "function") {
            deps.startWatchdog(seq, function() {
                onWatchdogTimeout(seq);
            });
        }
        var abortFn = deps.writeText(nextJob.text, seq);
        if (inFlight && inFlight.seq === seq && typeof abortFn === "function") {
            inFlight.abort = abortFn;
        }
    }

    function markLoadedText(rawText) {
        lastConfirmedText = (typeof rawText === "string") ? rawText : null;
    }

    function enqueue(text, callback) {
        var str = String(text || "");
        if (!deps.isReady()) {
            if (typeof callback === "function") {
                deps.scheduleNext(function() {
                    callback(false, "Local queue storage is not ready");
                });
            }
            return;
        }
        // Always merge into existing queued entry so re-entrant enqueue() calls
        // from inside fireCallbacks() never clobber previously buffered callbacks.
        if (!queued) {
            queued = {
                text: str,
                callbacks: (typeof callback === "function") ? [callback] : []
            };
        } else {
            queued.text = str;
            if (typeof callback === "function") {
                queued.callbacks.push(callback);
            }
        }
        if (!inFlight && !exitingSeq) {
            launchNext();
        }
    }

    function matchesInFlight(seq) {
        if (!inFlight) return false;
        if (seq !== undefined && seq !== null && inFlight.seq !== seq) return false;
        return true;
    }

    function onWriteExited(seq) {
        if (!exitingSeq) return;
        if (seq !== undefined && seq !== null && seq !== exitingSeq) return;
        exitingSeq = 0;
        launchNext();
    }

    function onWriteSucceeded(seq) {
        if (exitingSeq && seq === exitingSeq) {
            onWriteExited(seq);
            return;
        }
        if (!matchesInFlight(seq)) return;
        if (typeof deps.stopWatchdog === "function") deps.stopWatchdog();
        var finished = inFlight;
        inFlight = null;
        lastConfirmedText = finished.text;
        fireCallbacks(finished.callbacks, true, "");
        launchNext();
    }

    function onWriteFailed(seqOrErr, maybeErr) {
        var seq = (typeof seqOrErr === "number") ? seqOrErr : null;
        var errMsg = (typeof seqOrErr === "number") ? maybeErr : seqOrErr;
        if (exitingSeq && seq === exitingSeq) {
            onWriteExited(seq);
            return;
        }
        if (!matchesInFlight(seq)) return;
        if (typeof deps.stopWatchdog === "function") deps.stopWatchdog();
        var finished = inFlight;
        inFlight = null;
        lastConfirmedText = null;
        fireCallbacks(finished.callbacks, false, String(errMsg || "Failed to save local sync state"));
        launchNext();
    }

    function onWatchdogTimeout(seq) {
        if (!inFlight || inFlight.seq !== seq) return;
        if (typeof deps.stopWatchdog === "function") deps.stopWatchdog();
        var finished = inFlight;
        inFlight = null;
        lastConfirmedText = null;
        var waitingAsyncAbort = false;
        if (typeof finished.abort === "function") {
            if (waitForAbortExit) {
                exitingSeq = seq;
                waitingAsyncAbort = true;
            }
            try {
                var abortResult = finished.abort();
                if (abortResult === false && exitingSeq === seq) {
                    exitingSeq = 0;
                    waitingAsyncAbort = false;
                }
            } catch (e) {
                if (exitingSeq === seq) {
                    exitingSeq = 0;
                    waitingAsyncAbort = false;
                }
            }
        }
        fireCallbacks(finished.callbacks, false, "Timed out saving local sync state");
        if (!waitingAsyncAbort) {
            launchNext();
        }
    }

    function abortAll() {
        if (typeof deps.stopWatchdog === "function") deps.stopWatchdog();
        var cur = inFlight;
        var pending = queued;
        inFlight = null;
        queued = null;
        exitingSeq = 0;
        if (cur && typeof cur.abort === "function") {
            try { cur.abort(); } catch (e) {}
        }
        if (cur) fireCallbacks(cur.callbacks, false, "Aborted");
        if (pending) fireCallbacks(pending.callbacks, false, "Aborted");
    }

    return {
        markLoadedText: markLoadedText,
        enqueue: enqueue,
        onWriteSucceeded: onWriteSucceeded,
        onWriteFailed: onWriteFailed,
        onWriteExited: onWriteExited,
        onWatchdogTimeout: onWatchdogTimeout,
        abortAll: abortAll
    };
}

// -------------------------------------------------------------------------
// Shared Sync Orchestration Controller (used by NotionSyncService.qml & test.js)
// -------------------------------------------------------------------------
function createSyncController(deps) {
    var activeSyncAbort = null;
    var activeSetupAbort = null;
    var activeTipAbort = null;
    var syncPendingAgain = false;
    var syncPendingManual = false;
    var setupRunId = 0;

    function state() {
        return deps.getState();
    }

    function targetSnapshot(runId) {
        var s = state();
        return {
            runId: runId || 0,
            enabled: Boolean(s.enabled),
            generation: Number(s.syncGeneration || 0),
            targetGeneration: Number(s.targetGeneration !== undefined ? s.targetGeneration : (s.syncGeneration || 0)),
            databaseId: String(s.databaseId || "").trim(),
            token: String(s.token || "").trim()
        };
    }

    function abortSyncWork() {
        syncPendingAgain = false;
        syncPendingManual = false;
        if (activeSyncAbort) {
            var fn = activeSyncAbort;
            activeSyncAbort = null;
            try { fn(); } catch (e) {}
        }
        if (state().syncInFlight) {
            deps.setSyncInFlight(false);
        }
    }

    function abortSetupWork(clearStatus) {
        setupRunId += 1;
        if (activeSetupAbort) {
            var fn = activeSetupAbort;
            activeSetupAbort = null;
            try { fn(); } catch (e) {}
        }
        if (activeTipAbort) {
            var tipFn = activeTipAbort;
            activeTipAbort = null;
            try { tipFn(); } catch (e) {}
        }
        if (state().busy) {
            deps.setBusy(false);
            if (clearStatus) deps.setStatus("", false);
        }
    }

    function invalidateSync(abortSetupToo) {
        deps.bumpGeneration();
        abortSyncWork();
        if (abortSetupToo) {
            if (typeof deps.bumpTargetGeneration === "function") {
                deps.bumpTargetGeneration();
            }
            abortSetupWork(true);
        }
    }

    function findQueueItem(id) {
        var q = state().queue || [];
        for (var i = 0; i < q.length; i++) {
            if (q[i] && q[i].id === id) return q[i];
        }
        return null;
    }

    function syncQueue(includeManualOnly) {
        var s = state();
        if (!s.enabled || !s.configured) return;
        var allowManual = Boolean(includeManualOnly);
        if (s.syncInFlight) {
            syncPendingAgain = true;
            if (allowManual) syncPendingManual = true;
            return;
        }

        var bound = targetSnapshot(0);
        var startDbId = bound.databaseId;
        var failedThisPass = Object.create(null);
        var schemaRefreshedThisPass = false;

        function isBound() {
            return isSyncTargetBound(bound, targetSnapshot(0));
        }

        function stopPass(allowFollowUp) {
            activeSyncAbort = null;
            deps.setSyncInFlight(false);
            var nextManual = syncPendingManual;
            syncPendingManual = false;
            var cur = state();
            if (allowFollowUp && syncPendingAgain && cur.enabled && cur.configured) {
                syncPendingAgain = false;
                deps.scheduleNext(function() { syncQueue(nextManual); });
            } else {
                syncPendingAgain = false;
            }
        }

        function sendCreate(item) {
            if (!isBound()) {
                stopPass(false);
                return;
            }
            // Refresh item in case user edited/discarded it while schema/reconcile was running
            var latest = findQueueItem(item.id);
            if (!latest || latest.pageId || latest.createState === "synced" || latest.databaseId !== startDbId) {
                step();
                return;
            }
            var normStartDb = extractDatabaseId(startDbId) || startDbId;
            if (latest.attemptedDatabaseId) {
                var normAttempted = extractDatabaseId(latest.attemptedDatabaseId) || latest.attemptedDatabaseId;
                if (normAttempted !== normStartDb) {
                    failedThisPass[latest.id] = true;
                    deps.setQueue(markSyncResult(state().queue, latest.id, {
                        ok: false,
                        uncertain: true,
                        manualRetryOnly: true,
                        error: "Uncertain session was attempted against a different Notion database — kept local to avoid cross-database duplicates."
                    }));
                    step();
                    return;
                }
            }
            var cur = state();
            var syncIdCol = resolveSyncIdColumn(cur.schema);
            if (!syncIdCol) {
                if (!schemaRefreshedThisPass) {
                    schemaRefreshedThisPass = true;
                    activeSyncAbort = deps.request("GET", "/databases/" + startDbId, null, bound.token, function(sRes) {
                        activeSyncAbort = null;
                        if (!isBound()) return;
                        if (sRes && sRes.ok && databaseMatchesId(sRes.data, startDbId)) {
                            deps.applySchema(sRes.data);
                            sendCreate(latest);
                            return;
                        }
                        failedThisPass[latest.id] = true;
                        deps.setQueue(markSyncResult(state().queue, latest.id, {
                            ok: false,
                            definiteRejection: !(sRes && sRes.uncertain),
                            error: (sRes && sRes.error) ? sRes.error : "Could not reach Notion database"
                        }));
                        stopPass(false);
                    });
                    return;
                }
                // Never silently omit Sync ID or implicitly PATCH database schema; require explicit Setup Database
                failedThisPass[latest.id] = true;
                deps.setQueue(markSyncResult(state().queue, latest.id, {
                    ok: false,
                    definiteRejection: true,
                    manualRetryOnly: true,
                    error: "Sync ID column is missing in Notion — click Setup Database to add it before syncing."
                }));
                stopPass(false);
                return;
            }
            // Confirmed write-ahead persistence BEFORE POST /pages leaves the process:
            // persist { clientSessionId, attemptedDatabaseId, createState: "uncertain" } to disk first.
            var markedQueue = markCreateAttemptStarted(state().queue, latest.id, startDbId);
            if (typeof deps.saveQueueConfirmed !== "function") {
                failedThisPass[latest.id] = true;
                var revertedNoBridge = markSyncResult(state().queue, latest.id, {
                    ok: false,
                    definiteRejection: true,
                    error: "Could not save local sync state before creating Notion page"
                });
                if (typeof deps.setQueueMemoryOnly === "function") deps.setQueueMemoryOnly(revertedNoBridge);
                else deps.setQueue(revertedNoBridge);
                stopPass(false);
                return;
            }
            var saveCancelled = false;
            activeSyncAbort = function() {
                saveCancelled = true;
            };
            deps.saveQueueConfirmed(markedQueue, function(saveOk, saveErr) {
                if (saveCancelled || !isBound()) {
                    // Consent revoked, destination/token changed, or teardown while waiting for disk commit
                    return;
                }
                activeSyncAbort = null;
                if (!saveOk) {
                    // Disk commit failed or timed out before any HTTP request was sent:
                    // revert unpersisted "uncertain" transition back to "pending" (clearing attemptedDatabaseId).
                    failedThisPass[latest.id] = true;
                    var errText = "Could not save local sync state before creating Notion page"
                        + (saveErr ? (" (" + String(saveErr) + ")") : "");
                    var reverted = markSyncResult(state().queue, latest.id, {
                        ok: false,
                        definiteRejection: true,
                        error: errText
                    });
                    if (typeof deps.setQueueMemoryOnly === "function") deps.setQueueMemoryOnly(reverted);
                    else deps.setQueue(reverted);
                    stopPass(false);
                    return;
                }

                // Re-verify item, destination, and Sync ID schema integrity right before dispatching POST /pages
                var prepared = findQueueItem(latest.id);
                if (!prepared || prepared.pageId || prepared.createState !== "uncertain" || prepared.databaseId !== startDbId) {
                    step();
                    return;
                }
                var normPreparedAttempt = extractDatabaseId(prepared.attemptedDatabaseId) || prepared.attemptedDatabaseId;
                if (normPreparedAttempt !== normStartDb) {
                    stopPass(false);
                    return;
                }
                cur = state();
                var activeSyncIdCol = resolveSyncIdColumn(cur.schema);
                var cleanClientId = normalizeClientSessionId(prepared.clientSessionId);
                if (!activeSyncIdCol || !cleanClientId) {
                    failedThisPass[prepared.id] = true;
                    deps.setQueue(markSyncResult(state().queue, prepared.id, {
                        ok: false,
                        definiteRejection: true,
                        manualRetryOnly: true,
                        error: !activeSyncIdCol
                            ? "Sync ID column is missing in Notion — click Setup Database to add it before syncing."
                            : "Session is missing a valid Sync ID — kept local to avoid duplicates."
                    }));
                    stopPass(false);
                    return;
                }
                var hadAnnotation = Boolean((prepared.description && prepared.description.length > 0)
                    || (prepared.confidence && prepared.confidence.length > 0));
                var createPayload = buildCreatePagePayload(startDbId, prepared, cur.schema, cur.columnNames);
                if (!createPayload.properties || !createPayload.properties[activeSyncIdCol]) {
                    failedThisPass[prepared.id] = true;
                    deps.setQueue(markSyncResult(state().queue, prepared.id, {
                        ok: false,
                        definiteRejection: true,
                        manualRetryOnly: true,
                        error: "Sync ID could not be attached to Notion payload — kept local to avoid duplicates."
                    }));
                    stopPass(false);
                    return;
                }

                activeSyncAbort = deps.request("POST", "/pages", createPayload, bound.token, function(res) {
                    activeSyncAbort = null;
                    if (!isBound()) {
                        // Consent revoked or target changed while in flight: never mutate state or continue
                        return;
                    }
                    if (res && res.ok) {
                        var validPage = pageBelongsToDatabase(res.data, startDbId);
                        var resPageId = validPage ? extractDatabaseId(res.data && res.data.id) : "";
                        deps.setQueue(markSyncResult(state().queue, prepared.id, {
                            ok: true,
                            pageId: resPageId,
                            wasCreate: true,
                            includedAnnotation: hadAnnotation
                        }));
                        if (!resPageId) {
                            failedThisPass[prepared.id] = true;
                            stopPass(false);
                            return;
                        }
                        step();
                        return;
                    }
                    var status = res ? Number(res.status || 0) : 0;
                    var uncertain = res ? Boolean(res.uncertain) : true;
                    var err = (res && res.error) ? String(res.error) : "Sync failed";

                    // Definite 400 rejection (schema changed in Notion): refresh schema once and safely retry
                    if (!uncertain && status === 400 && !schemaRefreshedThisPass) {
                        schemaRefreshedThisPass = true;
                        activeSyncAbort = deps.request("GET", "/databases/" + startDbId, null, bound.token, function(sRes) {
                            activeSyncAbort = null;
                            if (!isBound()) return;
                            if (sRes && sRes.ok && databaseMatchesId(sRes.data, startDbId)) {
                                deps.applySchema(sRes.data);
                                deps.setQueue(markSyncResult(state().queue, prepared.id, {
                                    ok: false,
                                    definiteRejection: true,
                                    error: err
                                }));
                                step();
                                return;
                            }
                            failedThisPass[prepared.id] = true;
                            deps.setQueue(markSyncResult(state().queue, prepared.id, {
                                ok: false,
                                definiteRejection: true,
                                error: err
                            }));
                            stopPass(false);
                        });
                        return;
                    }

                    failedThisPass[prepared.id] = true;
                    deps.setQueue(markSyncResult(state().queue, prepared.id, {
                        ok: false,
                        uncertain: uncertain,
                        definiteRejection: !uncertain,
                        error: uncertain
                            ? (err + " — will verify in Notion before retrying.")
                            : err
                    }));
                    if (uncertain || status === 0 || status === 401 || status === 403 || status === 404 || status === 429) {
                        stopPass(false);
                        return;
                    }
                    step();
                });
            });
        }

        function reconcileUncertain(item) {
            if (!isBound()) {
                stopPass(false);
                return;
            }
            var normStartDb = extractDatabaseId(startDbId) || startDbId;
            var normAttemptedDb = extractDatabaseId(item.attemptedDatabaseId || item.databaseId)
                || String(item.attemptedDatabaseId || item.databaseId || "").trim();
            if (!normAttemptedDb || normAttemptedDb !== normStartDb) {
                failedThisPass[item.id] = true;
                deps.setQueue(markSyncResult(state().queue, item.id, {
                    ok: false,
                    uncertain: true,
                    manualRetryOnly: true,
                    error: "Uncertain session was attempted against a different Notion database — kept local to avoid cross-database duplicates."
                }));
                step();
                return;
            }
            var cur = state();
            var syncIdCol = resolveSyncIdColumn(cur.schema);

            function runQueryWithColumn(colName) {
                if (!isBound()) {
                    stopPass(false);
                    return;
                }
                if (!colName || !String(colName).trim()) {
                    failedThisPass[item.id] = true;
                    deps.setQueue(markSyncResult(state().queue, item.id, {
                        ok: false,
                        uncertain: true,
                        manualRetryOnly: true,
                        error: "Cannot verify if this session was already created because the Sync ID column is unavailable in Notion. Check Notion, run Setup Database, or discard."
                    }));
                    step();
                    return;
                }
                var seenCursors = Object.create(null);

                function queryPage(cursor, pageCount) {
                    if (!isBound()) {
                        stopPass(false);
                        return;
                    }
                    var queryBody = buildReconcileQueryPayload(colName, item.clientSessionId, cursor);
                    if (!queryBody) {
                        failedThisPass[item.id] = true;
                        deps.setQueue(markSyncResult(state().queue, item.id, {
                            ok: false,
                            uncertain: true,
                            manualRetryOnly: true,
                            error: cursor
                                ? "Invalid pagination cursor while verifying uncertain session — kept local to avoid duplicates."
                                : "Session is missing a valid Sync ID — kept local to avoid duplicates."
                        }));
                        step();
                        return;
                    }

                    activeSyncAbort = deps.request("POST", "/databases/" + startDbId + "/query", queryBody, bound.token, function(qRes) {
                        activeSyncAbort = null;
                        if (!isBound()) return;
                        // If the Sync ID column was renamed in Notion, refresh schema once via property ID and re-query
                        if (!cursor && qRes && !qRes.ok && !qRes.uncertain && qRes.status === 400 && !schemaRefreshedThisPass) {
                            schemaRefreshedThisPass = true;
                            activeSyncAbort = deps.request("GET", "/databases/" + startDbId, null, bound.token, function(sRes) {
                                activeSyncAbort = null;
                                if (!isBound()) return;
                                if (!sRes || !sRes.ok || !databaseMatchesId(sRes.data, startDbId)) {
                                    failedThisPass[item.id] = true;
                                    deps.setQueue(markSyncResult(state().queue, item.id, {
                                        ok: false,
                                        uncertain: true,
                                        manualRetryOnly: true,
                                        error: "Could not inspect Notion database to verify uncertain session (" + ((sRes && sRes.error) || "database unavailable") + ") — kept local to avoid duplicates."
                                    }));
                                    stopPass(false);
                                    return;
                                }
                                var refreshed = deps.applySchema(sRes.data);
                                runQueryWithColumn(resolveSyncIdColumn(refreshed));
                            });
                            return;
                        }
                        var verdict = evaluateReconcileResponse(qRes, startDbId, item.clientSessionId, colName);
                        if (verdict.outcome === "found") {
                            // Already committed in Notion: adopt pageId, mark synced, NEVER call POST /pages
                            deps.setQueue(markSyncResult(state().queue, item.id, {
                                ok: true,
                                pageId: verdict.pageId,
                                wasCreate: true,
                                includedAnnotation: false
                            }));
                            step();
                            return;
                        }
                        if (verdict.outcome === "absent") {
                            // Confirmed absent with a valid, non-truncated 200 response -> safe to create
                            sendCreate(item);
                            return;
                        }
                        if (verdict.outcome === "more") {
                            var nextCursor = normalizeReconcileCursor(verdict.nextCursor);
                            if (!nextCursor || seenCursors[nextCursor]) {
                                failedThisPass[item.id] = true;
                                deps.setQueue(markSyncResult(state().queue, item.id, {
                                    ok: false,
                                    uncertain: true,
                                    manualRetryOnly: true,
                                    error: "Could not verify whether session was already created in Notion (invalid or repeated pagination cursor) — kept local to avoid duplicates."
                                }));
                                stopPass(false);
                                return;
                            }
                            if (pageCount >= MAX_RECONCILE_PAGES) {
                                failedThisPass[item.id] = true;
                                deps.setQueue(markSyncResult(state().queue, item.id, {
                                    ok: false,
                                    uncertain: true,
                                    manualRetryOnly: true,
                                    error: "Could not verify whether session was already created in Notion (exceeded reconciliation pagination limit) — kept local to avoid duplicates."
                                }));
                                stopPass(false);
                                return;
                            }
                            seenCursors[nextCursor] = true;
                            queryPage(nextCursor, pageCount + 1);
                            return;
                        }
                        // Inconclusive / failed reconciliation -> do NOT blindly retry POST /pages
                        failedThisPass[item.id] = true;
                        deps.setQueue(markSyncResult(state().queue, item.id, {
                            ok: false,
                            uncertain: true,
                            manualRetryOnly: true,
                            error: "Could not verify whether session was already created in Notion (" + verdict.error + ") — kept local to avoid duplicates."
                        }));
                        stopPass(false);
                    });
                }

                queryPage("", 1);
            }

            // If schema doesn't yet know Sync ID, inspect database schema once before concluding unavailable
            if (!syncIdCol && !schemaRefreshedThisPass) {
                schemaRefreshedThisPass = true;
                activeSyncAbort = deps.request("GET", "/databases/" + startDbId, null, bound.token, function(sRes) {
                    activeSyncAbort = null;
                    if (!isBound()) return;
                    if (!sRes || !sRes.ok || !databaseMatchesId(sRes.data, startDbId)) {
                        failedThisPass[item.id] = true;
                        deps.setQueue(markSyncResult(state().queue, item.id, {
                            ok: false,
                            uncertain: true,
                            manualRetryOnly: true,
                            error: "Could not inspect Notion database to verify uncertain session (" + ((sRes && sRes.error) || "database unavailable") + ") — kept local to avoid duplicates."
                        }));
                        stopPass(false);
                        return;
                    }
                    var inspected = deps.applySchema(sRes.data);
                    runQueryWithColumn(resolveSyncIdColumn(inspected));
                });
                return;
            }
            runQueryWithColumn(syncIdCol);
        }

        function step() {
            if (!isBound()) {
                stopPass(false);
                return;
            }
            var item = nextPendingItem(state().queue, failedThisPass, startDbId, allowManual);
            if (!item) {
                stopPass(true);
                return;
            }
            deps.setSyncInFlight(true);

            // Uncertain create MUST reconcile before any retry of POST /pages
            if (item.createState === "uncertain") {
                reconcileUncertain(item);
                return;
            }

            // If schema hasn't been inspected yet for this DB, inspect once before creating so Sync ID is accurate
            if (!state().schema && !schemaRefreshedThisPass) {
                schemaRefreshedThisPass = true;
                activeSyncAbort = deps.request("GET", "/databases/" + startDbId, null, bound.token, function(sRes) {
                    activeSyncAbort = null;
                    if (!isBound()) return;
                    if (sRes && sRes.ok && databaseMatchesId(sRes.data, startDbId)) {
                        deps.applySchema(sRes.data);
                        sendCreate(item);
                        return;
                    }
                    failedThisPass[item.id] = true;
                    deps.setQueue(markSyncResult(state().queue, item.id, {
                        ok: false,
                        definiteRejection: !(sRes && sRes.uncertain),
                        error: (sRes && sRes.error) ? sRes.error : "Could not reach Notion database"
                    }));
                    stopPass(false);
                });
                return;
            }

            sendCreate(item);
        }

        step();
    }

    function testConnection() {
        var s = state();
        if (s.busy) return;
        if (!String(s.token || "").trim()) {
            deps.setStatus("Paste your Notion integration token first.", true);
            return;
        }
        if (!extractDatabaseId(s.databaseId)) {
            deps.setStatus("Invalid page or database link/ID.", true);
            return;
        }
        var bound = targetSnapshot(++setupRunId);
        function isBound() {
            return isTargetBound(bound, targetSnapshot(setupRunId));
        }
        deps.setBusy(true);
        deps.setStatus("Checking connection…", false);
        activeSetupAbort = deps.request("GET", "/databases/" + bound.databaseId, null, bound.token, function(res) {
            activeSetupAbort = null;
            if (!isBound()) return;
            if (!res || !res.ok) {
                if (res && isPageNotDatabaseError(res.status, res.data, res.error)) {
                    activeSetupAbort = deps.request("GET", "/pages/" + bound.databaseId, null, bound.token, function(pRes) {
                        activeSetupAbort = null;
                        if (!isBound()) return;
                        deps.setBusy(false);
                        if (!pRes || !pRes.ok || !pRes.data || typeof pRes.data !== "object" || Array.isArray(pRes.data)) {
                            deps.setStatus((pRes && pRes.error) || "Failed to inspect Notion page", true);
                            return;
                        }
                        if ((pRes.data.object !== undefined && pRes.data.object !== "page")
                            || extractDatabaseId(pRes.data.id) !== bound.databaseId) {
                            deps.setStatus("Notion returned an unexpected page response.", true);
                            return;
                        }
                        if (pRes.data.archived === true || pRes.data.in_trash === true) {
                            deps.setStatus("This page is in Notion's Trash — restore it or paste an active page link.", true);
                            return;
                        }
                        deps.setStatus("Connected to page — click Setup Database to create \"Study Tracker\" inside it.", false);
                    });
                    return;
                }
                deps.setBusy(false);
                deps.setStatus((res && res.error) || "Connection check failed", true);
                return;
            }
            deps.setBusy(false);
            if (res.data && typeof res.data === "object" && !Array.isArray(res.data)
                && (res.data.archived === true || res.data.in_trash === true)) {
                if ((res.data.object !== undefined && res.data.object !== "database")
                    || extractDatabaseId(res.data.id) !== bound.databaseId) {
                    deps.setStatus("Notion returned an unexpected database response.", true);
                    return;
                }
                deps.setStatus("This database is in Notion's Trash. Click Setup Database to create a new one, or paste a page link.", true);
                return;
            }
            if (!databaseMatchesId(res.data, bound.databaseId)) {
                deps.setStatus("Notion returned an unexpected database response.", true);
                return;
            }
            var inspected = deps.applySchema(res.data);
            if (inspected.mismatches.length > 0) {
                deps.setStatus("Connected to \"" + inspected.dbTitle + "\" — type mismatch: " + inspected.mismatches.join(", "), true);
            } else if (inspected.hasMissing) {
                deps.setStatus("Connected to \"" + inspected.dbTitle + "\" — missing: " + inspected.missingNames.join(", ") + ". Click Setup Database.", false);
            } else {
                deps.setStatus(
                    "Connected to \"" + inspected.dbTitle + "\" — all columns ready."
                        + (state().enabled ? "" : " Turn on Notion Sync above to start logging."),
                    false
                );
            }
        });
    }

    function setupColumns(seedTags, tagColorFn) {
        var s = state();
        if (s.busy) return;
        if (!s.configured || !extractDatabaseId(s.databaseId)) {
            deps.setStatus("Enter token and page or database link first.", true);
            return;
        }
        var bound = targetSnapshot(++setupRunId);
        var boundColumns = Object.assign({}, s.columnNames);
        function isBound() {
            return isTargetBound(bound, targetSnapshot(setupRunId));
        }

        function createDatabaseInPage(parentPageId, isReplacement) {
            if (!isBound()) return;
            var cleanParentId = extractDatabaseId(parentPageId);
            if (!cleanParentId) {
                deps.setBusy(false);
                deps.setStatus("Invalid Notion parent page ID.", true);
                return;
            }
            deps.setStatus("Creating \"Study Tracker\" database in page…", false);
            var createBody = buildCreateDatabasePayload(cleanParentId, boundColumns, seedTags, tagColorFn);
            activeSetupAbort = deps.request("POST", "/databases", createBody, bound.token, function(cRes) {
                activeSetupAbort = null;
                if (!isBound()) return;
                deps.setBusy(false);
                if (!cRes || !cRes.ok || !cRes.data || typeof cRes.data !== "object" || Array.isArray(cRes.data)) {
                    deps.setStatus((cRes && cRes.error) || "Failed to create database", true);
                    return;
                }
                if (cRes.data.object !== undefined && cRes.data.object !== "database") {
                    deps.setStatus("Notion returned an unexpected database response.", true);
                    return;
                }
                if (cRes.data.archived === true || cRes.data.in_trash === true) {
                    deps.setStatus("Notion returned an archived database response.", true);
                    return;
                }
                var newDbId = extractDatabaseId(cRes.data.id);
                if (!newDbId || !cRes.data.properties || typeof cRes.data.properties !== "object" || Array.isArray(cRes.data.properties)) {
                    deps.setStatus("Notion returned an invalid database response.", true);
                    return;
                }
                if (cRes.data.parent !== undefined && cRes.data.parent !== null) {
                    if (typeof cRes.data.parent !== "object"
                        || cRes.data.parent.type !== "page_id"
                        || extractDatabaseId(cRes.data.parent.page_id) !== cleanParentId) {
                        deps.setStatus("Notion returned a database under an unexpected parent page.", true);
                        return;
                    }
                }
                var rawUrl = (typeof cRes.data.url === "string" && cRes.data.url.length <= 512)
                    ? cRes.data.url.trim()
                    : "";
                var safeInput = (rawUrl && extractDatabaseId(rawUrl) === newDbId) ? rawUrl : newDbId;
                // Require fresh sync consent before logging to a newly created or replacement database
                deps.switchToCreatedDatabase(newDbId, safeInput);
                var created = deps.applySchema(cRes.data);
                if (created.mismatches.length > 0) {
                    deps.setStatus(
                        (isReplacement ? "Created replacement \"" : "Created \"")
                            + created.dbTitle + "\", but type mismatch remains: " + created.mismatches.join(", "),
                        true
                    );
                    return;
                }
                if (created.hasMissing) {
                    deps.setStatus(
                        (isReplacement ? "Created replacement \"" : "Created \"")
                            + created.dbTitle + "\", but missing columns: " + created.missingNames.join(", ") + ".",
                        true
                    );
                    return;
                }
                deps.setStatus(
                    (isReplacement ? "Created replacement \"" : "Created \"")
                        + created.dbTitle + "\" database with all columns! Turn on Notion Sync above to start logging.",
                    false
                );
                if (deps.onSetupSucceeded) deps.onSetupSucceeded();
                // Tracked best-effort onboarding tip right below the inline database (aborted on token change / teardown)
                activeTipAbort = deps.request("PATCH", "/blocks/" + cleanParentId + "/children", buildTipCalloutPayload(), bound.token, function() {
                    activeTipAbort = null;
                });
            });
        }

        deps.setBusy(true);
        deps.setStatus("Inspecting Notion target…", false);
        activeSetupAbort = deps.request("GET", "/databases/" + bound.databaseId, null, bound.token, function(res) {
            activeSetupAbort = null;
            if (!isBound()) return;
            if (!res || !res.ok) {
                if (res && isPageNotDatabaseError(res.status, res.data, res.error)) {
                    createDatabaseInPage(bound.databaseId, false);
                    return;
                }
                deps.setBusy(false);
                deps.setStatus((res && res.error) || "Failed to inspect Notion target", true);
                return;
            }
            if (res.data && typeof res.data === "object" && !Array.isArray(res.data)
                && (res.data.archived === true || res.data.in_trash === true)) {
                if ((res.data.object !== undefined && res.data.object !== "database")
                    || extractDatabaseId(res.data.id) !== bound.databaseId) {
                    deps.setBusy(false);
                    deps.setStatus("Notion returned an unexpected database response.", true);
                    return;
                }
                var parentPageId = (res.data.parent && typeof res.data.parent === "object" && res.data.parent.type === "page_id")
                    ? extractDatabaseId(res.data.parent.page_id)
                    : "";
                if (parentPageId) {
                    createDatabaseInPage(parentPageId, true);
                } else {
                    deps.setBusy(false);
                    deps.setStatus("This database is in Notion's Trash — paste a Notion page link and click Setup Database.", true);
                }
                return;
            }
            if (!databaseMatchesId(res.data, bound.databaseId)) {
                deps.setBusy(false);
                deps.setStatus("Notion returned an unexpected database response.", true);
                return;
            }
            var inspected = deps.applySchema(res.data);
            if (!inspected.hasMissing) {
                deps.setBusy(false);
                if (inspected.mismatches.length > 0) {
                    deps.setStatus("Connected to \"" + inspected.dbTitle + "\" — type mismatch: " + inspected.mismatches.join(", "), true);
                    return;
                }
                deps.setStatus(
                    "All columns already exist in \"" + inspected.dbTitle + "\"."
                        + (state().enabled ? "" : " Turn on Notion Sync above to start logging."),
                    false
                );
                if (deps.onSetupSucceeded) deps.onSetupSucceeded();
                return;
            }
            deps.setStatus("Adding " + inspected.missingNames.join(", ") + "…", false);
            activeSetupAbort = deps.request("PATCH", "/databases/" + bound.databaseId, { properties: inspected.missingPatch }, bound.token, function(pRes) {
                activeSetupAbort = null;
                if (!isBound()) return;
                deps.setBusy(false);
                if (!pRes || !pRes.ok) {
                    deps.setStatus((pRes && pRes.error) || "Failed to update database columns", true);
                    return;
                }
                if (!databaseMatchesId(pRes.data, bound.databaseId)) {
                    deps.setStatus("Notion returned an unexpected database response after updating columns.", true);
                    return;
                }
                var after = deps.applySchema(pRes.data);
                if (after.mismatches.length > 0) {
                    deps.setStatus("Added " + inspected.missingNames.length + " column(s), but type mismatch remains: " + after.mismatches.join(", "), true);
                    return;
                }
                if (after.hasMissing) {
                    deps.setStatus("Database update did not add all required columns — still missing: " + after.missingNames.join(", ") + ".", true);
                    return;
                }
                deps.setStatus(
                    "Ready! Added " + inspected.missingNames.length + " column(s) to \"" + after.dbTitle + "\"."
                        + (state().enabled ? "" : " Turn on Notion Sync above to start logging."),
                    false
                );
                if (deps.onSetupSucceeded) deps.onSetupSucceeded();
            });
        });
    }

    return {
        syncQueue: syncQueue,
        testConnection: testConnection,
        setupColumns: setupColumns,
        invalidateSync: invalidateSync,
        abortSyncWork: abortSyncWork,
        abortSetupWork: abortSetupWork
    };
}
