import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const migrations = "supabase/migrations/";
const b3 = readFileSync(migrations + "20261201000001_phase_b3_rent_carry_mutual_completion_and_payment_flow.sql", "utf8");
const reconciled = readFileSync(migrations + "20261206113845_reconcile_s1_b3_lifecycle_policies.sql", "utf8");

it.each(["rental_requests_update_lifecycle", "carry_requests_update_parties"])(
  "preserves B3 participant transitions and requires an elevated administrator in %s",
  (policy) => {
    const predicate = (sql: string) => {
      const statement = sql.match(new RegExp('(?:ALTER|CREATE) POLICY "' + policy + '"[^;]+;'));
      expect(statement).toBeTruthy();
      return statement![0].slice(statement![0].indexOf("USING")).replace(/\s+/g, " ");
    };
    expect(predicate(reconciled)).toBe(predicate(b3).replaceAll("public.is_admin()", "public.has_active_admin_session()"));
  },
);
