import { doc, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { auth, db, normalizeEmail } from "./firebase-config.js";
import { registerPushServiceWorker } from "./push-register.js";

export const VAPID_PUBLIC_KEY = "BBwhJoxoCFC-_DniDzN6PuAKju6gXTMvRoRL1BD73pEpTWok8MfBShUkHnDVDGBi40T2l84jA5HJHfqqn2VgO4Q";

function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = atob(base64);
  return Uint8Array.from([...rawData].map((char) => char.charCodeAt(0)));
}

export async function subscribeUserToPush(userEmail) {
  if (!("Notification" in window) || !("PushManager" in window)) {
    throw new Error("Push notifications are not supported by this browser.");
  }

  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    throw new Error("Notification permission denied.");
  }

  const reg = await registerPushServiceWorker();
  if (!reg) throw new Error("Service worker unavailable.");

  let subscription = await reg.pushManager.getSubscription();
  if (!subscription) {
    subscription = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
    });
  }

  const emailKey = normalizeEmail(userEmail);
  await setDoc(
    doc(db, "push_subscriptions", emailKey),
    {
      email: emailKey,
      subscription: subscription.toJSON(),
      updatedAt: serverTimestamp()
    },
    { merge: true }
  );

  return subscription;
}

export async function triggerWebPush({ targetEmail, title, body, tab }) {
  try {
    const user = auth.currentUser;
    if (!user) return;

    const idToken = await user.getIdToken();
    await fetch("/api/send-push", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${idToken}`
      },
      body: JSON.stringify({ targetEmail, title, body, tab })
    });
  } catch (err) {
    console.debug("Push dispatch skipped:", err.message);
  }
}