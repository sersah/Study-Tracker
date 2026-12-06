import QtQuick
import qs.Commons
import qs.Commons as Commons
import qs.Ui

// Equal-width segmented control used in Panel.qml and StatsTab.qml.
Rectangle {
    id: seg
    property var options: []        // [{ value, label, icon?, tip? }]
    property string value: ""
    property color fg: Commons.Color.foreground
    property real fontSize: Style.font.bodySmall
    signal picked(string value)

    implicitHeight: Style.space(30)
    radius: Style.space(8)
    color: Qt.rgba(fg.r, fg.g, fg.b, 0.06)

    Row {
        anchors.fill: parent
        anchors.margins: Style.space(2)

        Repeater {
            model: seg.options

            Rectangle {
                readonly property bool sel: modelData.value === seg.value
                width: (seg.width - Style.space(4)) / Math.max(1, seg.options.length)
                height: parent.height
                radius: Style.space(6)
                color: sel
                    ? Qt.rgba(Commons.Color.accent.r, Commons.Color.accent.g, Commons.Color.accent.b, 0.20)
                    : (segMouse.containsMouse ? Qt.rgba(seg.fg.r, seg.fg.g, seg.fg.b, 0.06) : "transparent")
                border.width: sel ? 1 : 0
                border.color: Qt.rgba(Commons.Color.accent.r, Commons.Color.accent.g, Commons.Color.accent.b, 0.55)

                Behavior on color { ColorAnimation { duration: Style.duration(120) } }

                Text {
                    anchors.centerIn: parent
                    width: parent.width - Style.space(8)
                    horizontalAlignment: Text.AlignHCenter
                    elide: Text.ElideRight
                    text: (modelData.icon ? modelData.icon + "  " : "") + modelData.label
                    font.family: Style.font.family
                    font.pixelSize: seg.fontSize
                    font.bold: parent.sel
                    color: parent.sel ? Commons.Color.accent : Qt.darker(seg.fg, 1.35)
                }

                MouseArea {
                    id: segMouse
                    anchors.fill: parent
                    hoverEnabled: true
                    cursorShape: Qt.PointingHandCursor
                    onClicked: seg.picked(modelData.value)
                }

                PanelToolTip {
                    visible: segMouse.containsMouse && Boolean(modelData.tip && modelData.tip.length > 0)
                    text: modelData.tip || ""
                }
            }
        }
    }
}
