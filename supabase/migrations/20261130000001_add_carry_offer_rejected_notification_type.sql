-- ============================================================================
-- Migration: 20261130000001_add_carry_offer_rejected_notification_type.sql
-- Description: Adds 'carry_offer_rejected' to notification_type enum to allow
--              accept_carry_offer to notify competing carriers upon single-winner selection.
-- ============================================================================

DO $$
BEGIN
    ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'carry_offer_rejected';
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;
