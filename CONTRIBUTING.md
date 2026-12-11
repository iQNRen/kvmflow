# Contributing to KVMFlow

KVMFlow uses small, focused changes and Conventional Commit style prefixes.

## Commit Prefixes

- `feat:` user-facing feature
- `fix:` bug fix
- `perf:` performance improvement
- `refactor:` internal code change without behavior change
- `ui:` visual or interaction-only change
- `docs:` documentation-only change
- `ci:` GitHub Actions or release automation
- `build:` packaging, dependency, or build-system change
- `chore:` maintenance that does not affect runtime behavior
- `test:` tests or verification changes
- `release:` version bump, changelog, and release preparation

Use a scope when it helps scanning:

```text
feat(transport): add single-port UDP fallback
fix(ui): keep header sticky while scrolling
ci(release): build Tauri bundles on tags
release: v0.0.1
```

Protocol or config changes that need both peers updated belong in the commit body and in `CHANGELOG.md`.

## Before Opening a Pull Request

```bash
npm run build
npm run lint
npm test
cd src-tauri && cargo check --workspace --all-targets && cargo test --lib
```

## Versions

KVMFlow numbers its own releases from `0.0.1`. The version lives in three files that must move together:

- `src-tauri/Cargo.toml`
- `src-tauri/tauri.conf.json` (the app and its peers report this one)
- `package.json`

Add what changed for users under the top section of `CHANGELOG.md`, then tag the commit (`v0.0.2`).

## Releasing

Releases are cut by hand: pushing to `main` only runs CI. The **Release** workflow (`workflow_dispatch`) builds the macOS, Windows and Linux packages, and needs:

- `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` repository secrets, from `npm run tauri signer generate`;
- `createUpdaterArtifacts: true` and the matching public key under `plugins.updater.pubkey` in `src-tauri/tauri.conf.json`;
- optionally the Apple notarization secrets, for a notarized macOS build.

Until those exist, in-app updates have nothing to find: KVMFlow only checks its own releases and never installs a MyKVM package.

## Upstream

MyKVM continues upstream. To take a release:

```bash
git fetch upstream
git merge upstream/main   # or a tag, e.g. v0.9.17
```

Then re-check the invariants in AGENTS.md, run the verification commands above, and read `upstream/bate` for unreleased work that may already cover a change made here.
