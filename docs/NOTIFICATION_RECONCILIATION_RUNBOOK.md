# ZENWAY Notification Delivery Reconciliation Runbook (`unknown` State)

## Background
When `notify-exchange` claims a notification in `public.notification_dispatch_log` (`delivery_state = 'sending'`), the worker calls the external provider (Brevo) and then transitions the row to `'sent'`, `'retryable'`, or `'rejected'`. If the worker terminates after provider acceptance but before updating `notification_dispatch_log`, automatically reclaiming `'sending'` rows risks **duplicate email delivery**.

`20261211095001_final_audit_closure.sql` removed stale `'sending'` auto-reclaim from `claim_notification_dispatch()` and added `public.reconcile_stale_notification_dispatches(p_stale_minutes integer DEFAULT 5)` (`service_role` only), which transitions stale `'sending'` rows to `delivery_state = 'unknown'`.

## Manual Reconciliation Procedure
1. **Mark stale `'sending'` rows as `'unknown'`:**
   ```sql
   SELECT public.reconcile_stale_notification_dispatches(5);
   ```
2. **Inspect `'unknown'` rows:**
   ```sql
   SELECT dedup_key, table_name, event_type, record_id, attempt_count, claimed_at, claim_token
   FROM public.notification_dispatch_log
   WHERE delivery_state = 'unknown'
   ORDER BY claimed_at ASC;
   ```
3. **Verify provider delivery state in Brevo:**
   - Check Brevo Transactional Email Logs by recipient email, timestamp (`claimed_at`), and subject/event type.
4. **Apply exact resolution:**
   - **If Brevo shows the email was accepted/delivered:**
     ```sql
     UPDATE public.notification_dispatch_log
     SET delivery_state = 'sent'
     WHERE dedup_key = '<dedup_key>' AND delivery_state = 'unknown';
     ```
   - **If Brevo shows no send / hard failure and retry is safe:**
     ```sql
     UPDATE public.notification_dispatch_log
     SET delivery_state = 'retryable'
     WHERE dedup_key = '<dedup_key>' AND delivery_state = 'unknown' AND attempt_count < 3;
     ```
   - **If permanently unrecoverable or superseded:**
     ```sql
     UPDATE public.notification_dispatch_log
     SET delivery_state = 'rejected'
     WHERE dedup_key = '<dedup_key>' AND delivery_state = 'unknown';
     ```
