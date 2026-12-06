// An on-screen keyboard driven by the remote: arrows move between keys, OK types the highlighted
// key. Plain QtQuick (no Qt Virtual Keyboard module, no input-method setting), so it works on
// SDDM's Qt 5 and Qt 6 greeters with nothing extra installed.
//
// It types into `target` (a TextField). Typing on a real keyboard while it is open still works:
// printable keys go straight into the field.
import QtQuick 2.15

FocusScope {
    id: osk

    property real rem: 19.2
    property color accent: "#9dff0a"
    property string fontFamily: "Noto Sans"
    property Item target: null
    // Chosen with OK on the Done key. (OK/Enter on any other key types that key.)
    // The root id is "osk", not "keyboard": SDDM already has a global called keyboard.
    signal done()

    property bool symbols: false
    property bool shift: false
    property int row: 1
    property int col: 0

    readonly property var letterRows: [
        "1234567890".split(""),
        "qwertyuiop".split(""),
        "asdfghjkl".split(""),
        "zxcvbnm".split("")
    ]
    readonly property var symbolRows: [
        "1234567890".split(""),
        "!@#$%^&*()".split(""),
        "-_=+[]{}\\|".split(""),
        ";:'\",.<>/?`~".split("")
    ]
    // The bottom row: wider keys with actions.
    readonly property var actionRow: [
        { label: "⇧", action: "shift", width: 2 },
        { label: "&123", action: "symbols", width: 2 },
        { label: "Space", action: "space", width: 4 },
        { label: "⌫", action: "backspace", width: 2 },
        { label: "Done", action: "done", width: 2 }
    ]
    readonly property var charRows: symbols ? symbolRows : letterRows
    readonly property int rowCount: charRows.length + 1

    function rowLength(r) {
        return r < charRows.length ? charRows[r].length : actionRow.length
    }

    function labelFor(ch) {
        return shift && !symbols ? ch.toUpperCase() : ch
    }

    function insert(text) {
        if (!target || text === "") return
        target.insert(target.cursorPosition, text)
    }

    function backspace() {
        if (!target || target.cursorPosition === 0) return
        target.remove(target.cursorPosition - 1, target.cursorPosition)
    }

    // Moving between rows of different lengths keeps the horizontal position, not the index.
    function moveRow(delta) {
        var next = Math.max(0, Math.min(rowCount - 1, row + delta))
        if (next === row) return
        var fraction = (col + 0.5) / rowLength(row)
        row = next
        col = Math.max(0, Math.min(rowLength(row) - 1, Math.floor(fraction * rowLength(row))))
    }

    function press() {
        if (row < charRows.length) {
            insert(labelFor(charRows[row][col]))
            return
        }
        var action = actionRow[col].action
        if (action === "shift") shift = !shift
        else if (action === "symbols") { symbols = !symbols; col = Math.min(col, rowLength(row) - 1) }
        else if (action === "space") insert(" ")
        else if (action === "backspace") backspace()
        else if (action === "done") done()
    }

    width: column.width + 2.4 * rem
    height: column.height + 2.4 * rem

    Keys.onPressed: function (event) {
        if (event.key === Qt.Key_Left) { col = Math.max(0, col - 1); event.accepted = true }
        else if (event.key === Qt.Key_Right) { col = Math.min(rowLength(row) - 1, col + 1); event.accepted = true }
        else if (event.key === Qt.Key_Up) { moveRow(-1); event.accepted = true }
        else if (event.key === Qt.Key_Down) { moveRow(1); event.accepted = true }
        else if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter) {
            // OK on the remote is Enter: type the highlighted key. Done signs in.
            press(); event.accepted = true
        }
        else if (event.key === Qt.Key_Backspace) { backspace(); event.accepted = true }
        else if (event.text && event.text.length === 1 && event.text >= " " && !(event.modifiers & (Qt.ControlModifier | Qt.AltModifier))) {
            // A real keyboard, or the remote's number keys, type directly.
            insert(event.text); event.accepted = true
        }
    }

    Rectangle {
        anchors.fill: parent
        radius: 1.2 * osk.rem
        color: "#151922"
        border.width: 0.08 * osk.rem
        border.color: Qt.rgba(1, 1, 1, 0.12)
    }

    Column {
        id: column
        anchors.centerIn: parent
        spacing: 0.6 * osk.rem

        Repeater {
            model: osk.charRows
            delegate: Row {
                id: charRow
                property int rowIndex: index
                anchors.horizontalCenter: parent.horizontalCenter
                spacing: 0.6 * osk.rem
                Repeater {
                    model: modelData
                    delegate: Key {
                        label: osk.labelFor(modelData)
                        units: 1
                        selected: osk.row === charRow.rowIndex && osk.col === index
                        onClicked: { osk.row = charRow.rowIndex; osk.col = index; osk.press(); osk.forceActiveFocus() }
                    }
                }
            }
        }

        Row {
            anchors.horizontalCenter: parent.horizontalCenter
            spacing: 0.6 * osk.rem
            Repeater {
                model: osk.actionRow
                delegate: Key {
                    label: modelData.action === "symbols" && osk.symbols ? "abc" : modelData.label
                    units: modelData.width
                    on: (modelData.action === "shift" && osk.shift) || (modelData.action === "symbols" && osk.symbols)
                    selected: osk.row === osk.charRows.length && osk.col === index
                    onClicked: { osk.row = osk.charRows.length; osk.col = index; osk.press(); osk.forceActiveFocus() }
                }
            }
        }
    }

    component Key: Rectangle {
        id: key
        property string label
        property real units: 1
        property bool selected: false
        property bool on: false
        signal clicked()
        width: units * 4.4 * osk.rem + (units - 1) * 0.6 * osk.rem
        height: 4.2 * osk.rem
        radius: 0.6 * osk.rem
        color: selected ? osk.accent : (on ? Qt.rgba(1, 1, 1, 0.22) : Qt.rgba(1, 1, 1, 0.08))
        Text {
            anchors.centerIn: parent
            text: key.label
            color: key.selected ? "#06120c" : "#e9edf5"
            font.family: osk.fontFamily
            font.pixelSize: 1.7 * osk.rem
            font.weight: key.selected ? Font.Bold : Font.Normal
        }
        MouseArea { anchors.fill: parent; onClicked: key.clicked() }
    }
}
