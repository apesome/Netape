# Plugin localization and in-app updates

1. Resolve official marketplace and installed plugin names and descriptions from the active locale. Keep manifest text as the fallback for other plugins.
2. Connect About to the signed application updater. Check for new versions, show download progress, and install after confirmation.
3. Publish signed updater assets and platform manifests through the existing release workflows. Verify the frontend, native build, and manifest generation.
