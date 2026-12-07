/**
 * Photos card: Before/After photos with a swipe slider and coloured change outlines.
 * The slider only changes one CSS variable (--split), so dragging is smooth:
 * no images are reloaded while you drag.
 */
import { pictureUrl } from "./api.js";

const SVG = "http://www.w3.org/2000/svg";

function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Create the photo view inside `root` (the .photos-frame element). */
export function createPhotos(root) {
  let pairKey = null;      // which two photos are currently loaded
  let overlayKey = null;   // which comparison result is currently drawn
  let svg = null;

  /** Show a message instead of photos (no photo, error, nothing selected). */
  function message(text) {
    root.replaceChildren(make("p", "photos-message", text));
    root.style.removeProperty("aspect-ratio");
    pairKey = overlayKey = null;
    svg = null;
  }

  /** Load the photos for a new pair of surveys. */
  function loadPair(before, after, view) {
    root.replaceChildren();
    const afterImg = make("img", "photo");
    afterImg.alt = `Photo from ${after.date} (After)`;
    afterImg.src = pictureUrl(after.id, "after", view);
    // Make the frame exactly the photo's shape, so outlines line up at any window size.
    afterImg.addEventListener("load", () => {
      root.style.aspectRatio = `${afterImg.naturalWidth} / ${afterImg.naturalHeight}`;
    });
    afterImg.addEventListener("error", () => message(view !== null ? `No scanner photo ${view + 1} for ${after.date}.` : `No photo for ${after.date}. Add it as data/${after.picture ?? "pictures/…"}`));
    root.append(afterImg);

    if (before) {
      const beforeImg = make("img", "photo photo-before");
      beforeImg.alt = `Photo from ${before.date} (Before)`;
      beforeImg.src = pictureUrl(before.id, "before", view);
      beforeImg.addEventListener("error", () => message(view !== null ? `No scanner photo ${view + 1} for ${before.date}.` : `No photo for ${before.date}. Add it as data/${before.picture ?? "pictures/…"}`));
      svg = document.createElementNS(SVG, "svg");
      svg.setAttribute("class", "photo-overlay");
      svg.setAttribute("preserveAspectRatio", "none");
      root.append(beforeImg, svg, make("div", "photo-divider"),
        make("span", "photo-label photo-label-before", "Before"),
        make("span", "photo-label photo-label-after", "After"));
    } else {
      svg = null;
    }
    overlayKey = null;
  }

  /** Draw one outline per changed region (coordinates are After-photo pixels). */
  function drawOverlay(compare, show) {
    const key = show && compare ? `${compare.before}|${compare.after}|${compare.view}` : "off";
    if (!svg || key === overlayKey) return;
    overlayKey = key;
    svg.replaceChildren();
    if (key === "off") return;

    const { width, height } = compare.image_size;
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    const fontSize = Math.round(width * 0.02);
    for (const region of compare.regions) {
      const group = document.createElementNS(SVG, "g");
      group.setAttribute("class", `region region-${region.severity}`);

      const shape = document.createElementNS(SVG, "polygon");
      shape.setAttribute("points", region.polygon.map(([x, y]) => `${x},${y}`).join(" "));
      shape.setAttribute("vector-effect", "non-scaling-stroke");

      const title = document.createElementNS(SVG, "title");   // tooltip on hover
      title.textContent = region.description ?? `Change ${region.id}: ${region.severity} · ${region.area_percent}% of the photo`;

      const label = document.createElementNS(SVG, "text");
      label.setAttribute("class", "region-label");
      label.setAttribute("x", region.x + fontSize * 0.4);
      label.setAttribute("y", region.y + fontSize * 1.1);
      label.setAttribute("font-size", fontSize);
      label.textContent = String(region.id);

      group.append(title, shape, label);
      svg.append(group);
    }
  }

  return {
    /** Bring the view up to date. Cheap to call often: it only redraws what changed. */
    update({ before, after, compare, showChanges, split, view = null }) {
      if (!after) { message("Select a date in the calendar."); return; }
      const key = `${before?.id ?? "-"}|${after.id}|${view}`;
      if (key !== pairKey) { pairKey = key; loadPair(before, after, view); }
      this.setSplit(before ? split : 100);
      drawOverlay(compare, showChanges);
    },

    /** Move the swipe line (0 = all After, 100 = all Before). */
    setSplit(split) {
      root.style.setProperty("--split", `${split}%`);
    },
  };
}