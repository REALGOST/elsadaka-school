import { doc, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { db } from "./firebase-config.js";
import { normalizeClassKey, setBanner } from "./utils.js";

const KNOWN_CLASSES = [
  "1 Prep A",
  "1 Prep B",
  "2 Prep A",
  "2 Prep B",
  "2 Prep C",
  "2 Prep D",
  "3 Prep A"
];

export async function extractPdfClassSections(file) {
  if (!window.pdfjsLib) {
    throw new Error("PDF.js library is still loading. Please try again in a moment.");
  }
  window.pdfjsLib.GlobalWorkerOptions.workerSrc =
    "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";

  const arrayBuffer = await file.arrayBuffer();
  const pdf = await window.pdfjsLib.getDocument({ data: arrayBuffer }).promise;

  let fullText = "";
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    const strings = content.items.map((item) => item.str);
    fullText += `\n--- Page ${i} ---\n` + strings.join(" ");
  }

  // Split into sections per preset class or fallback to page/general blocks
  const extracted = [];
  KNOWN_CLASSES.forEach((clsName) => {
    const regex = new RegExp(`(${clsName}[\\s\\S]{0,650})`, "i");
    const match = fullText.match(regex);
    extracted.push({
      className: clsName,
      classKey: normalizeClassKey(clsName),
      scheduleText: match ? match[1].trim() : ""
    });
  });

  // If none matched, populate first card with full extracted text so admin can split/edit manually
  if (extracted.every((item) => !item.scheduleText)) {
    extracted[0].scheduleText = fullText.trim();
  }

  return extracted;
}

export function renderExtractedPdfCards(sections) {
  const container = document.getElementById("pdfExtractedContainer");
  if (!container) return;
  container.innerHTML = "";

  sections.forEach((sec) => {
    const card = document.createElement("div");
    card.className = "card";
    card.innerHTML = `
      <div class="form-group">
        <label>Class Name</label>
        <input type="text" class="pdf-cls-name" value="${sec.className}" />
      </div>
      <div class="form-group">
        <label>Extracted Schedule (Editable)</label>
        <textarea rows="6" class="pdf-cls-text">${sec.scheduleText}</textarea>
      </div>
    `;
    container.appendChild(card);
  });

  document.getElementById("btnPublishAllPdf")?.classList.remove("hidden");
}

export async function publishExtractedSchedules(adminEmail) {
  const cards = document.querySelectorAll("#pdfExtractedContainer .card");
  let publishedCount = 0;

  for (const card of cards) {
    const clsName = card.querySelector(".pdf-cls-name")?.value?.trim();
    const scheduleText = card.querySelector(".pdf-cls-text")?.value?.trim();
    if (!clsName || !scheduleText) continue;

    const classKey = normalizeClassKey(clsName);
    await setDoc(
      doc(db, "class_schedules", classKey),
      {
        classKey,
        className: clsName,
        textSchedule: scheduleText,
        updatedBy: adminEmail,
        updatedAt: serverTimestamp()
      },
      { merge: true }
    );
    publishedCount++;
  }

  setBanner("pdfAdminStatus", `Published ${publishedCount} class schedule(s) to Firestore.`);
}
