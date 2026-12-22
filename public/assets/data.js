// Loads everything the planner needs for the signed-in student: course data, their own state
// (checkmarks, my courses, calendar token), and their teams. Rejects with { needsLogin: true }
// when nobody is signed in.
window.api = async function (method, path, body) {
  const res = await fetch(path, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: "same-origin"
  });
  if (res.status === 401) throw Object.assign(new Error("Please sign in."), { needsLogin: true });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Request failed (" + res.status + ").");
  return data;
};

window.loadPlannerData = async function () {
  const [data, me, teams] = await Promise.all([api("GET", "/api/data"), api("GET", "/api/me"), api("GET", "/api/teams")]);
  window.EMBA = { program: data.program, sessions: data.sessions, courses: data.courses, coursesUpdated: data.updated, me, teams: teams.teams };
  return window.EMBA;
};

/**
 * Admin reminder: courses that start within 2 weeks (or already started) and still have no syllabus.
 * Returns null when there's nothing to look for, otherwise { missing, last, keys }:
 *   missing: [{ id, code, name, first }], soonest first
 *   last:    set only when the class schedule is running out (nothing starts later): the final course, from
 *            2 weeks before its last session to 30 days after, as a cue to look for what's next
 *   keys:    what Dismiss saves, one per course, so the next course prompts again
 */
window.syllabusReminder = function ({ program, sessions, courses }, today, dismissed) {
  const shift = (d, n) => { const x = new Date(d + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const reg = (program && program.courseRegistry) || {};
  const have = new Set(courses.map((c) => c.id));
  const span = {};
  sessions.forEach((s) => {
    if (s.kind === "event" || !s.course || !s.date) return;
    const x = span[s.course] = span[s.course] || { id: s.course, code: (reg[s.course] || {}).code || s.code, name: (reg[s.course] || {}).name || s.name, first: s.date, last: s.date };
    if (s.date < x.first) x.first = s.date;
    if (s.date > x.last) x.last = s.date;
  });
  const all = Object.values(span);
  const keyOf = (c) => "next-syllabus|" + c.id + "|" + c.first;
  const open = (c) => !(dismissed && dismissed.has(keyOf(c)));
  const missing = all.filter((c) => !have.has(c.id) && c.first <= shift(today, 14) && c.last >= today && open(c)).sort((a, b) => a.first.localeCompare(b.first));
  if (missing.length) return { missing, last: null, keys: missing.map(keyOf) };
  const last = all.sort((a, b) => a.last.localeCompare(b.last)).pop();
  if (last && !all.some((c) => c.first > today) && last.first <= today && today >= shift(last.last, -14) && today <= shift(last.last, 30) && open(last)) return { missing, last, keys: [keyOf(last)] };
  return null;
};
