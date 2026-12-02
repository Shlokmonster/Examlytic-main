-- ==============================================================================
-- Question Bank: no duplicate questions.
--
-- Approved by the user on 2026-11-29: the same question can't be saved twice.
-- Duplicate = same type (MCQ / written) + same question text, ignoring case
-- and extra whitespace. Mirrored in the app by questionKey() in
-- src/admin-v2/data/mappers/questionBank.js.
--
-- The 9 existing extra copies (a second "Import from exam" a minute after the
-- first, none used in an exam) were removed separately, with the user's
-- approval, before this migration; the unique index fails loudly if any
-- duplicate is still there.
-- ==============================================================================

-- 'mcq:<text>' / 'written:<text>' with whitespace collapsed and lowercased.
CREATE OR REPLACE FUNCTION public.examlytic_question_key(p_content JSONB)
RETURNS TEXT
LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = public, pg_temp
AS $$
  SELECT (CASE WHEN COALESCE(p_content->>'type', 'mcq') = 'mcq' THEN 'mcq' ELSE 'written' END)
         || ':' || lower(btrim(regexp_replace(COALESCE(p_content->>'question', ''), '\s+', ' ', 'g')));
$$;

REVOKE ALL ON FUNCTION public.examlytic_question_key(JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.examlytic_question_key(JSONB) FROM anon;
GRANT EXECUTE ON FUNCTION public.examlytic_question_key(JSONB) TO authenticated, service_role;

ALTER TABLE public.question_bank
  ADD COLUMN IF NOT EXISTS question_key TEXT GENERATED ALWAYS AS (public.examlytic_question_key(content)) STORED;

CREATE UNIQUE INDEX IF NOT EXISTS question_bank_question_key_key ON public.question_bank (question_key);

NOTIFY pgrst, 'reload schema';
