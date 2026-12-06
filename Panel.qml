import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import qs.Commons
import qs.Commons as Commons
import qs.Ui as Ui
import "."
import "Model.js" as Model

Ui.Panel {
    id: root
    moduleName: "io.github.sersah.study-tracker"
    manageIpc: false

    property var anchorItem: null
    property var hostWidget: null
    property var rootWidget: null

    // 0: Focus (Timer + Activity Graph), 1: Statistics (Consistency, Subject Hours & Session Depth)
    property int currentTab: 0

    property bool tagMenuOpen: false
    property real tagMenuX: 0
    property real tagMenuY: 0
    property string activeColorTarget: "" // "" | "__new__" | tagName
    onActiveColorTargetChanged: {
        if (root.activeColorTarget.length > 0 && typeof tagMenuOverlay !== "undefined" && tagMenuOverlay) {
            tagMenuOverlay.syncColorPicker()
        }
    }
    property string newTagColor: ""       // "" (Auto) or custom hex for newly added tag
    property real paletteTargetY: 0
    property bool pomodoroSettingsOpen: false
    property bool consistencySettingsOpen: false

    readonly property var colorPalette: Model.TAG_COLORS

    property string tagStatsScope: "week"   // "today" | "week" | "month" | "all"
    property string hoveredSubjectTag: ""
    property var hoveredCell: null
    property int heatmapYear: new Date().getFullYear()
    property int lastOpenedYear: new Date().getFullYear()
    property string todayKey: Model.dateKey(new Date())
    property bool visitedTab0: false
    property bool visitedTab1: false

    onCurrentTabChanged: {
        if (root.opened) {
            if (root.currentTab === 0) root.visitedTab0 = true
            else if (root.currentTab === 1) root.visitedTab1 = true
        }
    }

    // Panel dimensions: 440x590 for comfortable typography and layout
    readonly property int panelWidth: Style.space(440)
    readonly property int panelInnerHeight: Style.space(590)

    readonly property color fg: root.barForeground
    readonly property color dim: Qt.darker(fg, 1.5)
    readonly property color faint: Qt.darker(fg, 2.2)
    readonly property color surface: Qt.rgba(fg.r, fg.g, fg.b, 0.05)
    readonly property color surfaceHover: Qt.rgba(fg.r, fg.g, fg.b, 0.09)
    readonly property color hairline: Qt.rgba(fg.r, fg.g, fg.b, 0.10)

    readonly property var w: root.rootWidget
    readonly property bool running: w ? w.isRunning : false
    readonly property bool isPomodoro: w ? w.activeMode === "pomodoro" : true
    readonly property string activeTag: w ? w.activeTag : "General"
    readonly property var listedTags: w ? w.recentTags : []

    function isTagListed(name) {
        return Boolean(w && w.isListedTag(name))
    }

    readonly property int phaseTotal: w ? w.phaseDuration() : 1500
    readonly property real timerProgress: {
        if (!w) return 0
        if (isPomodoro) return Math.max(0, Math.min(1, 1 - w.remainingSeconds / Math.max(1, phaseTotal)))
        return (w.elapsedSeconds % 3600) / 3600
    }

    readonly property string currentPomodoroPreset: {
        if (!w) return "standard"
        var workMin = Math.round(w.pomodoroWorkDuration / 60)
        var shortMin = Math.round(w.pomodoroShortBreakDuration / 60)
        if (workMin === 50 && shortMin === 10) return "deepWork"
        if (workMin === 90 && shortMin === 20) return "ultradian"
        if (workMin === 25 && shortMin === 5) return "standard"
        return ""
    }

    readonly property int liveSessionMinutes: (w && w.isStudySession && root.opened && root.currentTab === 1)
        ? Math.floor(w.sessionDuration / 60)
        : 0

    readonly property var heatmapData: {
        var _day = root.todayKey
        if (!w || !root.opened || !root.visitedTab0) {
            return { year: root.heatmapYear, weeks: [], todayWeekIndex: 0, totalSeconds: 0, todayHours: "0.0 hrs", streakDays: 0 }
        }
        return Model.buildHeatmap(w.history, root.heatmapYear)
    }

    readonly property var tagStatsData: {
        var _day = root.todayKey
        if (!w || !root.opened || !root.visitedTab1) {
            return { tags: [], grandTotalSeconds: 0, grandTotalHours: "0.0 hrs" }
        }
        return Model.aggregateTagStats(w.history, root.tagStatsScope)
    }

    readonly property var sessionQualityData: {
        var _day = root.todayKey
        if (!w || !root.opened || !root.visitedTab1) {
            return { totalSeconds: 0, totalCount: 0, deepRatio: 0, focusedRatio: 0, shallowRatio: 0, deepPct: 0, tiers: [] }
        }
        return Model.calculateSessionQuality(w.history, root.tagStatsScope)
    }

    readonly property var consistencyDayMap: {
        var _day = root.todayKey
        if (!w || !root.opened || !root.visitedTab1) return null
        return Model.buildConsistencyDayMap(w.history, w.goalBlockPreset)
    }

    readonly property var consistencyData: {
        var _day = root.todayKey
        if (!w || !root.opened || !root.visitedTab1) {
            return {
                goalMode: "hours", targetHours: 4.0, targetBlocks: 2, blockPreset: "deepWork", blockMinutes: 50,
                weekendsEnabled: false, badgeText: "🎯 4h",
                weekDays: [], weekMetCount: 0, weekRequiredCount: 5,
                goalStreak: 0, hitRate30: 0, reqMet30: 0, reqTotal30: 22
            }
        }
        return Model.calculateConsistency(w.history, root.liveSessionMinutes * 60, {
            goalMode: w.goalMode,
            targetHours: w.goalTargetHours,
            targetBlocks: w.goalTargetBlocks,
            blockPreset: w.goalBlockPreset,
            weekendsEnabled: w.goalWeekendsEnabled
        }, root.consistencyDayMap)
    }

    function colorForTag(name) {
        if (!name) return Commons.Color.accent
        var colors = w ? w.tagColors : null
        return Model.tagColor(name, colors)
    }

    function getPomodoroDuration(phase) {
        return w ? w.phaseDuration(phase) : 1500
    }

    function scrollToCurrent() {
        if (typeof heatmapFlick === "undefined" || !heatmapFlick) return
        var colW = Style.space(11) + Style.space(3)
        var totalCols = (root.heatmapData && root.heatmapData.weeks) ? root.heatmapData.weeks.length : 53
        var todayIdx = (root.heatmapData && typeof root.heatmapData.todayWeekIndex === "number") ? root.heatmapData.todayWeekIndex : -1
        if (todayIdx < 0) {
            todayIdx = Math.min(totalCols - 1, 40)
        }
        var flickW = heatmapFlick.width
        var totalW = totalCols * colW
        var maxX = Math.max(0, totalW - flickW)
        // Ansicht auf die letzten ~3 Monate bis heute zentrieren (heute am rechten Rand des sichtbaren Bereichs)
        var targetX = Math.round((todayIdx + 1.5) * colW - flickW)
        heatmapFlick.contentX = Math.max(0, Math.min(maxX, targetX))
    }

    onHeatmapYearChanged: Qt.callLater(root.scrollToCurrent)

    onOpenedChanged: {
        if (root.opened) {
            var now = new Date()
            var curYear = now.getFullYear()
            if (curYear !== root.lastOpenedYear) {
                if (root.heatmapYear === root.lastOpenedYear) root.heatmapYear = curYear
                root.lastOpenedYear = curYear
            }
            var curKey = Model.dateKey(now)
            if (curKey !== root.todayKey) root.todayKey = curKey
            if (root.currentTab === 0) root.visitedTab0 = true
            else if (root.currentTab === 1) root.visitedTab1 = true
            Qt.callLater(root.scrollToCurrent)
            NotionSyncService.syncQueue(false)
        } else {
            if (root.w && root.activeColorTarget.length > 0 && root.activeColorTarget !== "__new__") {
                root.w.saveToDisk()
            }
            root.tagMenuOpen = false
            root.activeColorTarget = ""
            root.newTagColor = ""
            root.hoveredCell = null
            root.hoveredSubjectTag = ""
            if (typeof tagMenuOverlay !== "undefined" && tagMenuOverlay) tagMenuOverlay.clearInput()
        }
    }

    function open() {
        root.controller.show()
        Qt.callLater(root.scrollToCurrent)
    }
    function close() {
        root.tagMenuOpen = false
        root.controller.hide()
    }

    function refocusKeyCatcher() {
        Qt.callLater(function() {
            if (root.opened && !root.tagMenuOpen) keyCatcher.forceActiveFocus()
        })
    }

    function refocusTagMenu() {
        Qt.callLater(function() {
            if (root.opened && root.tagMenuOpen && typeof tagMenuOverlay !== "undefined" && tagMenuOverlay) {
                tagMenuOverlay.focusInput()
            }
        })
    }

    function switchPanel(direction) {
        if (root.bar && typeof root.bar.switchPanelFrom === "function")
            return root.bar.switchPanelFrom(root.hostWidget || root, direction)
        return false
    }

    function setTab(i) {
        root.closeTagMenu()
        root.hoveredCell = null
        root.hoveredSubjectTag = ""
        root.currentTab = i
        if (i === 0) Qt.callLater(root.scrollToCurrent)
        root.refocusKeyCatcher()
    }

    function openTagMenu() {
        if (root.currentTab !== 0) {
            root.currentTab = 0
            Qt.callLater(root.openTagMenu)
            return
        }
        var p = tagPill.mapToItem(keyCatcher, 0, 0)
        var menuW = tagMenuOverlay.menuWidth
        root.tagMenuX = Math.max(Style.space(8), Math.min(keyCatcher.width - menuW - Style.space(8), p.x + tagPill.width / 2 - menuW / 2))
        root.tagMenuY = Math.max(Style.space(8), Math.min(keyCatcher.height - Style.space(220), p.y + tagPill.height + Style.space(6)))
        root.tagMenuOpen = true
        root.activeColorTarget = ""
        root.newTagColor = ""
        Qt.callLater(function() { tagMenuOverlay.focusInput() })
    }

    function closeTagMenu() {
        if (!root.tagMenuOpen) return
        if (root.w && root.activeColorTarget.length > 0 && root.activeColorTarget !== "__new__") {
            root.w.saveToDisk()
        }
        root.activeColorTarget = ""
        root.newTagColor = ""
        tagMenuOverlay.clearInput()
        Qt.callLater(function() {
            root.tagMenuOpen = false
            keyCatcher.forceActiveFocus()
        })
    }

    function openColorPaletteForTag(tagName, item) {
        if (root.activeColorTarget === tagName) {
            root.activeColorTarget = ""
            root.refocusTagMenu()
            return
        }
        root.activeColorTarget = tagName

        var palH = tagMenuOverlay.getPaletteHeight()
        var topLimit = Style.space(8)
        var maxYInMenu = Math.max(topLimit, keyCatcher.height - root.tagMenuY - palH - Style.space(16))

        if (tagName === "__new__") {
            root.paletteTargetY = Math.min(Style.space(42), maxYInMenu)
        } else if (item) {
            var pos = tagMenuOverlay.mapToMenu(item)
            var itemY = pos.y
            var itemH = item.height
            var belowY = itemY + itemH + Style.space(4)
            var aboveY = itemY - palH - Style.space(4)
            if (belowY <= maxYInMenu) {
                root.paletteTargetY = belowY
            } else if (aboveY >= topLimit) {
                root.paletteTargetY = aboveY
            } else {
                root.paletteTargetY = Math.max(topLimit, Math.min(belowY, maxYInMenu))
            }
        }
    }

    // Abschnittsüberschrift
    component SectionLabel: Text {
        property color fg: Commons.Color.foreground
        textFormat: Text.PlainText
        elide: Text.ElideRight
        font.family: Style.font.family
        font.pixelSize: Style.font.bodySmall
        font.bold: true
        font.letterSpacing: 0.6
        color: Qt.darker(fg, 1.5)
    }

    // =========================================================================
    // Panel
    // =========================================================================
    Ui.KeyboardPanel {
        id: panel
        anchorItem: root.anchorItem
        owner: root.hostWidget || root
        bar: root.bar
        open: root.opened
        focusTarget: keyCatcher
        contentWidth: panel.fittedContentWidth(root.panelWidth)
        contentHeight: panel.fittedContentHeight(root.panelInnerHeight)

        Ui.PanelKeyCatcher {
            id: keyCatcher
            anchors.fill: parent
            blocked: root.tagMenuOpen
                || (typeof tagMenuOverlay !== "undefined" && tagMenuOverlay && tagMenuOverlay.inputFocused)
                || (typeof notionTab !== "undefined" && notionTab && notionTab.inputFocused)

            onCloseRequested: root.close()
            onTabRequested: function(direction) { root.switchPanel(direction) }
            onActivateRequested: if (root.w) root.w.toggleRunning()
            onMoveRequested: function(dx, dy) {
                if (dx !== 0) root.setTab((root.currentTab + dx + 3) % 3)
            }
            onTextKey: function(t) {
                if (t === "1") root.setTab(0)
                else if (t === "2") root.setTab(1)
                else if (t === "3") root.setTab(2)
                else if ((t === "r" || t === "s") && root.w) root.w.resetTimer()
                else if (t === "m" && root.w) root.w.setMode(root.isPomodoro ? "tracker" : "pomodoro")
                else if (t === "t") root.openTagMenu()
            }

            ColumnLayout {
                anchors.fill: parent
                spacing: Style.space(12)

                // -------------------------------------------------------------
                // Tab-Leiste (Focus | Statistics | [Notion Icon])
                // -------------------------------------------------------------
                RowLayout {
                    Layout.fillWidth: true
                    spacing: Style.space(6)

                    Segmented {
                        Layout.fillWidth: true
                        Layout.preferredHeight: Style.space(34)
                        fg: root.fg
                        fontSize: Style.font.body
                        value: "" + root.currentTab
                        options: [
                            { value: "0", label: "Focus", icon: "󰔛" },
                            { value: "1", label: "Statistics", icon: "󰄨" }
                        ]
                        onPicked: function(v) { root.setTab(parseInt(v)) }
                    }

                    // Compact icon-only Notion tab
                    Rectangle {
                        id: notionTabBtn
                        readonly property bool sel: root.currentTab === 2
                        readonly property int unannotated: NotionSyncService.unannotatedCount
                        readonly property int syncErrors: NotionSyncService.errorCount
                        readonly property color iconColor: sel ? Commons.Color.accent : Qt.darker(root.fg, 1.35)

                        Layout.preferredWidth: Style.space(34)
                        Layout.preferredHeight: Style.space(34)
                        radius: Style.space(8)
                        color: sel
                            ? Qt.rgba(Commons.Color.accent.r, Commons.Color.accent.g, Commons.Color.accent.b, 0.20)
                            : (notionTabMouse.containsMouse
                                ? Qt.rgba(root.fg.r, root.fg.g, root.fg.b, 0.10)
                                : Qt.rgba(root.fg.r, root.fg.g, root.fg.b, 0.06))
                        border.width: sel ? 1 : 0
                        border.color: Qt.rgba(Commons.Color.accent.r, Commons.Color.accent.g, Commons.Color.accent.b, 0.55)

                        Behavior on color { ColorAnimation { duration: Style.duration(120) } }

                        Canvas {
                            id: notionIconCanvas
                            anchors.centerIn: parent
                            width: Style.space(17)
                            height: Style.space(17)
                            readonly property color strokeCol: notionTabBtn.iconColor
                            onStrokeColChanged: requestPaint()
                            onWidthChanged: requestPaint()
                            onPaint: {
                                var ctx = getContext("2d")
                                ctx.clearRect(0, 0, width, height)
                                var s = width / 20.0
                                ctx.save()
                                ctx.scale(s, s)
                                ctx.strokeStyle = strokeCol.toString()
                                ctx.lineCap = "round"
                                ctx.lineJoin = "round"

                                // 3D Notion page/cube outline
                                ctx.lineWidth = 1.45
                                ctx.beginPath()
                                ctx.moveTo(3.2, 4.4)
                                ctx.lineTo(13.8, 3.0)
                                ctx.lineTo(16.8, 5.2)
                                ctx.lineTo(16.8, 16.2)
                                ctx.lineTo(5.6, 17.4)
                                ctx.lineTo(3.2, 14.6)
                                ctx.closePath()
                                ctx.stroke()

                                // Inner front spine & top crease
                                ctx.lineWidth = 1.15
                                ctx.beginPath()
                                ctx.moveTo(3.2, 4.4)
                                ctx.lineTo(5.6, 6.2)
                                ctx.lineTo(16.8, 5.2)
                                ctx.moveTo(5.6, 6.2)
                                ctx.lineTo(5.6, 17.4)
                                ctx.stroke()

                                // Bold "N" inside front face
                                ctx.lineWidth = 1.75
                                ctx.beginPath()
                                ctx.moveTo(8.5, 14.3)
                                ctx.lineTo(8.5, 8.5)
                                ctx.lineTo(13.9, 13.8)
                                ctx.lineTo(13.9, 8.0)
                                ctx.stroke()
                                ctx.restore()
                            }
                        }

                        // Subtle corner badge when sessions await notes or failed to sync
                        Rectangle {
                            visible: notionTabBtn.syncErrors > 0 || notionTabBtn.unannotated > 0
                            width: Style.space(7)
                            height: Style.space(7)
                            radius: width / 2
                            anchors.top: parent.top
                            anchors.right: parent.right
                            anchors.topMargin: Style.space(4)
                            anchors.rightMargin: Style.space(4)
                            color: notionTabBtn.syncErrors > 0 ? "#ef4444" : Commons.Color.accent
                        }

                        MouseArea {
                            id: notionTabMouse
                            anchors.fill: parent
                            hoverEnabled: true
                            cursorShape: Qt.PointingHandCursor
                            onClicked: root.setTab(2)
                        }

                        Ui.PanelToolTip {
                            visible: notionTabMouse.containsMouse
                            text: notionTabBtn.syncErrors > 0
                                ? ("Notion Sync · " + notionTabBtn.syncErrors + " failed")
                                : (notionTabBtn.unannotated > 0
                                    ? ("Notion Sync · " + notionTabBtn.unannotated + " to annotate")
                                    : "Notion Sync")
                        }
                    }
                }

                StackLayout {
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    currentIndex: root.currentTab

                    // =========================================================
                    // TAB 1: FOCUS
                    // =========================================================
                    Flickable {
                        id: focusFlick
                        clip: true
                        contentWidth: width
                        contentHeight: focusCol.implicitHeight
                        boundsBehavior: Flickable.StopAtBounds
                        interactive: contentHeight > height

                        Column {
                            id: focusCol
                            width: focusFlick.width
                            spacing: Style.space(14)

                            // ---------------- Timer Card ----------------
                            Rectangle {
                                width: parent.width
                                implicitHeight: timerCol.implicitHeight + Style.space(28)
                                radius: Style.space(12)
                                color: root.surface
                                border.width: 1
                                border.color: root.running
                                    ? Qt.rgba(Commons.Color.accent.r, Commons.Color.accent.g, Commons.Color.accent.b, 0.45)
                                    : root.hairline

                                Behavior on border.color { ColorAnimation { duration: Style.duration(200) } }

                                Column {
                                    id: timerCol
                                    anchors.top: parent.top
                                    anchors.left: parent.left
                                    anchors.right: parent.right
                                    anchors.margins: Style.space(14)
                                    spacing: Style.space(10)

                                    // Mode
                                    Segmented {
                                        width: parent.width
                                        fg: root.fg
                                        value: root.isPomodoro ? "pomodoro" : "tracker"
                                        options: [
                                            { value: "pomodoro", label: "Pomodoro", icon: "󰄉" },
                                            { value: "tracker", label: "Stopwatch", icon: "󱎫" }
                                        ]
                                        onPicked: function(v) { if (root.w) root.w.setMode(v) }
                                    }

                                    // Zeit + Tag rechts daneben
                                    Item {
                                        width: parent.width
                                        height: Style.space(58)

                                        Row {
                                            anchors.centerIn: parent
                                            spacing: Style.space(14)

                                            Text {
                                                id: timeText
                                                anchors.verticalCenter: parent.verticalCenter
                                                text: root.w ? root.w.displayTime : "25:00"
                                                font.family: Style.font.family
                                                font.pixelSize: Style.font.displayLarge * 1.6
                                                font.bold: true
                                                color: root.running ? Commons.Color.accent : root.fg
                                                Behavior on color { ColorAnimation { duration: Style.duration(200) } }
                                            }

                                            // Tag-Pill
                                            Rectangle {
                                                id: tagPill
                                                anchors.verticalCenter: parent.verticalCenter
                                                readonly property color tagCol: root.colorForTag(root.activeTag)
                                                height: Style.space(30)
                                                width: tagPillRow.implicitWidth + Style.space(20)
                                                radius: height / 2
                                                color: tagPillMouse.containsMouse || root.tagMenuOpen
                                                    ? Qt.rgba(tagCol.r, tagCol.g, tagCol.b, 0.28)
                                                    : Qt.rgba(tagCol.r, tagCol.g, tagCol.b, 0.16)
                                                border.width: 1
                                                border.color: Qt.rgba(tagCol.r, tagCol.g, tagCol.b, 0.6)

                                                Row {
                                                    id: tagPillRow
                                                    anchors.centerIn: parent
                                                    spacing: Style.space(6)

                                                    Rectangle {
                                                        anchors.verticalCenter: parent.verticalCenter
                                                        width: Style.space(8)
                                                        height: width
                                                        radius: width / 2
                                                        color: tagPill.tagCol
                                                    }
                                                    Text {
                                                        anchors.verticalCenter: parent.verticalCenter
                                                        width: Math.min(implicitWidth, Style.space(96))
                                                        elide: Text.ElideRight
                                                        textFormat: Text.PlainText
                                                        text: root.activeTag
                                                        font.family: Style.font.family
                                                        font.pixelSize: Style.font.body
                                                        font.bold: true
                                                        color: root.fg
                                                    }
                                                    Text {
                                                        anchors.verticalCenter: parent.verticalCenter
                                                        text: root.tagMenuOpen ? "󰅃" : "󰅀"
                                                        font.family: Style.font.family
                                                        font.pixelSize: Style.font.bodySmall
                                                        color: root.dim
                                                    }
                                                }

                                                MouseArea {
                                                    id: tagPillMouse
                                                    anchors.fill: parent
                                                    hoverEnabled: true
                                                    cursorShape: Qt.PointingHandCursor
                                                    onClicked: root.tagMenuOpen ? root.closeTagMenu() : root.openTagMenu()
                                                }
                                            }
                                        }
                                    }

                                    // Phase / Status
                                    Item {
                                        width: parent.width
                                        height: Style.space(18)

                                        Row {
                                            anchors.centerIn: parent
                                            spacing: Style.space(8)

                                            Text {
                                                anchors.verticalCenter: parent.verticalCenter
                                                text: {
                                                    if (!root.w) return ""
                                                    var isPaused = !root.running && (root.w.sessionDuration > 0 || (root.isPomodoro && root.w.remainingSeconds !== root.phaseTotal))
                                                    var state = root.running ? "" : (isPaused ? " · paused" : " · ready")
                                                    if (!root.isPomodoro) return "Stopwatch" + (root.running ? " · running" : (isPaused ? " · paused" : " · ready"))
                                                    if (root.w.pomodoroPhase === "shortBreak") {
                                                        var hasNoLong = root.w.pomodoroLongBreakDuration <= 0
                                                        return (hasNoLong ? "Break (" : "Short Break (") + Math.round(root.w.pomodoroShortBreakDuration / 60) + "m)" + state
                                                    }
                                                    if (root.w.pomodoroPhase === "longBreak") return "Long Break (" + Math.round(root.w.pomodoroLongBreakDuration / 60) + "m)" + state
                                                    return "Focus (" + Math.round(root.w.pomodoroWorkDuration / 60) + "m)" + state
                                                }
                                                font.family: Style.font.family
                                                font.pixelSize: Style.font.bodySmall
                                                color: root.dim
                                            }

                                            // Zyklus-Punkte (nur Pomodoro mit langer Pause)
                                            Row {
                                                id: cycleDotsRow
                                                anchors.verticalCenter: parent.verticalCenter
                                                spacing: Style.space(4)
                                                visible: root.isPomodoro && (!root.w || root.w.pomodoroLongBreakDuration > 0)
                                                readonly property int cycleTarget: (root.w && root.w.pomodoroCyclesTarget > 0) ? root.w.pomodoroCyclesTarget : 4

                                                Repeater {
                                                    model: cycleDotsRow.cycleTarget
                                                    Rectangle {
                                                        readonly property int done: {
                                                            if (!root.w) return 0
                                                            if (root.w.pomodoroPhase === "longBreak") return cycleDotsRow.cycleTarget
                                                            return root.w.pomodoroCyclesCompleted % cycleDotsRow.cycleTarget
                                                        }
                                                        width: Style.space(7)
                                                        height: width
                                                        radius: width / 2
                                                        color: index < done ? Commons.Color.accent : Qt.rgba(root.fg.r, root.fg.g, root.fg.b, 0.18)
                                                    }
                                                }
                                            }
                                        }
                                    }

                                    // Fortschrittsbalken
                                    Rectangle {
                                        width: parent.width
                                        height: Style.space(4)
                                        radius: height / 2
                                        color: Qt.rgba(root.fg.r, root.fg.g, root.fg.b, 0.08)

                                        Rectangle {
                                            width: parent.width * root.timerProgress
                                            height: parent.height
                                            radius: height / 2
                                            color: Commons.Color.accent
                                            Behavior on width {
                                                enabled: root.opened && root.currentTab === 0
                                                NumberAnimation { duration: Style.duration(300) }
                                            }
                                        }
                                    }

                                    // Phase-ended overtime banner (visible until next phase starts or timer resets)
                                    Rectangle {
                                        visible: Boolean(root.isPomodoro && root.w && root.w.showingFinishedAlert)
                                        width: parent.width
                                        implicitHeight: Style.space(30)
                                        radius: Style.space(7)
                                        color: Qt.rgba(Commons.Color.accent.r, Commons.Color.accent.g, Commons.Color.accent.b, 0.14)
                                        border.width: 1
                                        border.color: Qt.rgba(Commons.Color.accent.r, Commons.Color.accent.g, Commons.Color.accent.b, 0.45)

                                        RowLayout {
                                            anchors.fill: parent
                                            anchors.leftMargin: Style.space(10)
                                            anchors.rightMargin: Style.space(8)
                                            spacing: Style.space(6)

                                            Text {
                                                Layout.fillWidth: true
                                                elide: Text.ElideRight
                                                text: root.w ? root.w.finishedAlertText : ""
                                                font.family: Style.font.family
                                                font.pixelSize: Style.font.bodySmall
                                                font.bold: true
                                                color: Commons.Color.accent
                                            }

                                            Text {
                                                text: "✕"
                                                font.family: Style.font.family
                                                font.pixelSize: Style.font.bodySmall
                                                color: dismissOvertimeMouse.containsMouse ? root.fg : root.dim

                                                MouseArea {
                                                    id: dismissOvertimeMouse
                                                    anchors.fill: parent
                                                    anchors.margins: -Style.space(4)
                                                    hoverEnabled: true
                                                    cursorShape: Qt.PointingHandCursor
                                                    onClicked: if (root.w) root.w.clearFinishedAlert()
                                                }
                                            }
                                        }
                                    }

                                    // Pomodoro Presets (Standard, Deep Work, Ultradian) & Settings button
                                    RowLayout {
                                        width: parent.width
                                        visible: root.isPomodoro
                                        spacing: Style.space(6)

                                        Segmented {
                                            Layout.fillWidth: true
                                            Layout.preferredHeight: Style.space(28)
                                            fg: root.fg
                                            value: root.currentPomodoroPreset
                                            options: [
                                                { value: "standard", label: "Standard", tip: "Standard: 25m Focus · 5m Break · 15m Long" },
                                                { value: "deepWork", label: "Deep Work", tip: "Deep Work: 50m Focus · 10m Break · 30m Long" },
                                                { value: "ultradian", label: "Ultradian", tip: "Ultradian: 90m Focus · 20m Break" }
                                            ]
                                            onPicked: function(v) {
                                                if (!root.w) return
                                                if (v === "standard") root.w.setPomodoroPreset(25, 5, 15)
                                                else if (v === "deepWork") root.w.setPomodoroPreset(50, 10, 30)
                                                else if (v === "ultradian") root.w.setPomodoroPreset(90, 20, 0)
                                            }
                                        }

                                        // Button to open Pomodoro duration settings
                                        Rectangle {
                                            Layout.preferredWidth: Style.space(28)
                                            Layout.preferredHeight: Style.space(28)
                                            radius: Style.space(6)
                                            color: root.pomodoroSettingsOpen
                                                ? Qt.rgba(Commons.Color.accent.r, Commons.Color.accent.g, Commons.Color.accent.b, 0.25)
                                                : (pomoGearMouse.containsMouse ? root.surfaceHover : root.surface)
                                            border.width: 1
                                            border.color: root.pomodoroSettingsOpen ? Commons.Color.accent : root.hairline

                                            Text {
                                                anchors.centerIn: parent
                                                text: "󰒓"
                                                font.family: Style.font.family
                                                font.pixelSize: Style.font.bodySmall
                                                color: root.pomodoroSettingsOpen ? Commons.Color.accent : root.fg
                                            }

                                            MouseArea {
                                                id: pomoGearMouse
                                                anchors.fill: parent
                                                hoverEnabled: true
                                                cursorShape: Qt.PointingHandCursor
                                                onClicked: root.pomodoroSettingsOpen = !root.pomodoroSettingsOpen
                                            }

                                            Ui.PanelToolTip {
                                                visible: pomoGearMouse.containsMouse
                                                text: "Adjust Pomodoro duration (Focus & Breaks)"
                                            }
                                        }
                                    }

                                    // Ausklappbare Zeiteinstellungen für Pomodoro
                                    Rectangle {
                                        width: parent.width
                                        visible: root.isPomodoro && root.pomodoroSettingsOpen
                                        implicitHeight: pomoSettingsCol.implicitHeight + Style.space(16)
                                        radius: Style.space(10)
                                        color: Qt.rgba(root.fg.r, root.fg.g, root.fg.b, 0.04)
                                        border.width: 1
                                        border.color: Qt.rgba(Commons.Color.accent.r, Commons.Color.accent.g, Commons.Color.accent.b, 0.35)

                                        Column {
                                            id: pomoSettingsCol
                                            anchors.left: parent.left
                                            anchors.right: parent.right
                                            anchors.top: parent.top
                                            anchors.margins: Style.space(10)
                                            spacing: Style.space(8)

                                            RowLayout {
                                                width: parent.width

                                                Text {
                                                    text: "ADJUST POMODORO TIMES"
                                                    font.family: Style.font.family
                                                    font.pixelSize: Style.font.caption
                                                    font.bold: true
                                                    color: Commons.Color.accent
                                                }

                                                Item { Layout.fillWidth: true }

                                                Text {
                                                    text: "✕"
                                                    font.family: Style.font.family
                                                    font.pixelSize: Style.font.bodySmall
                                                    color: closePomoMouse.containsMouse ? root.fg : root.dim

                                                    MouseArea {
                                                        id: closePomoMouse
                                                        anchors.fill: parent
                                                        anchors.margins: -Style.space(4)
                                                        hoverEnabled: true
                                                        cursorShape: Qt.PointingHandCursor
                                                        onClicked: root.pomodoroSettingsOpen = false
                                                    }
                                                }
                                            }

                                            // Stepper rows: Focus, Break, Long Break
                                            Repeater {
                                                model: {
                                                    var isNoLongBreak = root.w && root.w.pomodoroLongBreakDuration <= 0
                                                    var list = [
                                                        { phase: "work", icon: "🎯", label: "Focus Duration", step: 5, min: 5, max: 120 },
                                                        { phase: "shortBreak", icon: "☕", label: isNoLongBreak ? "Break" : "Short Break", step: 1, min: 1, max: 60 }
                                                    ]
                                                    if (!isNoLongBreak) {
                                                        list.push({ phase: "longBreak", icon: "🛋️", label: "Long Break", step: 5, min: 5, max: 60 })
                                                    }
                                                    return list
                                                }

                                                RowLayout {
                                                    id: stepperRow
                                                    width: parent.width
                                                    spacing: Style.space(6)
                                                    readonly property int currentSec: root.getPomodoroDuration(modelData.phase)

                                                    Text {
                                                        text: modelData.icon + " " + modelData.label
                                                        font.family: Style.font.family
                                                        font.pixelSize: Style.font.bodySmall
                                                        color: root.fg
                                                        Layout.fillWidth: true
                                                    }

                                                    ValueStepper {
                                                        fg: root.fg
                                                        surface: root.surface
                                                        surfaceHover: root.surfaceHover
                                                        hairline: root.hairline
                                                        displayText: Math.round(stepperRow.currentSec / 60) + " min"
                                                        buttonSize: Style.space(26)
                                                        valueWidth: Style.space(58)
                                                        onDecremented: {
                                                            if (!root.w) return
                                                            var curMins = Math.round(stepperRow.currentSec / 60)
                                                            var nextMins = Math.max(modelData.min, curMins - modelData.step)
                                                            root.w.setPomodoroDuration(modelData.phase, nextMins * 60)
                                                        }
                                                        onIncremented: {
                                                            if (!root.w) return
                                                            var curMins = Math.round(stepperRow.currentSec / 60)
                                                            var nextMins = Math.min(modelData.max, curMins + modelData.step)
                                                            root.w.setPomodoroDuration(modelData.phase, nextMins * 60)
                                                        }
                                                    }
                                                }
                                            }

                                            Rectangle {
                                                width: parent.width
                                                height: 1
                                                color: root.hairline
                                            }

                                            // End-of-phase alerts: Sound toggle + Focus/Break sound previews + Sticky notification toggle
                                            RowLayout {
                                                width: parent.width
                                                spacing: Style.space(6)

                                                Rectangle {
                                                    readonly property bool on: Boolean(root.w && root.w.alarmSoundEnabled)
                                                    Layout.fillWidth: true
                                                    Layout.preferredHeight: Style.space(26)
                                                    radius: Style.space(6)
                                                    color: on
                                                        ? Qt.rgba(Commons.Color.accent.r, Commons.Color.accent.g, Commons.Color.accent.b, 0.18)
                                                        : (soundToggleMouse.containsMouse ? root.surfaceHover : root.surface)
                                                    border.width: 1
                                                    border.color: on ? Qt.rgba(Commons.Color.accent.r, Commons.Color.accent.g, Commons.Color.accent.b, 0.55) : root.hairline

                                                    Text {
                                                        anchors.centerIn: parent
                                                        text: parent.on ? "🔔 Sound: ON" : "🔕 Sound: OFF"
                                                        font.family: Style.font.family
                                                        font.pixelSize: Style.font.caption * 0.94
                                                        font.bold: parent.on
                                                        color: parent.on ? Commons.Color.accent : root.dim
                                                    }

                                                    MouseArea {
                                                        id: soundToggleMouse
                                                        anchors.fill: parent
                                                        hoverEnabled: true
                                                        cursorShape: Qt.PointingHandCursor
                                                        onClicked: if (root.w) root.w.setAlertConfig({ alarmSoundEnabled: !root.w.alarmSoundEnabled })
                                                    }
                                                }

                                                Rectangle {
                                                    Layout.preferredWidth: Style.space(26)
                                                    Layout.preferredHeight: Style.space(26)
                                                    radius: Style.space(6)
                                                    color: prevWorkMouse.containsMouse ? root.surfaceHover : root.surface
                                                    border.width: 1
                                                    border.color: root.hairline

                                                    Text {
                                                        anchors.centerIn: parent
                                                        text: "🎯"
                                                        font.pixelSize: Style.font.caption
                                                    }

                                                    MouseArea {
                                                        id: prevWorkMouse
                                                        anchors.fill: parent
                                                        hoverEnabled: true
                                                        cursorShape: Qt.PointingHandCursor
                                                        onClicked: if (root.w) root.w.playAlertSound("work", true)
                                                    }

                                                    Ui.PanelToolTip {
                                                        visible: prevWorkMouse.containsMouse
                                                        text: "Preview focus-end sound"
                                                    }
                                                }

                                                Rectangle {
                                                    Layout.preferredWidth: Style.space(26)
                                                    Layout.preferredHeight: Style.space(26)
                                                    radius: Style.space(6)
                                                    color: prevBreakMouse.containsMouse ? root.surfaceHover : root.surface
                                                    border.width: 1
                                                    border.color: root.hairline

                                                    Text {
                                                        anchors.centerIn: parent
                                                        text: "☕"
                                                        font.pixelSize: Style.font.caption
                                                    }

                                                    MouseArea {
                                                        id: prevBreakMouse
                                                        anchors.fill: parent
                                                        hoverEnabled: true
                                                        cursorShape: Qt.PointingHandCursor
                                                        onClicked: if (root.w) root.w.playAlertSound("break", true)
                                                    }

                                                    Ui.PanelToolTip {
                                                        visible: prevBreakMouse.containsMouse
                                                        text: "Preview break-end sound"
                                                    }
                                                }

                                                Rectangle {
                                                    readonly property bool on: Boolean(root.w && root.w.stickyAlertsEnabled)
                                                    Layout.fillWidth: true
                                                    Layout.preferredHeight: Style.space(26)
                                                    radius: Style.space(6)
                                                    color: on
                                                        ? Qt.rgba(Commons.Color.accent.r, Commons.Color.accent.g, Commons.Color.accent.b, 0.18)
                                                        : (stickyToggleMouse.containsMouse ? root.surfaceHover : root.surface)
                                                    border.width: 1
                                                    border.color: on ? Qt.rgba(Commons.Color.accent.r, Commons.Color.accent.g, Commons.Color.accent.b, 0.55) : root.hairline

                                                    Text {
                                                        anchors.centerIn: parent
                                                        text: parent.on ? "📌 Sticky: ON" : "📌 Sticky: OFF"
                                                        font.family: Style.font.family
                                                        font.pixelSize: Style.font.caption * 0.94
                                                        font.bold: parent.on
                                                        color: parent.on ? Commons.Color.accent : root.dim
                                                    }

                                                    MouseArea {
                                                        id: stickyToggleMouse
                                                        anchors.fill: parent
                                                        hoverEnabled: true
                                                        cursorShape: Qt.PointingHandCursor
                                                        onClicked: if (root.w) root.w.setAlertConfig({ stickyAlertsEnabled: !root.w.stickyAlertsEnabled })
                                                    }

                                                    Ui.PanelToolTip {
                                                        visible: stickyToggleMouse.containsMouse
                                                        text: "Keep end-of-timer notifications on screen until dismissed"
                                                    }
                                                }
                                            }
                                        }
                                    }

                                    // Stopwatch info line
                                    Text {
                                        width: parent.width
                                        visible: !root.isPomodoro
                                        horizontalAlignment: Text.AlignHCenter
                                        elide: Text.ElideRight
                                        text: "Studied today: " + Model.formatHoursDecimal(root.heatmapData.todaySeconds + root.liveSessionMinutes * 60)
                                        font.family: Style.font.family
                                        font.pixelSize: Style.font.bodySmall
                                        color: root.dim
                                    }

                                    // Controls
                                    RowLayout {
                                        width: parent.width
                                        spacing: Style.space(8)

                                        // Primary Start/Pause button
                                        Rectangle {
                                            Layout.fillWidth: true
                                            Layout.preferredHeight: Style.space(36)
                                            radius: Style.space(8)
                                            color: root.running
                                                ? Qt.rgba(Commons.Color.accent.r, Commons.Color.accent.g, Commons.Color.accent.b, startMouse.containsMouse ? 0.30 : 0.20)
                                                : (startMouse.containsMouse ? Qt.lighter(Commons.Color.accent, 1.12) : Commons.Color.accent)
                                            border.width: root.running ? 1 : 0
                                            border.color: Commons.Color.accent

                                            Text {
                                                anchors.centerIn: parent
                                                text: root.running ? "󰏤  Pause" : "󰐊  Start"
                                                font.family: Style.font.family
                                                font.pixelSize: Style.font.body
                                                font.bold: true
                                                color: root.running ? Commons.Color.accent : Commons.Color.popups.background
                                            }

                                            MouseArea {
                                                id: startMouse
                                                anchors.fill: parent
                                                hoverEnabled: true
                                                cursorShape: Qt.PointingHandCursor
                                                onClicked: if (root.w) root.w.toggleRunning()
                                            }
                                        }

                                        // Reset button (automatically logs started sessions >= 1 min)
                                        Rectangle {
                                            readonly property bool canReset: root.w && (
                                                root.running
                                                || root.w.sessionDuration > 0
                                                || (root.isPomodoro && root.w.remainingSeconds !== root.phaseTotal)
                                                || (root.isPomodoro && root.w.pomodoroPhase !== "work")
                                                || root.w.showingFinishedAlert
                                                || (!root.isPomodoro && root.w.elapsedSeconds > 0)
                                            )
                                            Layout.preferredWidth: Style.space(36)
                                            Layout.preferredHeight: Style.space(36)
                                            radius: Style.space(8)
                                            color: resetMouse.containsMouse && canReset ? root.surfaceHover : root.surface
                                            border.width: 1
                                            border.color: root.hairline
                                            opacity: canReset ? 1 : 0.4

                                            Text {
                                                anchors.centerIn: parent
                                                text: "󰑐"
                                                font.family: Style.font.family
                                                font.pixelSize: Style.font.icon
                                                color: root.fg
                                            }

                                            MouseArea {
                                                id: resetMouse
                                                anchors.fill: parent
                                                hoverEnabled: true
                                                enabled: parent.canReset
                                                cursorShape: enabled ? Qt.PointingHandCursor : Qt.ArrowCursor
                                                onClicked: if (root.w) root.w.resetTimer()
                                            }

                                            Ui.PanelToolTip {
                                                visible: resetMouse.containsMouse
                                                text: "Reset (r)"
                                            }
                                        }
                                    }
                                }
                            }

                            // ---------------- Aktivitätsgraph (52-53 Wochen mit horizontalem Scrollen) ----------------
                            Rectangle {
                                width: parent.width
                                implicitHeight: heatmapSectionCol.implicitHeight + Style.space(24)
                                radius: Style.space(12)
                                color: root.surface
                                border.width: 1
                                border.color: root.hairline

                                Column {
                                    id: heatmapSectionCol
                                    anchors.top: parent.top
                                    anchors.left: parent.left
                                    anchors.right: parent.right
                                    anchors.margins: Style.space(12)
                                    spacing: Style.space(8)

                                    RowLayout {
                                        width: parent.width

                                        SectionLabel {
                                            fg: root.fg
                                            text: "ACTIVITY " + root.heatmapYear
                                        }

                                        // Navigation: scroll months & Today
                                        Row {
                                            spacing: Style.space(3)

                                            // Left (earlier months)
                                            Rectangle {
                                                width: Style.space(22)
                                                height: Style.space(22)
                                                radius: Style.space(4)
                                                color: scrollLeftMouse.containsMouse ? root.surfaceHover : "transparent"
                                                border.width: 1
                                                border.color: root.hairline

                                                Text {
                                                    anchors.centerIn: parent
                                                    text: "󰅁"
                                                    font.family: Style.font.family
                                                    font.pixelSize: Style.font.bodySmall
                                                    color: root.dim
                                                }

                                                MouseArea {
                                                    id: scrollLeftMouse
                                                    anchors.fill: parent
                                                    hoverEnabled: true
                                                    cursorShape: Qt.PointingHandCursor
                                                    onClicked: {
                                                        if (heatmapFlick) {
                                                            var step = (Style.space(11) + Style.space(3)) * 4
                                                            heatmapFlick.contentX = Math.max(0, heatmapFlick.contentX - step)
                                                        }
                                                    }
                                                }

                                                Ui.PanelToolTip {
                                                    visible: scrollLeftMouse.containsMouse
                                                    text: "View earlier months"
                                                }
                                            }

                                            // Right (later months)
                                            Rectangle {
                                                width: Style.space(22)
                                                height: Style.space(22)
                                                radius: Style.space(4)
                                                color: scrollRightMouse.containsMouse ? root.surfaceHover : "transparent"
                                                border.width: 1
                                                border.color: root.hairline

                                                Text {
                                                    anchors.centerIn: parent
                                                    text: "󰅂"
                                                    font.family: Style.font.family
                                                    font.pixelSize: Style.font.bodySmall
                                                    color: root.dim
                                                }

                                                MouseArea {
                                                    id: scrollRightMouse
                                                    anchors.fill: parent
                                                    hoverEnabled: true
                                                    cursorShape: Qt.PointingHandCursor
                                                    onClicked: {
                                                        if (heatmapFlick) {
                                                            var step = (Style.space(11) + Style.space(3)) * 4
                                                            var maxX = Math.max(0, heatmapFlick.contentWidth - heatmapFlick.width)
                                                            heatmapFlick.contentX = Math.min(maxX, heatmapFlick.contentX + step)
                                                        }
                                                    }
                                                }

                                                Ui.PanelToolTip {
                                                    visible: scrollRightMouse.containsMouse
                                                    text: "View later months"
                                                }
                                            }

                                            // Today Button
                                            Rectangle {
                                                height: Style.space(22)
                                                implicitWidth: todayLabel.implicitWidth + Style.space(10)
                                                radius: Style.space(4)
                                                color: todayMouse.containsMouse ? root.surfaceHover : "transparent"
                                                border.width: 1
                                                border.color: root.hairline

                                                Text {
                                                    id: todayLabel
                                                    anchors.centerIn: parent
                                                    text: "Today"
                                                    font.family: Style.font.family
                                                    font.pixelSize: Style.font.caption
                                                    color: root.fg
                                                }

                                                MouseArea {
                                                    id: todayMouse
                                                    anchors.fill: parent
                                                    hoverEnabled: true
                                                    cursorShape: Qt.PointingHandCursor
                                                    onClicked: {
                                                        if (root.heatmapYear !== new Date().getFullYear()) {
                                                            root.heatmapYear = new Date().getFullYear()
                                                        }
                                                        root.scrollToCurrent()
                                                    }
                                                }

                                                Ui.PanelToolTip {
                                                    visible: todayMouse.containsMouse
                                                    text: "Jump to current months / Today"
                                                }
                                            }
                                        }

                                        Item { Layout.fillWidth: true }

                                        Text {
                                            text: "󰈸 " + root.heatmapData.streakDays + (root.heatmapData.streakDays === 1 ? " Day Streak" : " Days Streak")
                                            font.family: Style.font.family
                                            font.pixelSize: Style.font.bodySmall
                                            font.bold: true
                                            color: root.heatmapData.streakDays > 0 ? Commons.Color.accent : root.dim
                                        }
                                    }

                                    // Kalenderjahr-Grid (Januar bis Dezember mit horizontalem Scrollen)
                                    Row {
                                        width: parent.width
                                        spacing: Style.space(6)

                                        // Weekdays left (Mon, Wed, Fri, Sun)
                                        Column {
                                            id: weekdayCol
                                            y: Style.space(15) // Offset for top month row
                                            spacing: Style.space(3)

                                            Repeater {
                                                model: ["Mon", "", "Wed", "", "Fri", "", "Sun"]
                                                Text {
                                                    width: Style.space(22)
                                                    height: Style.space(11)
                                                    text: modelData
                                                    font.family: Style.font.family
                                                    font.pixelSize: Style.font.caption * 0.85
                                                    color: root.dim
                                                    verticalAlignment: Text.AlignVCenter
                                                }
                                            }
                                        }

                                        // Scrollbarer Bereich für alle Kalenderwochen des Jahres
                                        Flickable {
                                            id: heatmapFlick
                                            width: parent.width - weekdayCol.width - Style.space(6)
                                            height: heatmapWeeksCol.implicitHeight + Style.space(9)
                                            clip: true
                                            contentWidth: Math.max(heatmapWeeksCol.implicitWidth, (Style.space(11) + Style.space(3)) * (root.heatmapData.weeks ? root.heatmapData.weeks.length : 53))
                                            contentHeight: height
                                            boundsBehavior: Flickable.StopAtBounds
                                            flickableDirection: Flickable.HorizontalFlick

                                            ScrollBar.horizontal: ScrollBar {
                                                id: heatmapScrollBar
                                                policy: ScrollBar.AsNeeded
                                                implicitHeight: Style.space(6)
                                                contentItem: Rectangle {
                                                    implicitHeight: Style.space(4)
                                                    radius: height / 2
                                                    color: heatmapScrollBar.pressed
                                                        ? Commons.Color.accent
                                                        : (heatmapScrollBar.hovered ? Qt.rgba(Commons.Color.accent.r, Commons.Color.accent.g, Commons.Color.accent.b, 0.70) : Qt.rgba(root.fg.r, root.fg.g, root.fg.b, 0.28))
                                                    Behavior on color { ColorAnimation { duration: Style.duration(150) } }
                                                }
                                                background: Item {
                                                    implicitHeight: Style.space(6)
                                                }
                                            }

                                            WheelHandler {
                                                target: null
                                                acceptedDevices: PointerDevice.Mouse | PointerDevice.TouchPad
                                                onWheel: function(event) {
                                                    var delta = event.angleDelta.y !== 0 ? event.angleDelta.y : event.angleDelta.x
                                                    if (delta !== 0) {
                                                        var step = -delta * 0.5
                                                        var newX = heatmapFlick.contentX + step
                                                        var maxX = Math.max(0, heatmapFlick.contentWidth - heatmapFlick.width)
                                                        heatmapFlick.contentX = Math.max(0, Math.min(maxX, newX))
                                                        event.accepted = true
                                                    }
                                                }
                                            }

                                            Component.onCompleted: Qt.callLater(root.scrollToCurrent)

                                            Column {
                                                id: heatmapWeeksCol
                                                spacing: Style.space(3)

                                                // Monatsbeschriftung oben (Jan bis Dez)
                                                Row {
                                                    spacing: Style.space(3)

                                                    Repeater {
                                                        model: root.heatmapData.weeks

                                                        Item {
                                                            width: Style.space(11)
                                                            height: Style.space(12)

                                                            Text {
                                                                visible: modelData[0] && modelData[0].monthLabel && modelData[0].monthLabel.length > 0
                                                                text: modelData[0] ? (modelData[0].monthLabel || "") : ""
                                                                font.family: Style.font.family
                                                                font.pixelSize: Style.font.caption * 0.85
                                                                color: root.dim
                                                            }
                                                        }
                                                    }
                                                }

                                                // Wochenspalten (single Canvas + single MouseArea instead of ~901 QML items)
                                                Canvas {
                                                    id: heatmapGridCanvas
                                                    readonly property var weeks: root.heatmapData.weeks || []
                                                    readonly property real cellSize: Style.space(11)
                                                    readonly property real cellGap: Style.space(3)
                                                    readonly property real stride: cellSize + cellGap
                                                    readonly property color accentCol: Commons.Color.accent
                                                    readonly property color fgCol: root.fg
                                                    readonly property var hovCell: root.hoveredCell

                                                    width: Math.max(cellSize, weeks.length * stride - cellGap)
                                                    height: 7 * stride - cellGap
                                                    antialiasing: false

                                                    onWeeksChanged: requestPaint()
                                                    onHovCellChanged: requestPaint()
                                                    onAccentColChanged: requestPaint()
                                                    onFgColChanged: requestPaint()
                                                    onWidthChanged: requestPaint()
                                                    onHeightChanged: requestPaint()

                                                    onPaint: {
                                                        var ctx = getContext("2d")
                                                        ctx.clearRect(0, 0, width, height)
                                                        var wks = weeks
                                                        if (!wks || wks.length === 0) return

                                                        var sz = cellSize
                                                        var st = stride
                                                        var r = Style.space(2)
                                                        var ac = accentCol
                                                        var fg = fgCol
                                                        var hov = hovCell

                                                        function drawRoundedRect(x, y, w, h, rad) {
                                                            ctx.beginPath()
                                                            ctx.moveTo(x + rad, y)
                                                            ctx.lineTo(x + w - rad, y)
                                                            ctx.quadraticCurveTo(x + w, y, x + w, y + rad)
                                                            ctx.lineTo(x + w, y + h - rad)
                                                            ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h)
                                                            ctx.lineTo(x + rad, y + h)
                                                            ctx.quadraticCurveTo(x, y + h, x, y + h - rad)
                                                            ctx.lineTo(x, y + rad)
                                                            ctx.quadraticCurveTo(x, y, x + rad, y)
                                                            ctx.closePath()
                                                        }

                                                        for (var wi = 0; wi < wks.length; wi++) {
                                                            var col = wks[wi]
                                                            if (!col) continue
                                                            var x = wi * st
                                                            for (var di = 0; di < col.length; di++) {
                                                                var cell = col[di]
                                                                if (!cell || cell.isOutsideYear) continue
                                                                var y = di * st
                                                                if (cell.level === 4) ctx.fillStyle = ac
                                                                else if (cell.level === 3) ctx.fillStyle = Qt.rgba(ac.r, ac.g, ac.b, 0.75)
                                                                else if (cell.level === 2) ctx.fillStyle = Qt.rgba(ac.r, ac.g, ac.b, 0.50)
                                                                else if (cell.level === 1) ctx.fillStyle = Qt.rgba(ac.r, ac.g, ac.b, 0.25)
                                                                else if (cell.isFuture) ctx.fillStyle = Qt.rgba(fg.r, fg.g, fg.b, 0.04)
                                                                else ctx.fillStyle = Qt.rgba(fg.r, fg.g, fg.b, 0.08)

                                                                drawRoundedRect(x, y, sz, sz, r)
                                                                ctx.fill()

                                                                var isHov = (hov === cell)
                                                                if (cell.isToday || isHov) {
                                                                    ctx.lineWidth = 1
                                                                    ctx.strokeStyle = isHov ? fg : ac
                                                                    drawRoundedRect(x + 0.5, y + 0.5, sz - 1, sz - 1, r)
                                                                    ctx.stroke()
                                                                }
                                                            }
                                                        }
                                                    }

                                                    MouseArea {
                                                        anchors.fill: parent
                                                        hoverEnabled: true
                                                        onPositionChanged: function(mouse) {
                                                            var st = heatmapGridCanvas.stride
                                                            var sz = heatmapGridCanvas.cellSize
                                                            var wi = Math.floor(mouse.x / st)
                                                            var di = Math.floor(mouse.y / st)
                                                            var wks = heatmapGridCanvas.weeks
                                                            if (wi >= 0 && wi < wks.length && di >= 0 && di < 7
                                                                && (mouse.x - wi * st) <= sz && (mouse.y - di * st) <= sz) {
                                                                var cell = wks[wi][di]
                                                                root.hoveredCell = (cell && !cell.isOutsideYear) ? cell : null
                                                            } else {
                                                                root.hoveredCell = null
                                                            }
                                                        }
                                                        onExited: root.hoveredCell = null
                                                    }
                                                }
                                            }
                                        }
                                    }

                                    // Legend bottom right
                                    RowLayout {
                                        width: parent.width
                                        height: Style.space(18)
                                        spacing: Style.space(8)

                                        // Hover readout: Date & study time
                                        Text {
                                            Layout.fillWidth: true
                                            elide: Text.ElideRight
                                            visible: Boolean(root.hoveredCell && !root.hoveredCell.isOutsideYear)
                                            text: root.hoveredCell
                                                ? ((root.hoveredCell.isToday ? (root.hoveredCell.dateStr + " (Today)") : root.hoveredCell.dateStr) + ": " + (root.hoveredCell.totalSeconds > 0 ? root.hoveredCell.focusTimeStr : "No study time"))
                                                : ""
                                            font.family: Style.font.family
                                            font.pixelSize: Style.font.bodySmall
                                            font.bold: true
                                            color: root.fg
                                        }

                                        Item {
                                            Layout.fillWidth: true
                                            visible: !Boolean(root.hoveredCell && !root.hoveredCell.isOutsideYear)
                                        }

                                        Row {
                                            spacing: Style.space(3)
                                            Text {
                                                anchors.verticalCenter: parent.verticalCenter
                                                text: "less"
                                                font.family: Style.font.family
                                                font.pixelSize: Style.font.caption
                                                color: root.dim
                                            }
                                            Repeater {
                                                model: [0.07, 0.25, 0.5, 0.75, 1.0]
                                                Rectangle {
                                                    anchors.verticalCenter: parent.verticalCenter
                                                    width: Style.space(9)
                                                    height: width
                                                    radius: Style.space(2)
                                                    color: index === 0
                                                        ? Qt.rgba(root.fg.r, root.fg.g, root.fg.b, 0.07)
                                                        : Qt.rgba(Commons.Color.accent.r, Commons.Color.accent.g, Commons.Color.accent.b, modelData)
                                                }
                                            }
                                            Text {
                                                anchors.verticalCenter: parent.verticalCenter
                                                text: "more"
                                                font.family: Style.font.family
                                                font.pixelSize: Style.font.caption
                                                color: root.dim
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }

                    // =========================================================
                    // TAB 2: STATISTICS (Consistency, Subject Hours & Session Depth)
                    // =========================================================
                    StatsTab {
                        id: statsTab
                        panel: root
                    }

                    // =========================================================
                    // TAB 3: NOTION SYNC
                    // =========================================================
                    NotionTab {
                        id: notionTab
                        panel: root
                    }
                }
            }

            // -----------------------------------------------------------------
            // Subject Menu (floats above content -> panel dimensions stay constant)
            // -----------------------------------------------------------------
            TagMenu {
                id: tagMenuOverlay
                panel: root
            }
        }
    }
}
