// Shared WebExtension API handle: prefers Firefox's promise-native `browser`
// namespace and falls back to `chrome` (MV3 promises in Chrome).
var FT_EXT = globalThis.browser ?? globalThis.chrome;
globalThis.FT_EXT = FT_EXT;
