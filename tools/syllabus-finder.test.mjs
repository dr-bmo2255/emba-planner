// node --test tools/syllabus-finder.test.mjs   (fake Canvas; planner is fake too unless PLANNER_URL + PLANNER_KEY point at a local one)
import test from "node:test";
import assert from "node:assert/strict";
import { runCheck, pickCourses, lastSlot, nextSlot, SignedOut, CANVAS, PLANNER } from "../extension/core.js";

const NOW = new Date("2026-12-22T17:00:00Z");
const J = (x, h = {}) => new Response(JSON.stringify(x), { headers: { "content-type": "application/json", ...h } });
const live = process.env.PLANNER_URL;

function world(over = {}) {
  const w = { pdf: { 1: "%PDF-1.4 422 v2", 2: "%PDF-1.4 592" }, uploads: [], posted: null, calls: [], seen: [], ext: null, report: null, canvasOut: false, plannerOut: false, ...over };
  const program = { courseRegistry: { MGT422: { code: "MGT 422E" }, MGT592: { code: "MGT 592E" }, MGT423: { code: "MGT 423E" }, MGT410: { code: "MGT 410E" } } };
  const sessions = [["MGT422", "2026-12-18"], ["MGT592", "2027-01-07"], ["MGT423", "2027-02-05"], ["MGT410", "2026-11-21"]].map(([course, date]) => ({ course, date }));
  w.data = { program, sessions, courses: [{ id: "MGT422" }, { id: "MGT410" }] };
  w.fetch = async (url, o = {}) => {
    const u = new URL(url), p = u.pathname + u.search;
    w.calls.push((o.method || "GET") + " " + url);
    if (u.origin === PLANNER) {
      if (w.plannerOut) return new Response("{}", { status: 401 });
      if (live && !(o.method === undefined && p === "/api/data")) return fetch(live + p, { ...o, headers: { ...o.headers, Authorization: "Bearer " + process.env.PLANNER_KEY, Origin: process.env.EXT_ORIGIN } });
      if (p === "/api/data") return J(w.data);
      if (p === "/api/admin/canvas") return J({ report: w.report, ext: w.ext, seen: w.seen });
      if (p === "/api/inbox") { w.uploads.push(decodeURIComponent(o.headers["x-filename"])); return new Response(PLANNER + "/admin.html?inbox=" + crypto.randomUUID()); }
      if (p === "/api/admin/canvas/syllabi") { w.posted = JSON.parse(o.body); return J({ ok: true }); }
    }
    if (u.hostname.endsWith("inscloudgate.net")) return new Response(w.pdf[u.pathname.slice(1)]);
    assert.equal(u.origin, CANVAS);
    assert.equal(o.method, undefined, "Canvas is only read");
    if (w.canvasOut) return new Response("{}", { status: 401 });
    const file = (id, name, at, extra) => ({ id, display_name: name, "content-type": "application/pdf", modified_at: at, url: "https://inst-fs.inscloudgate.net/" + id, ...extra });
    if (p === "/api/v1/users/self") return J({ id: 9 });
    if (p.startsWith("/api/v1/courses?")) {
      if (p.includes("invited_or_pending")) return J([{ id: 592, course_code: "MGT 592 E1 (SP27)", name: "Legal Context" }]);
      if (p.includes("page=2")) return J([{ id: 423, course_code: "MGT 423 E1", name: "Funds" }, { id: 777, course_code: "ORIENT", name: "Orientation" }]);
      return J([{ id: 422, course_code: "MGT 422 E1", name: "Operations" }, { id: 410, course_code: "MGT 410 E1", name: "Competitor" }, { id: 5, access_restricted_by_date: true }],
        { link: `<${CANVAS}/api/v1/courses?page=2&enrollment_state=active>; rel="next"` });
    }
    if (p.startsWith("/api/v1/courses/422/files?")) return J([file(1, "422 Syllabus v2 – final.pdf", "2026-12-20"), file(8, "Syllabus old.pdf", "2026-10-01")]);
    if (p.startsWith("/api/v1/courses/592/files?")) return new Response("{}", { status: 403 }); // hidden Files tab
    if (p === "/api/v1/courses/592/files/2") return J(file(2, "Syllabus_592.pdf", "2026-12-21"));
    if (p.startsWith("/api/v1/courses/592/modules")) return J([{ items: [{ type: "File", title: "Course Syllabus", content_id: 2 }, { type: "File", title: "Slides", content_id: 3 }] }]);
    if (p.startsWith("/api/v1/courses/423?")) return J({ syllabus_body: "<p>" + "Week one covers venture funds. ".repeat(20) + "</p>" });
    if (/\/(files|modules)\?/.test(p)) return J([]);
    if (p.includes("syllabus_body")) return J({ syllabus_body: null });
    throw new Error("unexpected " + url);
  };
  return w;
}

test("finds a changed PDF, one behind a hidden Files tab, and a page-only syllabus", async () => {
  const w = world();
  const r = await runCheck({ fetch: w.fetch, now: NOW });
  assert.deepEqual(r.courses.sort(), ["MGT 422E", "MGT 423E", "MGT 592E"]); // 410 is over, orientation isn't a course
  const by = Object.fromEntries(r.found.map((x) => [x.course, x]));
  assert.equal(by.MGT422.status, "changed");
  assert.match(by.MGT422.title, /v2/);
  assert.equal(by.MGT592.status, "new");
  assert.ok(by.MGT592.inboxId);
  assert.ok(by.MGT423.key.startsWith("page:") && !by.MGT423.inboxId);
  if (live) {
    const c = await (await w.fetch(PLANNER + "/api/admin/canvas")).json();
    assert.deepEqual(c.ext.syllabi.map((x) => x.key).sort(), r.found.map((x) => x.key).sort());
    const pdf = await fetch(live + "/api/admin/inbox/" + by.MGT592.inboxId, { headers: { Authorization: "Bearer " + process.env.PLANNER_KEY } });
    assert.equal(await pdf.text(), "%PDF-1.4 592");
    const evil = await w.fetch(PLANNER + "/api/admin/publish", { method: "POST", body: "{}" });
    assert.equal(evil.status, 403, "the extension's origin can't reach other endpoints");
  } else assert.equal(w.posted.syllabi.length, 3);
});

test("a second check doesn't upload the same PDF again; dismissed ones stay gone; an edit shows up", { skip: live && "fake planner only" }, async () => {
  const w = world();
  const a = await runCheck({ fetch: w.fetch, now: NOW });
  w.ext = w.posted;
  const b = await runCheck({ fetch: w.fetch, now: new Date(+NOW + 864e5) });
  assert.equal(w.uploads.length, 2);
  assert.deepEqual(b.found.map((x) => x.key), a.found.map((x) => x.key));
  await runCheck({ fetch: w.fetch, now: new Date(+NOW + 8 * 864e5) });
  assert.equal(w.uploads.length, 4, "uploads expire after 7 days, so both waiting PDFs are sent again");
  w.seen = a.found.map((x) => x.key);
  assert.equal((await runCheck({ fetch: w.fetch, now: NOW })).found.length, 0);
  w.pdf[2] = "%PDF-1.4 592 edited";
  assert.deepEqual((await runCheck({ fetch: w.fetch, now: NOW })).found.map((x) => x.course), ["MGT592"]);
});

test("signed out of either site stops the check and posts nothing", async () => {
  for (const k of ["canvasOut", "plannerOut"]) {
    const w = world({ [k]: true });
    await assert.rejects(runCheck({ fetch: w.fetch, now: NOW }), (e) => e instanceof SignedOut && e.where === k.replace("Out", ""));
    assert.equal(w.posted, null);
  }
});

test("one broken course is noted and the rest still go through", { skip: live && "fake planner only" }, async () => {
  const w = world({ pdf: { 1: "<html>error", 2: "%PDF-1.4 592" } });
  const r = await runCheck({ fetch: w.fetch, now: NOW });
  assert.ok(r.found.some((x) => x.course === "MGT592") && r.notes.some((n) => /422E: the file isn't a readable PDF/.test(n)));
});

test("a course the planner has never heard of counts only when it's recent", () => {
  const { data } = world();
  const pick = (created_at) => pickCourses([{ id: 1, course_code: "MGT 850 E1", name: "Elective", created_at }], data, "2026-12-22").length;
  assert.equal(pick("2026-12-01"), 1);
  assert.equal(pick("2026-06-01"), 0);
});

test("schedule", () => {
  const wed = { every: "week", day: 3, hour: 12 };
  assert.equal(+lastSlot(wed, new Date(2026, 11, 23, 11)), +new Date(2026, 11, 16, 12));
  assert.equal(+lastSlot(wed, new Date(2026, 11, 23, 12)), +new Date(2026, 11, 23, 12));
  assert.equal(+nextSlot(wed, new Date(2026, 11, 22)), +new Date(2026, 11, 23, 12));
  assert.equal(+lastSlot({ every: "day", hour: 8 }, new Date(2026, 11, 23, 7)), +new Date(2026, 11, 22, 8));
});
