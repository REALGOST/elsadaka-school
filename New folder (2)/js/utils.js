import { t } from "./i18n.js";

/**
 * Normalizes preset or custom class names into consistent Firestore document keys
 * Example: "2 Prep B" -> "2_prep_b"
 */
export function normalizeClassKey(rawName = "") {
  return String(rawName)
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "_")
    .replace(/[^a-z0-9_\u0600-\u06FF]/g, "");
}

/**
 * Deterministic sorted shared roomId for 1-on-1 private chat
 */
export function buildSortedRoomId(emailA = "", emailB = "") {
  const pair = [emailA.trim().toLowerCase(), emailB.trim().toLowerCase()].sort();
  return `${pair[0]}__${pair[1]}`;
}

/**
 * Compresses an uploaded image file via Canvas to DataURL (safe for Firestore docs)
 */
export function compressImageFile(file, maxWidth = 720, quality = 0.72) {
  return new Promise((resolve, reject) => {
    if (!file || !file.type.startsWith("image/")) {
      reject(new Error("Invalid image file"));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Failed to read file"));
    reader.onload = (ev) => {
      const img = new Image();
      img.onerror = () => reject(new Error("Failed to decode image"));
      img.onload = () => {
        let { width, height } = img;
        if (width > maxWidth) {
          height = Math.round((height * maxWidth) / width);
          width = maxWidth;
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  });
}

let toastTimer = null;
export function showAppToast(message, duration = 3800) {
  const toastEl = document.getElementById("appToast");
  if (!toastEl) return;
  toastEl.textContent = message;
  toastEl.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.add("hidden"), duration);
}

export function setBanner(elId, message, isError = false) {
  const el = document.getElementById(elId);
  if (!el) return;
  if (!message) {
    el.classList.add("hidden");
    el.textContent = "";
    return;
  }
  el.textContent = message;
  el.classList.toggle("error", Boolean(isError));
  el.classList.remove("hidden");
}

export function formatMediaError(err) {
  console.error("Media error:", err);
  return `${t("mediaDenied")} (${err?.name || "DeviceError"})`;
}
