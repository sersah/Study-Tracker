import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Model.js" as Model

// Floating Subject Menu overlay with search/create input, subject list, and ColorPicker.
Item {
    id: tagMenuOverlay
    required property var panel

    readonly property bool inputFocused: tagInput.activeFocus || colorPaletteCard.hexFocused
    readonly property real menuWidth: tagMenu.width

    function focusInput() { tagInput.forceActiveFocus() }
    function clearInput() { tagInput.text = "" }
    function syncColorPicker() { colorPaletteCard.syncFromTarget() }
    function getPaletteHeight() {
        return colorPaletteCard.implicitHeight > 0 ? colorPaletteCard.implicitHeight : Style.space(200)
    }
    function mapToMenu(item) {
        return item.mapToItem(tagMenu, 0, 0)
    }
    function submitNewTag() {
        var t = tagInput.text.trim()
        if (panel && panel.w && t.length > 0) panel.w.addTag(t, panel.newTagColor)
        if (panel) panel.closeTagMenu()
    }

    anchors.fill: parent
    z: 50
    visible: tagMenu.visible || panel.tagMenuOpen

    MouseArea {
        anchors.fill: parent
        visible: panel.tagMenuOpen
        onClicked: panel.closeTagMenu()
    }

    Rectangle {
        id: tagMenu
        z: 51
        x: panel.tagMenuX
        y: panel.tagMenuY
        width: Style.space(290)
        height: Math.max(
            tagMenuCol.implicitHeight + Style.space(16),
            panel.activeColorTarget.length > 0
                ? (panel.paletteTargetY + tagMenuOverlay.getPaletteHeight() + Style.space(12))
                : 0
        )
        Behavior on height { NumberAnimation { duration: Style.duration(160); easing.type: Easing.OutCubic } }
        radius: Style.space(10)
        color: Commons.Color.popups.background
        border.width: 1
        border.color: Qt.rgba(panel.fg.r, panel.fg.g, panel.fg.b, 0.18)
        visible: opacity > 0
        opacity: panel.tagMenuOpen ? 1 : 0
        Behavior on opacity { NumberAnimation { duration: Style.duration(120) } }

        // Do not propagate clicks inside menu to backdrop
        MouseArea { anchors.fill: parent }

        Column {
            id: tagMenuCol
            anchors.top: parent.top
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.margins: Style.space(8)
            spacing: Style.space(6)

            // Input on top: color preview + type -> create new subject
            RowLayout {
                id: tagInputRow
                width: parent.width
                spacing: Style.space(6)

                Rectangle {
                    id: newTagColorBtn
                    Layout.preferredWidth: Style.space(30)
                    Layout.preferredHeight: Style.space(30)
                    radius: Style.space(15)
                    readonly property color previewCol: panel.newTagColor.length > 0
                        ? panel.newTagColor
                        : (tagInput.text.trim().length > 0 ? Model.tagColor(tagInput.text.trim(), panel.w ? panel.w.tagColors : null) : Commons.Color.accent)
                    color: previewCol
                    border.width: panel.activeColorTarget === "__new__" ? 2 : 1
                    border.color: panel.activeColorTarget === "__new__" ? panel.fg : Qt.rgba(0, 0, 0, 0.25)

                    Text {
                        anchors.centerIn: parent
                        visible: panel.newTagColor.length === 0 && tagInput.text.trim().length === 0
                        text: "󰏘"
                        font.family: Style.font.family
                        font.pixelSize: Style.font.iconLarge
                        color: "#ffffff"
                    }

                    MouseArea {
                        id: newTagColorMouse
                        anchors.fill: parent
                        hoverEnabled: true
                        cursorShape: Qt.PointingHandCursor
                        onClicked: panel.openColorPaletteForTag("__new__", newTagColorBtn)
                    }

                    PanelToolTip {
                        visible: newTagColorMouse.containsMouse
                        text: panel.newTagColor.length > 0 ? ("Selected color: " + panel.newTagColor) : "Choose color (optional)"
                    }
                }

                BoundedTextField {
                    id: tagInput
                    Layout.fillWidth: true
                    Layout.preferredHeight: Style.space(30)
                    foreground: panel.fg
                    placeholderText: "New Subject…"
                    font.family: Style.font.family
                    font.pixelSize: Style.font.body
                    maximumLength: 24
                    onAccepted: tagMenuOverlay.submitNewTag()
                    Keys.onEscapePressed: function(event) {
                        event.accepted = true
                        if (panel.activeColorTarget.length > 0) colorPaletteCard.cancelAndClose()
                        else panel.closeTagMenu()
                    }
                }

                Rectangle {
                    Layout.preferredWidth: Style.space(30)
                    Layout.preferredHeight: Style.space(30)
                    radius: Style.space(6)
                    readonly property bool can: tagInput.text.trim().length > 0
                    color: can ? Commons.Color.accent : panel.surface
                    Text {
                        anchors.centerIn: parent
                        text: "󰐕"
                        font.family: Style.font.family
                        font.pixelSize: Style.font.icon
                        color: parent.can ? Commons.Color.popups.background : panel.dim
                    }
                    MouseArea {
                        anchors.fill: parent
                        cursorShape: Qt.PointingHandCursor
                        onClicked: tagMenuOverlay.submitNewTag()
                    }
                }
            }

            Rectangle {
                width: parent.width
                height: 1
                color: panel.hairline
            }

            // Filtered list of existing subjects
            ListView {
                id: tagMenuList
                readonly property var filtered: {
                    var all = panel.w ? panel.w.recentTags : []
                    var q = tagInput.text.trim().toLowerCase()
                    if (q.length === 0) return all
                    return all.filter(function(t) { return t.toLowerCase().indexOf(q) !== -1 })
                }
                readonly property real rowH: Style.space(38)
                width: parent.width
                height: Math.max(rowH, Math.min(filtered.length, 6) * (rowH + spacing))
                implicitHeight: height
                spacing: Style.space(2)
                clip: true
                boundsBehavior: Flickable.StopAtBounds
                model: filtered
                ScrollBar.vertical: ScrollBar { policy: ScrollBar.AsNeeded }

                delegate: Rectangle {
                    id: tagRowItem
                    readonly property bool sel: String(modelData).toLowerCase() === String(panel.activeTag).toLowerCase()
                    readonly property color tagCol: panel.colorForTag(modelData)
                    readonly property bool isColorTarget: panel.activeColorTarget === modelData
                    readonly property bool isHovered: rowHover.hovered || rowMouse.containsMouse || dotMouse.containsMouse || palIconMouse.containsMouse || trashMouse.containsMouse
                    width: tagMenuList.width
                    height: tagMenuList.rowH
                    radius: Style.space(6)
                    color: isColorTarget
                        ? Qt.rgba(Commons.Color.accent.r, Commons.Color.accent.g, Commons.Color.accent.b, 0.22)
                        : (sel ? Qt.rgba(tagCol.r, tagCol.g, tagCol.b, 0.18)
                               : (tagRowItem.isHovered ? panel.surfaceHover : "transparent"))

                    HoverHandler {
                        id: rowHover
                    }

                    MouseArea {
                        id: rowMouse
                        anchors.fill: parent
                        hoverEnabled: true
                        cursorShape: Qt.PointingHandCursor
                        onClicked: {
                            if (panel.w) panel.w.addTag(modelData)
                            panel.closeTagMenu()
                        }
                    }

                    RowLayout {
                        anchors.fill: parent
                        anchors.leftMargin: Style.space(8)
                        anchors.rightMargin: Style.space(6)
                        spacing: Style.space(6)

                        Rectangle {
                            id: tagDotBtn
                            Layout.preferredWidth: Style.space(12)
                            Layout.preferredHeight: Style.space(12)
                            radius: Style.space(6)
                            color: tagCol
                            border.width: isColorTarget ? 2 : (dotMouse.containsMouse ? 1.5 : 1)
                            border.color: isColorTarget ? Commons.Color.accent : (dotMouse.containsMouse ? panel.fg : Qt.rgba(0, 0, 0, 0.2))

                            MouseArea {
                                id: dotMouse
                                anchors.fill: parent
                                anchors.margins: -Style.space(4)
                                hoverEnabled: true
                                cursorShape: Qt.PointingHandCursor
                                onClicked: panel.openColorPaletteForTag(modelData, tagRowItem)
                            }

                            PanelToolTip {
                                visible: dotMouse.containsMouse
                                text: "Customize color for “" + modelData + "”"
                            }
                        }

                        Text {
                            Layout.fillWidth: true
                            elide: Text.ElideRight
                            textFormat: Text.PlainText
                            text: modelData
                            font.family: Style.font.family
                            font.pixelSize: Style.font.body
                            font.bold: sel
                            color: panel.fg
                        }

                        Text {
                            id: tagPalIcon
                            Layout.rightMargin: Style.space(2)
                            visible: isColorTarget || tagRowItem.isHovered
                            text: "󰏘"
                            font.family: Style.font.family
                            font.pixelSize: Style.font.body * 1.25
                            color: isColorTarget ? Commons.Color.accent : (palIconMouse.containsMouse ? Commons.Color.accent : panel.dim)

                            MouseArea {
                                id: palIconMouse
                                anchors.fill: parent
                                anchors.margins: -Style.space(4)
                                hoverEnabled: true
                                cursorShape: Qt.PointingHandCursor
                                onClicked: panel.openColorPaletteForTag(modelData, tagRowItem)
                            }

                            PanelToolTip {
                                visible: palIconMouse.containsMouse
                                text: "Customize color"
                            }
                        }

                        Text {
                            visible: sel && !tagRowItem.isHovered && !isColorTarget
                            text: "󰄬"
                            font.family: Style.font.family
                            font.pixelSize: Style.font.body * 1.25
                            color: tagCol
                        }

                        Text {
                            visible: tagRowItem.isHovered
                            text: "󰀼"
                            font.family: Style.font.family
                            font.pixelSize: Style.font.body * 1.25
                            color: trashMouse.containsMouse ? Commons.Color.accent : panel.dim

                            MouseArea {
                                id: trashMouse
                                anchors.fill: parent
                                anchors.margins: -Style.space(4)
                                hoverEnabled: true
                                cursorShape: Qt.PointingHandCursor
                                onClicked: if (panel.w) {
                                    if (panel.activeColorTarget === modelData) panel.activeColorTarget = ""
                                    panel.w.removeTag(modelData)
                                }
                            }

                            PanelToolTip {
                                visible: trashMouse.containsMouse
                                text: "Archive subject"
                            }
                        }
                    }
                }

                Text {
                    anchors.centerIn: parent
                    visible: tagMenuList.count === 0
                    textFormat: Text.PlainText
                    text: "Enter → create \"" + tagInput.text.trim() + "\""
                    width: parent.width
                    horizontalAlignment: Text.AlignHCenter
                    elide: Text.ElideRight
                    font.family: Style.font.family
                    font.pixelSize: Style.font.bodySmall
                    color: panel.dim
                }
            }
        }

        ColorPicker {
            id: colorPaletteCard
            panel: tagMenuOverlay.panel
            z: 60
            x: Style.space(8)
            width: parent.width - Style.space(16)
            y: panel.paletteTargetY
        }
    }
}
