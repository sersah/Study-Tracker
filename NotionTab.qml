import QtQuick
import QtQuick.Layouts
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "."
import "Notion.js" as Notion

// Tab 3: Notion session logs, local post-sync annotations & connection setup.
Flickable {
    id: notionTab
    required property var panel

    readonly property color fg: panel ? panel.fg : Commons.Color.foreground
    readonly property color dim: panel ? panel.dim : Qt.darker(Commons.Color.foreground, 1.5)
    readonly property color faint: panel ? panel.faint : Qt.darker(Commons.Color.foreground, 2.2)
    readonly property color surface: panel ? panel.surface : Qt.rgba(1, 1, 1, 0.05)
    readonly property color surfaceHover: panel ? panel.surfaceHover : Qt.rgba(1, 1, 1, 0.09)
    readonly property color hairline: panel ? panel.hairline : Qt.rgba(1, 1, 1, 0.10)

    property bool setupExpanded: !NotionSyncService.configured
    property bool showToken: false
    property bool showColumnOverrides: false
    property int focusedCardFields: 0
    property int focusedColumnFields: 0
    property bool _suppressCredentialCommit: false
    property var drafts: ({}) // id -> { description, confidence }

    component NotionTextField: BoundedTextField {
        Keys.onEscapePressed: function(event) {
            event.accepted = true
            focus = false
            notionTab.releaseInputFocus()
        }
    }

    onVisibleChanged: {
        if (!visible) {
            showToken = false
            focusedCardFields = 0
            focusedColumnFields = 0
            stopSyncPulse()
        }
    }

    function stopSyncPulse() {
        syncPulseAnim.stop()
        syncTogglePill.pulseGlow = 0
        syncTogglePill.scale = 1
    }

    function releaseInputFocus() {
        if (panel && panel.refocusKeyCatcher) panel.refocusKeyCatcher()
    }

    readonly property bool inputFocused: tokenField.activeFocus
        || dbField.activeFocus
        || focusedCardFields > 0
        || focusedColumnFields > 0

    ListModel {
        id: unannotatedModel
    }

    function syncUnannotatedModel() {
        const q = Array.isArray(NotionSyncService.queue) ? NotionSyncService.queue : []
        const items = []
        const idSet = Object.create(null)
        for (let i = 0; i < q.length; i++) {
            if (q[i] && !q[i].annotated) {
                items.push(q[i])
                idSet[q[i].id] = true
            }
        }
        // Remove rows no longer present
        for (let r = unannotatedModel.count - 1; r >= 0; r--) {
            if (!idSet[unannotatedModel.get(r).itemId]) {
                unannotatedModel.remove(r)
            }
        }
        // Insert, move, or update existing rows in-place so active TextFields keep focus
        for (let idx = 0; idx < items.length; idx++) {
            const it = items[idx]
            let found = -1
            for (let j = idx; j < unannotatedModel.count; j++) {
                if (unannotatedModel.get(j).itemId === it.id) {
                    found = j
                    break
                }
            }
            const rowObj = {
                itemId: String(it.id || ""),
                tag: String(it.tag || "General"),
                durationSeconds: Number(it.durationSeconds || 0),
                startIso: String(it.startIso || ""),
                endIso: String(it.endIso || ""),
                description: String(it.description || ""),
                confidence: String(it.confidence || ""),
                synced: Boolean(it.pageId || it.createState === "synced"),
                createState: String(it.createState || "pending"),
                syncStatus: String(it.syncStatus || "pending_create"),
                lastError: String(it.lastError || "")
            }
            if (found === -1) {
                unannotatedModel.insert(idx, rowObj)
            } else {
                if (found !== idx) unannotatedModel.move(found, idx, 1)
                const cur = unannotatedModel.get(idx)
                for (const k in rowObj) {
                    if (!Object.prototype.hasOwnProperty.call(rowObj, k)) continue
                    if (cur[k] !== rowObj[k]) {
                        unannotatedModel.setProperty(idx, k, rowObj[k])
                    }
                }
            }
        }
    }

    // Only unsynced creates targeting the active database (post-create local notes never retry Notion updates)
    readonly property var backgroundSyncItems: {
        const q = Array.isArray(NotionSyncService.queue) ? NotionSyncService.queue : []
        const dbId = NotionSyncService.databaseId
        const out = []
        if (!dbId) return out
        for (let i = 0; i < q.length; i++) {
            const it = q[i]
            if (!it || it.pageId || it.createState === "synced" || !it.annotated || it.syncStatus === "synced") continue
            if (it.databaseId !== dbId) continue
            if (it.createState === "uncertain" && it.attemptedDatabaseId && it.attemptedDatabaseId !== dbId) continue
            out.push(it)
        }
        return out
    }

    readonly property bool hasBackgroundErrors: {
        for (let i = 0; i < backgroundSyncItems.length; i++) {
            const it = backgroundSyncItems[i]
            if (it && (it.syncStatus === "error" || it.manualRetryOnly)) return true
        }
        return false
    }

    readonly property string firstBackgroundError: {
        for (let i = 0; i < backgroundSyncItems.length; i++) {
            if (backgroundSyncItems[i] && backgroundSyncItems[i].lastError) {
                return String(backgroundSyncItems[i].lastError)
            }
        }
        return ""
    }

    function getDraft(id, fallbackDesc, fallbackConf) {
        const d = notionTab.drafts[id]
        if (d) return d
        return { description: fallbackDesc || "", confidence: fallbackConf || "" }
    }

    function setDraft(id, description, confidence) {
        const next = Object.assign({}, notionTab.drafts)
        next[id] = { description: description || "", confidence: confidence || "" }
        notionTab.drafts = next
    }

    function clearDraft(id) {
        if (!notionTab.drafts[id]) return
        const next = Object.assign({}, notionTab.drafts)
        delete next[id]
        notionTab.drafts = next
    }

    function commitCredentials() {
        NotionSyncService.saveConfig({
            token: tokenField.text,
            databaseInput: dbField.text
        })
    }

    function confidenceAccent(name) {
        if (name === "Needs Review") return "#ef4444"
        if (name === "Getting There") return "#f59e0b"
        if (name === "Confident") return "#10b981"
        return Commons.Color.accent
    }

    function syncFieldsFromService() {
        if (!tokenField.activeFocus && tokenField.text !== NotionSyncService.token) {
            tokenField.text = NotionSyncService.token
        }
        if (!dbField.activeFocus && dbField.text !== NotionSyncService.databaseInput) {
            dbField.text = NotionSyncService.databaseInput
        }
    }

    Connections {
        target: NotionSyncService
        function onTokenChanged() { notionTab.syncFieldsFromService() }
        function onDatabaseInputChanged() { notionTab.syncFieldsFromService() }
        function onQueueChanged() { notionTab.syncUnannotatedModel() }
        function onEnabledChanged() {
            if (NotionSyncService.enabled) notionTab.stopSyncPulse()
        }
        function onSetupSucceeded() {
            if (!NotionSyncService.enabled && notionTab.setupExpanded && notionTab.visible) {
                syncPulseAnim.restart()
            }
        }
        function onConfigReadyChanged() {
            if (NotionSyncService.configReady) {
                notionTab.syncFieldsFromService()
                notionTab.setupExpanded = !NotionSyncService.configured
            }
        }
    }

    Connections {
        target: notionTab.panel
        function onOpenedChanged() {
            if (notionTab.panel && !notionTab.panel.opened) {
                notionTab.showToken = false
                notionTab.stopSyncPulse()
            }
        }
    }

    Component.onCompleted: {
        syncFieldsFromService()
        syncUnannotatedModel()
        if (NotionSyncService.configReady) {
            setupExpanded = !NotionSyncService.configured
        }
    }

    clip: true
    contentWidth: width
    contentHeight: mainCol.implicitHeight + Style.space(6)
    boundsBehavior: Flickable.StopAtBounds
    interactive: contentHeight > height

    Column {
        id: mainCol
        width: notionTab.width
        spacing: Style.space(12)

        // =====================================================================
        // 1. SESSION LOGS & LOCAL NOTES
        // =====================================================================
        Rectangle {
            width: parent.width
            implicitHeight: queueCol.implicitHeight + Style.space(22)
            radius: Style.space(12)
            color: notionTab.surface
            border.width: 1
            border.color: notionTab.hairline

            Column {
                id: queueCol
                anchors.top: parent.top
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.margins: Style.space(11)
                spacing: Style.space(10)

                // Header row
                RowLayout {
                    width: parent.width
                    spacing: Style.space(6)

                    Text {
                        textFormat: Text.PlainText
                        text: "SESSION LOGS"
                        font.family: Style.font.family
                        font.pixelSize: Style.font.bodySmall
                        font.bold: true
                        font.letterSpacing: 0.6
                        color: notionTab.dim
                    }

                    Rectangle {
                        visible: unannotatedModel.count > 0
                        implicitWidth: countBadgeTxt.implicitWidth + Style.space(10)
                        implicitHeight: Style.space(18)
                        radius: Style.space(9)
                        color: Qt.rgba(Commons.Color.accent.r, Commons.Color.accent.g, Commons.Color.accent.b, 0.18)

                        Text {
                            id: countBadgeTxt
                            anchors.centerIn: parent
                            textFormat: Text.PlainText
                            text: "" + unannotatedModel.count
                            font.family: Style.font.family
                            font.pixelSize: Style.font.caption * 0.9
                            font.bold: true
                            color: Commons.Color.accent
                        }
                    }

                    Item { Layout.fillWidth: true }

                    // Sync / Retry status pill (for unsynced session creates only)
                    Rectangle {
                        visible: NotionSyncService.configured && NotionSyncService.enabled
                        readonly property bool isSyncing: NotionSyncService.syncInFlight
                        readonly property int errCount: NotionSyncService.errorCount
                        readonly property int pendCount: NotionSyncService.pendingSyncCount
                        readonly property bool clickable: !isSyncing && (errCount > 0 || pendCount > 0)

                        implicitWidth: syncPillText.implicitWidth + Style.space(12)
                        implicitHeight: Style.space(22)
                        radius: Style.space(6)
                        color: errCount > 0
                            ? Qt.rgba(0.94, 0.27, 0.27, syncPillMouse.containsMouse ? 0.26 : 0.16)
                            : (pendCount > 0 || isSyncing
                                ? Qt.rgba(Commons.Color.accent.r, Commons.Color.accent.g, Commons.Color.accent.b, syncPillMouse.containsMouse ? 0.24 : 0.14)
                                : Qt.rgba(0.06, 0.73, 0.51, 0.12))
                        border.width: 1
                        border.color: errCount > 0
                            ? Qt.rgba(0.94, 0.27, 0.27, 0.45)
                            : (pendCount > 0 || isSyncing
                                ? Qt.rgba(Commons.Color.accent.r, Commons.Color.accent.g, Commons.Color.accent.b, 0.4)
                                : Qt.rgba(0.06, 0.73, 0.51, 0.35))

                        Text {
                            id: syncPillText
                            anchors.centerIn: parent
                            textFormat: Text.PlainText
                            text: parent.isSyncing
                                ? "↻ Syncing…"
                                : (parent.errCount > 0
                                    ? ("! " + parent.errCount + " failed · Retry")
                                    : (parent.pendCount > 0 ? ("↻ " + parent.pendCount + " pending") : "✓ Synced"))
                            font.family: Style.font.family
                            font.pixelSize: Style.font.caption * 0.92
                            font.bold: true
                            color: parent.errCount > 0
                                ? "#ef4444"
                                : ((parent.pendCount > 0 || parent.isSyncing) ? Commons.Color.accent : "#10b981")
                        }

                        MouseArea {
                            id: syncPillMouse
                            anchors.fill: parent
                            hoverEnabled: true
                            cursorShape: parent.clickable ? Qt.PointingHandCursor : Qt.ArrowCursor
                            onClicked: if (parent.clickable) NotionSyncService.syncQueue(true)
                        }
                    }
                }

                // Empty state
                Text {
                    visible: unannotatedModel.count === 0
                    width: parent.width
                    wrapMode: Text.WordWrap
                    textFormat: Text.PlainText
                    text: !NotionSyncService.configured
                        ? "Connect your Notion database below to log study sessions and keep notes & confidence here."
                        : (!NotionSyncService.enabled
                            ? "Notion Sync is off. Turn it on in Notion Setup below to start logging sessions."
                            : ("All caught up. Completed Pomodoros and sessions ≥ " + NotionSyncService.minMinutes + "m will appear here. Notes added after a session syncs are stored locally."))
                    font.family: Style.font.family
                    font.pixelSize: Style.font.bodySmall
                    color: notionTab.dim
                }

                // Session annotation cards (backed by ListModel so sync updates preserve focus)
                Repeater {
                    model: unannotatedModel

                    Rectangle {
                        id: card
                        width: queueCol.width
                        implicitHeight: cardCol.implicitHeight + Style.space(18)
                        radius: Style.space(9)
                        color: Qt.rgba(notionTab.fg.r, notionTab.fg.g, notionTab.fg.b, 0.04)
                        border.width: 1
                        border.color: model.syncStatus === "error"
                            ? Qt.rgba(0.94, 0.27, 0.27, 0.4)
                            : notionTab.hairline

                        readonly property string cardItemId: model.itemId
                        readonly property bool cardSynced: model.synced
                        readonly property var currentDraft: notionTab.getDraft(cardItemId, model.description, model.confidence)
                        property string selectedConfidence: currentDraft.confidence

                        Component.onCompleted: {
                            cardDescField.text = currentDraft.description
                            selectedConfidence = currentDraft.confidence
                        }

                        function submitCard() {
                            const desc = cardDescField.text.trim()
                            const conf = card.selectedConfidence
                            cardDescField.focus = false
                            notionTab.releaseInputFocus()
                            notionTab.clearDraft(card.cardItemId)
                            if (desc.length === 0 && conf.length === 0) {
                                NotionSyncService.dismissSession(card.cardItemId)
                                return
                            }
                            NotionSyncService.annotateSession(card.cardItemId, desc, conf)
                        }

                        Column {
                            id: cardCol
                            anchors.top: parent.top
                            anchors.left: parent.left
                            anchors.right: parent.right
                            anchors.margins: Style.space(9)
                            spacing: Style.space(8)

                            // Top metadata line
                            RowLayout {
                                width: parent.width
                                spacing: Style.space(6)

                                Rectangle {
                                    Layout.preferredWidth: Style.space(8)
                                    Layout.preferredHeight: Style.space(8)
                                    radius: Style.space(4)
                                    color: notionTab.panel ? notionTab.panel.colorForTag(model.tag) : Commons.Color.accent
                                }

                                Text {
                                    text: Notion.formatSessionTitle(model.tag, model.durationSeconds)
                                    textFormat: Text.PlainText
                                    font.family: Style.font.family
                                    font.pixelSize: Style.font.body
                                    font.bold: true
                                    color: notionTab.fg
                                    elide: Text.ElideRight
                                    Layout.maximumWidth: Style.space(180)
                                }

                                Text {
                                    textFormat: Text.PlainText
                                    text: Notion.formatTimeShort(model.startIso) + "–" + Notion.formatTimeShort(model.endIso)
                                    font.family: Style.font.family
                                    font.pixelSize: Style.font.caption * 0.92
                                    color: notionTab.dim
                                }

                                Rectangle {
                                    implicitWidth: depthTxt.implicitWidth + Style.space(8)
                                    implicitHeight: Style.space(17)
                                    radius: Style.space(4)
                                    color: notionTab.surface
                                    border.width: 1
                                    border.color: notionTab.hairline

                                    Text {
                                        id: depthTxt
                                        anchors.centerIn: parent
                                        textFormat: Text.PlainText
                                        text: Notion.sessionDepthLabel(model.durationSeconds)
                                        font.family: Style.font.family
                                        font.pixelSize: Style.font.caption * 0.85
                                        color: notionTab.dim
                                    }
                                }

                                Item { Layout.fillWidth: true }

                                // Sync state indicator
                                Item {
                                    Layout.preferredWidth: Style.space(16)
                                    Layout.preferredHeight: Style.space(16)

                                    Text {
                                        anchors.centerIn: parent
                                        textFormat: Text.PlainText
                                        text: model.synced
                                            ? "✓"
                                            : (model.syncStatus === "error" ? "!" : "↻")
                                        font.family: Style.font.family
                                        font.pixelSize: Style.font.bodySmall
                                        font.bold: true
                                        color: model.synced
                                            ? "#10b981"
                                            : (model.syncStatus === "error" ? "#ef4444" : Commons.Color.accent)
                                    }

                                    MouseArea {
                                        id: statusIconMouse
                                        anchors.fill: parent
                                        hoverEnabled: true
                                    }

                                    PanelToolTip {
                                        visible: statusIconMouse.containsMouse
                                        width: Math.min(implicitWidth, Style.space(320))
                                        text: model.synced
                                            ? "Logged to Notion — notes saved after sync stay local"
                                            : (model.syncStatus === "error"
                                                ? ("Sync error: " + (model.lastError || "will retry"))
                                                : (model.createState === "uncertain"
                                                    ? "Verifying session in Notion before retrying"
                                                    : "Queued for Notion sync — notes will be included on create"))
                                    }
                                }

                                // Dismiss / discard button
                                Rectangle {
                                    Layout.preferredWidth: Style.space(20)
                                    Layout.preferredHeight: Style.space(20)
                                    radius: Style.space(5)
                                    color: dismissMouse.containsMouse ? notionTab.surfaceHover : "transparent"

                                    Text {
                                        anchors.centerIn: parent
                                        textFormat: Text.PlainText
                                        text: "×"
                                        font.family: Style.font.family
                                        font.pixelSize: Style.font.body
                                        font.bold: true
                                        color: dismissMouse.containsMouse ? notionTab.fg : notionTab.dim
                                    }

                                    MouseArea {
                                        id: dismissMouse
                                        anchors.fill: parent
                                        hoverEnabled: true
                                        cursorShape: Qt.PointingHandCursor
                                        onClicked: {
                                            notionTab.clearDraft(card.cardItemId)
                                            if (!model.synced && model.syncStatus === "error") {
                                                NotionSyncService.discardSession(card.cardItemId)
                                            } else {
                                                NotionSyncService.dismissSession(card.cardItemId)
                                            }
                                        }
                                    }

                                    PanelToolTip {
                                        visible: dismissMouse.containsMouse
                                        text: (!model.synced && model.syncStatus === "error")
                                            ? "Discard failed item"
                                            : "Dismiss"
                                    }
                                }
                            }

                            // Explicit local-only notice once the session page already exists in Notion
                            Text {
                                visible: model.synced
                                width: parent.width
                                wrapMode: Text.WordWrap
                                textFormat: Text.PlainText
                                text: "Synced to Notion · Notes saved after sync are stored locally only."
                                font.family: Style.font.family
                                font.pixelSize: Style.font.caption * 0.88
                                color: notionTab.dim
                            }

                            // Description input
                            NotionTextField {
                                id: cardDescField
                                width: parent.width
                                implicitHeight: Style.space(30)
                                foreground: notionTab.fg
                                placeholderText: model.synced ? "Add a local study note…" : "What did you study?"
                                font.family: Style.font.family
                                font.pixelSize: Style.font.bodySmall
                                maximumLength: 500
                                onTextEdited: notionTab.setDraft(card.cardItemId, text, card.selectedConfidence)
                                onAccepted: card.submitCard()
                                onActiveFocusChanged: {
                                    notionTab.focusedCardFields += activeFocus ? 1 : -1
                                    if (notionTab.focusedCardFields < 0) notionTab.focusedCardFields = 0
                                }
                                Component.onDestruction: {
                                    if (activeFocus) {
                                        notionTab.focusedCardFields = Math.max(0, notionTab.focusedCardFields - 1)
                                    }
                                }
                            }

                            // Confidence selector + Save
                            RowLayout {
                                width: parent.width
                                spacing: Style.space(5)

                                Repeater {
                                    model: Notion.CONFIDENCE_OPTIONS

                                    Rectangle {
                                        readonly property bool picked: card.selectedConfidence === modelData.name
                                        readonly property color pillCol: notionTab.confidenceAccent(modelData.name)
                                        Layout.fillWidth: true
                                        Layout.preferredHeight: Style.space(26)
                                        radius: Style.space(6)
                                        color: picked
                                            ? Qt.rgba(pillCol.r, pillCol.g, pillCol.b, 0.22)
                                            : (confMouse.containsMouse ? notionTab.surfaceHover : notionTab.surface)
                                        border.width: 1
                                        border.color: picked
                                            ? Qt.rgba(pillCol.r, pillCol.g, pillCol.b, 0.7)
                                            : notionTab.hairline

                                        Text {
                                            anchors.centerIn: parent
                                            width: parent.width - Style.space(6)
                                            horizontalAlignment: Text.AlignHCenter
                                            elide: Text.ElideRight
                                            textFormat: Text.PlainText
                                            text: modelData.name
                                            font.family: Style.font.family
                                            font.pixelSize: Style.font.caption * 0.9
                                            font.bold: parent.picked
                                            color: parent.picked ? parent.pillCol : notionTab.dim
                                        }

                                        MouseArea {
                                            id: confMouse
                                            anchors.fill: parent
                                            hoverEnabled: true
                                            cursorShape: Qt.PointingHandCursor
                                            onClicked: {
                                                card.selectedConfidence = (card.selectedConfidence === modelData.name) ? "" : modelData.name
                                                notionTab.setDraft(card.cardItemId, cardDescField.text, card.selectedConfidence)
                                            }
                                        }
                                    }
                                }

                                Rectangle {
                                    readonly property bool hasContent: cardDescField.text.trim().length > 0 || card.selectedConfidence.length > 0
                                    Layout.preferredWidth: card.cardSynced ? Style.space(76) : Style.space(54)
                                    Layout.preferredHeight: Style.space(26)
                                    radius: Style.space(6)
                                    color: hasContent
                                        ? (saveMouse.containsMouse ? Qt.lighter(Commons.Color.accent, 1.08) : Commons.Color.accent)
                                        : (saveMouse.containsMouse ? notionTab.surfaceHover : notionTab.surface)
                                    border.width: hasContent ? 0 : 1
                                    border.color: notionTab.hairline

                                    Text {
                                        anchors.centerIn: parent
                                        textFormat: Text.PlainText
                                        text: card.cardSynced ? "Save Local" : "Save"
                                        font.family: Style.font.family
                                        font.pixelSize: Style.font.caption * 0.92
                                        font.bold: true
                                        color: parent.hasContent ? Commons.Color.popups.background : notionTab.dim
                                    }

                                    MouseArea {
                                        id: saveMouse
                                        anchors.fill: parent
                                        hoverEnabled: true
                                        cursorShape: Qt.PointingHandCursor
                                        onClicked: card.submitCard()
                                    }
                                }
                            }

                            // Inline error line if create sync failed
                            Text {
                                visible: !model.synced && model.syncStatus === "error" && Boolean(model.lastError)
                                width: parent.width
                                wrapMode: Text.WordWrap
                                textFormat: Text.PlainText
                                text: model.lastError || ""
                                font.family: Style.font.family
                                font.pixelSize: Style.font.caption * 0.88
                                color: "#ef4444"
                            }
                        }
                    }
                }

                // Background retry banner (strictly for unsynced initial creates only)
                Rectangle {
                    visible: notionTab.backgroundSyncItems.length > 0
                    width: parent.width
                    implicitHeight: bgSyncRow.implicitHeight + Style.space(12)
                    radius: Style.space(8)
                    color: Qt.rgba(0.96, 0.62, 0.04, 0.10)
                    border.width: 1
                    border.color: Qt.rgba(0.96, 0.62, 0.04, 0.35)

                    RowLayout {
                        id: bgSyncRow
                        anchors.left: parent.left
                        anchors.right: parent.right
                        anchors.verticalCenter: parent.verticalCenter
                        anchors.margins: Style.space(8)
                        spacing: Style.space(6)

                        Text {
                            Layout.fillWidth: true
                            wrapMode: Text.WordWrap
                            textFormat: Text.PlainText
                            text: notionTab.backgroundSyncItems.length + " unsynced session"
                                + (notionTab.backgroundSyncItems.length === 1 ? "" : "s")
                                + " waiting to create in Notion"
                                + (notionTab.firstBackgroundError
                                    ? (" (" + notionTab.firstBackgroundError + ")")
                                    : "")
                            font.family: Style.font.family
                            font.pixelSize: Style.font.caption * 0.92
                            color: notionTab.fg
                        }

                        Rectangle {
                            visible: notionTab.hasBackgroundErrors
                            implicitWidth: Style.space(52)
                            implicitHeight: Style.space(22)
                            radius: Style.space(5)
                            color: discardBgMouse.containsMouse ? Qt.rgba(0.94, 0.27, 0.27, 0.22) : notionTab.surface
                            border.width: 1
                            border.color: Qt.rgba(0.94, 0.27, 0.27, 0.45)

                            Text {
                                anchors.centerIn: parent
                                textFormat: Text.PlainText
                                text: "Discard"
                                font.family: Style.font.family
                                font.pixelSize: Style.font.caption * 0.9
                                font.bold: true
                                color: "#ef4444"
                            }

                            MouseArea {
                                id: discardBgMouse
                                anchors.fill: parent
                                hoverEnabled: true
                                cursorShape: Qt.PointingHandCursor
                                onClicked: {
                                    NotionSyncService.clearFailedSessions()
                                    const remaining = notionTab.backgroundSyncItems
                                    for (let i = 0; i < remaining.length; i++) {
                                        if (remaining[i] && remaining[i].manualRetryOnly) {
                                            NotionSyncService.discardSession(remaining[i].id)
                                        }
                                    }
                                }
                            }
                        }

                        Rectangle {
                            implicitWidth: Style.space(48)
                            implicitHeight: Style.space(22)
                            radius: Style.space(5)
                            color: retryBgMouse.containsMouse ? notionTab.surfaceHover : notionTab.surface
                            border.width: 1
                            border.color: notionTab.hairline

                            Text {
                                anchors.centerIn: parent
                                textFormat: Text.PlainText
                                text: "Retry"
                                font.family: Style.font.family
                                font.pixelSize: Style.font.caption * 0.9
                                font.bold: true
                                color: Commons.Color.accent
                            }

                            MouseArea {
                                id: retryBgMouse
                                anchors.fill: parent
                                hoverEnabled: true
                                cursorShape: Qt.PointingHandCursor
                                onClicked: NotionSyncService.syncQueue(true)
                            }
                        }
                    }
                }

                // Saved post-create local annotations (strictly local, never patched to Notion)
                Column {
                    visible: NotionSyncService.localAnnotatedItems.length > 0
                    width: parent.width
                    spacing: Style.space(6)

                    RowLayout {
                        width: parent.width
                        spacing: Style.space(6)

                        Text {
                            textFormat: Text.PlainText
                            text: "LOCAL NOTES"
                            font.family: Style.font.family
                            font.pixelSize: Style.font.caption * 0.9
                            font.bold: true
                            font.letterSpacing: 0.5
                            color: notionTab.dim
                        }

                        Text {
                            textFormat: Text.PlainText
                            text: "· Saved locally after Notion sync"
                            font.family: Style.font.family
                            font.pixelSize: Style.font.caption * 0.88
                            color: notionTab.faint
                            Layout.fillWidth: true
                            elide: Text.ElideRight
                        }
                    }

                    Repeater {
                        model: NotionSyncService.localAnnotatedItems

                        Rectangle {
                            width: queueCol.width
                            implicitHeight: localNoteCol.implicitHeight + Style.space(14)
                            radius: Style.space(8)
                            color: Qt.rgba(notionTab.fg.r, notionTab.fg.g, notionTab.fg.b, 0.03)
                            border.width: 1
                            border.color: notionTab.hairline

                            Column {
                                id: localNoteCol
                                anchors.top: parent.top
                                anchors.left: parent.left
                                anchors.right: parent.right
                                anchors.margins: Style.space(7)
                                spacing: Style.space(4)

                                RowLayout {
                                    width: parent.width
                                    spacing: Style.space(6)

                                    Text {
                                        textFormat: Text.PlainText
                                        text: Notion.formatSessionTitle(modelData.tag, modelData.durationSeconds)
                                        font.family: Style.font.family
                                        font.pixelSize: Style.font.bodySmall
                                        font.bold: true
                                        color: notionTab.fg
                                        elide: Text.ElideRight
                                        Layout.maximumWidth: Style.space(170)
                                    }

                                    Text {
                                        textFormat: Text.PlainText
                                        text: Notion.formatTimeShort(modelData.startIso) + "–" + Notion.formatTimeShort(modelData.endIso)
                                        font.family: Style.font.family
                                        font.pixelSize: Style.font.caption * 0.88
                                        color: notionTab.dim
                                    }

                                    Rectangle {
                                        visible: Boolean(modelData.confidence)
                                        readonly property color cCol: notionTab.confidenceAccent(modelData.confidence)
                                        implicitWidth: localConfTxt.implicitWidth + Style.space(8)
                                        implicitHeight: Style.space(16)
                                        radius: Style.space(4)
                                        color: Qt.rgba(cCol.r, cCol.g, cCol.b, 0.16)

                                        Text {
                                            id: localConfTxt
                                            anchors.centerIn: parent
                                            textFormat: Text.PlainText
                                            text: String(modelData.confidence || "")
                                            font.family: Style.font.family
                                            font.pixelSize: Style.font.caption * 0.82
                                            font.bold: true
                                            color: parent.cCol
                                        }
                                    }

                                    Item { Layout.fillWidth: true }

                                    Text {
                                        textFormat: Text.PlainText
                                        text: "Local"
                                        font.family: Style.font.family
                                        font.pixelSize: Style.font.caption * 0.82
                                        color: notionTab.faint
                                    }

                                    Rectangle {
                                        Layout.preferredWidth: Style.space(18)
                                        Layout.preferredHeight: Style.space(18)
                                        radius: Style.space(4)
                                        color: removeLocalMouse.containsMouse ? notionTab.surfaceHover : "transparent"

                                        Text {
                                            anchors.centerIn: parent
                                            textFormat: Text.PlainText
                                            text: "×"
                                            font.family: Style.font.family
                                            font.pixelSize: Style.font.bodySmall
                                            font.bold: true
                                            color: removeLocalMouse.containsMouse ? notionTab.fg : notionTab.dim
                                        }

                                        MouseArea {
                                            id: removeLocalMouse
                                            anchors.fill: parent
                                            hoverEnabled: true
                                            cursorShape: Qt.PointingHandCursor
                                            onClicked: NotionSyncService.discardSession(modelData.id)
                                        }

                                        PanelToolTip {
                                            visible: removeLocalMouse.containsMouse
                                            text: "Remove local note from list"
                                        }
                                    }
                                }

                                Text {
                                    visible: Boolean(modelData.description)
                                    width: parent.width
                                    wrapMode: Text.WordWrap
                                    textFormat: Text.PlainText
                                    text: String(modelData.description || "")
                                    font.family: Style.font.family
                                    font.pixelSize: Style.font.caption * 0.94
                                    color: notionTab.dim
                                }
                            }
                        }
                    }
                }
            }
        }

        // =====================================================================
        // 2. NOTION CONNECTION & SETTINGS CARD
        // =====================================================================
        Rectangle {
            width: parent.width
            implicitHeight: setupCol.implicitHeight + Style.space(22)
            radius: Style.space(12)
            color: notionTab.surface
            border.width: 1
            border.color: notionTab.hairline

            Column {
                id: setupCol
                anchors.top: parent.top
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.margins: Style.space(11)
                spacing: Style.space(10)

                // Collapsible header
                RowLayout {
                    width: parent.width
                    spacing: Style.space(8)

                    Text {
                        textFormat: Text.PlainText
                        text: "NOTION SETUP"
                        font.family: Style.font.family
                        font.pixelSize: Style.font.bodySmall
                        font.bold: true
                        font.letterSpacing: 0.6
                        color: notionTab.dim
                    }

                    Text {
                        visible: NotionSyncService.configured
                        Layout.fillWidth: true
                        elide: Text.ElideRight
                        textFormat: Text.PlainText
                        text: (NotionSyncService.schema && NotionSyncService.schema.dbTitle)
                            ? ("· " + NotionSyncService.schema.dbTitle)
                            : "· Configured"
                        font.family: Style.font.family
                        font.pixelSize: Style.font.caption * 0.95
                        color: "#10b981"
                    }

                    Item {
                        visible: !NotionSyncService.configured
                        Layout.fillWidth: true
                    }

                    // Expand/collapse button
                    Rectangle {
                        Layout.preferredWidth: Style.space(26)
                        Layout.preferredHeight: Style.space(24)
                        radius: Style.space(6)
                        color: notionTab.setupExpanded
                            ? Qt.rgba(Commons.Color.accent.r, Commons.Color.accent.g, Commons.Color.accent.b, 0.16)
                            : (toggleSetupMouse.containsMouse ? notionTab.surfaceHover : "transparent")
                        border.width: 1
                        border.color: notionTab.setupExpanded ? Commons.Color.accent : notionTab.hairline

                        Text {
                            anchors.centerIn: parent
                            textFormat: Text.PlainText
                            text: notionTab.setupExpanded ? "▴" : "⚙"
                            font.family: Style.font.family
                            font.pixelSize: Style.font.bodySmall
                            color: notionTab.setupExpanded ? Commons.Color.accent : notionTab.dim
                        }

                        MouseArea {
                            id: toggleSetupMouse
                            anchors.fill: parent
                            hoverEnabled: true
                            cursorShape: Qt.PointingHandCursor
                            onClicked: notionTab.setupExpanded = !notionTab.setupExpanded
                        }
                    }
                }

                // Expanded settings body
                Column {
                    visible: notionTab.setupExpanded
                    width: parent.width
                    spacing: Style.space(9)

                    // Auto-log toggle + Min duration stepper
                    RowLayout {
                        width: parent.width
                        spacing: Style.space(8)

                        // Notion Sync toggle pill
                        Rectangle {
                            id: syncTogglePill
                            readonly property bool on: NotionSyncService.enabled
                            property real pulseGlow: 0
                            implicitWidth: autoLogTxt.implicitWidth + Style.space(18)
                            implicitHeight: Style.space(26)
                            radius: Style.space(6)
                            color: on
                                ? Qt.rgba(0.06, 0.73, 0.51, 0.18)
                                : (pulseGlow > 0
                                    ? Qt.rgba(Commons.Color.accent.r, Commons.Color.accent.g, Commons.Color.accent.b, 0.08 + 0.24 * pulseGlow)
                                    : (autoLogMouse.containsMouse ? notionTab.surfaceHover : notionTab.surface))
                            border.width: pulseGlow > 0.1 ? 1.5 : 1
                            border.color: on
                                ? Qt.rgba(0.06, 0.73, 0.51, 0.55)
                                : (pulseGlow > 0
                                    ? Qt.rgba(Commons.Color.accent.r, Commons.Color.accent.g, Commons.Color.accent.b, 0.35 + 0.65 * pulseGlow)
                                    : notionTab.hairline)

                            SequentialAnimation {
                                id: syncPulseAnim
                                loops: 2
                                ParallelAnimation {
                                    NumberAnimation { target: syncTogglePill; property: "pulseGlow"; from: 0; to: 1; duration: Style.duration(260); easing.type: Easing.OutCubic }
                                    NumberAnimation { target: syncTogglePill; property: "scale"; from: 1.0; to: 1.05; duration: Style.duration(260); easing.type: Easing.OutCubic }
                                }
                                ParallelAnimation {
                                    NumberAnimation { target: syncTogglePill; property: "pulseGlow"; from: 1; to: 0; duration: Style.duration(260); easing.type: Easing.OutCubic }
                                    NumberAnimation { target: syncTogglePill; property: "scale"; from: 1.05; to: 1.0; duration: Style.duration(260); easing.type: Easing.OutCubic }
                                }
                            }

                            Text {
                                id: autoLogTxt
                                anchors.centerIn: parent
                                textFormat: Text.PlainText
                                text: parent.on ? "Notion Sync: ON" : "Notion Sync: OFF"
                                font.family: Style.font.family
                                font.pixelSize: Style.font.bodySmall
                                font.bold: true
                                color: parent.on ? "#10b981" : (syncTogglePill.pulseGlow > 0.25 ? Commons.Color.accent : notionTab.dim)
                            }

                            MouseArea {
                                id: autoLogMouse
                                anchors.fill: parent
                                hoverEnabled: true
                                cursorShape: Qt.PointingHandCursor
                                onClicked: {
                                    const wantEnabled = !NotionSyncService.enabled
                                    notionTab.stopSyncPulse()
                                    notionTab._suppressCredentialCommit = true
                                    try {
                                        tokenField.focus = false
                                        dbField.focus = false
                                    } finally {
                                        notionTab._suppressCredentialCommit = false
                                    }
                                    NotionSyncService.saveConfig({
                                        token: tokenField.text,
                                        databaseInput: dbField.text,
                                        enabled: wantEnabled
                                    })
                                    if (NotionSyncService.enabled) NotionSyncService.syncQueue(false)
                                }
                            }
                        }

                        Item { Layout.fillWidth: true }

                        Text {
                            textFormat: Text.PlainText
                            text: "Min:"
                            font.family: Style.font.family
                            font.pixelSize: Style.font.bodySmall
                            color: notionTab.dim
                        }

                        // Compact min-minutes stepper
                        ValueStepper {
                            buttonSize: Style.space(24)
                            valueWidth: Style.space(44)
                            fg: notionTab.fg
                            surface: notionTab.surface
                            surfaceHover: notionTab.surfaceHover
                            hairline: notionTab.hairline
                            displayText: NotionSyncService.minMinutes + "m"
                            onDecremented: {
                                const cur = NotionSyncService.minMinutes
                                const next = cur > 10 ? cur - 5 : Math.max(1, cur - 1)
                                NotionSyncService.saveConfig({ minMinutes: next })
                            }
                            onIncremented: {
                                const cur = NotionSyncService.minMinutes
                                const next = cur < 10 ? cur + 1 : Math.min(180, cur + 5)
                                NotionSyncService.saveConfig({ minMinutes: next })
                            }
                        }
                    }

                    // Integration Token input
                    Column {
                        width: parent.width
                        spacing: Style.space(4)

                        Text {
                            textFormat: Text.PlainText
                            text: "Integration Token"
                            font.family: Style.font.family
                            font.pixelSize: Style.font.bodySmall
                            color: notionTab.dim
                        }

                        RowLayout {
                            width: parent.width
                            spacing: Style.space(5)

                            NotionTextField {
                                id: tokenField
                                Layout.fillWidth: true
                                Layout.preferredHeight: Style.space(30)
                                foreground: notionTab.fg
                                password: !notionTab.showToken
                                placeholderText: "ntn_... or secret_..."
                                font.family: Style.font.family
                                font.pixelSize: Style.font.bodySmall
                                font.letterSpacing: (!notionTab.showToken && text.length > 0) ? Math.round(Style.font.bodySmall * 0.25) : 0
                                maximumLength: 256
                                onEditingFinished: if (!notionTab._suppressCredentialCommit) notionTab.commitCredentials()
                                onAccepted: notionTab.commitCredentials()
                            }

                            Rectangle {
                                Layout.preferredWidth: Style.space(30)
                                Layout.preferredHeight: Style.space(30)
                                radius: Style.space(6)
                                color: eyeMouse.containsMouse ? notionTab.surfaceHover : notionTab.surface
                                border.width: 1
                                border.color: notionTab.hairline

                                Text {
                                    anchors.centerIn: parent
                                    textFormat: Text.PlainText
                                    text: notionTab.showToken ? "󰈉" : "󰈈"
                                    font.family: Style.font.family
                                    font.pixelSize: Style.font.body
                                    color: notionTab.dim
                                }

                                MouseArea {
                                    id: eyeMouse
                                    anchors.fill: parent
                                    hoverEnabled: true
                                    cursorShape: Qt.PointingHandCursor
                                    onClicked: notionTab.showToken = !notionTab.showToken
                                }

                                PanelToolTip {
                                    visible: eyeMouse.containsMouse
                                    text: notionTab.showToken ? "Hide token" : "Show token"
                                }
                            }
                        }
                    }

                    // Database URL or ID input
                    Column {
                        width: parent.width
                        spacing: Style.space(4)

                        RowLayout {
                            width: parent.width
                            Text {
                                textFormat: Text.PlainText
                                text: "Page or Database Link / ID"
                                font.family: Style.font.family
                                font.pixelSize: Style.font.bodySmall
                                color: notionTab.dim
                            }
                            Item { Layout.fillWidth: true }
                            Text {
                                visible: dbField.text.trim().length > 0
                                readonly property bool validId: Notion.extractDatabaseId(dbField.text).length > 0
                                textFormat: Text.PlainText
                                text: validId ? "✓ Valid ID" : "Invalid link/ID"
                                font.family: Style.font.family
                                font.pixelSize: Style.font.caption
                                color: validId ? "#10b981" : "#ef4444"
                            }
                        }

                        NotionTextField {
                            id: dbField
                            width: parent.width
                            implicitHeight: Style.space(30)
                            foreground: notionTab.fg
                            placeholderText: "Paste Notion page or database link"
                            font.family: Style.font.family
                            font.pixelSize: Style.font.bodySmall
                            maximumLength: 1024
                            onEditingFinished: if (!notionTab._suppressCredentialCommit) notionTab.commitCredentials()
                            onAccepted: notionTab.commitCredentials()
                        }
                    }

                    // Action buttons: Test Connection + 1-Click Setup Database
                    RowLayout {
                        width: parent.width
                        spacing: Style.space(8)

                        Rectangle {
                            Layout.fillWidth: true
                            Layout.preferredHeight: Style.space(30)
                            radius: Style.space(7)
                            readonly property bool disabled: NotionSyncService.busy
                            color: testBtnMouse.containsMouse && !disabled ? notionTab.surfaceHover : notionTab.surface
                            border.width: 1
                            border.color: notionTab.hairline
                            opacity: disabled ? 0.55 : 1

                            Text {
                                anchors.centerIn: parent
                                textFormat: Text.PlainText
                                text: "Test Connection"
                                font.family: Style.font.family
                                font.pixelSize: Style.font.bodySmall
                                font.bold: true
                                color: notionTab.fg
                            }

                            MouseArea {
                                id: testBtnMouse
                                anchors.fill: parent
                                hoverEnabled: true
                                cursorShape: parent.disabled ? Qt.ArrowCursor : Qt.PointingHandCursor
                                onClicked: {
                                    if (parent.disabled) return
                                    notionTab._suppressCredentialCommit = true
                                    try {
                                        tokenField.focus = false
                                        dbField.focus = false
                                    } finally {
                                        notionTab._suppressCredentialCommit = false
                                    }
                                    notionTab.commitCredentials()
                                    NotionSyncService.testConnection()
                                }
                            }
                        }

                        Rectangle {
                            Layout.fillWidth: true
                            Layout.preferredHeight: Style.space(30)
                            radius: Style.space(7)
                            readonly property bool disabled: NotionSyncService.busy
                            color: setupBtnMouse.containsMouse && !disabled
                                ? Qt.rgba(Commons.Color.accent.r, Commons.Color.accent.g, Commons.Color.accent.b, 0.28)
                                : Qt.rgba(Commons.Color.accent.r, Commons.Color.accent.g, Commons.Color.accent.b, 0.18)
                            border.width: 1
                            border.color: Qt.rgba(Commons.Color.accent.r, Commons.Color.accent.g, Commons.Color.accent.b, 0.55)
                            opacity: disabled ? 0.55 : 1

                            Text {
                                anchors.centerIn: parent
                                textFormat: Text.PlainText
                                text: "Setup Database"
                                font.family: Style.font.family
                                font.pixelSize: Style.font.bodySmall
                                font.bold: true
                                color: Commons.Color.accent
                            }

                            MouseArea {
                                id: setupBtnMouse
                                anchors.fill: parent
                                hoverEnabled: true
                                cursorShape: parent.disabled ? Qt.ArrowCursor : Qt.PointingHandCursor
                                onClicked: {
                                    if (parent.disabled) return
                                    notionTab._suppressCredentialCommit = true
                                    try {
                                        tokenField.focus = false
                                        dbField.focus = false
                                    } finally {
                                        notionTab._suppressCredentialCommit = false
                                    }
                                    notionTab.commitCredentials()
                                    NotionSyncService.setupColumns()
                                }
                            }

                            PanelToolTip {
                                visible: setupBtnMouse.containsMouse
                                text: "Creates a Study Tracker database if given a page link, or adds missing columns to an existing database"
                            }
                        }
                    }

                    // Live status message
                    Text {
                        visible: Boolean(NotionSyncService.statusMessage)
                        width: parent.width
                        wrapMode: Text.WordWrap
                        textFormat: Text.PlainText
                        text: NotionSyncService.statusMessage || ""
                        font.family: Style.font.family
                        font.pixelSize: Style.font.bodySmall
                        color: NotionSyncService.statusIsError ? "#ef4444" : "#10b981"
                    }

                    // Optional column name overrides (hidden by default)
                    Text {
                        textFormat: Text.PlainText
                        text: notionTab.showColumnOverrides ? "▾ Hide column name overrides" : "▸ Customize column names"
                        font.family: Style.font.family
                        font.pixelSize: Style.font.bodySmall
                        color: colOvLinkMouse.containsMouse ? Commons.Color.accent : notionTab.dim

                        MouseArea {
                            id: colOvLinkMouse
                            anchors.fill: parent
                            hoverEnabled: true
                            cursorShape: Qt.PointingHandCursor
                            onClicked: notionTab.showColumnOverrides = !notionTab.showColumnOverrides
                        }
                    }

                    Grid {
                        id: colOverridesGrid
                        visible: notionTab.showColumnOverrides
                        width: parent.width
                        columns: 2
                        columnSpacing: Style.space(8)
                        rowSpacing: Style.space(6)

                        Repeater {
                            model: [
                                { key: "tag", label: "Tag" },
                                { key: "duration", label: "Duration" },
                                { key: "description", label: "Description" },
                                { key: "confidence", label: "Confidence" },
                                { key: "depth", label: "Depth" },
                                { key: "date", label: "Date" },
                                { key: "syncId", label: "Sync ID" }
                            ]

                            Column {
                                width: Math.floor((colOverridesGrid.width - colOverridesGrid.columnSpacing) / 2)
                                spacing: Style.space(2)

                                Text {
                                    textFormat: Text.PlainText
                                    text: modelData.label
                                    font.family: Style.font.family
                                    font.pixelSize: Style.font.caption * 0.85
                                    color: notionTab.dim
                                }

                                NotionTextField {
                                    width: parent.width
                                    implicitHeight: Style.space(26)
                                    foreground: notionTab.fg
                                    font.family: Style.font.family
                                    font.pixelSize: Style.font.caption * 0.95
                                    maximumLength: 100
                                    text: (NotionSyncService.columnNames && NotionSyncService.columnNames[modelData.key])
                                        ? NotionSyncService.columnNames[modelData.key]
                                        : modelData.label
                                    onActiveFocusChanged: {
                                        notionTab.focusedColumnFields += activeFocus ? 1 : -1
                                        if (notionTab.focusedColumnFields < 0) notionTab.focusedColumnFields = 0
                                    }
                                    Component.onDestruction: {
                                        if (activeFocus) {
                                            notionTab.focusedColumnFields = Math.max(0, notionTab.focusedColumnFields - 1)
                                        }
                                    }
                                    onEditingFinished: {
                                        const cur = (NotionSyncService.columnNames && NotionSyncService.columnNames[modelData.key])
                                            ? NotionSyncService.columnNames[modelData.key]
                                            : modelData.label
                                        const nextVal = text.trim() || modelData.label
                                        if (text !== nextVal) text = nextVal
                                        if (nextVal === cur) return
                                        const updated = Object.assign({}, NotionSyncService.columnNames)
                                        updated[modelData.key] = nextVal
                                        NotionSyncService.saveConfig({ columnNames: updated })
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
