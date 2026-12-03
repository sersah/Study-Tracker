import QtQuick
import qs.Commons
import qs.Commons as Commons

// Shared compact − / value / + stepper control.
Row {
    id: vStepper
    property string displayText: ""
    property real buttonSize: Style.space(26)
    property real valueWidth: Style.space(58)
    property color fg: Commons.Color.foreground
    property color surface: Qt.rgba(fg.r, fg.g, fg.b, 0.05)
    property color surfaceHover: Qt.rgba(fg.r, fg.g, fg.b, 0.09)
    property color hairline: Qt.rgba(fg.r, fg.g, fg.b, 0.10)
    signal decremented()
    signal incremented()

    spacing: Style.space(4)

    Rectangle {
        width: vStepper.buttonSize
        height: vStepper.buttonSize
        radius: Style.space(5)
        color: stepMinusMouse.containsMouse ? vStepper.surfaceHover : vStepper.surface
        border.width: 1
        border.color: vStepper.hairline

        Text {
            anchors.centerIn: parent
            text: "−"
            font.family: Style.font.family
            font.pixelSize: Style.font.bodySmall
            font.bold: true
            color: vStepper.fg
        }

        MouseArea {
            id: stepMinusMouse
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: vStepper.decremented()
        }
    }

    Rectangle {
        width: vStepper.valueWidth
        height: vStepper.buttonSize
        radius: Style.space(5)
        color: vStepper.surface
        border.width: 1
        border.color: vStepper.hairline

        Text {
            anchors.centerIn: parent
            text: vStepper.displayText
            font.family: Style.font.family
            font.pixelSize: Style.font.bodySmall
            font.bold: true
            color: Commons.Color.accent
        }
    }

    Rectangle {
        width: vStepper.buttonSize
        height: vStepper.buttonSize
        radius: Style.space(5)
        color: stepPlusMouse.containsMouse ? vStepper.surfaceHover : vStepper.surface
        border.width: 1
        border.color: vStepper.hairline

        Text {
            anchors.centerIn: parent
            text: "+"
            font.family: Style.font.family
            font.pixelSize: Style.font.bodySmall
            font.bold: true
            color: vStepper.fg
        }

        MouseArea {
            id: stepPlusMouse
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: vStepper.incremented()
        }
    }
}
