-- From now on publishing a course for the first time adds it to every saved "My courses" list (docs.js).
-- Catch up the two courses published before that existed: people who had saved a list never saw them.
UPDATE user_settings SET my_courses = json_insert(my_courses, '$[#]', 'MGT413')
  WHERE my_courses IS NOT NULL AND NOT EXISTS (SELECT 1 FROM json_each(user_settings.my_courses) WHERE value = 'MGT413');
UPDATE user_settings SET my_courses = json_insert(my_courses, '$[#]', 'MGT420')
  WHERE my_courses IS NOT NULL AND NOT EXISTS (SELECT 1 FROM json_each(user_settings.my_courses) WHERE value = 'MGT420');
