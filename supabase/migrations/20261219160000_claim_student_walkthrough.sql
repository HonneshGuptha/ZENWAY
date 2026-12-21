CREATE TABLE public.student_walkthroughs (
    student_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE
);

ALTER TABLE public.student_walkthroughs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.student_walkthroughs FROM PUBLIC, anon, authenticated;

-- Students already verified at rollout keep their current experience.
INSERT INTO public.student_walkthroughs (student_id)
SELECT id FROM public.profiles
WHERE role = 'student' AND verification_status = 'verified';

CREATE FUNCTION public.claim_student_walkthrough()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_student_id uuid := auth.uid();
BEGIN
    IF v_student_id IS NULL OR NOT EXISTS (
        SELECT 1 FROM public.profiles
        WHERE id = v_student_id
          AND role = 'student'
          AND registration_status = 'approved'
          AND verification_status = 'verified'
    ) THEN
        RETURN false;
    END IF;

    INSERT INTO public.student_walkthroughs (student_id)
    VALUES (v_student_id)
    ON CONFLICT (student_id) DO NOTHING;

    RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_student_walkthrough() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_student_walkthrough() TO authenticated;
