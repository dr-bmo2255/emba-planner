import { nextSlot, CANVAS, PLANNER } from "./core.js";

const $ = (id) => document.getElementById(id);
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const WOODS = ["Birch", "Oak", "Mahogany", "Ebony"];
const when = (t) => new Date(t).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const el = (tag, text) => { const e = document.createElement(tag); e.textContent = text; return e; };
const DEFAULT = { every: "week", day: 3, hour: 12 };

DAYS.forEach((d, i) => $("day").append(new Option(d, i)));
for (let h = 0; h < 24; h++) $("hour").append(new Option((h % 12 || 12) + (h < 12 ? " AM" : " PM"), h));

function wood(i) { document.documentElement.dataset.wood = i; $("wood").value = i; $("woodName").textContent = WOODS[i]; }
wood(Number(localStorage.getItem("wood")) || 0);
$("wood").addEventListener("input", () => { localStorage.setItem("wood", $("wood").value); wood(Number($("wood").value)); });

async function draw() {
  const s = await chrome.storage.local.get({ schedule: DEFAULT, lastGood: 0, error: null, where: null, found: [], courses: [], notes: [], progress: null });
  const box = $("status");
  box.className = s.error && !s.progress ? "bad" : "";
  box.replaceChildren();
  if (s.progress) box.append(el("b", s.progress));
  else if (s.error) {
    box.append(el("b", s.error));
    if (s.where) { const a = el("a", s.where === "canvas" ? "Sign in to Canvas" : "Sign in to the planner"); a.href = s.where === "canvas" ? CANVAS : PLANNER; a.target = "_blank"; box.append(a, el("span", ", then press Check now.")); }
    if (s.lastGood) box.append(document.createElement("br"), el("span", "Last good check: " + when(s.lastGood)));
  } else if (s.lastGood) {
    box.append(el("b", s.found.length ? s.found.length + (s.found.length === 1 ? " syllabus" : " syllabi") + " to review" : "Nothing new"), el("span", "Checked " + when(s.lastGood) + " · " + s.courses.length + (s.courses.length === 1 ? " course" : " courses")));
    box.title = s.courses.join(", ");
  } else box.append(el("b", "Not checked yet"), el("span", "The first check runs within a minute of installing."));
  $("found").replaceChildren(...(s.error ? [] : s.found.map((x) => { const d = document.createElement("div"); d.className = "item"; d.append(el("b", x.course.replace("MGT", "MGT ") + " · " + x.title), el("span", (x.status === "changed" ? "Changed" : "New") + (x.note ? " · " + x.note : ""))); return d; })),
    ...(s.error ? [] : s.notes.map((n) => { const d = document.createElement("div"); d.className = "item"; d.append(el("span", n)); return d; })));
  $("check").disabled = !!s.progress;
  $("every").value = s.schedule.every; $("day").value = s.schedule.day; $("hour").value = s.schedule.hour;
  $("day").hidden = s.schedule.every === "day";
  $("next").textContent = "Next check: " + when(nextSlot(s.schedule, new Date())) + ". If Chrome is closed then, it runs when you next open it.";
}
["every", "day", "hour"].forEach((id) => $(id).addEventListener("change", () =>
  chrome.storage.local.set({ schedule: { every: $("every").value, day: Number($("day").value), hour: Number($("hour").value) } })));
$("check").addEventListener("click", () => chrome.runtime.sendMessage("check").catch(() => {}));
chrome.storage.onChanged.addListener(draw);
draw();
