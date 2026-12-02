# CNB Release Mirror Implementation Plan

**Goal:** Publish Netape installation and update files to CNB after they are published on GitHub.

**Architecture:** A reusable GitHub Actions workflow invokes the release mirror after publication. It also supports manual runs for existing tags. The mirror validates each update manifest, copies the original assets, and uploads manifests with CNB download URLs after the files they reference.

**Tech Stack:** GitHub Actions, Node.js, GitHub CLI, CNB OpenAPI, Tauri Updater.

1. Implement the mirror in `scripts/cnb-release.mjs` and cover manifest validation and URL rewriting in `tests/cnb-release.test.mjs`.
2. Connect the Windows and Unix release workflows and register the CNB update endpoint in `src-tauri/tauri.conf.json`.
3. Run `node --test tests/*.test.mjs`, dispatch the mirror for `v1.0.4`, and verify the public CNB assets and update manifests.
