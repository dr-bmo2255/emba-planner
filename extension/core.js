// Finds syllabi in Canvas and hands them to the planner's "From Canvas" card. No Chrome APIs here, so it can be
// tested outside the browser. Canvas is only ever read (GET); nothing there is changed.
export const CANVAS = "https://yale.instructure.com";
export const PLANNER = "https://y-emba.org";
const MAX_PDF = 24 * 1024 * 1024;
const DAY = 864e5;

export class SignedOut extends Error {
  constructor(where) { super(where === "canvas" ? "You're signed out of Canvas." : "You're signed out of the planner."); this.where = where; }
}

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = async (data) => hex(await crypto.subtle.digest("SHA-256", typeof data === "string" ? new TextEncoder().encode(data) : data));
const isPdf = (f) => /pdf/i.test(f["content-type"] || "") || /\.pdf$/i.test(f.display_name || "");
const plain = (html) => String(html || "").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
// "syllabus" or "syllabi" in a file, page, or module title; "_" and digits count as word breaks.
const SYL = /syllab(us|i)/i;

/** GET a Canvas API path. Returns null for things this student can't open (e.g. a hidden Files tab). */
async function canvas(fetch, path) {
  let url = CANVAS + path;
  const out = [];
  for (let page = 0; page < 10 && url; page++) {
    const res = await fetch(url, { headers: { Accept: "application/json" }, credentials: "include" });
    if (new URL(res.url || url).origin !== CANVAS) throw new SignedOut("canvas");
    if (res.status === 401 && path.startsWith("/api/v1/users/self")) throw new SignedOut("canvas");
    if ([401, 403, 404].includes(res.status)) return null;
    if (!res.ok) throw new Error("Canvas answered " + res.status + ".");
    if (!/json/i.test(res.headers.get("content-type") || "")) throw new SignedOut("canvas");
    const j = JSON.parse((await res.text()).replace(/^while\(1\);/, ""));
    if (!Array.isArray(j)) return j;
    out.push(...j);
    const next = (res.headers.get("link") || "").split(",").find((l) => /rel="next"/.test(l));
    const m = next && next.match(/<([^>]+)>/);
    url = m && new URL(m[1]).origin === CANVAS ? m[1] : null;
  }
  return out;
}

async function planner(fetch, path, opts) {
  const res = await fetch(PLANNER + path, { credentials: "include", ...opts });
  if (res.status === 401) throw new SignedOut("planner");
  if (res.status === 403) throw new Error("The planner refused: this needs an admin account.");
  if (!res.ok) throw new Error("The planner answered " + res.status + ".");
  return res;
}

/** Which Canvas courses are worth checking: not finished ones, and nothing old that the planner never covered. */
export function pickCourses(list, data, today) {
  const reg = data.program.courseRegistry, have = new Set(data.courses.map((c) => c.id));
  const last = {};
  data.sessions.forEach((s) => { if (s.course && s.kind !== "event" && s.date > (last[s.course] || "")) last[s.course] = s.date; });
  const recent = (iso, days) => iso && Date.parse(today) - Date.parse(iso) < days * DAY;
  const out = [], seen = new Set();
  for (const c of list) {
    const m = ((c.course_code || "") + " " + (c.name || "")).match(/\bMGT\s*-?\s*(\d{3})/i);
    if (!m || seen.has(c.id)) continue;
    seen.add(c.id);
    const id = "MGT" + m[1];
    if (last[id] ? !recent(last[id], 14) : !have.has(id) && !recent(c.created_at, 120)) continue;
    out.push({ canvasId: c.id, id, name: c.name || c.course_code, code: (reg[id] || {}).code || "MGT " + m[1] });
  }
  return out;
}

/** The syllabus for one Canvas course: { file } for a PDF, { page } when it's only a Canvas page, or null. */
async function findSyllabus(fetch, c, notes) {
  const base = "/api/v1/courses/" + c.canvasId;
  const [files, detail, modules] = await Promise.all([
    canvas(fetch, base + "/files?search_term=syllab&per_page=50"),
    canvas(fetch, base + "?include[]=syllabus_body"),
    canvas(fetch, base + "/modules?include[]=items&per_page=100")
  ]);
  const byId = new Map((files || []).filter((f) => SYL.test(f.display_name || f.filename || "")).map((f) => [String(f.id), f]));
  // Files linked from the Syllabus page or a module, which also covers courses that hide the Files tab.
  const body = (detail && detail.syllabus_body) || "";
  const items = (modules || []).flatMap((m) => m.items || []).filter((i) => SYL.test(i.title || ""));
  const linked = new Set(items.filter((i) => i.type === "File" && i.content_id).map((i) => String(i.content_id)));
  for (const a of body.matchAll(/<a\b[^>]*href="([^"]*\/files\/(\d+)[^"]*)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    if (SYL.test(a[0])) linked.add(a[2]);
  }
  for (const id of linked) {
    if (byId.has(id)) continue;
    const f = await canvas(fetch, base + "/files/" + id);
    if (f) byId.set(id, f);
  }
  const when = (f) => f.modified_at || f.updated_at || "";
  const all = [...byId.values()].filter((f) => !f.locked_for_user && f.url).sort((a, b) => when(b).localeCompare(when(a)));
  const pdfs = all.filter(isPdf);
  if (pdfs.length) {
    if (pdfs.length > 1) notes.push(`${c.code}: ${pdfs.length} syllabus PDFs in Canvas; using the newest, ${pdfs[0].display_name}.`);
    return { file: pdfs[0], updated: when(pdfs[0]) };
  }
  const page = items.find((i) => i.html_url);
  if (all.length) return { page: CANVAS + "/courses/" + c.canvasId + "/files", title: all[0].display_name, stamp: all[0].id + when(all[0]), why: "Not a PDF. Save it as a PDF, then drop it below" };
  if (page) return { page: page.html_url, title: page.title, stamp: page.html_url, why: "A Canvas page or link, not a PDF. Open it, save it as a PDF, then drop it below" };
  if (plain(body).length > 200) return { page: CANVAS + "/courses/" + c.canvasId + "/assignments/syllabus", title: "Syllabus page", stamp: plain(body), why: "On the Canvas Syllabus page, not a PDF. Save it as a PDF, then drop it below" };
  return null;
}

/** One full check. Returns { found: [entries waiting for review], courses, notes }. */
export async function runCheck({ fetch, now = new Date(), progress = () => {} }) {
  progress("Checking sign-ins…");
  const [data, prev] = await Promise.all([
    planner(fetch, "/api/data").then((r) => r.json()), planner(fetch, "/api/admin/canvas").then((r) => r.json()),
    canvas(fetch, "/api/v1/users/self")
  ]);
  const today = now.toLocaleDateString("en-CA");
  // Courses that haven't opened yet are listed as pending, so ask for both.
  const lists = await Promise.all(["active", "invited_or_pending"].map((s) => canvas(fetch, "/api/v1/courses?per_page=100&enrollment_state=" + s)));
  const courses = pickCourses(lists.flatMap((l) => l || []), data, today);
  const have = new Set(data.courses.map((c) => c.id)), seen = new Set(prev.seen);
  // Uploads last 7 days; one already waiting is reused so the same PDF isn't uploaded twice.
  const waiting = new Map();
  for (const [rep, at] of [[prev.report, prev.report && prev.report.checkedAt], [prev.ext, null]]) {
    for (const x of (rep && rep.syllabi) || []) if (x.inboxId && now - Date.parse(x.uploadedAt || at) < 6 * DAY) waiting.set(x.key, { inboxId: x.inboxId, uploadedAt: x.uploadedAt || at });
  }
  const found = [], notes = [];
  for (const c of courses) {
    progress("Looking in " + c.code + "…");
    try {
      const s = await findSyllabus(fetch, c, notes);
      if (!s) continue;
      const entry = { course: c.id, status: have.has(c.id) ? "changed" : "new", canvasUrl: s.page || CANVAS + "/courses/" + c.canvasId + "/files" };
      if (s.page) {
        if (have.has(c.id)) continue; // already in the planner some other way
        const key = "page:" + c.id + ":" + (await sha256(s.stamp)).slice(0, 32);
        if (!seen.has(key)) found.push({ ...entry, key, title: s.title, note: s.why });
        continue;
      }
      const res = await fetch(s.file.url, { credentials: "include" });
      if (!res.ok) throw new Error("the PDF didn't download (" + res.status + ")");
      const buf = await res.arrayBuffer();
      if (String.fromCharCode(...new Uint8Array(buf.slice(0, 5))) !== "%PDF-") throw new Error("the file isn't a readable PDF");
      const key = "syl:" + await sha256(buf); // the content decides: an identical re-upload is ignored, any edit shows up
      if (seen.has(key)) continue;
      let up = waiting.get(key);
      if (!up) {
        if (buf.byteLength > MAX_PDF) throw new Error("the PDF is over 24 MB");
        const link = await (await planner(fetch, "/api/inbox", { method: "POST", headers: { "x-filename": encodeURIComponent(s.file.display_name) }, body: buf })).text();
        up = { inboxId: new URL(link).searchParams.get("inbox"), uploadedAt: now.toISOString() };
      }
      found.push({ ...entry, key, title: s.file.display_name, updated: s.updated, ...up });
    } catch (e) {
      if (e instanceof SignedOut) throw e;
      notes.push(c.code + ": " + e.message + ".");
    }
  }
  progress("Sending to the planner…");
  await planner(fetch, "/api/admin/canvas/syllabi", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ checkedAt: now.toISOString(), syllabi: found, notes })
  });
  return { found, courses: courses.map((c) => c.code), notes };
}

/** The most recent scheduled time at or before now. schedule: { every: "week" | "day", day: 0-6, hour: 0-23 } */
export function lastSlot(schedule, now) {
  const d = new Date(now);
  d.setHours(schedule.hour, 0, 0, 0);
  if (schedule.every === "week") d.setDate(d.getDate() - ((d.getDay() - schedule.day + 7) % 7));
  if (d > now) d.setDate(d.getDate() - (schedule.every === "week" ? 7 : 1));
  return d;
}
export function nextSlot(schedule, now) {
  const d = lastSlot(schedule, now);
  d.setDate(d.getDate() + (schedule.every === "week" ? 7 : 1));
  return d;
}
