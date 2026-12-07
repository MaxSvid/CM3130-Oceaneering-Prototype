/**
 * Small helpers for talking to the backend. Both pages import from here,
 * so every request is made (and every error is handled) the same way.
 */

/** GET a JSON endpoint. Throws an Error with the server's message if it fails. */
export async function getJSON(url) {
  const res = await fetch(url);
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try { detail = (await res.json()).detail ?? detail; } catch { /* not JSON */ }
    throw new Error(detail);
  }
  return res.json();
}

/** All surveys (oldest first) and the location list. */
export function fetchSurveys(location) {
  const query = location ? `?location=${encodeURIComponent(location)}` : "";
  return getJSON(`/api/surveys${query}`);
}

/** URL of a survey's photo (used as an <img src>). */
export function pictureUrl(surveyId, role, view = null) {
  const query = new URLSearchParams();
  if (role) query.set("role", role);            // "before" | "after" (demo photo fallback)
  if (view !== null) query.set("view", view);   // scanner photo N from the E57
  return `/api/surveys/${encodeURIComponent(surveyId)}/picture?${query}`;
}

/** Changed regions between the Before and After photos (plan §5.3). */
export function fetchCompare(beforeId, afterId, view = null) {
  const query = new URLSearchParams({ before: beforeId, after: afterId });
  if (view !== null) query.set("view", view);
  return getJSON(`/api/compare?${query}`);
}

/** Send any request and return its JSON, with the same error handling as getJSON. */
async function sendJSON(url, options) {
  const res = await fetch(url, options);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.detail ?? `HTTP ${res.status}`);
  return body;
}

/** Remove a survey from the library. */
export function deleteSurvey(surveyId) {
  return sendJSON(`/api/surveys/${encodeURIComponent(surveyId)}`, { method: "DELETE" });
}

/**
 * Upload a new survey (E57 + form fields + optional photo).
 * Uses XMLHttpRequest instead of fetch because only XHR reports UPLOAD progress.
 */
export function uploadSurvey(formData, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/surveys");
    xhr.responseType = "json";
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      const body = xhr.response ?? {};
      if (xhr.status >= 200 && xhr.status < 300) resolve(body);
      else reject(new Error(typeof body.detail === "string" ? body.detail : `HTTP ${xhr.status}`));
    };
    xhr.onerror = () => reject(new Error("Network error: is the server running?"));
    xhr.send(formData);
  });
}