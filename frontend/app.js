import { fetchSurveys, fetchCompare } from "./api.js";
import { renderCalendar, monthOf } from "./calendar.js";
import { createPhotos } from "./pictures.js";
import { createViewer } from "./viewer3d.js";

// Which photo the photos card starts with: 1 = "Scanner view 2" (change to null for the survey photo)
const DEFAULT_VIEW = 1;

// ---------- State: everything the page needs to know ----------
const state = {
  surveys: [],          // ready surveys for this location, oldest first
  location: null,
  picks: [],            // up to 2 selected survey ids, in the order they were clicked
  beforeId: null,       // earlier of the two picks (derived from picks)
  afterId: null,        // later of the two picks, or the only pick (derived)
  month: null,          // month shown in the calendar, "YYYY-MM"
  mode: "after",        // 3D view: "before" | "after" | "changes"
  showChanges: false,   // the "Show changes" switch
  photosOpen: false,    // is the photos card visible?
  split: 50,            // photo swipe position, 0-100
  compare: null,        // last comparison: { key, data } or { key, error }
  comparing: null,      // key of the comparison being fetched right now
  view: DEFAULT_VIEW,   // photos: null = survey photo, 0-5 = scanner photo from the E57
  notice: "",           // why fewer than two surveys can be shown (empty = all fine)
};

// ---------- Shortcuts to page elements ----------
const $ = (id) => document.getElementById(id);
const el = {
  location: $("location-name"),
  calendarHint: $("calendar-hint"),
  calendar: $("calendar"),
  beforeDate: $("before-date"),
  afterDate: $("after-date"),
  viewTag: $("view-tag"),
  changesSwitch: $("changes-switch"),
  photosBtn: $("photos-btn"),
  photosCard: $("photos-card"),
  photosSub: $("photos-sub"),
  photosClose: $("photos-close"),
  summaryCard: $("summary-card"),
  summaryTotal: $("summary-total"),
  summaryList: $("summary-list"),
  photosSplit: $("photos-split"),
  photoView: $("photo-view"),
  photosSlider: document.querySelector(".photos-slider"),
  rotateLeft: $("rotate-left"),
  rotateRight: $("rotate-right"),
  segments: document.querySelectorAll(".segment"),
};

// ---------- Helpers ----------
const dateFormat = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric" });

/** "2023-12-05" -> "05 Dec 2023". The "T00:00" stops the date shifting by time zone. */
export function formatDate(isoDate) {
  return dateFormat.format(new Date(`${isoDate}T00:00`));
}

function surveyById(id) {
  return state.surveys.find((s) => s.id === id) ?? null;
}

/** Can we compare? Only with two different surveys selected. */
function canCompare() {
  return Boolean(state.beforeId && state.afterId && state.beforeId !== state.afterId);
}

/** Set the picks and work out Before/After: the earlier date is always Before. */
function setPicks(picks) {
  state.picks = picks;
  const sorted = picks.map(surveyById).filter(Boolean).sort((a, b) => a.date.localeCompare(b.date));
  state.beforeId = sorted.length === 2 ? sorted[0].id : null;
  state.afterId = sorted.at(-1)?.id ?? null;
}

/** A survey day was clicked in the calendar. */
function pickSurvey(id) {
  const picks = state.picks;
  if (picks.includes(id)) setPicks(picks.filter((p) => p !== id));   // click again = unselect
  else if (picks.length < 2) setPicks([...picks, id]);                 // add
  else setPicks([picks[1], id]);                                       // replace the older click
  render();
}

/** "before|after|view" for the selected pair, or null if we cannot compare. */
function compareKey() {
  return canCompare() ? `${state.beforeId}|${state.afterId}|${state.view}` : null;
}

/** The comparison result for the CURRENT pair (null if not loaded yet). */
function currentCompare() {
  return state.compare && state.compare.key === compareKey() ? state.compare : null;
}

/** Fetch the comparison when it is needed and not already loaded or loading. */
async function loadCompareIfNeeded() {
  const key = compareKey();
  if (!state.showChanges || !key || currentCompare() || state.comparing === key) return;
  state.comparing = key;
  try {
    state.compare = { key, data: await fetchCompare(state.beforeId, state.afterId, state.view) };
  } catch (err) {
    state.compare = { key, error: err.message };
  }
  state.comparing = null;
  render();
}

// ---------- The two "widgets" that keep their own drawing (photos and 3D) ----------
const photos = createPhotos($("photos"));

// Clicking a blue scan-station marker in the 3D view opens the photos.
const viewer = createViewer($("viewer"), {
  onStationClick: () => {
    state.photosOpen = true;
    render();
    el.photosCard.scrollIntoView({ behavior: "smooth" });
  },
});

// ---------- Render: make the screen match the state ----------
function renderSummary() {
  const result = currentCompare();
  el.summaryList.replaceChildren();
  if (!result) { el.summaryTotal.textContent = "Comparing photos…"; return; }
  if (result.error) { el.summaryTotal.textContent = "–"; el.summaryList.textContent = result.error; return; }

  const { summary, regions, source } = result.data;
  el.summaryTotal.textContent = `${summary.regions} change${summary.regions === 1 ? "" : "s"}`;
  const share = document.createElement("p");
  share.className = "summary-text";
  share.textContent = summary.text ?? `${summary.changed_percent}% of the photo changed`;
  el.summaryList.append(share);
  if (source === "scanner") {
    const note = document.createElement("p");
    note.className = "hint";
    note.textContent = "Scanner photos: each survey's scanner stood in a slightly different spot, so some outlines can come from the camera position, not the room.";
    el.summaryList.append(note);
  }
  for (const region of regions) {
    const row = document.createElement("div");
    row.className = "summary-item";
    const name = document.createElement("span");
    name.textContent = `${region.id}. ${region.description ?? `Change ${region.id} · ${region.area_percent}%`}`;
    const badge = document.createElement("span");
    badge.className = `badge ${region.severity === "major" ? "badge-bad" : "badge-warn"}`;
    badge.textContent = region.severity === "major" ? "Major" : "Small";
    row.append(name, badge);
    el.summaryList.append(row);
  }
}

function showDate(node, survey) {
  node.textContent = survey ? formatDate(survey.date) : "Select a date";
  node.classList.toggle("date-empty", !survey);
}

function render() {
  const before = surveyById(state.beforeId);
  const after = surveyById(state.afterId);
  const compare = canCompare();

  el.location.textContent = state.location ?? "No location";
  el.calendarHint.textContent = state.notice || DEFAULT_HINT;
  el.calendarHint.classList.toggle("is-warning", Boolean(state.notice));

  renderCalendar(el.calendar, {
    surveys: state.surveys,
    month: state.month,
    beforeId: state.beforeId,
    afterId: state.afterId,
    onPick: pickSurvey,
    onMonth: (month) => { state.month = month; render(); },
  });

  showDate(el.beforeDate, before);
  showDate(el.afterDate, after);

  // Before/Changes need two dates; fall back to "after" when they are not possible.
  if (!compare && state.mode !== "after") state.mode = "after";
  for (const btn of el.segments) {
    btn.setAttribute("aria-pressed", String(btn.dataset.mode === state.mode));
    btn.disabled = btn.dataset.mode !== "after" && !compare;
  }

  const shown = state.mode === "before" ? before : after;
  el.viewTag.textContent =
    state.mode === "changes" && before && after
      ? `${formatDate(before.date)} → ${formatDate(after.date)}`
      : shown ? formatDate(shown.date) : "–";

  // "Show changes" switch + summary card
  el.changesSwitch.disabled = !compare;
  el.changesSwitch.setAttribute("aria-checked", String(state.showChanges && compare));
  el.summaryCard.hidden = !(state.showChanges && compare);
  if (state.showChanges && compare) renderSummary();

  // Photos card
  el.photosCard.hidden = !state.photosOpen;
  el.photosBtn.setAttribute("aria-expanded", String(state.photosOpen));
  el.photosBtn.textContent = state.photosOpen ? "Hide photos" : "Open photos";
  el.photosSub.textContent =
    before && after ? `${formatDate(before.date)} (left) · ${formatDate(after.date)} (right)`
    : after ? formatDate(after.date) : "–";
  el.photosSlider.hidden = !compare;
  el.photoView.value = state.view === null ? "survey" : String(state.view);
  photos.update({
    before: compare ? before : null,
    after,
    compare: currentCompare()?.data ?? null,
    showChanges: state.showChanges && compare,
    split: state.split,
    view: state.view,
  });

  // 3D view (only redraws when the mode or the dates change)
  viewer.show({ mode: state.mode, before, after });

  loadCompareIfNeeded();
}

// ---------- Events: change state, then render ----------
for (const btn of el.segments) {
  btn.addEventListener("click", () => { state.mode = btn.dataset.mode; render(); });
}
el.changesSwitch.addEventListener("click", () => {
  state.showChanges = !state.showChanges;
  if (state.showChanges) state.photosOpen = true;   // the outlines are drawn on the photos
  render();
});
// The slider moves many times per second: update only the photos, not the whole page.
el.photosSplit.addEventListener("input", () => {
  state.split = Number(el.photosSplit.value);
  photos.setSplit(state.split);
});
el.photoView.addEventListener("change", () => {
  state.view = el.photoView.value === "survey" ? null : Number(el.photoView.value);
  render();
});
el.rotateLeft.addEventListener("click", () => viewer.rotate(-1));
el.rotateRight.addEventListener("click", () => viewer.rotate(+1));
el.photosBtn.addEventListener("click", () => { state.photosOpen = !state.photosOpen; render(); });
el.photosClose.addEventListener("click", () => { state.photosOpen = false; render(); el.photosBtn.focus(); });

// ---------- Start: load the surveys ----------
const DEFAULT_HINT = "Click two survey days: the earlier one is Before.";

/** Why a location shows fewer than two surveys (still preparing, failed, or only one added). */
function noticeFor(all, location) {
  const here = all.filter((s) => s.location === location);
  const preparing = here.filter((s) => s.status === "preparing").length;
  const failed = here.filter((s) => s.status === "failed").length;
  const ready = here.filter((s) => s.status === "ready").length;
  if (preparing) return `${preparing} survey${preparing > 1 ? "s" : ""} at this location ${preparing > 1 ? "are" : "is"} still preparing. Refresh this page when it shows Ready in the Survey library.`;
  if (failed) return `${failed} survey${failed > 1 ? "s" : ""} at this location failed to prepare. Open the Survey library and hover the red Failed badge to see why.`;
  if (ready < 2) return "Only one survey at this location. Add another one in the Survey library with exactly the same location to compare.";
  return "";
}

async function init() {
  try {
    const data = await fetchSurveys();
    const ready = data.surveys.filter((s) => s.status === "ready");

    // The library page opens us as /?before=<id>&after=<id>.
    const params = new URLSearchParams(location.search);
    const byId = (id) => ready.find((s) => s.id === id);
    const wantedAfter = byId(params.get("after"));
    const wantedBefore = byId(params.get("before"));

    // Otherwise: the newest location that has at least two ready surveys.
    const countAt = (loc) => ready.filter((s) => s.location === loc).length;
    const newestPair = [...ready].reverse().find((s) => countAt(s.location) >= 2);
    state.location = (wantedAfter ?? newestPair ?? ready.at(-1))?.location ?? null;
    state.surveys = ready.filter((s) => s.location === state.location);
    state.notice = noticeFor(data.surveys, state.location);

    const picks = wantedAfter
      ? [wantedBefore, wantedAfter].filter(Boolean).map((s) => s.id)
      : state.surveys.slice(-2).map((s) => s.id);
    setPicks(picks);
    const shownSurvey = surveyById(state.afterId);
    state.month = shownSurvey ? monthOf(shownSurvey.date) : null;
  } catch (err) {
    el.location.textContent = `Could not load surveys: ${err.message}`;
  }
  render();
}

init();