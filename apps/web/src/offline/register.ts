// The service worker (sw.js) keeps the app and the files it showed on this
// device. Production builds only: in dev, Vite serves modules the worker
// doesn't know about.
export function registerServiceWorker(): void {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch((err: unknown) => {
      // No worker (an iOS app without app-bound domains, a private window): the app works online as before.
      console.info("Offline app copy unavailable:", err);
    });
  });
}

