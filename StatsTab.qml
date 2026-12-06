import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Model.js" as Model

// Tab 2: Statistics (Consistency Tracker, Subject Hours Donut, Session Depth & Quality).
Flickable {
    id: statsTab
    required property var panel

    readonly property var w: panel ? panel.w : null
    readonly property color fg: panel ? panel.fg : Commons.Color.foreground
    readonly property color dim: panel ? panel.dim : Qt.darker(Commons.Color.foreground, 1.5)
    readonly property color faint: panel ? panel.faint : Qt.darker(Commons.Color.foreground, 2.2)
    readonly property color surface: panel ? panel.surface : Qt.rgba(1, 1, 1, 0.05)
    readonly property color surfaceHover: panel ? panel.surfaceHover : Qt.rgba(1, 1, 1, 0.09)
    readonly property color hairline: panel ? panel.hairline : Qt.rgba(1, 1, 1, 0.10)

    clip: true
    contentWidth: width
    contentHeight: Math.max(height, statsCol.implicitHeight)
    boundsBehavior: Flickable.StopAtBounds
    interactive: contentHeight > height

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

    ColumnLayout {
        id: statsCol
        width: statsTab.width
        height: Math.max(statsTab.height, implicitHeight)
        spacing: Style.space(8)

        // =====================================================================
        // 1. Consistency Tracker Card (Always Current Week)
        // =====================================================================
        Rectangle {
            id: consistencyCard
            Layout.fillWidth: true
            Layout.preferredHeight: consistencyCol.implicitHeight + Style.space(22)
            Behavior on Layout.preferredHeight { NumberAnimation { duration: Style.duration(150); easing.type: Easing.OutCubic } }
            radius: Style.space(12)
            color: statsTab.surface
            border.width: 1
            border.color: statsTab.hairline

            readonly property var cData: statsTab.panel.consistencyData
            readonly property bool isBlocks: cData.goalMode === "blocks"

            ColumnLayout {
                id: consistencyCol
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.top: parent.top
                anchors.margins: Style.space(11)
                spacing: Style.space(8)

                // Header: CONSISTENCY TRACKER + [ 🎯 4h ] [ ⚙️ ]
                RowLayout {
                    Layout.fillWidth: true
                    spacing: Style.space(6)

                    SectionLabel {
                        Layout.fillWidth: true
                        fg: statsTab.fg
                        text: "CONSISTENCY TRACKER"
                    }

                    Rectangle {
                        Layout.preferredHeight: Style.space(24)
                        implicitWidth: goalBadgeText.implicitWidth + Style.space(16)
                        radius: Style.space(6)
                        color: badgeMouse.containsMouse ? statsTab.surfaceHover : statsTab.surface
                        border.width: 1
                        border.color: statsTab.panel.consistencySettingsOpen ? Commons.Color.accent : statsTab.hairline

                        Text {
                            id: goalBadgeText
                            anchors.centerIn: parent
                            text: consistencyCard.cData.badgeText
                            font.family: Style.font.family
                            font.pixelSize: Style.font.caption
                            font.bold: true
                            color: statsTab.fg
                        }

                        MouseArea {
                            id: badgeMouse
                            anchors.fill: parent
                            hoverEnabled: true
                            cursorShape: Qt.PointingHandCursor
                            onClicked: statsTab.panel.consistencySettingsOpen = !statsTab.panel.consistencySettingsOpen
                        }

                        PanelToolTip {
                            visible: badgeMouse.containsMouse
                            text: "Click to configure daily goal & weekend rest days"
                        }
                    }

                    Rectangle {
                        Layout.preferredWidth: Style.space(24)
                        Layout.preferredHeight: Style.space(24)
                        radius: Style.space(6)
                        color: statsTab.panel.consistencySettingsOpen
                            ? Qt.rgba(Commons.Color.accent.r, Commons.Color.accent.g, Commons.Color.accent.b, 0.25)
                            : (consGearMouse.containsMouse ? statsTab.surfaceHover : statsTab.surface)
                        border.width: 1
                        border.color: statsTab.panel.consistencySettingsOpen ? Commons.Color.accent : statsTab.hairline

                        Text {
                            anchors.centerIn: parent
                            text: "󰒓"
                            font.family: Style.font.family
                            font.pixelSize: Style.font.bodySmall
                            color: statsTab.panel.consistencySettingsOpen ? Commons.Color.accent : statsTab.fg
                        }

                        MouseArea {
                            id: consGearMouse
                            anchors.fill: parent
                            hoverEnabled: true
                            cursorShape: Qt.PointingHandCursor
                            onClicked: statsTab.panel.consistencySettingsOpen = !statsTab.panel.consistencySettingsOpen
                        }

                        PanelToolTip {
                            visible: consGearMouse.containsMouse
                            text: "Consistency Goal Settings"
                        }
                    }
                }

                // Collapsible Goal Settings Drawer
                Rectangle {
                    Layout.fillWidth: true
                    visible: statsTab.panel.consistencySettingsOpen
                    implicitHeight: consSettingsCol.implicitHeight + Style.space(14)
                    radius: Style.space(8)
                    color: Qt.rgba(statsTab.fg.r, statsTab.fg.g, statsTab.fg.b, 0.04)
                    border.width: 1
                    border.color: Qt.rgba(Commons.Color.accent.r, Commons.Color.accent.g, Commons.Color.accent.b, 0.35)

                    ColumnLayout {
                        id: consSettingsCol
                        anchors.left: parent.left
                        anchors.right: parent.right
                        anchors.top: parent.top
                        anchors.margins: Style.space(7)
                        spacing: Style.space(6)

                        RowLayout {
                            Layout.fillWidth: true
                            spacing: Style.space(10)

                            Segmented {
                                Layout.fillWidth: true
                                Layout.preferredHeight: Style.space(24)
                                fg: statsTab.fg
                                value: consistencyCard.cData.goalMode
                                options: [
                                    { value: "hours", label: "Hours" },
                                    { value: "blocks", label: "Blocks" }
                                ]
                                onPicked: function(v) {
                                    if (statsTab.w) statsTab.w.setConsistencyConfig({ goalMode: v })
                                }
                            }

                            Rectangle {
                                Layout.preferredHeight: Style.space(24)
                                implicitWidth: wkndChkRow.implicitWidth + Style.space(14)
                                radius: Style.space(6)
                                color: wkndChkMouse.containsMouse ? statsTab.surfaceHover : "transparent"

                                Row {
                                    id: wkndChkRow
                                    anchors.centerIn: parent
                                    spacing: Style.space(6)

                                    Rectangle {
                                        anchors.verticalCenter: parent.verticalCenter
                                        width: Style.space(15)
                                        height: Style.space(15)
                                        radius: Style.space(4)
                                        color: consistencyCard.cData.weekendsEnabled
                                            ? Qt.rgba(Commons.Color.accent.r, Commons.Color.accent.g, Commons.Color.accent.b, 0.22)
                                            : statsTab.surface
                                        border.width: 1
                                        border.color: consistencyCard.cData.weekendsEnabled ? Commons.Color.accent : statsTab.dim

                                        Text {
                                            anchors.centerIn: parent
                                            visible: consistencyCard.cData.weekendsEnabled
                                            text: "✓"
                                            font.family: Style.font.family
                                            font.pixelSize: Style.font.caption * 0.9
                                            font.bold: true
                                            color: Commons.Color.accent
                                        }
                                    }

                                    Text {
                                        anchors.verticalCenter: parent.verticalCenter
                                        text: "Weekends"
                                        font.family: Style.font.family
                                        font.pixelSize: Style.font.caption
                                        font.bold: true
                                        color: consistencyCard.cData.weekendsEnabled ? statsTab.fg : statsTab.dim
                                    }
                                }

                                MouseArea {
                                    id: wkndChkMouse
                                    anchors.fill: parent
                                    hoverEnabled: true
                                    cursorShape: Qt.PointingHandCursor
                                    onClicked: {
                                        if (statsTab.w) statsTab.w.setConsistencyConfig({ goalWeekendsEnabled: !consistencyCard.cData.weekendsEnabled })
                                    }
                                }

                                PanelToolTip {
                                    visible: wkndChkMouse.containsMouse
                                    text: consistencyCard.cData.weekendsEnabled
                                        ? "Weekends enabled (Mon–Sun required)"
                                        : "Weekends off (Sat & Sun are Rest Days)"
                                }
                            }
                        }

                        RowLayout {
                            Layout.fillWidth: true
                            spacing: Style.space(8)

                            Text {
                                visible: !consistencyCard.isBlocks
                                Layout.fillWidth: true
                                text: "Daily Goal"
                                font.family: Style.font.family
                                font.pixelSize: Style.font.caption
                                font.bold: true
                                color: statsTab.dim
                            }

                            Segmented {
                                visible: consistencyCard.isBlocks
                                Layout.fillWidth: true
                                Layout.preferredHeight: Style.space(24)
                                fg: statsTab.fg
                                value: consistencyCard.cData.blockPreset
                                options: [
                                    { value: "ultradian", label: "Ultradian 90m", tip: "Ultradian Block (90m, 2m grace)" },
                                    { value: "deepWork", label: "Deep Work 50m", tip: "Deep Work Block (50m, 2m grace)" }
                                ]
                                onPicked: function(v) {
                                    if (statsTab.w) statsTab.w.setConsistencyConfig({ goalBlockPreset: v })
                                }
                            }

                            ValueStepper {
                                fg: statsTab.fg
                                surface: statsTab.surface
                                surfaceHover: statsTab.surfaceHover
                                hairline: statsTab.hairline
                                displayText: consistencyCard.isBlocks
                                    ? (consistencyCard.cData.targetBlocks + "x")
                                    : (consistencyCard.cData.targetHours.toFixed(1) + "h")
                                buttonSize: Style.space(24)
                                valueWidth: Style.space(consistencyCard.isBlocks ? 40 : 54)
                                onDecremented: {
                                    if (!statsTab.w) return
                                    if (consistencyCard.isBlocks) {
                                        statsTab.w.setConsistencyConfig({ goalTargetBlocks: consistencyCard.cData.targetBlocks - 1 })
                                    } else {
                                        statsTab.w.setConsistencyConfig({ goalTargetHours: consistencyCard.cData.targetHours - 0.5 })
                                    }
                                }
                                onIncremented: {
                                    if (!statsTab.w) return
                                    if (consistencyCard.isBlocks) {
                                        statsTab.w.setConsistencyConfig({ goalTargetBlocks: consistencyCard.cData.targetBlocks + 1 })
                                    } else {
                                        statsTab.w.setConsistencyConfig({ goalTargetHours: consistencyCard.cData.targetHours + 0.5 })
                                    }
                                }
                            }
                        }
                    }
                }

                // THIS WEEK + 7 Day Tiles
                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: Style.space(5)

                    RowLayout {
                        Layout.fillWidth: true

                        Text {
                            text: "THIS WEEK"
                            font.family: Style.font.family
                            font.pixelSize: Style.font.caption
                            font.bold: true
                            font.letterSpacing: 0.4
                            color: statsTab.dim
                        }

                        Item { Layout.fillWidth: true }

                        Text {
                            text: consistencyCard.cData.weekMetCount + " / " + consistencyCard.cData.weekRequiredCount + " Days ✓"
                            font.family: Style.font.family
                            font.pixelSize: Style.font.caption
                            font.bold: true
                            color: consistencyCard.cData.weekMetCount >= consistencyCard.cData.weekRequiredCount ? Commons.Color.accent : statsTab.fg
                        }
                    }

                    RowLayout {
                        Layout.fillWidth: true
                        spacing: Style.space(5)

                        Repeater {
                            model: consistencyCard.cData.weekDays

                            Rectangle {
                                id: dayTile
                                Layout.fillWidth: true
                                Layout.preferredWidth: 1
                                Layout.preferredHeight: Style.space(54)
                                radius: Style.space(7)
                                color: {
                                    if (modelData.met) return Qt.rgba(Commons.Color.accent.r, Commons.Color.accent.g, Commons.Color.accent.b, 0.22)
                                    if (modelData.isRestDay) return Qt.rgba(statsTab.fg.r, statsTab.fg.g, statsTab.fg.b, 0.02)
                                    return Qt.rgba(statsTab.fg.r, statsTab.fg.g, statsTab.fg.b, 0.04)
                                }
                                border.width: modelData.isToday ? 2 : (modelData.met ? 1.5 : 0)
                                border.color: modelData.met
                                    ? Commons.Color.accent
                                    : (modelData.isToday ? Qt.rgba(statsTab.fg.r, statsTab.fg.g, statsTab.fg.b, 0.85) : "transparent")

                                Canvas {
                                    anchors.fill: parent
                                    visible: modelData.isRestDay && !modelData.isToday && !modelData.met
                                    onWidthChanged: requestPaint()
                                    onHeightChanged: requestPaint()
                                    onPaint: {
                                        var ctx = getContext("2d")
                                        ctx.clearRect(0, 0, width, height)
                                        ctx.strokeStyle = Qt.rgba(statsTab.fg.r, statsTab.fg.g, statsTab.fg.b, 0.22)
                                        ctx.lineWidth = 1
                                        if (ctx.setLineDash) ctx.setLineDash([4, 3])
                                        var r = Style.space(7)
                                        var x = 0.5, y = 0.5, w = width - 1, h = height - 1
                                        ctx.beginPath()
                                        ctx.moveTo(x + r, y)
                                        ctx.lineTo(x + w - r, y)
                                        ctx.quadraticCurveTo(x + w, y, x + w, y + r)
                                        ctx.lineTo(x + w, y + h - r)
                                        ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h)
                                        ctx.lineTo(x + r, y + h)
                                        ctx.quadraticCurveTo(x, y + h, x, y + h - r)
                                        ctx.lineTo(x, y + r)
                                        ctx.quadraticCurveTo(x, y, x + r, y)
                                        ctx.closePath()
                                        ctx.stroke()
                                    }
                                }

                                Column {
                                    anchors.centerIn: parent
                                    spacing: Style.space(1)

                                    Text {
                                        anchors.horizontalCenter: parent.horizontalCenter
                                        text: modelData.label
                                        font.family: Style.font.family
                                        font.pixelSize: Style.font.caption * 0.92
                                        font.bold: modelData.isToday || modelData.met
                                        color: modelData.met
                                            ? Commons.Color.accent
                                            : (modelData.isToday ? statsTab.fg : (modelData.isRestDay ? statsTab.faint : statsTab.dim))
                                    }

                                    Text {
                                        anchors.horizontalCenter: parent.horizontalCenter
                                        text: modelData.statusText
                                        font.family: Style.font.family
                                        font.pixelSize: Style.font.caption
                                        font.bold: modelData.met || modelData.isToday
                                        color: modelData.met
                                            ? Commons.Color.accent
                                            : (modelData.isToday ? statsTab.fg : (modelData.isRestDay ? statsTab.faint : statsTab.dim))
                                    }

                                    Text {
                                        visible: !modelData.isRestDay
                                        anchors.horizontalCenter: parent.horizontalCenter
                                        text: modelData.bottomText
                                        font.family: Style.font.family
                                        font.pixelSize: Style.font.caption * 0.88
                                        font.bold: modelData.met
                                        color: modelData.met ? Commons.Color.accent : (modelData.isToday ? statsTab.dim : statsTab.faint)
                                    }
                                }

                                MouseArea {
                                    id: wkTileMouse
                                    anchors.fill: parent
                                    hoverEnabled: true
                                }

                                PanelToolTip {
                                    visible: wkTileMouse.containsMouse
                                    text: modelData.dateStr + " · " + Model.formatDurationHuman(modelData.seconds)
                                        + (consistencyCard.isBlocks ? (" (" + modelData.blocks + " Blocks)") : "")
                                        + (modelData.isRestDay ? " · Rest Day" : "")
                                }
                            }
                        }
                    }
                }

                // Footer Line: Goal Streak & 30d Hit Rate
                RowLayout {
                    Layout.fillWidth: true

                    Text {
                        text: "🔥 Goal Streak: " + consistencyCard.cData.goalStreak
                            + (consistencyCard.cData.goalStreak === 1 ? " Day" : " Days")
                        font.family: Style.font.family
                        font.pixelSize: Style.font.caption
                        font.bold: true
                        color: consistencyCard.cData.goalStreak > 0 ? statsTab.fg : statsTab.dim
                    }

                    Item { Layout.fillWidth: true }

                    Text {
                        text: "📊 30d Hit Rate: " + consistencyCard.cData.hitRate30 + "% (" + consistencyCard.cData.reqMet30 + "/" + consistencyCard.cData.reqTotal30 + ")"
                        font.family: Style.font.family
                        font.pixelSize: Style.font.caption
                        font.bold: true
                        color: consistencyCard.cData.hitRate30 >= 80 ? Commons.Color.accent : statsTab.fg
                    }
                }
            }
        }

        // =====================================================================
        // Central Analytics Filter Bar
        // =====================================================================
        RowLayout {
            Layout.fillWidth: true
            Layout.topMargin: Style.space(2)
            spacing: Style.space(8)

            SectionLabel {
                Layout.fillWidth: true
                fg: statsTab.fg
                text: "ANALYTICS"
            }

            Segmented {
                Layout.preferredWidth: Style.space(236)
                Layout.preferredHeight: Style.space(26)
                fg: statsTab.fg
                value: statsTab.panel.tagStatsScope
                options: [
                    { value: "today", label: "Today" },
                    { value: "week", label: "Week" },
                    { value: "month", label: "Month" },
                    { value: "all", label: "Total" }
                ]
                onPicked: function(v) {
                    statsTab.panel.hoveredSubjectTag = ""
                    statsTab.panel.tagStatsScope = v
                }
            }
        }

        // =====================================================================
        // 2. Hours by Subject Card (Side-by-Side Donut & Subject List)
        // =====================================================================
        Rectangle {
            id: subjectStatsArea
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: Style.space(184)
            radius: Style.space(12)
            color: statsTab.surface
            border.width: 1
            border.color: statsTab.hairline

            readonly property var hoveredItem: {
                var list = statsTab.panel.tagStatsData.tags || []
                for (var i = 0; i < list.length; i++) {
                    if (list[i].tag === statsTab.panel.hoveredSubjectTag) return list[i]
                }
                return null
            }

            ColumnLayout {
                anchors.fill: parent
                anchors.margins: Style.space(12)
                spacing: Style.space(8)

                SectionLabel {
                    Layout.fillWidth: true
                    fg: statsTab.fg
                    text: "HOURS BY SUBJECT"
                }

                Item {
                    Layout.fillWidth: true
                    Layout.fillHeight: true

                    RowLayout {
                        anchors.fill: parent
                        spacing: Style.space(16)
                        visible: (statsTab.panel.tagStatsData.tags ? statsTab.panel.tagStatsData.tags.length : 0) > 0

                        // Left: Donut Chart
                        Item {
                            id: donutContainer
                            Layout.preferredWidth: Style.space(132)
                            Layout.preferredHeight: Style.space(132)
                            Layout.alignment: Qt.AlignVCenter
                            readonly property real ringWidth: Style.space(16)
                            readonly property real hoverRingWidth: Style.space(19)

                            Canvas {
                                id: donutCanvas
                                anchors.fill: parent
                                antialiasing: true

                                readonly property var tagsModel: statsTab.panel.tagStatsData.tags || []
                                readonly property int grandTotal: statsTab.panel.tagStatsData.grandTotalSeconds || 0
                                readonly property string hoveredTag: statsTab.panel.hoveredSubjectTag
                                readonly property var customColors: statsTab.w ? statsTab.w.tagColors : null

                                onTagsModelChanged: requestPaint()
                                onGrandTotalChanged: requestPaint()
                                onHoveredTagChanged: requestPaint()
                                onCustomColorsChanged: requestPaint()
                                onWidthChanged: requestPaint()
                                onHeightChanged: requestPaint()

                                onPaint: {
                                    var ctx = getContext("2d")
                                    ctx.clearRect(0, 0, width, height)

                                    var list = tagsModel
                                    var total = grandTotal
                                    if (!list || list.length === 0 || total <= 0) return

                                    var cx = width / 2
                                    var cy = height / 2
                                    var ringW = donutContainer.ringWidth
                                    var hoverRingW = donutContainer.hoverRingWidth
                                    var baseRadius = Math.min(cx, cy) - hoverRingW / 2 - Style.space(2)

                                    var startAngle = -Math.PI / 2
                                    var gap = list.length > 1 ? 0.03 : 0

                                    for (var i = 0; i < list.length; i++) {
                                        var item = list[i]
                                        var fraction = item.totalSeconds / total
                                        var sweep = fraction * Math.PI * 2
                                        if (sweep <= 0) continue

                                        var isHov = (hoveredTag === item.tag)
                                        var isDimmed = (hoveredTag !== "" && !isHov)
                                        var colHex = String(statsTab.panel.colorForTag(item.tag))

                                        var actualGap = sweep > gap * 1.5 ? gap : 0
                                        var a0 = startAngle + actualGap / 2
                                        var a1 = startAngle + sweep - actualGap / 2

                                        ctx.beginPath()
                                        ctx.arc(cx, cy, baseRadius, a0, a1, false)
                                        ctx.lineWidth = isHov ? hoverRingW : ringW
                                        ctx.strokeStyle = colHex
                                        ctx.globalAlpha = isDimmed ? 0.35 : 1.0
                                        ctx.stroke()

                                        startAngle += sweep
                                    }
                                    ctx.globalAlpha = 1.0
                                }
                            }

                            Column {
                                anchors.centerIn: parent
                                width: Style.space(86)
                                spacing: Style.space(1)

                                Text {
                                    width: parent.width
                                    horizontalAlignment: Text.AlignHCenter
                                    elide: Text.ElideRight
                                    textFormat: Text.PlainText
                                    text: subjectStatsArea.hoveredItem
                                        ? subjectStatsArea.hoveredItem.hoursDec
                                        : statsTab.panel.tagStatsData.grandTotalHours
                                    font.family: Style.font.family
                                    font.pixelSize: Style.font.body
                                    font.bold: true
                                    color: statsTab.fg
                                }

                                Text {
                                    width: parent.width
                                    horizontalAlignment: Text.AlignHCenter
                                    elide: Text.ElideRight
                                    textFormat: Text.PlainText
                                    text: subjectStatsArea.hoveredItem
                                        ? subjectStatsArea.hoveredItem.tag
                                        : (statsTab.panel.tagStatsScope === "today" ? "Today" : (statsTab.panel.tagStatsScope === "week" ? "7 Days" : (statsTab.panel.tagStatsScope === "month" ? "30 Days" : "Total")))
                                    font.family: Style.font.family
                                    font.pixelSize: Style.font.caption
                                    font.bold: Boolean(subjectStatsArea.hoveredItem)
                                    font.strikeout: {
                                        const _deps = statsTab.panel.listedTags
                                        return Boolean(subjectStatsArea.hoveredItem && _deps && !statsTab.panel.isTagListed(subjectStatsArea.hoveredItem.tag))
                                    }
                                    color: subjectStatsArea.hoveredItem
                                        ? statsTab.panel.colorForTag(subjectStatsArea.hoveredItem.tag)
                                        : statsTab.dim
                                }
                            }

                            MouseArea {
                                id: donutMouse
                                anchors.fill: parent
                                hoverEnabled: true
                                cursorShape: statsTab.panel.hoveredSubjectTag !== "" ? Qt.PointingHandCursor : Qt.ArrowCursor

                                function tagAtPos(mx, my) {
                                    var list = statsTab.panel.tagStatsData.tags || []
                                    var total = statsTab.panel.tagStatsData.grandTotalSeconds || 0
                                    if (!list.length || total <= 0) return ""
                                    var cx = width / 2
                                    var cy = height / 2
                                    var dx = mx - cx
                                    var dy = my - cy
                                    var dist = Math.sqrt(dx * dx + dy * dy)
                                    var ringW = donutContainer.hoverRingWidth
                                    var baseRadius = Math.min(cx, cy) - ringW / 2 - Style.space(2)
                                    if (dist < baseRadius - ringW * 0.75 || dist > baseRadius + ringW * 0.75) {
                                        return ""
                                    }
                                    var angle = Math.atan2(dy, dx) - (-Math.PI / 2)
                                    if (angle < 0) angle += Math.PI * 2
                                    var targetFrac = angle / (Math.PI * 2)
                                    var acc = 0
                                    for (var i = 0; i < list.length; i++) {
                                        var frac = list[i].totalSeconds / total
                                        if (targetFrac >= acc && targetFrac <= acc + frac) {
                                            return list[i].tag
                                        }
                                        acc += frac
                                    }
                                    return ""
                                }

                                onPositionChanged: function(mouse) {
                                    statsTab.panel.hoveredSubjectTag = tagAtPos(mouse.x, mouse.y)
                                }
                                onExited: statsTab.panel.hoveredSubjectTag = ""
                                onClicked: function(mouse) {
                                    var t = tagAtPos(mouse.x, mouse.y)
                                    if (t === "" || !statsTab.w) return
                                    if (statsTab.panel.isTagListed(t)) statsTab.w.addTag(t)
                                    else statsTab.w.recoverTag(t)
                                }
                            }
                        }

                        // Right: Subject Breakdown Legend List
                        ListView {
                            id: tagList
                            Layout.fillWidth: true
                            Layout.fillHeight: true
                            readonly property real contentH: count * Style.space(28) + Math.max(0, count - 1) * spacing
                            topMargin: Math.max(0, (height - contentH) / 2)
                            clip: true
                            spacing: Style.space(3)
                            boundsBehavior: Flickable.StopAtBounds
                            model: statsTab.panel.tagStatsData.tags
                            ScrollBar.vertical: ScrollBar { policy: ScrollBar.AsNeeded }

                            delegate: Rectangle {
                                readonly property color tagCol: statsTab.panel.colorForTag(modelData.tag)
                                readonly property bool isActive: String(modelData.tag).toLowerCase() === String(statsTab.panel.activeTag).toLowerCase()
                                readonly property bool isHov: statsTab.panel.hoveredSubjectTag === modelData.tag
                                readonly property bool isListed: {
                                    const _deps = statsTab.panel.listedTags
                                    return Boolean(_deps && statsTab.panel.isTagListed(modelData.tag))
                                }
                                width: tagList.width
                                height: Style.space(28)
                                radius: Style.space(6)
                                color: (tagRowMouse.containsMouse || isHov)
                                    ? statsTab.surfaceHover
                                    : (isActive ? Qt.rgba(tagCol.r, tagCol.g, tagCol.b, 0.10) : "transparent")
                                border.width: isActive ? 1 : 0
                                border.color: Qt.rgba(tagCol.r, tagCol.g, tagCol.b, 0.45)

                                RowLayout {
                                    anchors.fill: parent
                                    anchors.leftMargin: Style.space(8)
                                    anchors.rightMargin: Style.space(8)
                                    spacing: Style.space(8)

                                    Rectangle {
                                        Layout.preferredWidth: Style.space(8)
                                        Layout.preferredHeight: Style.space(8)
                                        radius: Style.space(4)
                                        color: tagCol
                                    }
                                    Text {
                                        Layout.fillWidth: true
                                        elide: Text.ElideRight
                                        textFormat: Text.PlainText
                                        text: modelData.tag
                                        font.family: Style.font.family
                                        font.pixelSize: Style.font.bodySmall
                                        font.bold: isActive || isHov
                                        font.strikeout: !isListed
                                        color: isListed ? statsTab.fg : statsTab.dim
                                    }
                                    Text {
                                        text: modelData.hoursDec
                                        font.family: Style.font.family
                                        font.pixelSize: Style.font.bodySmall
                                        font.bold: true
                                        color: statsTab.fg
                                    }
                                    Text {
                                        Layout.preferredWidth: Style.space(34)
                                        horizontalAlignment: Text.AlignRight
                                        text: modelData.percent + "%"
                                        font.family: Style.font.family
                                        font.pixelSize: Style.font.bodySmall
                                        color: statsTab.dim
                                    }
                                }

                                MouseArea {
                                    id: tagRowMouse
                                    anchors.fill: parent
                                    hoverEnabled: true
                                    cursorShape: Qt.PointingHandCursor
                                    onEntered: statsTab.panel.hoveredSubjectTag = modelData.tag
                                    onExited: if (statsTab.panel.hoveredSubjectTag === modelData.tag) statsTab.panel.hoveredSubjectTag = ""
                                    onClicked: {
                                        if (!statsTab.w) return
                                        if (isListed) statsTab.w.addTag(modelData.tag)
                                        else statsTab.w.recoverTag(modelData.tag)
                                    }
                                }

                                PanelToolTip {
                                    visible: tagRowMouse.containsMouse
                                    text: modelData.sessionCount + " Sessions · " + modelData.formatted
                                        + (isListed ? " · Click: set as active subject" : " · Click: recover archived subject")
                                }
                            }
                        }
                    }

                    Text {
                        anchors.centerIn: parent
                        visible: (statsTab.panel.tagStatsData.tags ? statsTab.panel.tagStatsData.tags.length : 0) === 0
                        text: (!statsTab.w || statsTab.w.history.length === 0)
                            ? "No study activity yet"
                            : "No sessions logged for " + (statsTab.panel.tagStatsScope === "today" ? "Today" : (statsTab.panel.tagStatsScope === "week" ? "the last 7 days" : (statsTab.panel.tagStatsScope === "month" ? "the last 30 days" : "Total")))
                        font.family: Style.font.family
                        font.pixelSize: Style.font.bodySmall
                        color: statsTab.dim
                    }
                }
            }
        }

        // =====================================================================
        // 3. Session Depth & Quality Card
        // =====================================================================
        Rectangle {
            id: qualityCard
            Layout.fillWidth: true
            Layout.preferredHeight: qualityCol.implicitHeight + Style.space(24)
            radius: Style.space(12)
            color: statsTab.surface
            border.width: 1
            border.color: statsTab.hairline

            readonly property var qData: statsTab.panel.sessionQualityData
            readonly property color deepCol: Commons.Color.accent
            readonly property color focusedCol: Qt.rgba(Commons.Color.accent.r, Commons.Color.accent.g, Commons.Color.accent.b, 0.50)
            readonly property color shallowCol: Qt.rgba(statsTab.fg.r, statsTab.fg.g, statsTab.fg.b, 0.22)

            ColumnLayout {
                id: qualityCol
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.top: parent.top
                anchors.margins: Style.space(12)
                spacing: Style.space(8)

                RowLayout {
                    Layout.fillWidth: true
                    spacing: Style.space(6)

                    SectionLabel {
                        Layout.fillWidth: true
                        fg: statsTab.fg
                        text: "SESSION DEPTH & QUALITY"
                    }

                    Text {
                        text: qualityCard.qData.totalCount > 0
                            ? ("Deep Work: " + qualityCard.qData.deepPct + "%")
                            : "No sessions"
                        font.family: Style.font.family
                        font.pixelSize: Style.font.caption
                        font.bold: true
                        color: qualityCard.qData.deepPct >= 50 ? Commons.Color.accent : statsTab.dim
                    }
                }

                Rectangle {
                    Layout.fillWidth: true
                    Layout.preferredHeight: Style.space(8)
                    radius: Style.space(4)
                    color: Qt.rgba(statsTab.fg.r, statsTab.fg.g, statsTab.fg.b, 0.06)
                    clip: true

                    Row {
                        id: depthBarRow
                        anchors.fill: parent
                        spacing: Style.space(2)
                        visible: qualityCard.qData.totalSeconds > 0
                        readonly property int activeCount: (qualityCard.qData.deepRatio > 0 ? 1 : 0)
                            + (qualityCard.qData.focusedRatio > 0 ? 1 : 0)
                            + (qualityCard.qData.shallowRatio > 0 ? 1 : 0)
                        readonly property real usableWidth: Math.max(0, width - spacing * Math.max(0, activeCount - 1))

                        Rectangle {
                            width: depthBarRow.usableWidth * qualityCard.qData.deepRatio
                            height: parent.height
                            radius: height / 2
                            color: qualityCard.deepCol
                            visible: qualityCard.qData.deepRatio > 0
                        }
                        Rectangle {
                            width: depthBarRow.usableWidth * qualityCard.qData.focusedRatio
                            height: parent.height
                            radius: height / 2
                            color: qualityCard.focusedCol
                            visible: qualityCard.qData.focusedRatio > 0
                        }
                        Rectangle {
                            width: depthBarRow.usableWidth * qualityCard.qData.shallowRatio
                            height: parent.height
                            radius: height / 2
                            color: qualityCard.shallowCol
                            visible: qualityCard.qData.shallowRatio > 0
                        }
                    }
                }

                RowLayout {
                    Layout.fillWidth: true
                    spacing: Style.space(6)

                    Repeater {
                        model: qualityCard.qData.tiers

                        Rectangle {
                            readonly property bool isDeep: modelData.key === "deep"
                            readonly property bool isFocused: modelData.key === "focused"
                            Layout.fillWidth: true
                            Layout.preferredWidth: 1
                            Layout.preferredHeight: Style.space(56)
                            radius: Style.space(8)
                            color: Qt.rgba(statsTab.fg.r, statsTab.fg.g, statsTab.fg.b, 0.04)
                            border.width: isDeep && modelData.seconds > 0 ? 1.5 : 1
                            border.color: isDeep && modelData.seconds > 0
                                ? Commons.Color.accent
                                : statsTab.hairline

                            Column {
                                anchors.centerIn: parent
                                spacing: Style.space(2)

                                Row {
                                    anchors.horizontalCenter: parent.horizontalCenter
                                    spacing: Style.space(4)

                                    Rectangle {
                                        anchors.verticalCenter: parent.verticalCenter
                                        width: Style.space(7)
                                        height: width
                                        radius: width / 2
                                        color: isDeep ? qualityCard.deepCol : (isFocused ? qualityCard.focusedCol : qualityCard.shallowCol)
                                    }

                                    Text {
                                        text: modelData.label + " (" + modelData.subLabel + ")"
                                        font.family: Style.font.family
                                        font.pixelSize: Style.font.caption * 0.90
                                        font.bold: true
                                        color: Qt.rgba(statsTab.fg.r, statsTab.fg.g, statsTab.fg.b, 0.85)
                                    }
                                }

                                Text {
                                    anchors.horizontalCenter: parent.horizontalCenter
                                    text: modelData.hoursText + " · " + modelData.percent + "%"
                                    font.family: Style.font.family
                                    font.pixelSize: Style.font.bodySmall
                                    font.bold: true
                                    color: statsTab.fg
                                }

                                Text {
                                    anchors.horizontalCenter: parent.horizontalCenter
                                    text: modelData.count + (modelData.count === 1 ? " session" : " sessions")
                                    font.family: Style.font.family
                                    font.pixelSize: Style.font.caption * 0.86
                                    color: Qt.rgba(statsTab.fg.r, statsTab.fg.g, statsTab.fg.b, 0.55)
                                }
                            }

                            MouseArea {
                                id: qTierMouse
                                anchors.fill: parent
                                hoverEnabled: true
                            }

                            PanelToolTip {
                                visible: qTierMouse.containsMouse
                                text: modelData.label + " (" + modelData.subLabel + ") · "
                                    + Model.formatDurationHuman(modelData.seconds) + " across "
                                    + modelData.count + (modelData.count === 1 ? " session" : " sessions")
                            }
                        }
                    }
                }
            }
        }
    }
}
