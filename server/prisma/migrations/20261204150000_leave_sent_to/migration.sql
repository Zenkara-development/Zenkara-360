-- The approver an employee chose when applying for leave (manager, team lead, department head, HR...). Null = reporting manager.
ALTER TABLE "leave_requests" ADD COLUMN IF NOT EXISTS "sent_to_id" TEXT;
