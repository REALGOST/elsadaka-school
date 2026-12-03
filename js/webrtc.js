import {
  doc,
  collection,
  setDoc,
  getDoc,
  updateDoc,
  addDoc,
  onSnapshot,
  deleteDoc,
  query,
  where,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { db, normalizeEmail } from "./firebase-config.js";
import { setBanner, formatMediaError } from "./utils.js";
import { triggerWebPush } from "./push-subscribe.js";
import { t } from "./i18n.js";

const RTC_CONFIG = {
  iceServers: [
    { urls: ["stun:stun1.l.google.com:19302", "stun:stun2.l.google.com:19302"] }
  ]
};

/* =========================================================
   PART A: ZOOM MEETINGS (`zoom_rooms`)
========================================================= */
let zoomPC = null;
let zoomLocalStream = null;
let zoomRemoteStream = null;
let zoomUnsubs = [];
let activeZoomRoomId = null;

export function getActiveZoomRoomId() {
  return activeZoomRoomId;
}

export async function joinOrStartZoomRoom(roomIdRaw, userEmail) {
  await leaveZoomRoom();
  const roomId = roomIdRaw.trim().toLowerCase().replace(/\s+/g, "-");
  if (!roomId) return;

  try {
    zoomLocalStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
  } catch (err) {
    setBanner("zoomStatusBanner", formatMediaError(err), true);
    throw err;
  }

  setBanner("zoomStatusBanner", "");
  activeZoomRoomId = roomId;

  const localVideo = document.getElementById("zoomLocalVideo");
  const remoteVideo = document.getElementById("zoomRemoteVideo");
  localVideo.srcObject = zoomLocalStream;

  zoomRemoteStream = new MediaStream();
  remoteVideo.srcObject = zoomRemoteStream;

  zoomPC = new RTCPeerConnection(RTC_CONFIG);
  zoomLocalStream.getTracks().forEach((track) => zoomPC.addTrack(track, zoomLocalStream));

  zoomPC.ontrack = (event) => {
    event.streams[0].getTracks().forEach((track) => zoomRemoteStream.addTrack(track));
  };

  const roomRef = doc(db, "zoom_rooms", roomId);
  const roomSnap = await getDoc(roomRef);

  if (!roomSnap.exists() || !roomSnap.data()?.offer) {
    // Create Room (Host)
    const callerCandidates = collection(roomRef, "callerCandidates");
    zoomPC.onicecandidate = (e) => {
      if (e.candidate) addDoc(callerCandidates, e.candidate.toJSON());
    };

    const offer = await zoomPC.createOffer();
    await zoomPC.setLocalDescription(offer);

    await setDoc(roomRef, {
      hostEmail: normalizeEmail(userEmail),
      offer: { type: offer.type, sdp: offer.sdp },
      createdAt: serverTimestamp()
    });

    zoomUnsubs.push(
      onSnapshot(roomRef, async (snap) => {
        const data = snap.data();
        if (!zoomPC.currentRemoteDescription && data?.answer) {
          await zoomPC.setRemoteDescription(new RTCSessionDescription(data.answer));
        }
      }),
      onSnapshot(collection(roomRef, "calleeCandidates"), (snap) => {
        snap.docChanges().forEach((ch) => {
          if (ch.type === "added") {
            zoomPC.addIceCandidate(new RTCIceCandidate(ch.doc.data()));
          }
        });
      })
    );
  } else {
    // Join Existing Room (Participant)
    const calleeCandidates = collection(roomRef, "calleeCandidates");
    zoomPC.onicecandidate = (e) => {
      if (e.candidate) addDoc(calleeCandidates, e.candidate.toJSON());
    };

    const offer = roomSnap.data().offer;
    await zoomPC.setRemoteDescription(new RTCSessionDescription(offer));
    const answer = await zoomPC.createAnswer();
    await zoomPC.setLocalDescription(answer);

    await updateDoc(roomRef, {
      answer: { type: answer.type, sdp: answer.sdp },
      joinedBy: normalizeEmail(userEmail)
    });

    zoomUnsubs.push(
      onSnapshot(collection(roomRef, "callerCandidates"), (snap) => {
        snap.docChanges().forEach((ch) => {
          if (ch.type === "added") {
            zoomPC.addIceCandidate(new RTCIceCandidate(ch.doc.data()));
          }
        });
      })
    );
  }
}

export function toggleZoomMic() {
  if (!zoomLocalStream) return false;
  const audioTrack = zoomLocalStream.getAudioTracks()[0];
  if (!audioTrack) return false;
  audioTrack.enabled = !audioTrack.enabled;
  return audioTrack.enabled;
}

export function toggleZoomCamera() {
  if (!zoomLocalStream) return false;
  const videoTrack = zoomLocalStream.getVideoTracks()[0];
  if (!videoTrack) return false;
  videoTrack.enabled = !videoTrack.enabled;
  return videoTrack.enabled;
}

export async function shareZoomScreen() {
  if (!zoomPC || !zoomLocalStream) return;
  try {
    const displayStream = await navigator.mediaDevices.getDisplayMedia({ video: true });
    const screenTrack = displayStream.getVideoTracks()[0];
    const sender = zoomPC.getSenders().find((s) => s.track && s.track.kind === "video");
    if (sender) await sender.replaceTrack(screenTrack);
    document.getElementById("zoomLocalVideo").srcObject = displayStream;

    screenTrack.onended = async () => {
      const camTrack = zoomLocalStream.getVideoTracks()[0];
      if (sender && camTrack) await sender.replaceTrack(camTrack);
      document.getElementById("zoomLocalVideo").srcObject = zoomLocalStream;
    };
  } catch (err) {
    setBanner("zoomStatusBanner", formatMediaError(err), true);
  }
}

export async function leaveZoomRoom() {
  zoomUnsubs.forEach((u) => { try { u(); } catch (_) {} });
  zoomUnsubs = [];

  if (zoomLocalStream) {
    zoomLocalStream.getTracks().forEach((t) => t.stop());
    zoomLocalStream = null;
  }
  if (zoomPC) {
    zoomPC.close();
    zoomPC = null;
  }
  if (activeZoomRoomId) {
    try { await deleteDoc(doc(db, "zoom_rooms", activeZoomRoomId)); } catch (_) {}
    activeZoomRoomId = null;
  }

  const lv = document.getElementById("zoomLocalVideo");
  const rv = document.getElementById("zoomRemoteVideo");
  if (lv) lv.srcObject = null;
  if (rv) rv.srcObject = null;
}

/* =========================================================
   PART B: 1-ON-1 AUDIO & VIDEO CALLS (`calls`)
========================================================= */
let callPC = null;
let callLocalStream = null;
let callRemoteStream = null;
let callUnsubs = [];
let activeCallDocId = null;
let incomingListenerUnsub = null;

export async function startDirectCall({ callerEmail, calleeEmail, video = true }) {
  await hangupDirectCall();
  const cleanCallee = normalizeEmail(calleeEmail);
  if (!cleanCallee) return;

  try {
    callLocalStream = await navigator.mediaDevices.getUserMedia({ audio: true, video });
  } catch (err) {
    setBanner("callStatusBanner", formatMediaError(err), true);
    throw err;
  }

  setBanner("callStatusBanner", "");
  document.getElementById("callLocalVideo").srcObject = callLocalStream;
  callRemoteStream = new MediaStream();
  document.getElementById("callRemoteVideo").srcObject = callRemoteStream;

  callPC = new RTCPeerConnection(RTC_CONFIG);
  callLocalStream.getTracks().forEach((track) => callPC.addTrack(track, callLocalStream));
  callPC.ontrack = (ev) => {
    ev.streams[0].getTracks().forEach((track) => callRemoteStream.addTrack(track));
  };

  const callDocRef = doc(collection(db, "calls"));
  activeCallDocId = callDocRef.id;

  const offerCandidates = collection(callDocRef, "offerCandidates");
  callPC.onicecandidate = (e) => {
    if (e.candidate) addDoc(offerCandidates, e.candidate.toJSON());
  };

  const offer = await callPC.createOffer();
  await callPC.setLocalDescription(offer);

  await setDoc(callDocRef, {
    callerEmail: normalizeEmail(callerEmail),
    calleeEmail: cleanCallee,
    mode: video ? "video" : "audio",
    status: "offering",
    offer: { type: offer.type, sdp: offer.sdp },
    createdAt: serverTimestamp()
  });

  await triggerWebPush({
    targetEmail: cleanCallee,
    title: "Elsadaka School - Incoming Call",
    body: `${callerEmail} is calling you (${video ? "Video" : "Audio"})`,
    tab: "tabCalls"
  });

  callUnsubs.push(
    onSnapshot(callDocRef, async (snap) => {
      const data = snap.data();
      if (!data || data.status === "ended") {
        await hangupDirectCall();
        return;
      }
      if (!callPC.currentRemoteDescription && data.answer) {
        await callPC.setRemoteDescription(new RTCSessionDescription(data.answer));
      }
    }),
    onSnapshot(collection(callDocRef, "answerCandidates"), (snap) => {
      snap.docChanges().forEach((ch) => {
        if (ch.type === "added") {
          callPC.addIceCandidate(new RTCIceCandidate(ch.doc.data()));
        }
      });
    })
  );
}

export function listenForIncomingCalls(myEmail, onIncomingCallback) {
  if (incomingListenerUnsub) incomingListenerUnsub();
  const q = query(
    collection(db, "calls"),
    where("calleeEmail", "==", normalizeEmail(myEmail)),
    where("status", "==", "offering")
  );
  incomingListenerUnsub = onSnapshot(q, (snap) => {
    snap.docChanges().forEach((ch) => {
      if (ch.type === "added") {
        onIncomingCallback(ch.doc.id, ch.doc.data());
      }
    });
  });
}

export async function answerIncomingCall(callId, callData) {
  await hangupDirectCall();
  const wantVideo = callData.mode === "video";

  try {
    callLocalStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: wantVideo });
  } catch (err) {
    setBanner("callStatusBanner", formatMediaError(err), true);
    throw err;
  }

  activeCallDocId = callId;
  document.getElementById("callLocalVideo").srcObject = callLocalStream;
  callRemoteStream = new MediaStream();
  document.getElementById("callRemoteVideo").srcObject = callRemoteStream;

  callPC = new RTCPeerConnection(RTC_CONFIG);
  callLocalStream.getTracks().forEach((track) => callPC.addTrack(track, callLocalStream));
  callPC.ontrack = (ev) => {
    ev.streams[0].getTracks().forEach((track) => callRemoteStream.addTrack(track));
  };

  const callDocRef = doc(db, "calls", callId);
  const answerCandidates = collection(callDocRef, "answerCandidates");
  callPC.onicecandidate = (e) => {
    if (e.candidate) addDoc(answerCandidates, e.candidate.toJSON());
  };

  await callPC.setRemoteDescription(new RTCSessionDescription(callData.offer));
  const answer = await callPC.createAnswer();
  await callPC.setLocalDescription(answer);

  await updateDoc(callDocRef, {
    answer: { type: answer.type, sdp: answer.sdp },
    status: "connected"
  });

  callUnsubs.push(
    onSnapshot(collection(callDocRef, "offerCandidates"), (snap) => {
      snap.docChanges().forEach((ch) => {
        if (ch.type === "added") {
          callPC.addIceCandidate(new RTCIceCandidate(ch.doc.data()));
        }
      });
    }),
    onSnapshot(callDocRef, async (snap) => {
      if (!snap.exists() || snap.data()?.status === "ended") {
        await hangupDirectCall();
      }
    })
  );
}

export async function hangupDirectCall() {
  callUnsubs.forEach((u) => { try { u(); } catch (_) {} });
  callUnsubs = [];

  if (callLocalStream) {
    callLocalStream.getTracks().forEach((tr) => tr.stop());
    callLocalStream = null;
  }
  if (callPC) {
    callPC.close();
    callPC = null;
  }
  if (activeCallDocId) {
    try {
      await updateDoc(doc(db, "calls", activeCallDocId), { status: "ended" });
    } catch (_) {}
    activeCallDocId = null;
  }

  const lv = document.getElementById("callLocalVideo");
  const rv = document.getElementById("callRemoteVideo");
  if (lv) lv.srcObject = null;
  if (rv) rv.srcObject = null;
  document.getElementById("btnHangupCall")?.classList.add("hidden");
  document.getElementById("incomingCallBox")?.classList.add("hidden");
}
