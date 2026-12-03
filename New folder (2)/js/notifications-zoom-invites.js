import {
  collection,
  query,
  where,
  onSnapshot,
  addDoc,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { db, normalizeEmail } from "./firebase-config.js";
import { showAppToast } from "./utils.js";
import { triggerWebPush } from "./push-subscribe.js";

const activeUnsubscribers = [];

export function clearNotificationListeners() {
  while (activeUnsubscribers.length) {
    const unsub = activeUnsubscribers.pop();
    try { unsub(); } catch (_) {}
  }
}

/**
 * Broadcasts a Zoom room invite to Firestore & triggers Web Push
 */
export async function sendZoomRoomInvite({ roomId, hostEmail, targetEmail = "all" }) {
  await addDoc(collection(db, "zoom_rooms", roomId, "invites"), {
    roomId,
    hostEmail: normalizeEmail(hostEmail),
    targetEmail: normalizeEmail(targetEmail),
    createdAt: serverTimestamp()
  });

  await triggerWebPush({
    targetEmail,
    title: "Elsadaka School - Zoom Meeting",
    body: `${hostEmail} invited you to join room: ${roomId}`,
    tab: "tabZoomMeeting"
  });
}

/**
 * Attaches real-time in-app notification listeners for evaluations, videos, calls, and messages
 */
export function startRealtimeEventHooks(userEmail, onNavigateTab) {
  clearNotificationListeners();
  const cleanEmail = normalizeEmail(userEmail);
  const bootTime = Date.now();

  // 1. Incoming Calls hook
  const callsQ = query(
    collection(db, "calls"),
    where("calleeEmail", "==", cleanEmail),
    where("status", "==", "offering")
  );
  activeUnsubscribers.push(
    onSnapshot(callsQ, (snap) => {
      snap.docChanges().forEach((ch) => {
        if (ch.type === "added") {
          const data = ch.doc.data();
          showAppToast(`📞 ${data.callerEmail}`);
          if (typeof onNavigateTab === "function") onNavigateTab("tabCalls");
        }
      });
    })
  );

  // 2. New Educational Videos hook
  activeUnsubscribers.push(
    onSnapshot(collection(db, "videos"), (snap) => {
      snap.docChanges().forEach((ch) => {
        if (ch.type === "added") {
          const v = ch.doc.data();
          const createdMs = v.createdAt?.toMillis?.() || 0;
          if (createdMs > bootTime) {
            showAppToast(`🎬 ${v.title}`);
          }
        }
      });
    })
  );
}
