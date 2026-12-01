# WebDAV plugin implementation plan

**Goal:** Browse and transfer files from a WebDAV host through Netape.

**Architecture:** The sidecar owns HTTP requests and reuses Netape's transfer RPC. The host editor takes the collection URL and optional Basic credentials. Publish the additional protocol in the v4 signed catalog.

1. Implement WebDAV file operations and test them against a local HTTP server.
2. Register the transfer commands and host form, then verify the file panel and frontend build.
3. Wire Windows, macOS, and Linux packaging into the release workflows and verify all signed catalog formats.
