import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { PLYLoader } from "three/addons/loaders/PLYLoader.js";
import { getJSON } from "./api.js";

/** Read a colour from the CSS variables, so the viewer uses the same palette as the page. */
function cssColour(name) {
  return new THREE.Color(getComputedStyle(document.documentElement).getPropertyValue(name).trim());
}

/**
 * @param {HTMLElement} root  the dark .viewer panel
 * @param {{ onStationClick?: (surveyId: string) => void }} options
 */
export function createViewer(root, { onStationClick } = {}) {
  // ---------- Three.js basics: scene (the world), camera (the eye), renderer (draws it) ----------
  const scene = new THREE.Scene();
  scene.background = cssColour("--viewer");

  const camera = new THREE.PerspectiveCamera(55, 1, 0.05, 2000);
  camera.up.set(0, 0, 1);                     // laser scans are Z-up; Three.js is Y-up by default

  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  root.prepend(renderer.domElement);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;              // smooth "glide" after you let go of the mouse

  const status = document.createElement("div");   // "Loading…" / error message in the middle
  status.className = "viewer-status";
  root.append(status);

  const legend = document.createElement("div");   // explains the two tints in "Changes" mode
  legend.className = "viewer-legend";
  legend.innerHTML = '<span><i class="swatch swatch-before"></i>Before</span><span><i class="swatch swatch-after"></i>After</span>';
  legend.hidden = true;
  root.append(legend);

  // ---------- Loading clouds (each survey is downloaded once, then kept in memory) ----------
  const loader = new PLYLoader();
  const cache = new Map();                    // survey id -> Promise<{ geometry, station }>

  function loadSurvey(survey) {
    if (!cache.has(survey.id)) {
      const job = Promise.all([
        loader.loadAsync(`/api/surveys/${encodeURIComponent(survey.id)}/cloud`),
        getJSON(`/api/surveys/${encodeURIComponent(survey.id)}/station`),
      ]).then(([geometry, station]) => {
        // PLY colours are normal screen colours (sRGB); Three.js works in linear colour,
        // so convert once here or the scan looks washed out.
        const colours = geometry.getAttribute("color");
        if (colours) {
          const c = new THREE.Color();
          for (let i = 0; i < colours.count; i++) {
            c.fromBufferAttribute(colours, i).convertSRGBToLinear();
            colours.setXYZ(i, c.r, c.g, c.b);
          }
        }
        return { geometry, station };
      });
      job.catch(() => cache.delete(survey.id));   // allow a retry after an error
      cache.set(survey.id, job);
    }
    return cache.get(survey.id);
  }

  // ---------- What is on screen right now ----------
  const shown = new THREE.Group();            // the clouds + station markers currently displayed
  scene.add(shown);
  let shownKey = null;                         // e.g. "changes|2023|2026"
  let framedLocation = null;                   // only re-frame the camera when the place changes
  let requestId = 0;                           // ignore answers that arrive after a newer request

  function cloud({ geometry }, tint) {
    const material = new THREE.PointsMaterial({
      size: 0.025,                             // metres: each point is drawn as a 2.5 cm square
      vertexColors: Boolean(geometry.getAttribute("color")),
      color: tint ?? 0xffffff,                 // with vertex colours, the final colour = point colour × tint
    });
    return new THREE.Points(geometry, material);
  }

  function stationMarker({ station }, surveyId) {
    const marker = new THREE.Mesh(
      new THREE.SphereGeometry(0.18, 24, 16),
      new THREE.MeshBasicMaterial({ color: cssColour("--station") }),
    );
    marker.position.fromArray(station.position);
    marker.userData.surveyId = surveyId;       // so a click knows which survey's photos to open
    return marker;
  }

  function frame(station) {
    const min = new THREE.Vector3().fromArray(station.bounds_min);
    const max = new THREE.Vector3().fromArray(station.bounds_max);
    const centre = min.clone().add(max).multiplyScalar(0.5);
    const size = max.clone().sub(min).length();
    controls.target.copy(centre);
    camera.position.copy(centre).add(new THREE.Vector3(0.45, -0.65, 0.5).multiplyScalar(size * 0.75));
    camera.near = size / 1000;
    camera.far = size * 20;
    camera.updateProjectionMatrix();
    controls.update();
  }

  /** Show the right cloud(s) for the mode. Safe to call on every render(): it only redraws on a change. */
  async function show({ mode, before, after }) {
    const surveysToShow = mode === "before" ? [before] : mode === "after" ? [after] : [before, after];
    if (surveysToShow.some((s) => !s)) {
      shown.clear(); shownKey = null;
      status.textContent = "Select a date in the calendar.";
      status.hidden = false;
      return;
    }
    const key = [mode, ...surveysToShow.map((s) => s.id)].join("|");
    if (key === shownKey) return;
    shownKey = key;
    const myRequest = ++requestId;

    status.textContent = "Loading 3D scan…";
    status.hidden = false;
    try {
      const loaded = await Promise.all(surveysToShow.map(loadSurvey));
      if (myRequest !== requestId) return;     // the user already picked something else

      shown.clear();
      legend.hidden = mode !== "changes";
      if (mode === "changes") {
        // Both scans on top of each other: Before tinted blue, After tinted amber.
        shown.add(cloud(loaded[0], cssColour("--station")), cloud(loaded[1], cssColour("--warn")));
      } else {
        shown.add(cloud(loaded[0]));
      }
      loaded.forEach((item, i) => shown.add(stationMarker(item, surveysToShow[i].id)));

      const place = surveysToShow[0].location;
      if (place !== framedLocation) { frame(loaded[0].station); framedLocation = place; }
      status.hidden = true;
    } catch (err) {
      if (myRequest !== requestId) return;
      shownKey = null;
      status.textContent = `Could not load the 3D scan: ${err.message}`;
      status.hidden = false;
    }
  }

  /** Turn the camera 30° around the point it looks at (for the ⟲ ⟳ buttons). */
  function rotate(direction) {
    const offset = camera.position.clone().sub(controls.target);
    offset.applyAxisAngle(new THREE.Vector3(0, 0, 1), direction * Math.PI / 6);
    camera.position.copy(controls.target).add(offset);
    controls.update();
  }

  // ---------- Clicking a scan station (raycasting = "what is under the mouse?") ----------
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  let downAt = null;
  renderer.domElement.addEventListener("pointerdown", (e) => { downAt = [e.clientX, e.clientY]; });
  renderer.domElement.addEventListener("pointerup", (e) => {
    // A drag (rotating the view) is not a click: ignore if the mouse moved more than 4 px.
    if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 4) return;
    const box = renderer.domElement.getBoundingClientRect();
    pointer.set(((e.clientX - box.left) / box.width) * 2 - 1, -((e.clientY - box.top) / box.height) * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
    const markers = shown.children.filter((o) => o.isMesh);
    const hit = raycaster.intersectObjects(markers)[0];
    if (hit && onStationClick) onStationClick(hit.object.userData.surveyId);
  });
  renderer.domElement.addEventListener("pointermove", (e) => {
    const box = renderer.domElement.getBoundingClientRect();
    pointer.set(((e.clientX - box.left) / box.width) * 2 - 1, -((e.clientY - box.top) / box.height) * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
    const over = raycaster.intersectObjects(shown.children.filter((o) => o.isMesh)).length > 0;
    renderer.domElement.style.cursor = over ? "pointer" : "grab";
  });

  // ---------- Keep the canvas the size of the panel, and draw every frame ----------
  new ResizeObserver(() => {
    const { clientWidth: w, clientHeight: h } = root;
    renderer.setSize(w, h, false);
    camera.aspect = w / Math.max(h, 1);
    camera.updateProjectionMatrix();
  }).observe(root);

  renderer.setAnimationLoop(() => {
    controls.update();
    renderer.render(scene, camera);
  });

  return { show, rotate };
}