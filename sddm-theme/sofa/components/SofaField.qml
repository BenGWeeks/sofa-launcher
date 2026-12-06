// A large, dark text box with an accent border when focused, readable from the sofa.
import QtQuick 2.15
import QtQuick.Controls 2.15

TextField {
    id: field

    readonly property real rem: (parent && parent.parent ? parent.parent.width : 1920) / 100
    property color accent: "#9dff0a"
    // The on-screen keyboard is typing here (it holds the keyboard focus, so show it anyway).
    property bool typing: false
    readonly property bool lit: activeFocus || typing

    width: parent ? parent.width : 34 * rem
    height: 4.2 * rem
    leftPadding: 1.4 * rem
    rightPadding: 1.4 * rem
    verticalAlignment: TextInput.AlignVCenter
    color: "#e9edf5"
    placeholderTextColor: "#7c869a"
    selectionColor: accent
    selectedTextColor: "#06120c"
    font.family: "Noto Sans"
    font.pixelSize: 1.7 * rem
    selectByMouse: true

    background: Rectangle {
        radius: 0.8 * field.rem
        color: Qt.rgba(11 / 255, 13 / 255, 18 / 255, 0.88)
        border.width: field.lit ? 0.25 * field.rem : 0.08 * field.rem
        border.color: field.lit ? field.accent : Qt.rgba(1, 1, 1, 0.22)
    }
}
