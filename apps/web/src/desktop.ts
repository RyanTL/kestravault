/** True inside the Electron desktop app (apps/web-desktop). */
export const inDesktopApp = () => navigator.userAgent.includes("Electron");

/** The desktop app's own workspace server runs on this machine; a connected server doesn't. */
export const isLocalWorkspace = () => /^(127\.0\.0\.1|localhost|\[::1\])$/.test(location.hostname);
