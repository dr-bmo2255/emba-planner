// Wakes every 30 minutes and checks Canvas if a scheduled time has passed since the last good check. That covers
// Chrome being closed at the scheduled time, and retries by itself after you sign back in.
import { runCheck, lastSlot, SignedOut, CANVAS, PLANNER } from "./core.js";

const DEFAULTS = { schedule: { every: "week", day: 3, hour: 12 }, lastGood: 0, lastTry: 0, error: null, where: null, found: [], courses: [], notes: [], told: [], nagged: 0, progress: null };
const get = () => chrome.storage.local.get(DEFAULTS);
const set = (x) => chrome.storage.local.set(x);
let running = null;

const wake = () => chrome.alarms.create("wake", { delayInMinutes: 0.5, periodInMinutes: 30 });
chrome.runtime.onInstalled.addListener(wake);
chrome.runtime.onStartup.addListener(wake);
chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name !== "wake") return;
  const s = await get();
  if (s.lastGood < lastSlot(s.schedule, new Date()).getTime()) await check();
});

function notify(id, title, message) {
  chrome.notifications.create(id, { type: "basic", iconUrl: chrome.runtime.getURL("icons/128.png"), title, message });
}
chrome.notifications.onClicked.addListener((id) => {
  chrome.notifications.clear(id);
  chrome.tabs.create({ url: id === "signin-canvas" ? CANVAS : id === "signin-planner" ? PLANNER : PLANNER + "/admin#canvasCard" });
});

function check() {
  if (!running) running = doCheck().finally(() => { running = null; });
  return running;
}
async function doCheck() {
  const s = await get();
  await set({ lastTry: Date.now(), progress: "Starting…" });
  try {
    const r = await runCheck({ fetch: (...a) => fetch(...a), progress: (p) => set({ progress: p }) });
    const fresh = r.found.filter((x) => !s.told.includes(x.key));
    await set({ lastGood: Date.now(), error: null, where: null, found: r.found, courses: r.courses, notes: r.notes, told: s.told.concat(fresh.map((x) => x.key)).slice(-500), nagged: 0 });
    badge(r.found.length ? String(r.found.length) : "", "#286DC0");
    if (fresh.length) notify("found", fresh.length === 1 ? "Syllabus found in Canvas" : fresh.length + " syllabi found in Canvas",
      fresh.map((x) => x.course.replace("MGT", "") + (x.status === "changed" ? " (changed)" : " (new)")).join(", ") + ". Click to review in the planner.");
  } catch (e) {
    const where = e instanceof SignedOut ? e.where : null;
    await set({ error: e.message, where });
    badge("!", "#b3261e");
    // One reminder a day at most; it keeps retrying quietly in between.
    if (where && Date.now() - s.nagged > 864e5) {
      await set({ nagged: Date.now() });
      notify("signin-" + where, "Syllabus Finder needs you to sign in", (where === "canvas" ? "Sign in to Canvas" : "Sign in to the planner") + " in Chrome. The check then runs by itself within 30 minutes.");
    }
  } finally {
    await set({ progress: null });
  }
}
function badge(text, color) { chrome.action.setBadgeBackgroundColor({ color }); chrome.action.setBadgeText({ text }); }

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (m === "check") { check().then(() => reply(true)); return true; }
});
