# Security Policy

Sofa Launcher runs full-screen on a living-room PC, grabs global keyboard shortcuts, starts other apps, and
can hold a Home Assistant token for camera feeds. We take security reports seriously and appreciate
responsible disclosure.

## Supported versions

Security fixes are made against:

| Version                                                                        | Supported |
| ------------------------------------------------------------------------------ | --------- |
| `main` branch                                                                  | Yes       |
| Latest [release](https://github.com/BenGWeeks/sofa-launcher/releases)          | Yes       |
| Older releases                                                                 | No        |

Please update to the latest release before reporting, and check whether the issue still reproduces. The
version is shown in the bottom-right corner of the home screen and in **Menu → About**.

## Reporting a vulnerability

**Please do not open a public issue, pull request or discussion for a security problem.**

Report it privately:

1. Go to the [Security tab](https://github.com/BenGWeeks/sofa-launcher/security) of this repository and
   choose **Report a vulnerability** (GitHub private vulnerability reporting).
2. Describe the issue, the affected version or commit, the steps to reproduce, and the impact you expect.

**Never include secrets in a report.** Do not paste Home Assistant tokens, camera passwords, streaming-service
logins, SSH keys, or the contents of `~/.config/sofa-launcher/` or a browser profile. If you need to
demonstrate an issue, use demo mode or a throwaway Home Assistant instance. If you have accidentally exposed a
real secret, revoke or rotate it first (for example, delete the Home Assistant long-lived token), then tell us.

## What is in scope

- The Sofa Launcher app in this repository: the main process, preload, renderer and packaging.
- IPC between the renderer and main process, and the validation of everything that crosses it.
- Launching apps and building their command lines, and anything that could inject arguments or commands.
- Handling of `config.toml` and catalogue entries, including URLs, commands, window classes and file paths.
- Global key grabs and synthesised key events sent to other apps.
- The Home Assistant connection: token storage (OS keyring, or the private-file fallback), the camera
  snapshot and WebRTC signalling, and anything that could leak the token to a renderer, URL, log or third
  party.
- The Electron sandbox, fuses, AppArmor profile and the `.deb` install (`scripts/install-system.sh`).
- Interactions with Nod.ie that Sofa triggers, such as `--say` announcements.

## What is out of scope

- Vulnerabilities in third-party apps Sofa launches (Microsoft Edge, Jellyfin Desktop, Steam, streaming
  services), in Home Assistant, Frigate or go2rtc, or in the desktop environment. Report those to their
  maintainers.
- Nod.ie itself has its own repository and policy; please report Nod.ie issues there.
- Issues that need physical access to an unlocked PC, root on the machine, or malware already running as the
  same user. Sofa runs as the desktop user and does not defend against that user's own processes.
- Anyone in the room with the remote being able to use the TV. That's the intended design.
- Social engineering, spam, or denial of service through volume.
- Findings from automated scanners without a demonstrated, realistic impact.

## What to expect

- We aim to **acknowledge your report within a few days**.
- We will investigate, keep you updated, and tell you whether we consider it a vulnerability.
- We follow **coordinated disclosure**: please give us reasonable time to ship a fix before you disclose
  publicly. We will agree a disclosure timeline with you, and credit you in the advisory and release notes if
  you wish.
- This is a small, volunteer-run project and we cannot offer a bug bounty.

## How Sofa protects itself

- **Sandboxed renderer:** context isolation, no Node.js in the renderer, a strict Content Security Policy,
  and navigation and pop-ups blocked. Only bundled local files are rendered.
- **Hardened binary:** Electron fuses disable `ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS` and the inspector, and
  require loading the app from its integrity-checked archive. The packaged app refuses `--no-sandbox`, and
  `sofa-launcher --self-check` confirms the OS sandbox is active.
- **No shell:** every process is spawned with an argument array, after validation.
- **Secrets stay out of the renderer:** the Home Assistant token is only used by the main process, never
  placed in URLs, IPC payloads or logs. It is encrypted with the OS keyring (Electron `safeStorage`) when a
  real keyring backend is available. **If there is none** (or it is `basic_text`), the token is stored
  **unencrypted** in a private file (mode `0600`) under `~/.config/sofa-launcher/`, readable by the desktop
  user and root; the Connection screen shows which protection is in use (see
  [docs/CAMERAS.adoc](docs/CAMERAS.adoc)).
- **Use `https://` for Home Assistant:** Sofa sends the token as a bearer header on every request. With a
  plain `http://` address (including `homeassistant.local:8123`) it crosses the LAN in clear text, where
  anyone on the network can read it and use it. Prefer an HTTPS address for Home Assistant, and use a
  dedicated Home Assistant user with only the access the cameras need.
- **Lightning Piggy phone pairing:** the page a phone opens to add a wallet is a small HTTP server that
  exists only while the add-wallet screen shows its code. Its one path holds a random 128-bit token
  (compared in constant time); anything else gets a bare 404. It closes when a wallet is added, when the
  screen is left, after 5 minutes, after 5 failed tries, when Sofa quits or when the screen crashes, and
  only one is open at a time. It listens on the TV's home-network address only (not `0.0.0.0` or loopback;
  interfaces with known VPN and container names are skipped) on a fixed port, `piggy_pairing_port` in `config.toml` (default 8765), and answers only private
  (RFC 1918) and link-local addresses. Every answer carries a strict Content Security Policy, `no-store`,
  `X-Frame-Options: DENY`, `no-referrer` and `nosniff`; the page has no scripts. A submission is limited to
  4 KB and parsed strictly. The token, the connection string and request bodies are never logged.
  **It is plain HTTP:** the connection string crosses the home network unencrypted, and the phone page
  warns to use it only on your own home Wi-Fi. Give the wallet connection the read-balance permission only.
- **Kinect exposure file:** while Lightning Piggy scans, Sofa writes the Kinect webcam bridge's
  `/run/kinect-webcam/exposure`. It never creates the file, opens it with `O_NOFOLLOW` and `O_NONBLOCK`,
  writes only to a regular file, accepts only numbers from -2 to 2, and puts the previous value back when
  scanning stops, Sofa quits or the screen crashes.
- **Dictation trust check:** keyboard dictation sends the recording to a local speech service on
  `127.0.0.1:8100`, which has no login of its own. Before sending, and again before using the answer, Sofa
  reads the kernel's socket table and refuses unless every listener on that port belongs to Sofa's own
  account, root, or the service account (`dictation_service_uid`; without it, any system account). Another
  person's account is never trusted, and words from a refused listener are thrown away.
- **Root-owned install:** the `.deb` installs to `/opt/sofa-launcher` with an AppArmor profile for that path
  only. `install-system.sh` copies the package to a root-owned folder, verifies its SHA256 there, and, when
  root has a signed-in GitHub CLI 2.49 or later, verifies its signed build provenance before installing.
- **Build provenance:** the release workflow signs a [build-provenance
  attestation](https://docs.github.com/actions/security-for-github-actions/using-artifact-attestations) for
  each `.deb`. `SHA256SUMS` is made by the same job as the `.deb`, so it only proves the file wasn't changed
  after the release was published; the attestation also proves the file was built by this repository's
  release workflow. Check a download yourself with:

  ```bash
  gh attestation verify sofa-launcher_<ver>_amd64.deb --repo BenGWeeks/sofa-launcher \
    --signer-workflow BenGWeeks/sofa-launcher/.github/workflows/release.yml
  ```
- **Pinned CI:** every GitHub Action is pinned to a full commit SHA, and each job gets only the permissions
  it needs.
- **Login screen:** `install-sddm-theme.sh` refuses to copy the theme from a checkout that anyone other than
  root or the administrator running it could change.
