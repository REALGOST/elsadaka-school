import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signInWithPopup,
  sendSignInLinkToEmail,
  isSignInWithEmailLink,
  signInWithEmailLink,
  updatePassword,
  signOut
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  addDoc,
  collection,
  query,
  where,
  orderBy,
  onSnapshot,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

import {
  auth,
  db,
  googleProvider,
  normalizeEmail,
  isSuperOwner,
  isScheduleAdmin,
  resolveEffectiveRole,
  isTeacherOrStaff,
  SHOW_SUPER_OWNER_IN_USER_LISTS
} from "./firebase-config.js";
import { initLanguage, t } from "./i18n.js";
import {
  normalizeClassKey,
  buildSortedRoomId,
  compressImageFile,
  showAppToast,
  setBanner
} from "./utils.js";
import { registerPushServiceWorker } from "./push-register.js";
import { subscribeUserToPush, triggerWebPush } from "./push-subscribe.js";
import {
  startRealtimeEventHooks,
  clearNotificationListeners,
  sendZoomRoomInvite
} from "./notifications-zoom-invites.js";
import {
  joinOrStartZoomRoom,
  toggleZoomMic,
  toggleZoomCamera,
  shareZoomScreen,
  leaveZoomRoom,
  getActiveZoomRoomId,
  startDirectCall,
  listenForIncomingCalls,
  answerIncomingCall,
  hangupDirectCall
} from "./webrtc.js";
import {
  extractPdfClassSections,
  renderExtractedPdfCards,
  publishExtractedSchedules
} from "./pdf-admin.js";

/* =========================================================
   GLOBAL STATE
========================================================= */
let currentUser = null;
let currentUserDoc = null;
let currentRole = "student";
let currentClassKey = normalizeClassKey("2 Prep B");
let currentPrivateRoomId = null;
let pendingIncomingCall = null;

let unsubEval = null;
let unsubVideos = null;
let unsubUsers = null;
let unsubClassSchedule = null;
let unsubClassChat = null;
let unsubPrivateChat = null;

/* =========================================================
   THEME, STICKY NAV, SCROLL-TOP & NETWORK TOAST
========================================================= */
function initTheme() {
  const savedTheme = localStorage.getItem("elsadaka_theme") || "light";
  applyTheme(savedTheme);

  document.getElementById("themeToggleBtn")?.addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    applyTheme(next);
  });
}

function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  localStorage.setItem("elsadaka_theme", theme);
  const icon = document.getElementById("themeIcon");
  if (icon) icon.textContent = theme === "dark" ? "☀️" : "🌙";
}

function initScrollAndNetworkUI() {
  const nav = document.getElementById("mainNav");
  const scrollBtn = document.getElementById("scrollTopBtn");

  window.addEventListener("scroll", () => {
    const y = window.scrollY;
    if (nav) nav.classList.toggle("is-sticky", y > 82);
    if (scrollBtn) scrollBtn.classList.toggle("hidden", y < 260);
  });

  scrollBtn?.addEventListener("click", () => {
    window.scrollTo({ top: 0, behavior: "smooth" });
  });

  const netToast = document.getElementById("networkToast");
  const showNetStatus = (online) => {
    if (!netToast) return;
    netToast.textContent = online ? t("netOnline") : t("netOffline");
    netToast.className = `network-toast ${online ? "online" : "offline"}`;
    if (online) {
      setTimeout(() => netToast.classList.add("hidden"), 3200);
    }
  };

  window.addEventListener("online", () => showNetStatus(true));
  window.addEventListener("offline", () => showNetStatus(false));
}

/* =========================================================
   PUBLIC TABS & ACCOUNT DRAWER
========================================================= */
function initPublicSubTabs() {
  document.querySelectorAll(".sub-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".sub-tab").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".pub-panel").forEach((p) => p.classList.add("hidden"));
      btn.classList.add("active");
      document.getElementById(btn.dataset.pubtab)?.classList.remove("hidden");
    });
  });
}

function openDrawer() {
  document.getElementById("accountDrawer")?.classList.remove("hidden");
  document.getElementById("drawerBackdrop")?.classList.remove("hidden");
}

function closeDrawer() {
  document.getElementById("accountDrawer")?.classList.add("hidden");
  document.getElementById("drawerBackdrop")?.classList.add("hidden");
}

function initAccountDrawer() {
  document.getElementById("avatarMenuBtn")?.addEventListener("click", openDrawer);
  document.getElementById("closeDrawerBtn")?.addEventListener("click", closeDrawer);
  document.getElementById("drawerBackdrop")?.addEventListener("click", closeDrawer);

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeDrawer();
  });

  document.getElementById("btnSaveProfile")?.addEventListener("click", async () => {
    if (!currentUser) return;
    try {
      const displayName = document.getElementById("drawerDisplayName").value.trim();
      const fileInput = document.getElementById("drawerAvatarInput");
      const updates = { displayName, updatedAt: serverTimestamp() };

      if (fileInput.files?.[0]) {
        updates.photoDataUrl = await compressImageFile(fileInput.files[0], 320, 0.75);
      }

      await setDoc(doc(db, "users", normalizeEmail(currentUser.email)), updates, { merge: true });
      setBanner("drawerStatus", t("profileSaved"));
      await refreshUserProfileDoc(currentUser);
    } catch (err) {
      setBanner("drawerStatus", err.message, true);
    }
  });

  document.getElementById("btnChangePassword")?.addEventListener("click", async () => {
    if (!currentUser) return;
    const newPass = document.getElementById("drawerNewPassword").value;
    if (!newPass || newPass.length < 6) {
      setBanner("drawerStatus", "Password must be at least 6 characters.", true);
      return;
    }
    try {
      await updatePassword(currentUser, newPass);
      document.getElementById("drawerNewPassword").value = "";
      setBanner("drawerStatus", t("passwordUpdated"));
    } catch (err) {
      setBanner("drawerStatus", err.message, true);
    }
  });

  document.getElementById("btnEnablePush")?.addEventListener("click", async () => {
    if (!currentUser) return;
    try {
      await subscribeUserToPush(currentUser.email);
      setBanner("drawerStatus", "Web Push notifications enabled!");
    } catch (err) {
      setBanner("drawerStatus", err.message, true);
    }
  });

  const doSignOut = async () => {
    closeDrawer();
    await leaveZoomRoom();
    await hangupDirectCall();
    await signOut(auth);
  };

  document.getElementById("btnLogoutDrawer")?.addEventListener("click", doSignOut);
  document.getElementById("bannedSignOutBtn")?.addEventListener("click", doSignOut);
}

/* =========================================================
   TAB NAVIGATION (Auto-closes Account Drawer)
========================================================= */
export function switchTab(tabId) {
  closeDrawer();
  document.querySelectorAll(".nav-tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tabId);
  });
  document.querySelectorAll(".tab-panel").forEach((panel) => {
    panel.classList.toggle("hidden", panel.id !== tabId);
  });
}

function initMainTabs() {
  document.querySelectorAll(".nav-tab").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  // Check URL query param `?tab=` from Service Worker notification clicks
  const params = new URLSearchParams(window.location.search);
  const targetTab = params.get("tab");
  if (targetTab && document.getElementById(targetTab)) {
    switchTab(targetTab);
  }
}

/* =========================================================
   AUTHENTICATION HANDLERS
========================================================= */
function initAuthUI() {
  // Password eye toggle
  document.getElementById("togglePwdBtn")?.addEventListener("click", () => {
    const pwd = document.getElementById("authPassword");
    pwd.type = pwd.type === "password" ? "text" : "password";
  });

  // Sign In
  document.getElementById("authForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = document.getElementById("authEmail").value.trim();
    const password = document.getElementById("authPassword").value;
    try {
      setBanner("authStatusBanner", "");
      await signInWithEmailAndPassword(auth, email, password);
    } catch (err) {
      setBanner("authStatusBanner", err.message, true);
    }
  });

  // Sign Up
  document.getElementById("btnSignUp")?.addEventListener("click", async () => {
    const email = document.getElementById("authEmail").value.trim();
    const password = document.getElementById("authPassword").value;
    const selectedRole = document.getElementById("authRole").value === "teacher" ? "teacher" : "student";
    if (!email || !password) {
      setBanner("authStatusBanner", "Please enter both email and password.", true);
      return;
    }
    try {
      const cred = await createUserWithEmailAndPassword(auth, email, password);
      await ensureUserDocument(cred.user, selectedRole);
    } catch (err) {
      setBanner("authStatusBanner", err.message, true);
    }
  });

  // Email Sign-In Link
  document.getElementById("btnEmailLink")?.addEventListener("click", async () => {
    const email = document.getElementById("authEmail").value.trim();
    if (!email) {
      setBanner("authStatusBanner", "Enter your email first to receive a sign-in link.", true);
      return;
    }
    try {
      await sendSignInLinkToEmail(auth, email, {
        url: window.location.origin + window.location.pathname,
        handleCodeInApp: true
      });
      localStorage.setItem("elsadaka_emailForSignIn", email);
      setBanner("authStatusBanner", t("emailLinkSent"));
    } catch (err) {
      setBanner("authStatusBanner", err.message, true);
    }
  });

  // Complete Email Sign-In Link if returning from inbox
  if (isSignInWithEmailLink(auth, window.location.href)) {
    let email = localStorage.getItem("elsadaka_emailForSignIn");
    if (!email) email = window.prompt("Please confirm your email address:");
    if (email) {
      signInWithEmailLink(auth, email, window.location.href)
        .then((res) => {
          localStorage.removeItem("elsadaka_emailForSignIn");
          window.history.replaceState({}, document.title, window.location.pathname);
          return ensureUserDocument(res.user, "student");
        })
        .catch((err) => setBanner("authStatusBanner", err.message, true));
    }
  }

  // Google Sign-In
  document.getElementById("btnGoogleSignIn")?.addEventListener("click", async () => {
    try {
      const selectedRole = document.getElementById("authRole").value === "teacher" ? "teacher" : "student";
      const res = await signInWithPopup(auth, googleProvider);
      await ensureUserDocument(res.user, selectedRole);
    } catch (err) {
      setBanner("authStatusBanner", err.message, true);
    }
  });
}

async function ensureUserDocument(user, fallbackRole = "student") {
  const emailKey = normalizeEmail(user.email);
  const ref = doc(db, "users", emailKey);
  const snap = await getDoc(ref);
  if (!snap.exists()) {
    await setDoc(ref, {
      email: emailKey,
      displayName: user.displayName || emailKey.split("@")[0],
      role: isSuperOwner(emailKey) ? "staff" : fallbackRole,
      banned: false,
      photoDataUrl: user.photoURL || "",
      createdAt: serverTimestamp()
    });
  }
}

async function refreshUserProfileDoc(user) {
  const emailKey = normalizeEmail(user.email);
  const snap = await getDoc(doc(db, "users", emailKey));
  currentUserDoc = snap.exists() ? snap.data() : { email: emailKey, role: "student" };
  currentRole = resolveEffectiveRole(currentUserDoc, emailKey);

  // Render Header & Drawer Avatar
  const avatarUrl = currentUserDoc.photoDataUrl || user.photoURL || "";
  const headerImg = document.getElementById("headerAvatarImg");
  const headerFb = document.getElementById("headerAvatarFallback");
  const drawerImg = document.getElementById("drawerAvatarImg");
  const drawerFb = document.getElementById("drawerAvatarFallback");

  if (avatarUrl) {
    headerImg.src = avatarUrl;
    drawerImg.src = avatarUrl;
    headerImg.classList.remove("hidden");
    drawerImg.classList.remove("hidden");
    headerFb.classList.add("hidden");
    drawerFb.classList.add("hidden");
  } else {
    headerImg.classList.add("hidden");
    drawerImg.classList.add("hidden");
    headerFb.classList.remove("hidden");
    drawerFb.classList.remove("hidden");
  }

  document.getElementById("drawerUserEmail").textContent = emailKey;
  document.getElementById("drawerUserRoleBadge").textContent = currentRole.toUpperCase();
  document.getElementById("drawerDisplayName").value = currentUserDoc.displayName || "";
  document.getElementById("privateCustomSenderName").value = currentUserDoc.displayName || emailKey;
}

/* =========================================================
   HOME & EVALUATIONS + VIDEOS
========================================================= */
function bindHomeListeners() {
  const emailKey = normalizeEmail(currentUser.email);

  // Student's own evaluation real-time listener
  if (unsubEval) unsubEval();
  unsubEval = onSnapshot(doc(db, "evaluations", emailKey), (snap) => {
    if (!snap.exists()) {
      document.getElementById("studentGradeVal").textContent = "—";
      document.getElementById("studentNotesVal").textContent = "—";
      document.getElementById("studentUpdatedByVal").textContent = "";
      return;
    }
    const d = snap.data();
    document.getElementById("studentGradeVal").textContent = d.grade || "—";
    document.getElementById("studentNotesVal").textContent = d.notes || "—";
    document.getElementById("studentUpdatedByVal").textContent = d.updatedBy
      ? `${t("updatedByPrefix")}${d.updatedBy}`
      : "";
  });

  // Educational videos list
  if (unsubVideos) unsubVideos();
  unsubVideos = onSnapshot(query(collection(db, "videos"), orderBy("createdAt", "desc")), (snap) => {
    const ul = document.getElementById("videoLinksList");
    ul.innerHTML = "";
    snap.forEach((docSnap) => {
      const v = docSnap.data();
      const li = document.createElement("li");
      li.innerHTML = `<a href="${v.url}" target="_blank" rel="noopener noreferrer">▶️ ${v.title}</a>`;
      if (isTeacherOrStaff(currentRole, emailKey)) {
        const delBtn = document.createElement("button");
        delBtn.className = "msg-delete-btn";
        delBtn.textContent = "✕";
        delBtn.onclick = () => deleteDoc(doc(db, "videos", docSnap.id));
        li.appendChild(delBtn);
      }
      ul.appendChild(li);
    });
  });

  // Populate User Dropdowns (Respecting Super Owner Visibility Rule)
  if (unsubUsers) unsubUsers();
  unsubUsers = onSnapshot(collection(db, "users"), (snap) => {
    const studentSel = document.getElementById("evalStudentSelect");
    const privateSel = document.getElementById("privateUserSelect");
    const callSel = document.getElementById("callTargetSelect");

    [studentSel, privateSel, callSel].forEach((sel) => {
      if (sel) sel.innerHTML = `<option value="">--</option>`;
    });

    snap.forEach((uDoc) => {
      const u = uDoc.data();
      const uEmail = normalizeEmail(u.email);
      if (!uEmail || uEmail === emailKey) return;

      // Super owner visibility rule in user lists
      if (isSuperOwner(uEmail) && !SHOW_SUPER_OWNER_IN_USER_LISTS && !isSuperOwner(emailKey)) {
        return;
      }

      const label = `${u.displayName || uEmail} (${u.role || "student"})`;

      if (u.role === "student" && studentSel) {
        studentSel.insertAdjacentHTML("beforeend", `<option value="${uEmail}">${label}</option>`);
      }
      privateSel?.insertAdjacentHTML("beforeend", `<option value="${uEmail}">${label}</option>`);
      callSel?.insertAdjacentHTML("beforeend", `<option value="${uEmail}">${label}</option>`);
    });
  });
}

function initHomeActions() {
  document.getElementById("evalStudentSelect")?.addEventListener("change", (e) => {
    if (e.target.value) document.getElementById("evalStudentEmail").value = e.target.value;
  });

  document.getElementById("btnSaveEvaluation")?.addEventListener("click", async () => {
    const targetEmail = normalizeEmail(
      document.getElementById("evalStudentEmail").value ||
        document.getElementById("evalStudentSelect").value
    );
    const grade = document.getElementById("evalGradeInput").value.trim();
    const notes = document.getElementById("evalNotesInput").value.trim();

    if (!targetEmail || !grade) {
      setBanner("evalStatusBanner", "Please select a student and enter a grade.", true);
      return;
    }

    try {
      await setDoc(
        doc(db, "evaluations", targetEmail),
        {
          studentEmail: targetEmail,
          grade,
          notes,
          updatedBy: currentUserDoc?.displayName || currentUser.email,
          updatedAt: serverTimestamp()
        },
        { merge: true }
      );
      setBanner("evalStatusBanner", t("evalSaved"));
      await triggerWebPush({
        targetEmail,
        title: "Elsadaka School - Evaluation Updated",
        body: `New grade posted: ${grade}`,
        tab: "tabHome"
      });
    } catch (err) {
      setBanner("evalStatusBanner", err.message, true);
    }
  });

  document.getElementById("btnClearEvaluation")?.addEventListener("click", () => {
    document.getElementById("evalStudentSelect").value = "";
    document.getElementById("evalStudentEmail").value = "";
    document.getElementById("evalGradeInput").value = "";
    document.getElementById("evalNotesInput").value = "";
    setBanner("evalStatusBanner", "");
  });

  document.getElementById("btnAddVideo")?.addEventListener("click", async () => {
    const title = document.getElementById("videoTitleInput").value.trim();
    const url = document.getElementById("videoUrlInput").value.trim();
    if (!title || !url) return;

    await addDoc(collection(db, "videos"), {
      title,
      url,
      addedBy: currentUser.email,
      createdAt: serverTimestamp()
    });
    document.getElementById("videoTitleInput").value = "";
    document.getElementById("videoUrlInput").value = "";
  });

  document.getElementById("btnToggleBan")?.addEventListener("click", async () => {
    const target = normalizeEmail(document.getElementById("banTargetEmail").value);
    if (!target || isSuperOwner(target)) return;
    const ref = doc(db, "users", target);
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const nextBan = !snap.data().banned;
      await updateDoc(ref, { banned: nextBan });
      showAppToast(`${target}: banned = ${nextBan}`);
    }
  });
}

/* =========================================================
   CLASS GROUPS & SCHEDULES (`class_schedules` & `class_messages`)
========================================================= */
function loadClassGroup(rawName) {
  const key = normalizeClassKey(rawName);
  if (!key) return;
  currentClassKey = key;
  document.getElementById("activeClassBadge").textContent = key;

  if (unsubClassSchedule) unsubClassSchedule();
  unsubClassSchedule = onSnapshot(doc(db, "class_schedules", key), (snap) => {
    const textEl = document.getElementById("classScheduleText");
    const imgEl = document.getElementById("classScheduleImg");
    const noImgEl = document.getElementById("noScheduleImgMsg");
    const editArea = document.getElementById("editScheduleTextarea");

    if (!snap.exists()) {
      textEl.textContent = t("noScheduleYet");
      imgEl.classList.add("hidden");
      noImgEl.classList.remove("hidden");
      if (editArea) editArea.value = "";
      return;
    }

    const d = snap.data();
    textEl.textContent = d.textSchedule || t("noScheduleYet");
    if (editArea) editArea.value = d.textSchedule || "";

    if (d.imageDataUrl) {
      imgEl.src = d.imageDataUrl;
      imgEl.classList.remove("hidden");
      noImgEl.classList.add("hidden");
    } else {
      imgEl.classList.add("hidden");
      noImgEl.classList.remove("hidden");
    }
  });

  if (unsubClassChat) unsubClassChat();
  const q = query(
    collection(db, "class_messages"),
    where("classKey", "==", key),
    orderBy("createdAt", "asc")
  );
  unsubClassChat = onSnapshot(q, (snap) => {
    const box = document.getElementById("classChatMessages");
    box.innerHTML = "";
    const myEmail = normalizeEmail(currentUser.email);

    snap.forEach((mDoc) => {
      const m = mDoc.data();
      const mine = m.senderEmail === myEmail;
      const div = document.createElement("div");
      div.className = `msg-bubble ${mine ? "mine" : ""}`;
      div.innerHTML = `
        <div class="msg-meta">
          <strong>${m.senderName || m.senderEmail}</strong>
        </div>
        <div>${escapeHtml(m.text)}</div>
      `;
      if (mine || isTeacherOrStaff(currentRole, myEmail)) {
        const del = document.createElement("button");
        del.className = "msg-delete-btn";
        del.textContent = "🗑️";
        del.onclick = () => deleteDoc(doc(db, "class_messages", mDoc.id));
        div.querySelector(".msg-meta").appendChild(del);
      }
      box.appendChild(div);
    });
    box.scrollTop = box.scrollHeight;
  });
}

function initClassGroupsUI() {
  document.getElementById("presetClassSelect")?.addEventListener("change", (e) => {
    loadClassGroup(e.target.value);
  });

  document.getElementById("btnLoadClass")?.addEventListener("click", () => {
    const custom = document.getElementById("customClassInput").value.trim();
    const preset = document.getElementById("presetClassSelect").value;
    loadClassGroup(custom || preset);
  });

  document.getElementById("btnToggleScheduleImg")?.addEventListener("click", () => {
    document.getElementById("scheduleImageContainer")?.classList.toggle("hidden");
  });

  document.getElementById("btnSaveClassSchedule")?.addEventListener("click", async () => {
    const textSchedule = document.getElementById("editScheduleTextarea").value.trim();
    const imgInput = document.getElementById("scheduleImgInput");
    const payload = {
      classKey: currentClassKey,
      textSchedule,
      updatedBy: currentUser.email,
      updatedAt: serverTimestamp()
    };
    if (imgInput.files?.[0]) {
      payload.imageDataUrl = await compressImageFile(imgInput.files[0], 900, 0.75);
    }
    await setDoc(doc(db, "class_schedules", currentClassKey), payload, { merge: true });
    showAppToast("Class schedule saved!");
  });

  document.getElementById("classChatForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = document.getElementById("classChatInput");
    const text = input.value.trim();
    if (!text) return;
    input.value = "";

    await addDoc(collection(db, "class_messages"), {
      classKey: currentClassKey,
      text,
      senderEmail: normalizeEmail(currentUser.email),
      senderName: currentUserDoc?.displayName || currentUser.email,
      createdAt: serverTimestamp()
    });
  });
}

/* =========================================================
   PRIVATE 1-ON-1 CHAT (`private_messages`)
========================================================= */
function openPrivateChatRoom(targetEmailRaw) {
  const targetEmail = normalizeEmail(targetEmailRaw);
  const myEmail = normalizeEmail(currentUser.email);
  if (!targetEmail || targetEmail === myEmail) return;

  currentPrivateRoomId = buildSortedRoomId(myEmail, targetEmail);
  document.getElementById("activePrivateRoomId").textContent = currentPrivateRoomId;

  if (unsubPrivateChat) unsubPrivateChat();
  const q = query(
    collection(db, "private_messages"),
    where("roomId", "==", currentPrivateRoomId),
    orderBy("createdAt", "asc")
  );

  unsubPrivateChat = onSnapshot(q, (snap) => {
    const box = document.getElementById("privateChatMessages");
    box.innerHTML = "";
    snap.forEach((docSnap) => {
      const m = docSnap.data();
      const mine = m.senderEmail === myEmail;
      const div = document.createElement("div");
      div.className = `msg-bubble ${mine ? "mine" : ""}`;
      div.innerHTML = `
        <div class="msg-meta">
          <strong>${escapeHtml(m.senderName || m.senderEmail)}</strong>
        </div>
        <div>${escapeHtml(m.text)}</div>
      `;
      if (mine || isSuperOwner(myEmail)) {
        const del = document.createElement("button");
        del.className = "msg-delete-btn";
        del.textContent = "🗑️";
        del.onclick = () => deleteDoc(doc(db, "private_messages", docSnap.id));
        div.querySelector(".msg-meta").appendChild(del);
      }
      box.appendChild(div);
    });
    box.scrollTop = box.scrollHeight;
  });
}

function initPrivateChatUI() {
  document.getElementById("privateUserSelect")?.addEventListener("change", (e) => {
    if (e.target.value) document.getElementById("privateTargetEmail").value = e.target.value;
  });

  document.getElementById("btnOpenPrivateRoom")?.addEventListener("click", () => {
    const target =
      document.getElementById("privateTargetEmail").value ||
      document.getElementById("privateUserSelect").value;
    openPrivateChatRoom(target);
  });

  document.getElementById("privateChatForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!currentPrivateRoomId) {
      showAppToast("Select a recipient and open the chat first.");
      return;
    }
    const input = document.getElementById("privateChatInput");
    const text = input.value.trim();
    if (!text) return;
    input.value = "";

    const senderName =
      document.getElementById("privateCustomSenderName").value.trim() ||
      currentUserDoc?.displayName ||
      currentUser.email;

    const targetEmail = normalizeEmail(
      document.getElementById("privateTargetEmail").value ||
        document.getElementById("privateUserSelect").value
    );

    await addDoc(collection(db, "private_messages"), {
      roomId: currentPrivateRoomId,
      senderEmail: normalizeEmail(currentUser.email),
      recipientEmail: targetEmail,
      senderName,
      text,
      createdAt: serverTimestamp()
    });

    await triggerWebPush({
      targetEmail,
      title: `Message from ${senderName}`,
      body: text.slice(0, 80),
      tab: "tabPrivateChat"
    });
  });
}

/* =========================================================
   ZOOM, CALLS & PDF SCHEDULE ADMIN UI
========================================================= */
function initZoomAndCallsUI() {
  // Zoom Room Actions
  document.getElementById("btnJoinZoom")?.addEventListener("click", async () => {
    const room = document.getElementById("zoomRoomInput").value.trim();
    if (!room) return;
    await joinOrStartZoomRoom(room, currentUser.email);
    document.getElementById("zoomMediaToolbar")?.classList.remove("hidden");
    document.getElementById("btnLeaveZoom")?.classList.remove("hidden");
    document.getElementById("btnInviteZoom")?.classList.remove("hidden");
  });

  document.getElementById("btnInviteZoom")?.addEventListener("click", async () => {
    const roomId = getActiveZoomRoomId();
    if (!roomId) return;
    await sendZoomRoomInvite({ roomId, hostEmail: currentUser.email });
    showAppToast("Zoom room invite sent!");
  });

  document.getElementById("btnToggleMic")?.addEventListener("click", () => {
    const on = toggleZoomMic();
    showAppToast(on ? "Microphone unmuted" : "Microphone muted");
  });

  document.getElementById("btnToggleCam")?.addEventListener("click", () => {
    const on = toggleZoomCamera();
    showAppToast(on ? "Camera ON" : "Camera OFF");
  });

  document.getElementById("btnShareScreen")?.addEventListener("click", shareZoomScreen);

  document.getElementById("btnLeaveZoom")?.addEventListener("click", async () => {
    await leaveZoomRoom();
    document.getElementById("zoomMediaToolbar")?.classList.add("hidden");
    document.getElementById("btnLeaveZoom")?.classList.add("hidden");
    document.getElementById("btnInviteZoom")?.classList.add("hidden");
  });

  // Direct Audio / Video Calls
  document.getElementById("callTargetSelect")?.addEventListener("change", (e) => {
    if (e.target.value) document.getElementById("callTargetEmail").value = e.target.value;
  });

  const initiateCall = async (video) => {
    const callee =
      document.getElementById("callTargetEmail").value ||
      document.getElementById("callTargetSelect").value;
    if (!callee) return;
    await startDirectCall({ callerEmail: currentUser.email, calleeEmail: callee, video });
    document.getElementById("btnHangupCall")?.classList.remove("hidden");
  };

  document.getElementById("btnStartAudioCall")?.addEventListener("click", () => initiateCall(false));
  document.getElementById("btnStartVideoCall")?.addEventListener("click", () => initiateCall(true));
  document.getElementById("btnHangupCall")?.addEventListener("click", hangupDirectCall);

  document.getElementById("btnAnswerCall")?.addEventListener("click", async () => {
    if (!pendingIncomingCall) return;
    document.getElementById("incomingCallBox")?.classList.add("hidden");
    document.getElementById("btnHangupCall")?.classList.remove("hidden");
    await answerIncomingCall(pendingIncomingCall.id, pendingIncomingCall.data);
    pendingIncomingCall = null;
  });

  document.getElementById("btnRejectCall")?.addEventListener("click", async () => {
    if (pendingIncomingCall) {
      await updateDoc(doc(db, "calls", pendingIncomingCall.id), { status: "ended" });
      pendingIncomingCall = null;
    }
    document.getElementById("incomingCallBox")?.classList.add("hidden");
  });
}

function initPdfAdminUI() {
  document.getElementById("btnParsePdf")?.addEventListener("click", async () => {
    const file = document.getElementById("pdfScheduleFileInput").files?.[0];
    if (!file) {
      setBanner("pdfAdminStatus", "Please select a PDF schedule file first.", true);
      return;
    }
    try {
      setBanner("pdfAdminStatus", "Parsing PDF with PDF.js...");
      const sections = await extractPdfClassSections(file);
      renderExtractedPdfCards(sections);
      setBanner("pdfAdminStatus", "Review and edit extracted class schedules below before publishing.");
    } catch (err) {
      setBanner("pdfAdminStatus", err.message, true);
    }
  });

  document.getElementById("btnPublishAllPdf")?.addEventListener("click", async () => {
    try {
      await publishExtractedSchedules(currentUser.email);
    } catch (err) {
      setBanner("pdfAdminStatus", err.message, true);
    }
  });
}

function escapeHtml(str = "") {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/* =========================================================
   BOOT & AUTH STATE ORCHESTRATION
========================================================= */
document.addEventListener("DOMContentLoaded", () => {
  initLanguage();
  initTheme();
  initScrollAndNetworkUI();
  initPublicSubTabs();
  initAccountDrawer();
  initMainTabs();
  initAuthUI();
  initHomeActions();
  initClassGroupsUI();
  initPrivateChatUI();
  initZoomAndCallsUI();
  initPdfAdminUI();
  registerPushServiceWorker();

  onAuthStateChanged(auth, async (user) => {
    currentUser = user;

    const loginScreen = document.getElementById("loginScreen");
    const bannedScreen = document.getElementById("bannedScreen");
    const mainApp = document.getElementById("mainAppContent");
    const avatarBtn = document.getElementById("avatarMenuBtn");

    if (!user) {
      clearNotificationListeners();
      loginScreen.classList.remove("hidden");
      bannedScreen.classList.add("hidden");
      mainApp.classList.add("hidden");
      avatarBtn.classList.add("hidden");
      return;
    }

    await ensureUserDocument(user);
    await refreshUserProfileDoc(user);

    const emailKey = normalizeEmail(user.email);

    // Non-admin Banned Check
    if (currentUserDoc?.banned && !isSuperOwner(emailKey) && currentRole !== "staff") {
      loginScreen.classList.add("hidden");
      mainApp.classList.add("hidden");
      avatarBtn.classList.add("hidden");
      bannedScreen.classList.remove("hidden");
      return;
    }

    // Authorized Active User
    loginScreen.classList.add("hidden");
    bannedScreen.classList.add("hidden");
    mainApp.classList.remove("hidden");
    avatarBtn.classList.remove("hidden");

    // Role-based UI panels
    const canTeachOrManage = isTeacherOrStaff(currentRole, emailKey);
    document.getElementById("teacherStaffPanel")?.classList.toggle("hidden", !canTeachOrManage);
    document.getElementById("classScheduleEditor")?.classList.toggle("hidden", !canTeachOrManage);
    document.getElementById("staffModerationBox")?.classList.toggle(
      "hidden",
      !(currentRole === "staff" || isSuperOwner(emailKey))
    );

    // Schedule Distribution Admin Tab Visibility
    const canDistributePdf = isScheduleAdmin(currentUserDoc, emailKey);
    document.getElementById("navBtnAiAdmin")?.classList.toggle("hidden", !canDistributePdf);

    // Start Real-time Data & Notification Hooks
    bindHomeListeners();
    loadClassGroup("2 Prep B");
    startRealtimeEventHooks(emailKey, switchTab);

    listenForIncomingCalls(emailKey, (callId, callData) => {
      pendingIncomingCall = { id: callId, data: callData };
      document.getElementById("incomingCallText").textContent =
        `${t("incomingCallFrom")} ${callData.callerEmail} (${callData.mode})`;
      document.getElementById("incomingCallBox")?.classList.remove("hidden");
    });
  });
});
