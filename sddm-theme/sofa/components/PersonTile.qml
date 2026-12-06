// One person on the login screen: a rounded card with their picture (or initials), a 1-9
// badge for the remote's number keys, and their name underneath, styled like Sofa's app tiles.
import QtQuick 2.15

Item {
    id: tile

    property real rem: 19.2
    property color accent: "#9dff0a"
    property string displayName: ""
    property string iconPath: ""
    property int number: 0          // 1-9 shows a badge; 0 hides it
    property bool selected: false
    property bool other: false      // the "Someone else" card

    signal activated()

    width: 13 * rem
    height: 13 * rem + nameLabel.height + 0.9 * rem

    // Same palette idea as Sofa's tiles: a calm, saturated colour per person, picked from
    // their name so it stays stable between boots.
    readonly property var palette: ["#2b5fa8", "#8e3a8a", "#2f7a55", "#b0561f", "#5f45b5", "#a8326f", "#2a7479"]
    function colourFor(name) {
        var h = 0
        for (var i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 9973
        return palette[h % palette.length]
    }
    function initialsOf(name) {
        var parts = name.trim().split(/\s+/).filter(function (p) { return p.length > 0 })
        if (parts.length === 0) return "?"
        if (parts.length === 1) return parts[0].charAt(0).toUpperCase()
        return (parts[0].charAt(0) + parts[parts.length - 1].charAt(0)).toUpperCase()
    }
    // SDDM falls back to a generic face when a person hasn't set a picture; initials look better.
    // Only the shared default (faces/.face.icon) is generic; faces/<user>.face.icon is a real picture.
    readonly property bool hasPhoto: iconPath !== "" && !/\/faces\/\.face\.icon$/.test(iconPath) && photo.status === Image.Ready

    // Focus glow: a few soft accent rings behind the card (no graphical-effects module needed,
    // so it runs on both the Qt 5 and Qt 6 greeters).
    Repeater {
        model: tile.selected ? 3 : 0
        Rectangle {
            x: card.x - (index + 1) * 0.35 * tile.rem
            y: card.y - (index + 1) * 0.35 * tile.rem
            width: card.width + 2 * (index + 1) * 0.35 * tile.rem
            height: card.height + 2 * (index + 1) * 0.35 * tile.rem
            radius: card.radius + (index + 1) * 0.35 * tile.rem
            color: "transparent"
            border.width: 0.35 * tile.rem
            border.color: Qt.rgba(tile.accent.r, tile.accent.g, tile.accent.b, 0.28 - index * 0.08)
        }
    }

    Rectangle {
        id: card
        width: 13 * tile.rem
        height: 13 * tile.rem
        radius: 1.0 * tile.rem
        color: tile.other ? Qt.rgba(1, 1, 1, 0.08) : tile.colourFor(tile.displayName)
        border.width: tile.selected ? 0.3 * tile.rem : 0.08 * tile.rem
        border.color: tile.selected ? tile.accent : Qt.rgba(1, 1, 1, 0.12)
        scale: tile.selected ? 1.04 : 1.0
        Behavior on scale { NumberAnimation { duration: 120; easing.type: Easing.OutCubic } }

        // A photo, inset so the card's rounded corners stay visible around it.
        Image {
            id: photo
            anchors.fill: parent
            anchors.margins: 0.7 * tile.rem
            source: tile.iconPath !== "" && !tile.other ? "file://" + tile.iconPath.split("/").map(encodeURIComponent).join("/") : ""
            sourceSize.width: 2 * width
            sourceSize.height: 2 * height
            fillMode: Image.PreserveAspectCrop
            asynchronous: true
            visible: tile.hasPhoto
            smooth: true
        }

        Text {
            anchors.centerIn: parent
            visible: !tile.hasPhoto
            text: tile.other ? "+" : tile.initialsOf(tile.displayName)
            color: "#ffffff"
            opacity: tile.other ? 0.75 : 0.95
            font.family: "Noto Sans"
            font.pixelSize: (tile.other ? 6 : 4.6) * tile.rem
            font.weight: Font.DemiBold
        }

        Text {
            visible: tile.number > 0
            anchors.left: parent.left
            anchors.top: parent.top
            anchors.leftMargin: 0.9 * tile.rem
            anchors.topMargin: 0.7 * tile.rem
            text: tile.number
            color: "#ffffff"
            opacity: 0.85
            font.family: "Noto Sans"
            font.pixelSize: 1.1 * tile.rem
            font.weight: Font.Bold
            style: Text.Outline
            styleColor: Qt.rgba(0, 0, 0, 0.35)
        }

        MouseArea {
            anchors.fill: parent
            onClicked: tile.activated()
        }
    }

    Text {
        id: nameLabel
        anchors.top: card.bottom
        anchors.topMargin: 0.9 * tile.rem
        anchors.horizontalCenter: card.horizontalCenter
        width: card.width + 2 * tile.rem
        horizontalAlignment: Text.AlignHCenter
        elide: Text.ElideRight
        text: tile.displayName
        color: tile.selected ? "#ffffff" : "#c9d1de"
        font.family: "Noto Sans"
        font.pixelSize: 1.55 * tile.rem
        font.weight: tile.selected ? Font.Bold : Font.Normal
        style: Text.Raised
        styleColor: Qt.rgba(0, 0, 0, 0.45)
    }
}
