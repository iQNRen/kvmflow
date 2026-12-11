# Repository workflow (KVMFlow)

KVMFlow is a fork of MyKVM (XxMinor/mykvm) taken at v0.9.16. Keep these invariants:

- **Wire compatibility with MyKVM peers.** The `mykvm.*.v1` protocol identifiers, the QUIC certificate name `mykvm.local` and the default ports (UDP 47833 discovery, 47834 transport) keep their upstream names. Changing any of them needs every peer updated, so say so in the commit body and release notes.
- Work on `main`. Upstream lives in the `upstream` remote; merge from it on purpose (`git fetch upstream && git merge upstream/main`), never as a side effect.
- Follow the Conventional Commit prefixes in CONTRIBUTING.md. Do not add AI attribution or `Co-Authored-By` trailers to commits or pull requests.
- Never install or launch the app to test a change unless the user asks for it: two keyboard/mouse sharers on one machine fight over the same ports and event taps. `npm run dev` shows the UI in a browser without touching input.
- Before finishing, run `npm run build`, `npm run lint`, `npm test`, then from `src-tauri/` run `cargo check --workspace --all-targets` and `cargo test --lib`.
