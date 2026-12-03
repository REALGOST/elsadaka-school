import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth,
  GoogleAuthProvider
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

export const firebaseConfig = {
  apiKey: "AIzaSyD1o37KUgl6QClFLpgNejT_ZZQhw1S9fPs",
  authDomain: "elsadaka-school.firebaseapp.com",
  projectId: "elsadaka-school",
  storageBucket: "elsadaka-school.firebasestorage.app",
  messagingSenderId: "200899599812",
  appId: "1:200899599812:web:610e9569b886ec4d52d891",
  measurementId: "G-97WQRLE080"
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);
export const googleProvider = new GoogleAuthProvider();

export const SUPER_OWNER_EMAIL = "mahraban2000@gmail.com";
export const SCHEDULE_ADMINS = [
  SUPER_OWNER_EMAIL,
  "elsadaka.school.obour@gmail.com"
];

export const SHOW_SUPER_OWNER_IN_USER_LISTS = false;

export function normalizeEmail(email = "") {
  return String(email).trim().toLowerCase();
}

export function isSuperOwner(email) {
  return normalizeEmail(email) === SUPER_OWNER_EMAIL;
}

export function isScheduleAdmin(userDoc, email) {
  const clean = normalizeEmail(email);
  if (SCHEDULE_ADMINS.includes(clean)) return true;
  return Boolean(userDoc?.isScheduleAdmin === true);
}

export function resolveEffectiveRole(userDoc, email) {
  if (isSuperOwner(email)) return "staff";
  const r = userDoc?.role;
  if (r === "staff" || r === "teacher" || r === "student") return r;
  return "student";
}

export function isTeacherOrStaff(role, email) {
  if (isSuperOwner(email)) return true;
  return role === "teacher" || role === "staff";
}