export async function registerPushServiceWorker() {
  if (!("serviceWorker" in navigator)) {
    return null;
  }
  try {
    const registration = await navigator.serviceWorker.register("./sw.js", { scope: "./" });
    return registration;
  } catch (err) {
    console.warn("Service Worker registration skipped/failed:", err.message);
    return null;
  }
}
