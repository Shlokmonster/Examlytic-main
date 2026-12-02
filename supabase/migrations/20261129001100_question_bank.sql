-- ==============================================================================
-- Question Bank (admin v2).
--
-- Approved by the user on 2026-11-29:
--   * question_bank: reusable questions (free-text subject, difficulty, the
--     question in the same stored format as exams.questions)
--   * admins only; students never read it
--   * a question copied into an exam keeps `source_question_id` (the bank id)
--     inside that exam's question JSON, so the bank shows "Used in N exams";
--     exams keep their own copies, so editing / deleting the bank never
--     changes an exam
--   * the bank starts empty (the page's sample questions were mock only)
-- Writes are direct under admin RLS (single table, like `exams`).
-- Additive: one table + one admin RPC.
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.question_bank (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  subject TEXT NOT NULL DEFAULT '' CHECK (length(subject) <= 60),
  difficulty TEXT NOT NULL DEFAULT 'medium' CHECK (difficulty IN ('easy', 'medium', 'hard')),
  -- Stored question format: { question, type: 'mcq' | 'answerable', optionA..D, correct_answer, marks }
  content JSONB NOT NULL CHECK (jsonb_typeof(content) = 'object' AND COALESCE(content->>'question', '') <> ''),
  created_by UUID REFERENCES public.users(id) ON DELETE SET NULL DEFAULT auth.uid(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_question_bank_subject ON public.question_bank (lower(subject));

-- updated_at on every edit
CREATE OR REPLACE FUNCTION public.examlytic_touch_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_question_bank_touch ON public.question_bank;
CREATE TRIGGER trg_question_bank_touch
  BEFORE UPDATE ON public.question_bank
  FOR EACH ROW EXECUTE FUNCTION public.examlytic_touch_updated_at();

ALTER TABLE public.question_bank ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'question_bank'
                 AND policyname = 'Admins manage the question bank') THEN
    CREATE POLICY "Admins manage the question bank" ON public.question_bank
      FOR ALL TO authenticated
      USING (public.examlytic_is_admin())
      WITH CHECK (public.examlytic_is_admin());
  END IF;
END $$;

REVOKE ALL ON public.question_bank FROM anon;
REVOKE ALL ON public.question_bank FROM authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.question_bank TO authenticated;
GRANT ALL ON public.question_bank TO service_role;

-- ---------- Bank list with usage ----------
-- used_in = number of (not archived) exams that contain a copy of the question.
CREATE OR REPLACE FUNCTION public.admin_list_question_bank_v1()
RETURNS TABLE (
  id UUID,
  subject TEXT,
  difficulty TEXT,
  content JSONB,
  used_in INT,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.examlytic_is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH usage AS (
    SELECT q.value->>'source_question_id' AS source_id, count(DISTINCT e.id)::INT AS n
    FROM public.exams e
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(e.questions) = 'array' THEN e.questions ELSE '[]'::JSONB END) q
    WHERE e.archived_at IS NULL AND q.value ? 'source_question_id'
    GROUP BY 1
  )
  SELECT b.id, b.subject, b.difficulty, b.content, COALESCE(u.n, 0), b.created_at, b.updated_at
  FROM public.question_bank b
  LEFT JOIN usage u ON u.source_id = b.id::TEXT
  ORDER BY b.updated_at DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_question_bank_v1() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_list_question_bank_v1() FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_list_question_bank_v1() TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
