// The signed-in student's own state: name, checkmarks (synced across devices), my courses, notes.
import { HttpError, json, body, nowIso, randomToken, text, optText, isDate, isTime, logEvent, who } from "./util.js";
import { publicUser } from "./auth.js";

const NOTE_MAX = 2000;

export async function me(env, user) {
  const [done, settings, notes, mine] = await Promise.all([
    env.DB.prepare("SELECT item_id FROM completions WHERE user_id = ?").bind(user.id).all(),
    env.DB.prepare("SELECT my_courses FROM user_settings WHERE user_id = ?").bind(user.id).first(),
    env.DB.prepare("SELECT item_id, note FROM item_notes WHERE user_id = ?").bind(user.id).all(),
    myItems(env, user.id)
  ]);
  return json({
    user: publicUser(user),
    done: done.results.map((r) => r.item_id),
    myCourses: settings && settings.my_courses ? JSON.parse(settings.my_courses) : null,
    notes: Object.fromEntries(notes.results.map((r) => [r.item_id, r.note])),
    items: mine
  });
}

export async function setName(request, env, user) {
  const { name } = await body(request);
  const clean = text(name, 60, "Name");
  await env.DB.prepare("UPDATE users SET name = ? WHERE id = ?").bind(clean, user.id).run();
  if (clean !== user.name) await logEvent(env, "user", user.id, user.name ? `${user.email} changed their name from "${user.name}" to "${clean}"` : `${user.email} set their name: "${clean}"`);
  return json({ ok: true });
}

export async function setDone(request, env, user) {
  const { itemId, done } = await body(request);
  const id = text(itemId, 80, "Item");
  if (done) await env.DB.prepare("INSERT OR IGNORE INTO completions (user_id, item_id, done_at) VALUES (?, ?, ?)").bind(user.id, id, nowIso()).run();
  else await env.DB.prepare("DELETE FROM completions WHERE user_id = ? AND item_id = ?").bind(user.id, id).run();
  return json({ ok: true });
}

/** A student's private note on one item; an empty note deletes it. */
export async function setNote(request, env, user) {
  const { itemId, note } = await body(request);
  const id = text(itemId, 80, "Item");
  const n = String(note == null ? "" : note);
  if (n.length > NOTE_MAX) throw new HttpError(400, "Notes can be up to " + NOTE_MAX + " characters.");
  if (!n.trim()) await env.DB.prepare("DELETE FROM item_notes WHERE user_id = ? AND item_id = ?").bind(user.id, id).run();
  else await env.DB.prepare("INSERT INTO item_notes (user_id, item_id, note, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, item_id) DO UPDATE SET note = excluded.note, updated_at = excluded.updated_at")
    .bind(user.id, id, n, nowIso()).run();
  return json({ ok: true });
}

/** One-time merge of checkmarks a student made before accounts existed (saved in their browser). */
export async function importDone(request, env, user) {
  const { ids } = await body(request);
  if (!Array.isArray(ids)) throw new HttpError(400, "ids must be a list.");
  const now = nowIso();
  const stmts = ids.slice(0, 2000).filter((x) => typeof x === "string" && x.length <= 80)
    .map((id) => env.DB.prepare("INSERT OR IGNORE INTO completions (user_id, item_id, done_at) VALUES (?, ?, ?)").bind(user.id, id, now));
  if (stmts.length) await env.DB.batch(stmts);
  return json({ ok: true, imported: stmts.length });
}

export async function setMyCourses(request, env, user) {
  const { courses } = await body(request);
  if (courses !== null && (!Array.isArray(courses) || courses.some((c) => !/^MGT\d{3}$/.test(c)))) throw new HttpError(400, "Invalid course list.");
  await env.DB.prepare("INSERT INTO user_settings (user_id, my_courses) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET my_courses = excluded.my_courses")
    .bind(user.id, courses === null ? null : JSON.stringify(courses)).run();
  return json({ ok: true });
}

/** New secret for this student's calendar links; old subscriptions stop working. */
export async function resetCalToken(env, user) {
  const t = randomToken(24);
  await env.DB.prepare("UPDATE users SET cal_token = ? WHERE id = ?").bind(t, user.id).run();
  await logEvent(env, "user", user.id, who(user) + " reset their calendar links");
  return json({ calToken: t });
}

// ---------- My own items: private entries a student adds, each tagged to a course ----------
export const MY_TYPES = ["assignment", "exam", "reading", "case", "todo"];
const MY_MAX = 300;

/** A student's own items, shaped like course items ({ id, type, course, title, date, time, notes }). */
export async function myItems(env, userId) {
  const { results } = await env.DB.prepare("SELECT id, course, type, title, date, time, notes FROM personal_items WHERE user_id = ? ORDER BY date, time").bind(userId).all();
  return results.map((r) => Object.fromEntries(Object.entries(r).filter(([, v]) => v != null)));
}

function readMyItem(b) {
  const course = String(b.course || "");
  if (!/^(MGT\d{3}|PROGRAM)$/.test(course)) throw new HttpError(400, "Pick a course (or Program / no course).");
  if (!MY_TYPES.includes(b.type)) throw new HttpError(400, "Pick a type.");
  const date = b.date || null, time = b.time || null;
  if (date !== null && !isDate(date)) throw new HttpError(400, "Invalid date.");
  if (time !== null && !isTime(time)) throw new HttpError(400, "Invalid time.");
  if (time && !date) throw new HttpError(400, "Add a date to go with the time.");
  return { course, type: b.type, title: text(b.title, 200, "Title"), date, time, notes: optText(b.notes, 1000, "Notes") };
}

export async function addMyItem(request, env, user) {
  const it = readMyItem(await body(request));
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM personal_items WHERE user_id = ?").bind(user.id).first();
  if (n.n >= MY_MAX) throw new HttpError(400, "You can keep up to " + MY_MAX + " of your own items. Delete some old ones first.");
  const id = "p-" + randomToken(9);
  const now = nowIso();
  await env.DB.prepare("INSERT INTO personal_items (id, user_id, course, type, title, date, time, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(id, user.id, it.course, it.type, it.title, it.date, it.time, it.notes, now, now).run();
  return json({ item: { id, ...clean(it) } });
}

export async function editMyItem(request, env, user, id) {
  const it = readMyItem(await body(request));
  const r = await env.DB.prepare("UPDATE personal_items SET course = ?, type = ?, title = ?, date = ?, time = ?, notes = ?, updated_at = ? WHERE id = ? AND user_id = ?")
    .bind(it.course, it.type, it.title, it.date, it.time, it.notes, nowIso(), id, user.id).run();
  if (!r.meta.changes) throw new HttpError(404, "That item isn't in your planner.");
  return json({ item: { id, ...clean(it) } });
}

export async function deleteMyItem(env, user, id) {
  const r = await env.DB.prepare("DELETE FROM personal_items WHERE id = ? AND user_id = ?").bind(id, user.id).run();
  if (!r.meta.changes) throw new HttpError(404, "That item isn't in your planner.");
  await env.DB.batch([
    env.DB.prepare("DELETE FROM completions WHERE user_id = ? AND item_id = ?").bind(user.id, id),
    env.DB.prepare("DELETE FROM item_notes WHERE user_id = ? AND item_id = ?").bind(user.id, id)
  ]);
  return json({ ok: true });
}
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null));
