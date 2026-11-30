# Serial Plugin Implementation Plan

**Goal:** Open serial devices in a Netape terminal after installing the Serial plugin.

**Architecture:** The plugin sidecar opens and owns the serial device. Netape uses its existing plugin RPC and terminal view to enumerate ports, route bytes, and close sessions. Publish the expanded market catalog at v3 so older releases can still load their signed catalogs.

**Tech stack:** Rust, serialport, Tauri, React, xterm.js.

1. Implement port enumeration, configurable connections, byte I/O, and close in `crates/netape-serial`. Verify enumeration and bidirectional I/O on a virtual serial pair where available.
2. Add a terminal bridge in `src-tauri/src/serial.rs` and register Serial in `src/protocols.ts`. Wire the host editor and existing terminal actions to that bridge.
3. Add Serial to plugin manifest validation and the Windows and Unix packaging workflows. Verify the signed v1 and v2 catalogs exclude unsupported protocols and v3 includes Serial.
4. Run the frontend build, workspace checks, plugin tests, and local package validation. Build a Windows package for local installation.
