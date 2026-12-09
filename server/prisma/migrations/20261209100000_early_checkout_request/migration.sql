-- Early check-out permission: a new attendance request type, approved by the
-- reporting manager or HR. Additive only.
ALTER TYPE "AttendanceRequestType" ADD VALUE IF NOT EXISTS 'EARLY_CHECKOUT';
