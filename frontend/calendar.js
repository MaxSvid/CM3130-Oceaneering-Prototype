/**
 * Calendar widget (plan §7.10).
 *
 * It does NOT keep its own state. app.js tells it what to show (surveys,
 * selected ids, month) and the calendar reports clicks back through
 * onPick / onMonth. app.js then changes the state and calls render() again.
 */

const WEEKDAYS = ["M", "T", "W", "T", "F", "S", "S"];
const monthTitle = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric" });
const dayLabel = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric" });
const chipLabel = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric" });

/** "2023-12-05" -> "2023-12" */
export const monthOf = (isoDate) => isoDate.slice(0, 7);

/** Small helper to create an element with a class and text. */
function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Arrow button for previous / next month. */
function arrowButton(direction, targetMonth, onMonth) {
  const btn = make("button", "icon-btn cal-arrow");
  btn.type = "button";
  btn.setAttribute("aria-label", direction === "prev" ? "Previous survey month" : "Next survey month");
  btn.innerHTML = direction === "prev"
    ? '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M10 3 5 8l5 5"/></svg>'
    : '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m6 3 5 5-5 5"/></svg>';
  btn.disabled = !targetMonth;
  btn.dataset.focusKey = direction;
  btn.addEventListener("click", () => onMonth(targetMonth));
  return btn;
}

/**
 * Draw the calendar into `root`.
 * @param {HTMLElement} root
 * @param {{surveys: object[], month: string, beforeId: string|null, afterId: string|null,
 *          onPick: (id: string) => void, onMonth: (month: string) => void}} opts
 */
export function renderCalendar(root, { surveys, month, beforeId, afterId, onPick, onMonth }) {
  // Redrawing replaces the buttons. Remember which one had keyboard focus,
  // so we can give focus back to its new copy at the end.
  const focusKey = root.contains(document.activeElement) ? document.activeElement.dataset.focusKey : null;
  root.replaceChildren();
  if (!surveys.length) {
    root.append(make("p", "hint", "No ready surveys for this location yet."));
    return;
  }

  // Which months have surveys? (sorted, no duplicates) -> where ◀ ▶ can jump.
  const months = [...new Set(surveys.map((s) => monthOf(s.date)))].sort();
  const index = months.indexOf(month);
  const prevMonth = index > 0 ? months[index - 1] : null;
  const nextMonth = index >= 0 && index < months.length - 1 ? months[index + 1] : null;

  // Survey per date in this month: "2023-12-05" -> survey
  const byDate = new Map(surveys.filter((s) => monthOf(s.date) === month).map((s) => [s.date, s]));

  // --- Header: ◀  December 2023  ▶
  const [year, monthNumber] = month.split("-").map(Number);
  const first = new Date(year, monthNumber - 1, 1);
  const head = make("div", "cal-head");
  head.append(
    arrowButton("prev", prevMonth, onMonth),
    make("div", "cal-title", monthTitle.format(first)),
    arrowButton("next", nextMonth, onMonth),
  );

  // --- Weekday names
  const weekdays = make("div", "cal-weekdays");
  weekdays.setAttribute("aria-hidden", "true");
  for (const name of WEEKDAYS) weekdays.append(make("span", "", name));

  // --- Day grid
  const grid = make("div", "cal-grid");
  const leadingBlanks = (first.getDay() + 6) % 7;            // Monday = 0
  const daysInMonth = new Date(year, monthNumber, 0).getDate();
  for (let i = 0; i < leadingBlanks; i++) grid.append(make("span"));

  for (let day = 1; day <= daysInMonth; day++) {
    const iso = `${month}-${String(day).padStart(2, "0")}`;
    const survey = byDate.get(iso);
    const btn = make("button", "cal-day", String(day));
    btn.type = "button";
    btn.dataset.focusKey = iso;

    if (!survey) {
      btn.disabled = true;                                   // only survey days are clickable
    } else {
      const role = survey.id === beforeId ? "Before" : survey.id === afterId ? "After" : null;
      btn.classList.add("is-survey");
      if (role) btn.classList.add(role === "Before" ? "is-before" : "is-after");
      btn.setAttribute("aria-pressed", String(Boolean(role)));
      btn.setAttribute("aria-label",
        `${dayLabel.format(new Date(`${iso}T00:00`))}, survey${survey.label ? ` "${survey.label}"` : ""}${role ? `, selected as ${role}` : ""}`);
      btn.addEventListener("click", () => onPick(survey.id));
    }
    grid.append(btn);
  }

  // --- Chips: one per survey, jump to its month
  const chips = make("div", "cal-chips");
  for (const s of surveys) {
    const chip = make("button", "chip", chipLabel.format(new Date(`${s.date}T00:00`)));
    chip.type = "button";
    chip.dataset.focusKey = `chip-${s.id}`;
    if (monthOf(s.date) === month) chip.classList.add("is-active");
    chip.addEventListener("click", () => onMonth(monthOf(s.date)));
    chips.append(chip);
  }

  root.append(head, weekdays, grid, chips);
  if (focusKey) root.querySelector(`[data-focus-key="${focusKey}"]:not(:disabled)`)?.focus();
}