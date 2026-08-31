// Compile-time constants injected by Vite `define` (see wxt.config.ts).
//
// __TG_BUILD__ is the extension version string. The gate runs in the page's MAIN
// world, where `browser.runtime.getManifest()` does not exist, so the version has
// to be inlined at bundle time. It stamps `window.__trapguardGate.build` and the
// gate/bridge console lines, which is how you tell WHICH build won the MAIN world
// when more than one TrapGuard is loaded (store install + load-unpacked dev copy).
declare const __TG_BUILD__: string;
