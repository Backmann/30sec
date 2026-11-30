-- 003_answer_variants.sql
-- 30sec.org — answers the host has decided are also right.
--
-- Judging was work done from scratch every time. Ruling "Бонапарт" correct
-- when the reference answer says "Наполеон" settled one answer for one player;
-- the next player who typed it, in this match or in any tournament after it,
-- had to be ruled on again. A variant recorded here turns that single decision
-- into something the question keeps, so the exact-match acceptance already in
-- place covers it from then on, and judging becomes an investment in the
-- question bank instead of a chore.
--
-- `normalized` is the comparable form from apps/api/src/common/answer-matching:
-- case, spacing, ё, invisible spaces, a hyphen between words, and the writing
-- of numbers all set aside. It is stored rather than computed in SQL so the
-- uniqueness is exactly the comparison the application makes — "Бонапарт" and
-- "бонапарт!" must not become two variants — and it is always written by the
-- application, never by hand.
--
-- `language` records which localization the host was looking at. It is
-- deliberately not used to filter matches: correct answers are compared across
-- every language a question has, and a variant behaves the same way, or a
-- spelling accepted on the Russian screen would stop working on the German one.
--
-- Safe to run more than once: nothing is dropped and nothing is rewritten.
--
-- Apply BEFORE deploying the matching API build. The generated Prisma client
-- expects this table, and queries fail if it is missing.
--
--   cd ~/30sec
--   docker exec -i 30sec-postgres psql -U sec30user -d sec30db \
--     < prisma/migrations-manual/003_answer_variants.sql
--
-- Rollback (loses only the variants the host has taught; nothing else refers
-- to this table):
--
--   docker exec 30sec-postgres psql -U sec30user -d sec30db \
--     -c "DROP TABLE IF EXISTS answer_variants;"

BEGIN;

CREATE TABLE IF NOT EXISTS answer_variants (
  id          TEXT        PRIMARY KEY,
  question_id TEXT        NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  language    VARCHAR(5),
  text        TEXT        NOT NULL,
  normalized  TEXT        NOT NULL,
  created_by  TEXT        NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- One variant per question, by the comparison the application uses. This is
-- what makes a double click on "засчитать и запомнить" harmless.
CREATE UNIQUE INDEX IF NOT EXISTS answer_variants_question_id_normalized_key
  ON answer_variants (question_id, normalized);

-- Every live match reads these by question, once per submitted answer.
CREATE INDEX IF NOT EXISTS answer_variants_question_id_idx
  ON answer_variants (question_id);

COMMIT;
