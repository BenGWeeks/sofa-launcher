// Sofa login screen (SDDM greeter theme).
//
// Matches Sofa Launcher's home screen and works with the same TV remote (see docs/keymap.md):
//   arrows / 1-9 choose a person, OK (Enter) signs in, Back (Ctrl+Alt+Shift+K or Escape) goes
//   back, Input (Ctrl+Alt+Shift+S) shows the on-screen keyboard, Power (Ctrl+Alt+Shift+P) opens
//   Restart / Shut down. The remote's number keys type straight into the password box; letters
//   and symbols are typed on the on-screen keyboard (arrows move, OK types the key).
//
// Written against QtQuick 2.15 / Controls 2.15 without graphical-effects modules, so the same
// file runs on SDDM's Qt 5 greeter (Ubuntu 24.04) and its Qt 6 greeter (newer releases).
// The theme never stores or logs a password: it only passes it to sddm.login().
import QtQuick 2.15
import QtQuick.Controls 2.15
import "components"

Rectangle {
    id: root

    width: 1920
    height: 1080
    color: "#0b0d12"

    // Sofa sizes everything in rem, where 1rem is 1% of the screen width.
    readonly property real rem: width / 100
    readonly property color fg: "#e9edf5"
    readonly property color muted: "#8b95a8"
    readonly property color accent: validColour(config.accent) ? config.accent : "#9dff0a"
    readonly property string fontFamily: "Noto Sans"

    // "choose" (pick a person), "password" (type it), "power" (restart / shut down).
    property string mode: "choose"
    property string modeBeforePower: "choose"
    property int current: 0
    readonly property int peopleCount: userModel.count
    // Many accounts: shrink the tiles so they all fit across the screen.
    readonly property real tileScale: Math.min(1, 92 / ((peopleCount + 1) * 13 + peopleCount * 2.6))
    readonly property bool otherSelected: current === peopleCount
    property bool busy: false
    property string errorText: ""
    property bool keyboardShown: false
    property Item keyboardTarget: passwordField
    property var powerActions: []
    property int powerIndex: 0

    function validColour(value) {
        return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value)
    }

    function personAt(i) {
        return i >= 0 && i < peopleCount ? people.itemAt(i) : null
    }

    function firstName(name) {
        var parts = (name || "").trim().split(/\s+/)
        return parts.length > 0 && parts[0] !== "" ? parts[0] : name
    }

    function greeting() {
        var h = new Date().getHours()
        return h < 12 ? "Good morning" : (h < 18 ? "Good afternoon" : "Good evening")
    }

    function choose(i) {
        if (busy) return
        current = Math.max(0, Math.min(i, peopleCount))
        mode = "password"
        errorText = ""
        passwordField.text = ""
        usernameField.text = ""
        // A username needs letters, which the remote can only type on the on-screen keyboard.
        if (otherSelected) showKeyboard(usernameField)
        else passwordField.forceActiveFocus()
    }

    function showKeyboard(field) {
        keyboardTarget = field
        keyboardShown = true
        remoteKeyboard.forceActiveFocus()
    }

    function hideKeyboard() {
        keyboardShown = false
        keyboardTarget.forceActiveFocus()
    }

    function keyboardDone() {
        if (keyboardTarget === usernameField) keyboardTarget = passwordField
        else signIn()
        // signIn() can send focus to an empty username box; keep the arrows on the keyboard.
        if (keyboardShown) remoteKeyboard.forceActiveFocus()
    }

    function backToPeople() {
        if (busy) return
        keyboardShown = false
        mode = "choose"
        errorText = ""
        passwordField.text = ""
        chooser.forceActiveFocus()
    }

    function goBack() {
        if (mode === "power") closePower()
        else if (keyboardShown) hideKeyboard()
        else if (mode === "password") backToPeople()
    }

    function signIn() {
        if (busy) return
        var person = personAt(current)
        var user = otherSelected ? usernameField.text.trim() : (person ? person.userName : "")
        if (user === "") {
            errorText = "Type a username first."
            usernameField.forceActiveFocus()
            return
        }
        busy = true
        errorText = ""
        signInTimeout.restart()
        sddm.login(user, passwordField.text, chosenSession())
    }

    // Sofa Launcher needs an X11 session (it finds and moves windows through X11). The last-used
    // session is shared by every account, and the default can be Wayland, so pick X11 by type
    // (SDDM's SessionModel type 1), not by name: plasma.desktop is X11 on Plasma 5, Wayland on 6.
    // theme.conf session=last keeps SDDM's last-used session instead.
    function chosenSession() {
        var last = sessionModel.lastIndex >= 0 ? sessionModel.lastIndex : 0
        if (config.session === "last") return last
        if (sessions.typeAt(last) === 1) return last
        for (var i = 0; i < sessions.count; i++) if (sessions.typeAt(i) === 1) return i
        return last
    }
    Repeater {
        id: sessions
        model: sessionModel
        delegate: Item { property int sessionType: model.type }
        function typeAt(i) { var item = itemAt(i); return item ? item.sessionType : -1 }
    }

    // If SDDM never answers, don't leave "Signing in…" up with every button but Power ignored.
    Timer {
        id: signInTimeout
        interval: 30000
        onTriggered: {
            if (!root.busy) return
            root.busy = false
            root.errorText = "Signing in is taking too long. Try again."
        }
    }

    function openPower() {
        if (mode === "power") return
        var actions = []
        if (sddm.canReboot) actions.push({ label: "Restart", action: "reboot" })
        if (sddm.canPowerOff) actions.push({ label: "Shut down", action: "poweroff" })
        actions.push({ label: "Cancel", action: "cancel" })
        powerActions = actions
        powerIndex = actions.length - 1   // default to Cancel, so a stray OK does nothing
        modeBeforePower = mode
        mode = "power"
        powerMenu.forceActiveFocus()
    }

    function closePower() {
        mode = modeBeforePower
        if (mode === "password") {
            if (keyboardShown) remoteKeyboard.forceActiveFocus()
            else if (otherSelected && usernameField.text === "") usernameField.forceActiveFocus()
            else passwordField.forceActiveFocus()
        } else {
            chooser.forceActiveFocus()
        }
    }

    function runPower(i) {
        var action = powerActions[i] ? powerActions[i].action : "cancel"
        if (action === "reboot") sddm.reboot()
        else if (action === "poweroff") sddm.powerOff()
        else closePower()
    }

    Connections {
        target: sddm
        function onLoginFailed() {
            signInTimeout.stop()
            root.busy = false
            root.errorText = "That password didn't work. Try again."
            passwordField.text = ""
            if (root.keyboardShown) { root.keyboardTarget = passwordField; remoteKeyboard.forceActiveFocus() }
            else passwordField.forceActiveFocus()
            shake.restart()
        }
        function onLoginSucceeded() {
            signInTimeout.stop()
            root.errorText = ""
        }
    }

    // Remote buttons that work from anywhere on the screen.
    Shortcut { sequences: ["Ctrl+Alt+Shift+K", "Escape"]; onActivated: root.goBack() }
    Shortcut { sequence: "Ctrl+Alt+Shift+P"; onActivated: root.mode === "power" ? root.closePower() : root.openPower() }
    Shortcut { sequence: "Ctrl+Alt+Shift+H"; onActivated: { if (root.mode === "power") root.closePower(); root.backToPeople() } }
    Shortcut {
        sequence: "Ctrl+Alt+Shift+S"
        onActivated: {
            if (root.mode === "choose") root.choose(root.current)
            else if (root.mode === "password") {
                if (root.keyboardShown) root.hideKeyboard()
                else root.showKeyboard(root.otherSelected && usernameField.activeFocus ? usernameField : passwordField)
            }
        }
    }

    // ---- Background: one of Sofa's pictures, darkened the same way as on the home screen ----
    Image {
        id: backdrop
        anchors.fill: parent
        source: config.background ? Qt.resolvedUrl(config.background) : ""
        fillMode: Image.PreserveAspectCrop
        verticalAlignment: Image.AlignBottom
        sourceSize.width: root.width
        sourceSize.height: root.height
        smooth: true
        cache: false
    }
    Rectangle {
        anchors.fill: parent
        gradient: Gradient {
            GradientStop { position: 0.0; color: Qt.rgba(7 / 255, 8 / 255, 11 / 255, 0.55) }
            GradientStop { position: 0.45; color: Qt.rgba(7 / 255, 8 / 255, 11 / 255, 0.25) }
            GradientStop { position: 1.0; color: Qt.rgba(7 / 255, 8 / 255, 11 / 255, 0.70) }
        }
    }

    // ---- Header: title and greeting (left), clock (right) ----
    Column {
        anchors.left: parent.left
        anchors.top: parent.top
        anchors.leftMargin: 4 * root.rem
        anchors.topMargin: 3.6 * root.rem
        spacing: 0.5 * root.rem

        Text {
            text: config.title ? config.title : "Who's watching?"
            color: root.fg
            font.family: root.fontFamily
            font.pixelSize: 3.4 * root.rem
            font.weight: Font.Bold
        }
        Text {
            text: root.greeting() + (sddm.hostName ? " · " + sddm.hostName : "")
            color: root.muted
            font.family: root.fontFamily
            font.pixelSize: 1.4 * root.rem
        }
    }

    Column {
        anchors.right: parent.right
        anchors.top: parent.top
        anchors.rightMargin: 4 * root.rem
        anchors.topMargin: 3.2 * root.rem

        Text {
            id: clock
            anchors.right: parent.right
            color: root.fg
            font.family: root.fontFamily
            font.pixelSize: 4.0 * root.rem
            font.weight: Font.Light
        }
        Text {
            id: dateLabel
            anchors.right: parent.right
            color: root.muted
            font.family: root.fontFamily
            font.pixelSize: 1.4 * root.rem
        }
        Timer {
            interval: 1000
            running: true
            repeat: true
            triggeredOnStart: true
            onTriggered: {
                var now = new Date()
                clock.text = Qt.formatTime(now, "hh:mm")
                dateLabel.text = Qt.formatDate(now, "ddd d MMM")
            }
        }
    }

    // ---- People ----
    FocusScope {
        id: chooser
        focus: true
        x: (root.width - peopleRow.width) / 2
        y: 15.5 * root.rem
        width: peopleRow.width
        height: peopleRow.height
        // The keyboard needs the room; the password box still names the person.
        opacity: root.keyboardShown ? 0 : 1
        enabled: !root.keyboardShown
        Behavior on opacity { NumberAnimation { duration: 150 } }

        Keys.onPressed: function (event) {
            if (root.mode !== "choose") return
            if (event.key === Qt.Key_Left) {
                root.current = Math.max(0, root.current - 1); event.accepted = true
            } else if (event.key === Qt.Key_Right) {
                root.current = Math.min(root.peopleCount, root.current + 1); event.accepted = true
            } else if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter || event.key === Qt.Key_Space) {
                root.choose(root.current); event.accepted = true
            } else if (event.key >= Qt.Key_1 && event.key <= Qt.Key_9) {
                var i = event.key - Qt.Key_1
                if (i < root.peopleCount) { root.current = i; root.choose(i) }
                event.accepted = true
            }
        }

        Row {
            id: peopleRow
            spacing: 2.6 * root.rem * root.tileScale

            Repeater {
                id: people
                model: userModel
                delegate: PersonTile {
                    property string userName: model.name
                    rem: root.rem * root.tileScale
                    accent: root.accent
                    displayName: model.realName ? model.realName : model.name
                    iconPath: model.icon ? String(model.icon).replace(/^file:\/\//, "") : ""
                    number: index < 9 ? index + 1 : 0
                    selected: root.current === index
                    opacity: root.mode === "password" && !selected ? 0.35 : 1
                    Behavior on opacity { NumberAnimation { duration: 150 } }
                    onActivated: { root.current = index; root.choose(index) }
                }
            }

            PersonTile {
                rem: root.rem * root.tileScale
                accent: root.accent
                other: true
                displayName: "Someone else"
                selected: root.otherSelected
                opacity: root.mode === "password" && !selected ? 0.35 : 1
                Behavior on opacity { NumberAnimation { duration: 150 } }
                onActivated: root.choose(root.peopleCount)
            }
        }
    }

    // ---- Password panel (under the people) ----
    Column {
        id: passwordPanel
        anchors.horizontalCenter: parent.horizontalCenter
        // With the keyboard open, the box sits just above it (the people are hidden to make room).
        y: root.keyboardShown ? remoteKeyboard.y - height - 2 * root.rem : chooser.y + chooser.height + 1.6 * root.rem
        Behavior on y { NumberAnimation { duration: 180; easing.type: Easing.OutCubic } }
        width: 34 * root.rem
        spacing: 1.0 * root.rem
        visible: (root.mode === "power" ? root.modeBeforePower : root.mode) === "password"
        transform: Translate { id: shakeOffset }

        SequentialAnimation {
            id: shake
            NumberAnimation { target: shakeOffset; property: "x"; to: -1.2 * root.rem; duration: 50 }
            NumberAnimation { target: shakeOffset; property: "x"; to: 1.2 * root.rem; duration: 70 }
            NumberAnimation { target: shakeOffset; property: "x"; to: -0.6 * root.rem; duration: 60 }
            NumberAnimation { target: shakeOffset; property: "x"; to: 0; duration: 50 }
        }

        SofaField {
            id: usernameField
            typing: root.keyboardShown && root.keyboardTarget === usernameField
            visible: root.otherSelected
            accent: root.accent
            placeholderText: "Username"
            echoMode: TextInput.Normal
            inputMethodHints: Qt.ImhNoAutoUppercase | Qt.ImhNoPredictiveText | Qt.ImhPreferLowercase
            Keys.onPressed: function (event) {
                if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter || event.key === Qt.Key_Down) {
                    passwordField.forceActiveFocus(); event.accepted = true
                }
            }
        }

        SofaField {
            id: passwordField
            typing: root.keyboardShown && root.keyboardTarget === passwordField
            placeholderText: {
                if (root.otherSelected) return "Password"
                var p = root.personAt(root.current)
                return p ? "Password for " + root.firstName(p.displayName) : "Password"
            }
            accent: root.accent
            echoMode: TextInput.Password
            passwordCharacter: "●"
            inputMethodHints: Qt.ImhSensitiveData | Qt.ImhNoPredictiveText | Qt.ImhNoAutoUppercase
            Keys.onPressed: function (event) {
                if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter) {
                    root.signIn(); event.accepted = true
                } else if (event.key === Qt.Key_Up && root.otherSelected) {
                    usernameField.forceActiveFocus(); event.accepted = true
                }
            }
        }

        Text {
            width: parent.width
            horizontalAlignment: Text.AlignHCenter
            wrapMode: Text.WordWrap
            font.family: root.fontFamily
            font.pixelSize: 1.3 * root.rem
            color: root.errorText !== "" ? "#ff8a80" : root.muted
            text: {
                if (root.busy) return "Signing in…"
                if (root.errorText !== "") return root.errorText
                if (typeof keyboard !== "undefined" && keyboard && keyboard.capsLock) return "Caps Lock is on."
                if (root.keyboardShown && root.keyboardTarget === usernameField) return "Type the username, then choose Done."
                if (root.keyboardShown) {
                    var who = root.personAt(root.current)
                    return (who ? "Password for " + root.firstName(who.displayName) + ". " : "") + "Choose Done to sign in."
                }
                return "Numbers: the remote's number keys. Letters: press Input for the keyboard. Then OK."
            }
        }
    }

    // ---- On-screen keyboard (Input button): arrows move between keys, OK types ----
    RemoteKeyboard {
        id: remoteKeyboard
        visible: root.keyboardShown && root.mode !== "power"
        anchors.horizontalCenter: parent.horizontalCenter
        anchors.bottom: hintBar.top
        anchors.bottomMargin: 1.0 * root.rem
        rem: root.rem
        accent: root.accent
        fontFamily: root.fontFamily
        target: root.keyboardTarget
        onDone: root.keyboardDone()
    }

    // A remote button in the hint bar: Sofa's icon for it, or a short text label.
    component KeyCap: Rectangle {
        id: cap
        property string keys
        readonly property bool icons: keys.charAt(0) === "@"
        anchors.verticalCenter: parent.verticalCenter
        width: Math.max(2.4 * root.rem, capContent.implicitWidth + 1.2 * root.rem)
        height: 2.0 * root.rem
        radius: 0.45 * root.rem
        color: Qt.rgba(1, 1, 1, 0.12)
        Row {
            id: capContent
            anchors.centerIn: parent
            spacing: 0.3 * root.rem
            Repeater {
                model: cap.icons ? cap.keys.slice(1).split(",") : []
                Image {
                    source: "icons/" + modelData + ".svg"
                    width: 1.3 * root.rem
                    height: 1.3 * root.rem
                    sourceSize.width: width * 2
                    sourceSize.height: height * 2
                    smooth: true
                }
            }
            Text {
                visible: !cap.icons
                text: cap.icons ? "" : cap.keys
                color: root.fg
                font.family: root.fontFamily
                font.pixelSize: 1.05 * root.rem
                font.weight: Font.Bold
            }
        }
    }

    // ---- Hint bar, like Sofa's footer ----
    Item {
        id: hintBar
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.bottom: parent.bottom
        anchors.leftMargin: 4 * root.rem
        anchors.rightMargin: 4 * root.rem
        anchors.bottomMargin: 2.2 * root.rem
        height: 2.6 * root.rem

        Row {
            anchors.verticalCenter: parent.verticalCenter
            spacing: 2.2 * root.rem

            Repeater {
                model: {
                    // "@name,name" draws Sofa's remote icons (icons/*.svg, the same shapes as the
                    // launcher's hints); anything else is shown as text.
                    if (root.mode === "power") return [["@up,down", "Choose"], ["OK", "Select"], ["@back", "Back"]]
                    if (root.mode === "password" && root.keyboardShown) return [["@left,right,up,down", "Choose a key"], ["OK", "Type it"], ["@input", "Hide keyboard"], ["@back", "Back"]]
                    if (root.mode === "password") return [["OK", "Sign in"], ["0–9", "Type"], ["@input", "Keyboard"], ["@back", "Back"]]
                    return [["@left,right", "Choose"], ["1–9", "People"], ["OK", "Select"]]
                }
                delegate: Row {
                    spacing: 0.7 * root.rem
                    KeyCap { keys: modelData[0] }
                    Text {
                        anchors.verticalCenter: parent.verticalCenter
                        text: modelData[1]
                        color: root.fg
                        font.family: root.fontFamily
                        font.pixelSize: 1.25 * root.rem
                    }
                }
            }
        }

        Row {
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            spacing: 2.2 * root.rem

            Row {
                spacing: 0.7 * root.rem
                KeyCap { keys: "@power" }
                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    text: "Power"
                    color: root.fg
                    font.family: root.fontFamily
                    font.pixelSize: 1.25 * root.rem
                }
            }
            Text {
                anchors.verticalCenter: parent.verticalCenter
                text: "Sofa"
                color: root.accent
                font.family: root.fontFamily
                font.pixelSize: 1.3 * root.rem
                font.weight: Font.Bold
            }
        }
    }

    // ---- Power menu ----
    Rectangle {
        anchors.fill: parent
        visible: root.mode === "power"
        color: Qt.rgba(0, 0, 0, 0.6)
        MouseArea { anchors.fill: parent; onClicked: root.closePower() }

        FocusScope {
            id: powerMenu
            anchors.centerIn: parent
            width: 30 * root.rem
            height: powerColumn.height + 4 * root.rem

            Keys.onPressed: function (event) {
                if (event.key === Qt.Key_Up) {
                    root.powerIndex = Math.max(0, root.powerIndex - 1); event.accepted = true
                } else if (event.key === Qt.Key_Down) {
                    root.powerIndex = Math.min(root.powerActions.length - 1, root.powerIndex + 1); event.accepted = true
                } else if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter || event.key === Qt.Key_Space) {
                    root.runPower(root.powerIndex); event.accepted = true
                }
            }

            Rectangle {
                anchors.fill: parent
                radius: 1.2 * root.rem
                color: "#151922"
                border.width: 0.08 * root.rem
                border.color: Qt.rgba(1, 1, 1, 0.12)
            }

            Column {
                id: powerColumn
                anchors.centerIn: parent
                width: parent.width - 4 * root.rem
                spacing: 0.8 * root.rem

                Text {
                    text: "Power"
                    color: root.fg
                    font.family: root.fontFamily
                    font.pixelSize: 2.0 * root.rem
                    font.weight: Font.Bold
                    bottomPadding: 0.6 * root.rem
                }

                Repeater {
                    model: root.powerActions
                    delegate: Rectangle {
                        width: powerColumn.width
                        height: 3.8 * root.rem
                        radius: 0.7 * root.rem
                        color: root.powerIndex === index ? root.accent : Qt.rgba(1, 1, 1, 0.06)
                        Text {
                            anchors.verticalCenter: parent.verticalCenter
                            anchors.left: parent.left
                            anchors.leftMargin: 1.4 * root.rem
                            text: modelData.label
                            color: root.powerIndex === index ? "#06120c" : root.fg
                            font.family: root.fontFamily
                            font.pixelSize: 1.5 * root.rem
                            font.weight: root.powerIndex === index ? Font.Bold : Font.Normal
                        }
                        MouseArea {
                            anchors.fill: parent
                            onClicked: root.runPower(index)
                        }
                    }
                }
            }
        }
    }

    Component.onCompleted: {
        if (userModel.lastIndex >= 0 && userModel.lastIndex < peopleCount) current = userModel.lastIndex
        chooser.forceActiveFocus()
    }
}
