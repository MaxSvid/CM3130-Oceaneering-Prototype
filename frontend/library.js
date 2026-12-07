import { fetchSurveys, uploadSurvey, deleteSurvey } from "./api.js";

// ---------- State ----------
const state = {
  surveys: [],          // every survey, oldest first
  locations: [],        // known location names
  selected: [],         // up to 2 ids ticked in the table
  file: null,           // the E57 chosen in the drop zone
  uploading: false,
  progress: 0,
  error: "",
};

const NEW_LOCATION = "__new__";      // value of the "+ New location…" option
const POLL_MS = 3000;                // how often to re-check surveys that are preparing
let pollTimer = null;

// ---------- Elements ----------
const $ = (id) => document.getElementById(id);
const el = {
  form: $("upload-form"),
  drop: $("drop-zone"),
  dropTitle: $("drop-title"),
  dropHint: $("drop-hint"),
  scan: $("scan-input"),
  date: $("date-input"),
  dateHint: $("date-hint"),
  locSelect: $("location-select"),
  locNew: $("location-new"),
  label: $("label-input"),
  picture: $("picture-input"),
  uploadBtn: $("upload-btn"),
  progress: $("upload-progress"),
  progressFill: $("progress-fill"),
  progressText: $("progress-text"),
  error: $("upload-error"),
  timeline: $("timeline"),
  count: $("count-label"),
  rows: $("survey-rows"),
  empty: $("empty-msg"),
  selectionText: $("selection-text"),
  compareBtn: $("compare-btn"),
};

// ---------- Helpers ----------
const dateFormat = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric" });
const formatDate = (iso) => dateFormat.format(new Date(`${iso}T00:00`));

/** 1536 -> "1.5 KB", 560_000_000 -> "534 MB" */
function formatSize(bytes) {
  if (!bytes) return "–";
  const units = ["B", "KB", "MB", "GB"];
  let i = 0, n = bytes;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(n < 10 && i > 0 ? 1 : 0)} ${units[i]}`;
}

/** Today as "YYYY-MM-DD" in local time (used as the max of the date picker). */
function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * Suggest a date from a scan name like "Office_121023.e57" (DDMMYY, as the
 * client's scanner names files). Same rule as backend/prepare.py date_from_name.
 * Returns "2023-10-12" or null if there is no valid 6-digit date in the name.
 */
export function dateFromName(name) {
  const m = name.match(/(?<!\d)(\d{2})(\d{2})(\d{2})(?!\d)/);
  if (!m) return null;
  const [, dd, mm, yy] = m;
  const iso = `20${yy}-${mm}-${dd}`;
  const d = new Date(`${iso}T00:00`);
  // reject impossible dates such as 31 02 or month 13 (Date would "roll over")
  if (Number.isNaN(d.getTime()) || d.getDate() !== Number(dd) || d.getMonth() + 1 !== Number(mm)) return null;
  return iso <= todayIso() ? iso : null;
}

/** Make an element with a class and text, without using innerHTML (safe for user text). */
function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const STATUS = {
  ready: { text: "Ready", cls: "badge-ok" },
  preparing: { text: "Preparing…", cls: "badge-warn" },
  failed: { text: "Failed", cls: "badge-bad" },
};

// ---------- Rendering ----------
function renderLocations() {
  const current = el.locSelect.value;
  el.locSelect.replaceChildren(
    ...state.locations.map((name) => new Option(name, name)),
    new Option("+ New location…", NEW_LOCATION),
  );
  el.locSelect.value = state.locations.includes(current) || current === NEW_LOCATION
    ? current : (state.locations[0] ?? NEW_LOCATION);
  el.locNew.hidden = el.locSelect.value !== NEW_LOCATION;
}

function renderForm() {
  if (state.file) {
    el.dropTitle.textContent = state.file.name;
    el.dropHint.textContent = `${formatSize(state.file.size)} · click to choose another file`;
    el.drop.classList.add("has-file");
  } else {
    el.dropTitle.textContent = "Drop an E57 scan here, or click to choose";
    el.dropHint.textContent = ".e57 files up to 2 GB";
    el.drop.classList.remove("has-file");
  }
  const location = el.locSelect.value === NEW_LOCATION ? el.locNew.value.trim() : el.locSelect.value;
  el.uploadBtn.disabled = state.uploading || !state.file || !el.date.value || !location;
  el.uploadBtn.textContent = state.uploading ? "Uploading…" : "Add to library";
  el.form.querySelectorAll("input, select").forEach((input) => { input.disabled = state.uploading; });

  el.progress.hidden = !state.uploading;
  el.progressFill.style.width = `${state.progress}%`;
  el.progressText.textContent = state.progress < 100 ? `${state.progress}%` : "Saving and checking…";

  el.error.hidden = !state.error;
  el.error.textContent = state.error;
}

/** Surveys as dots on a line, spaced by their real dates. */
function renderTimeline() {
  const list = state.surveys;
  el.count.textContent = `${list.length} survey${list.length === 1 ? "" : "s"}`;
  el.timeline.replaceChildren();
  if (!list.length) {
    el.timeline.append(make("p", "hint", "Surveys will appear here by the date they were collected."));
    return;
  }
  const times = list.map((s) => new Date(`${s.date}T00:00`).getTime());
  const first = Math.min(...times), span = Math.max(...times) - first || 1;
  const track = make("div", "timeline-track");
  list.forEach((s, i) => {
    // 4%..96% so the first and last labels are not cut off at the edges
    const left = list.length === 1 ? 50 : 4 + ((times[i] - first) / span) * 92;
    const dot = make("button", "timeline-dot");
    dot.type = "button";
    dot.style.left = `${left}%`;
    dot.classList.toggle("is-selected", state.selected.includes(s.id));
    dot.classList.toggle("is-pending", s.status !== "ready");
    dot.title = `${formatDate(s.date)}${s.label ? ` · ${s.label}` : ""}`;
    dot.setAttribute("aria-label", `${dot.title}, ${STATUS[s.status].text}`);
    dot.disabled = s.status !== "ready";
    dot.addEventListener("click", () => toggleSelect(s.id));
    const text = make("span", `timeline-label${i % 2 ? " is-below" : ""}`);
    text.append(make("strong", "", formatDate(s.date)), make("span", "", s.label || s.location));
    dot.append(text);
    track.append(dot);
  });
  el.timeline.append(track);
}

function renderTable() {
  el.empty.hidden = state.surveys.length > 0;
  // newest first in the table: that is usually the one you just added
  const rows = [...state.surveys].reverse().map((s) => {
    const tr = make("tr");
    tr.classList.toggle("is-selected", state.selected.includes(s.id));

    const check = document.createElement("input");
    check.type = "checkbox";
    check.checked = state.selected.includes(s.id);
    check.disabled = s.status !== "ready";
    check.setAttribute("aria-label", `Select survey of ${formatDate(s.date)}`);
    check.addEventListener("change", () => toggleSelect(s.id));
    const tdCheck = make("td"); tdCheck.append(check);

    const status = STATUS[s.status];
    const badge = make("span", `badge ${status.cls}`, status.text);
    if (s.error) badge.title = s.error;               // hover a "Failed" badge to see why
    const tdStatus = make("td"); tdStatus.append(badge);

    const remove = make("button", "icon-btn icon-btn-sm", "✕");
    remove.type = "button";
    remove.disabled = s.status === "preparing";
    remove.setAttribute("aria-label", `Remove survey of ${formatDate(s.date)}`);
    remove.addEventListener("click", () => removeSurvey(s));
    const tdRemove = make("td"); tdRemove.append(remove);

    tr.append(
      tdCheck,
      make("td", "cell-strong", formatDate(s.date)),
      make("td", "", s.label || "–"),
      make("td", "", s.location),
      make("td", "cell-file", s.file_name || s.scan),
      make("td", "", formatSize(s.bytes)),
      tdStatus,
      tdRemove,
    );
    return tr;
  });
  el.rows.replaceChildren(...rows);
}

function renderSelection() {
  const picked = state.selected.map((id) => state.surveys.find((s) => s.id === id)).filter(Boolean);
  let text = "Select two ready surveys to compare.";
  let ok = false;
  if (picked.length === 1) text = `${formatDate(picked[0].date)} selected · pick one more.`;
  if (picked.length === 2) {
    if (picked[0].location !== picked[1].location) {
      text = "Pick two surveys of the same location.";
    } else {
      const [a, b] = [...picked].sort((x, y) => x.date.localeCompare(y.date));
      text = `Before ${formatDate(a.date)} → After ${formatDate(b.date)}`;
      ok = true;
    }
  }
  el.selectionText.textContent = text;
  el.compareBtn.disabled = !ok;
}

function render() {
  renderForm();
  renderTimeline();
  renderTable();
  renderSelection();
}

// ---------- Actions ----------
function toggleSelect(id) {
  if (state.selected.includes(id)) {
    state.selected = state.selected.filter((x) => x !== id);
  } else {
    // keep at most two: a third tick replaces the oldest pick
    state.selected = [...state.selected, id].slice(-2);
  }
  render();
}

function chooseFile(file) {
  state.error = "";
  if (file && !file.name.toLowerCase().endsWith(".e57")) {
    state.file = null;
    state.error = "The scan must be an .e57 file.";
  } else {
    state.file = file ?? null;
    const suggested = file && dateFromName(file.name);
    if (suggested) {
      el.date.value = suggested;
      el.dateHint.textContent = `Suggested from the file name (${formatDate(suggested)}). Change it if needed.`;
    } else if (file) {
      el.dateHint.textContent = "No date in the file name: enter the date the scan was collected.";
    }
  }
  render();
}

async function submitUpload(event) {
  event.preventDefault();
  if (el.uploadBtn.disabled) return;
  const location = el.locSelect.value === NEW_LOCATION ? el.locNew.value.trim() : el.locSelect.value;

  const form = new FormData();
  form.append("scan", state.file);
  form.append("date", el.date.value);
  form.append("location", location);
  form.append("label", el.label.value.trim());
  if (el.picture.files[0]) form.append("picture", el.picture.files[0]);

  state.uploading = true; state.progress = 0; state.error = "";
  render();
  try {
    const survey = await uploadSurvey(form, (pct) => { state.progress = pct; renderForm(); });
    // reset the form for the next survey (location is kept: you often add several for one place)
    state.file = null;
    el.scan.value = ""; el.picture.value = ""; el.label.value = ""; el.date.value = "";
    el.locNew.value = "";
    el.dateHint.textContent = "Read from the scan name when available.";
    state.selected = [];
    await refresh();
    if (!state.locations.includes(el.locSelect.value)) el.locSelect.value = survey.location;
  } catch (err) {
    state.error = err.message;
  } finally {
    state.uploading = false;
    render();
  }
}

async function removeSurvey(survey) {
  const name = `${formatDate(survey.date)}${survey.label ? ` (${survey.label})` : ""}`;
  // A page-level confirm is fine for a prototype; the uploaded files are deleted for good.
  if (!window.confirm(`Remove the survey of ${name} from the library?`)) return;
  try {
    await deleteSurvey(survey.id);
    state.selected = state.selected.filter((id) => id !== survey.id);
    await refresh();
  } catch (err) {
    state.error = `Could not remove: ${err.message}`;
    render();
  }
}

function openCompare() {
  const picked = state.selected.map((id) => state.surveys.find((s) => s.id === id));
  const [a, b] = picked.sort((x, y) => x.date.localeCompare(y.date));
  window.location.href = `/?${new URLSearchParams({ before: a.id, after: b.id })}`;
}

// ---------- Loading + polling ----------
async function refresh() {
  const data = await fetchSurveys();
  state.surveys = data.surveys;
  state.locations = data.locations;
  // forget selections of surveys that no longer exist or are not ready
  state.selected = state.selected.filter((id) => state.surveys.some((s) => s.id === id && s.status === "ready"));
  renderLocations();
  render();
  schedulePoll();
}

/** While any survey is "preparing", check again every 3 s until it is ready or failed. */
function schedulePoll() {
  clearTimeout(pollTimer);
  if (state.surveys.some((s) => s.status === "preparing")) {
    pollTimer = setTimeout(() => refresh().catch(() => schedulePoll()), POLL_MS);
  }
}

// ---------- Events ----------
el.scan.addEventListener("change", () => chooseFile(el.scan.files[0]));

// drag & drop: preventDefault stops the browser from just opening the file
["dragenter", "dragover"].forEach((type) => el.drop.addEventListener(type, (e) => {
  e.preventDefault();
  el.drop.classList.add("is-dragging");
}));
["dragleave", "drop"].forEach((type) => el.drop.addEventListener(type, (e) => {
  e.preventDefault();
  el.drop.classList.remove("is-dragging");
}));
el.drop.addEventListener("drop", (e) => chooseFile(e.dataTransfer.files[0]));

el.locSelect.addEventListener("change", () => {
  el.locNew.hidden = el.locSelect.value !== NEW_LOCATION;
  if (!el.locNew.hidden) el.locNew.focus();
  renderForm();
});
[el.locNew, el.date].forEach((input) => input.addEventListener("input", renderForm));
el.form.addEventListener("submit", submitUpload);
el.compareBtn.addEventListener("click", openCompare);

// ---------- Start ----------
el.date.max = todayIso();
refresh().catch((err) => {
  state.error = `Could not load surveys: ${err.message}`;
  render();
});