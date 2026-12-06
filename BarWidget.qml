import QtQuick
import qs.Commons
import qs.Ui as Ui
import "."
import "Model.js" as Model

// Thin per-monitor bar widget view; all shared timer, history, settings, and
// data.json persistence live in StudyTrackerStore (singleton).
Ui.BarWidget {
    id: root
    moduleName: "io.github.sersah.study-tracker"

    // Delegated reactive state from StudyTrackerStore
    readonly property string activeMode: StudyTrackerStore.activeMode
    readonly property string pomodoroPhase: StudyTrackerStore.pomodoroPhase
    readonly property int pomodoroWorkDuration: StudyTrackerStore.pomodoroWorkDuration
    readonly property int pomodoroShortBreakDuration: StudyTrackerStore.pomodoroShortBreakDuration
    readonly property int pomodoroLongBreakDuration: StudyTrackerStore.pomodoroLongBreakDuration
    readonly property int pomodoroCyclesTarget: StudyTrackerStore.pomodoroCyclesTarget
    readonly property int pomodoroCyclesCompleted: StudyTrackerStore.pomodoroCyclesCompleted

    readonly property string activeTag: StudyTrackerStore.activeTag
    readonly property var recentTags: StudyTrackerStore.recentTags
    readonly property var tagColors: StudyTrackerStore.tagColors

    readonly property string goalMode: StudyTrackerStore.goalMode
    readonly property real goalTargetHours: StudyTrackerStore.goalTargetHours
    readonly property int goalTargetBlocks: StudyTrackerStore.goalTargetBlocks
    readonly property string goalBlockPreset: StudyTrackerStore.goalBlockPreset
    readonly property bool goalWeekendsEnabled: StudyTrackerStore.goalWeekendsEnabled

    readonly property int remainingSeconds: StudyTrackerStore.remainingSeconds
    readonly property int elapsedSeconds: StudyTrackerStore.elapsedSeconds
    readonly property int sessionDuration: StudyTrackerStore.sessionDuration
    readonly property string sessionClientId: StudyTrackerStore.sessionClientId
    readonly property bool isRunning: StudyTrackerStore.isRunning

    readonly property bool alarmSoundEnabled: StudyTrackerStore.alarmSoundEnabled
    readonly property bool stickyAlertsEnabled: StudyTrackerStore.stickyAlertsEnabled
    readonly property string finishedAlertPhase: StudyTrackerStore.finishedAlertPhase
    readonly property double finishedAlertAtMs: StudyTrackerStore.finishedAlertAtMs
    readonly property int finishedOvertimeSeconds: StudyTrackerStore.finishedOvertimeSeconds
    readonly property bool showingFinishedAlert: StudyTrackerStore.showingFinishedAlert
    readonly property bool isStudySession: StudyTrackerStore.isStudySession

    readonly property var history: StudyTrackerStore.history
    readonly property bool storageReady: StudyTrackerStore.storageReady
    readonly property string displayTime: StudyTrackerStore.displayTime
    readonly property string finishedAlertText: StudyTrackerStore.finishedAlertText

    readonly property bool opened: panelLoader.item ? panelLoader.item.opened === true : false
    readonly property bool popoutSwitchClosing: panelLoader.item ? panelLoader.item.popoutSwitchClosing === true : false

    function open() { if (panelLoader.item) panelLoader.item.open() }
    function close() { if (panelLoader.item) panelLoader.item.close() }
    function toggle() { if (panelLoader.item) panelLoader.item.toggle() }
    function closeForPopoutSwitch() { if (panelLoader.item) panelLoader.item.closeForPopoutSwitch() }

    function injectPanel() {
        if (!panelLoader.item) return
        panelLoader.item.bar = root.bar
        panelLoader.item.anchorItem = button
        panelLoader.item.hostWidget = root
        panelLoader.item.rootWidget = root
    }

    // Delegated actions for Panel, StatsTab, TagMenu, and ColorPicker
    function saveToDisk(callback) { StudyTrackerStore.saveToDisk(callback) }
    function setConsistencyConfig(updates) { StudyTrackerStore.setConsistencyConfig(updates) }
    function setAlertConfig(updates) { StudyTrackerStore.setAlertConfig(updates) }
    function clearFinishedAlert() { StudyTrackerStore.clearFinishedAlert() }
    function handlePomodoroFinished() { StudyTrackerStore.handlePomodoroFinished() }
    function saveSessionRecord(skipSave) { return StudyTrackerStore.saveSessionRecord(skipSave) }
    function phaseDuration(phase) { return StudyTrackerStore.phaseDuration(phase) }
    function flushSession() { StudyTrackerStore.flushSession() }
    function resetTimer() { StudyTrackerStore.resetTimer() }
    function toggleRunning() { StudyTrackerStore.toggleRunning() }
    function setMode(mode) { StudyTrackerStore.setMode(mode) }
    function setPomodoroDuration(phase, seconds) { StudyTrackerStore.setPomodoroDuration(phase, seconds) }
    function setPomodoroPreset(workMin, shortBreakMin, longBreakMin) { StudyTrackerStore.setPomodoroPreset(workMin, shortBreakMin, longBreakMin) }
    function addTag(tag, customColor) { StudyTrackerStore.addTag(tag, customColor) }
    function setTagColor(tag, colorHex, skipSave) { StudyTrackerStore.setTagColor(tag, colorHex, skipSave) }
    function isListedTag(tag) { return StudyTrackerStore.isListedTag(tag) }
    function recoverTag(tag) { StudyTrackerStore.recoverTag(tag) }
    function removeTag(tag) { StudyTrackerStore.removeTag(tag) }
    function notify(title, body, urgent) { StudyTrackerStore.notify(title, body, urgent) }
    function playAlertSound(kind, force) { StudyTrackerStore.playAlertSound(kind, force) }

    implicitWidth: button.implicitWidth
    implicitHeight: button.implicitHeight

    onBarChanged: injectPanel()

    Component.onCompleted: {
        StudyTrackerStore.attachWidget(root)
    }

    Component.onDestruction: {
        StudyTrackerStore.detachWidget(root)
    }

    Loader {
        id: panelLoader
        active: true
        source: Qt.resolvedUrl("Panel.qml")
        visible: false
        onLoaded: {
            root.injectPanel()
            Qt.callLater(root.injectPanel)
        }
    }

    readonly property real openPanelIndicatorWidth: {
        if (!root.isRunning && !root.showingFinishedAlert && typeof iconGlyph !== "undefined" && iconGlyph)
            return Math.max(Style.space(12), Math.round(iconGlyph.tightWidth))
        if (root.bar && root.bar.vertical)
            return Style.bar.iconSlot
        return button.labelWidth
    }

    Ui.WidgetButton {
        id: button
        anchors.fill: parent
        bar: root.bar
        labelVisible: root.isRunning || root.showingFinishedAlert
        fixedWidth: (root.bar && root.bar.vertical) ? -1 : ((root.isRunning || root.showingFinishedAlert) ? -1 : Style.bar.iconSlot)
        text: {
            if (root.showingFinishedAlert) {
                return root.finishedAlertText
            }
            if (!root.isRunning) {
                return "\uf19d"
            }
            if (root.activeMode === "pomodoro") {
                if (root.pomodoroPhase === "shortBreak") return "☕ " + root.displayTime
                if (root.pomodoroPhase === "longBreak") return "🛋️ " + root.displayTime
                return "🎯 " + root.displayTime + " · 🏷️ " + root.activeTag
            }
            return "󰔛 " + root.displayTime + " · 🏷️ " + root.activeTag
        }
        tooltipText: {
            if (root.showingFinishedAlert) {
                const ago = Model.formatDurationHuman(root.finishedOvertimeSeconds)
                const ended = root.finishedAlertPhase === "work"
                    ? "Focus block ended"
                    : (root.finishedAlertPhase === "longBreak" ? "Long break ended" : "Break ended")
                const nextAct = root.finishedAlertPhase === "work" ? "Start break" : "Start focus"
                return ended + " " + ago + " ago — Click: Open panel, Right-click: " + nextAct
            }
            const phaseName = root.activeMode !== "pomodoro"
                ? "Stopwatch"
                : (root.pomodoroPhase === "work" ? "Focus" : (root.pomodoroPhase === "longBreak" ? "Long Break" : "Break"))
            return "Study Tracker (" + phaseName + ") — Click: Open panel, Right-click: " + (root.isRunning ? "Pause" : "Start")
        }
        onPressed: function(buttonCode) {
            if (buttonCode === Qt.LeftButton) root.toggle()
            else if (buttonCode === Qt.RightButton) root.toggleRunning()
        }

        Ui.OpticalGlyph {
            id: iconGlyph
            visible: !root.isRunning && !root.showingFinishedAlert
            anchors.fill: parent
            text: "\uf19d"
            fontFamily: button.fontFamily
            fontSize: button.fontSize
            color: button.active && button.useActiveColor ? button.activeColor : button.foreground
        }
    }
}
