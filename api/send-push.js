import webPush from "web-push";
import { initializeApp, getApps, cert } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";

const SUPER_OWNER_EMAIL = "mahraban2000@gmail.com";

if (!getApps().length && process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
  initializeApp({
    credential: cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON))
  });
}

if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
  webPush.setVapidDetails(
    process.env.VAPID_SUBJECT || "mailto:elsadaka.school.obour@gmail.com",
    process.env.VAPID_PUBLIC_KEY,
    process.env.VAPID_PRIVATE_KEY
  );
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method Not Allowed" });
  }

  const authHeader = req.headers.authorization || "";
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return res.status(401).json({ error: "Missing or malformed Authorization header" });
  }

  let decodedToken;
  try {
    decodedToken = await getAuth().verifyIdToken(match[1]);
  } catch (err) {
    return res.status(401).json({ error: "Invalid or expired Firebase ID token" });
  }

  const callerEmail = String(decodedToken.email || "").trim().toLowerCase();
  if (!callerEmail) {
    return res.status(401).json({ error: "Authenticated token lacks an email address" });
  }

  try {
    const { targetEmail, title, body, tab = "tabHome" } = req.body || {};
    if (!targetEmail || !title) {
      return res.status(400).json({ error: "Missing targetEmail or title" });
    }

    const adminDb = getFirestore();
    const cleanTarget = String(targetEmail).trim().toLowerCase();

    const callerSnap = await adminDb.collection("users").doc(callerEmail).get();
    const callerData = callerSnap.exists ? callerSnap.data() : {};
    const isOwner = callerEmail === SUPER_OWNER_EMAIL;

    if (callerData?.banned === true && !isOwner && callerData?.role !== "staff") {
      return res.status(403).json({ error: "Suspended accounts cannot send notifications" });
    }

    if (cleanTarget === "all") {
      const isAuthorizedBroadcaster =
        isOwner || callerData?.role === "teacher" || callerData?.role === "staff";
      if (!isAuthorizedBroadcaster) {
        return res.status(403).json({ error: "Only teachers or staff can broadcast notifications" });
      }
    }

    const payload = JSON.stringify({
      title: String(title).slice(0, 120),
      body: String(body || "").slice(0, 300),
      tab: String(tab || "tabHome")
    });

    const targets = [];
    if (cleanTarget === "all") {
      const snap = await adminDb.collection("push_subscriptions").get();
      snap.forEach((d) => {
        if (d.id !== callerEmail) targets.push(d.data());
      });
    } else {
      const docSnap = await adminDb.collection("push_subscriptions").doc(cleanTarget).get();
      if (docSnap.exists) targets.push(docSnap.data());
    }

    const results = await Promise.allSettled(
      targets
        .filter((t) => t?.subscription?.endpoint)
        .map((t) => webPush.sendNotification(t.subscription, payload))
    );

    return res.status(200).json({ sent: results.length });
  } catch (err) {
    console.error("Push send error:", err);
    return res.status(500).json({ error: err.message });
  }
}