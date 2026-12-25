// The iPhone/iPad app (apps/ios) is a Capacitor shell that opens this server
// in its web view. It adds "KestraVault-iOS" to the user agent.

export const inIosApp = () => navigator.userAgent.includes("KestraVault-iOS");

/** Back to the app's own connect screen (bundled in the app), to pick another server. */
export const switchServer = () => location.assign("capacitor://localhost/index.html?switch");
