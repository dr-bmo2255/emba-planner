-- Students' own planner entries: private to the student, tagged to a course (or PROGRAM for "no course").
CREATE TABLE personal_items (
  id          TEXT PRIMARY KEY,                -- "p-<random>", also the key for checkmarks and notes
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  course      TEXT NOT NULL,                   -- "MGT410" … or "PROGRAM"
  type        TEXT NOT NULL,                   -- assignment | exam | reading | case | todo
  title       TEXT NOT NULL,
  date        TEXT,                            -- YYYY-MM-DD; NULL = no date yet
  time        TEXT,                            -- HH:MM Eastern
  notes       TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX personal_items_user ON personal_items (user_id);
