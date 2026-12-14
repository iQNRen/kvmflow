# KVMFlow

**One keyboard, one mouse, one clipboard, shared across your computers on the same LAN.**

Move the pointer off the edge of one screen and it lands on the next machine. The keyboard follows, and the clipboard syncs by itself. No KVM hardware, no cables.

KVMFlow is an independent MIT-licensed fork of [MyKVM](https://github.com/XxMinor/mykvm), taken at v0.9.16. It speaks the same wire protocol, so a computer running KVMFlow pairs and works with one still running MyKVM.

[中文说明](./README.zh-CN.md)

## What KVMFlow changes

- **Its own identity.** New name, icon and menu bar glyph, versioned from `0.0.1`, with its own settings and permissions. It can be installed next to MyKVM, though only one of them should run at a time.
- **Mouse side buttons work from a Mac.** On MyKVM 0.9.16, pressing back or forward while controlling another computer sent a middle click. KVMFlow forwards them as back and forward.
- **It only updates from itself.** In-app updates look at KVMFlow's own releases and can never be replaced by a MyKVM package.
- **Compatible with MyKVM.** Same protocol, same default ports, same pairing. A peer on MyKVM 0.9.16 needs no change.
- **One command says what is going on.** `kvmflow status` tells whether the app is running, whether macOS let it through, which computer is online but not ready, and what to do next.
- **AirDrop to the PC.** With a Mac as the controller, files AirDropped to the Mac can go on to the other computer: by default only while the pointer is over it, or always, or never. The file stays in the Mac's `Downloads`; the other computer puts it in its transfers folder.
- **It only talks to its own network.** LAN discovery and the QUIC transport accept addresses on a network this computer is on, and addresses KVMFlow itself has just called. Anything else is dropped without a reply.

## Quick start

1. **Install on both machines.** KVMFlow or MyKVM 0.9.16 or later on each.
   - **Homebrew (macOS):** `brew tap iqnren/kvmflow https://github.com/iqnren/kvmflow && brew trust iqnren/kvmflow && brew install --cask iqnren/kvmflow/kvmflow`
   - **Build locally (macOS):** `npm run mac:build-install`
2. **Pick roles.** On the machine whose keyboard and mouse you want to share, keep **Server** (the default). On the other machine switch to **Client** in Settings.
3. **Connect.** On the same LAN the two find each other. Otherwise open **Devices**, type the other machine's address (`IP` or `IP:port`) and click **Add**.
4. **Pair.** Enter the pairing code shown on the other machine.
5. **Arrange the screens.** In **Layout**, drag the monitors until the touching edges match your desk.
6. **Cross over.** Push the pointer past a shared edge.

## Permissions

- **macOS.** Grant KVMFlow both **Accessibility** and **Input Monitoring** under System Settings → Privacy & Security. It needs them to capture and inject input.
- **When a grant looks present but does not work.** macOS ties these grants to the app's signature, so a rebuilt or re-signed copy has to be granted again even though the switch still shows on:

  ```bash
  tccutil reset Accessibility io.github.iqnren.kvmflow
  tccutil reset ListenEvent io.github.iqnren.kvmflow
  ```

  Then turn both switches on again and quit and reopen KVMFlow completely.
- **Windows.** No special rights for normal use. Run as Administrator only to control elevated windows.

## Switching from MyKVM

1. Quit MyKVM on this computer and remove its login item (`~/Library/LaunchAgents/mykvm.plist` on macOS).
2. Build and install KVMFlow: `npm run mac:build-install`.
3. To keep the pairing you already have, copy the settings across before the first launch. KVMFlow reads the same `layout.json` and QUIC identity files:

   ```bash
   src=~/Library/Application\ Support/com.xzhpl.mykvm
   dst=~/Library/Application\ Support/io.github.iqnren.kvmflow
   mkdir -p "$dst" && cp "$src/layout.json" "$src"/quic-transport-*.der "$dst"/
   ```

## Troubleshooting

When the pointer will not cross, ask KVMFlow first. While it runs it writes its state to the settings folder every few seconds, and the `status` command reads that file and says what to do next, in order:

```bash
/Applications/KVMFlow.app/Contents/MacOS/kvmflow status
```

```
KVMFlow 0.0.1 (macos)
State    running  ·  pid 13188  ·  updated 2s ago
Config   /Users/you/Library/Application Support/io.github.iqnren.kvmflow
App      v0.0.1 · macos · server · sharing started
Ports    UDP 47833 discovery · QUIC 47834 transport
Input    capture ok · inject stopped
Devices
  ● This Mac  macos  this computer  v0.0.1
  ● PC  windows  controlled  online·ready  192.168.8.19  v0.9.16
Next
  1. All set: push the pointer past the screen edge that touches PC and it crosses over.
```

When it is not running, missing a permission, or the other computer is offline or unpaired, **Next** names that instead, down to the `tccutil` command to run.

```bash
/Applications/KVMFlow.app/Contents/MacOS/kvmflow status --json   # for scripts and coding agents
/Applications/KVMFlow.app/Contents/MacOS/kvmflow status --log    # with the recent warnings
```

The exit code is `0` (running), `3` (not running) or `1` (error). The advice follows the language chosen in the app. `status.json` holds neither pairing codes nor the pairing secret.

## Security model

KVMFlow is for trusted networks.

- Input, clipboard and files travel over an encrypted QUIC (TLS 1.3) connection pinned to the certificate the peer advertises.
- Peers pair with a short code; a client only accepts its paired controller.
- **It only listens to its own network.** Discovery packets, replies to pairing probes and QUIC connections are accepted from two kinds of address only: one on a network this computer has an interface on (loopback included), and one KVMFlow itself has just called. The second kind is what keeps a peer added by hand across a router, or reached through a forwarded port, working: once this computer has called it, its answers come through. Anything else is dropped before it is decoded, and nothing is sent back, so a port scan sees no one there.
- **What AirDrop relay forwards.** The relay reads only plain files at the top level of `~/Downloads`; hidden files, folders and files already there when KVMFlow starts are left alone. While it is on, anything AirDropped to the Mac also reaches the other computer, so use it only on a trusted LAN.
- LAN discovery is plaintext. Do not expose UDP 47833 and 47834 to the internet or an untrusted network.

Default ports: UDP `47833` (discovery) and UDP `47834` (QUIC transport).

## Development

Requirements: Node.js 22+, Rust stable, and the desktop toolchain for your platform (Xcode Command Line Tools on macOS, Microsoft C++ Build Tools on Windows).

```bash
npm install
npm run dev            # the UI in a browser, no input capture
npm run tauri:dev      # the desktop app
npm run tauri:build:mac-arm   # release .app and .dmg for Apple silicon
npm run mac:build-install     # build, install to /Applications, sign locally, open
```

Before opening a pull request:

```bash
npm run build && npm run lint && npm test
cd src-tauri && cargo check --workspace --all-targets && cargo test --lib
```

Commit prefixes, versioning and releases are described in [CONTRIBUTING.md](./CONTRIBUTING.md); rules for coding agents are in [AGENTS.md](./AGENTS.md).

## Project layout

| Path | Purpose |
| --- | --- |
| `src/` | React front end (`App.tsx` is the console, `i18n.ts` its Chinese and English strings) |
| `src-tauri/src/lib.rs` | Tauri commands, LAN discovery, pairing, clipboard sync, file transfer, app state |
| `src-tauri/src/input.rs` | Input capture, forwarding and injection |
| `src-tauri/src/quic_transport.rs` | Encrypted QUIC transport with certificate pinning |
| `src-tauri/src/local_net.rs` | Inbound filter: reads packets only from this computer's own networks and addresses it has called |
| `src-tauri/src/status.rs` | `kvmflow status`: the state file a running app writes, and the "what to do next" rules |
| `src-tauri/src/airdrop_relay.rs` | AirDrop relay: watches `~/Downloads` and sends new files to the other computer (macOS only) |
| `assets/brand/` | Icon sources; `scripts/build-icons.sh` regenerates every icon from them |

## License

MIT. KVMFlow is derived from MyKVM, copyright mykvm contributors; see [LICENSE](./LICENSE).
