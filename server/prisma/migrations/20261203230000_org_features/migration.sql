-- Single features the platform admin has switched off per organization.
-- Empty for every existing organization, so nothing changes until one is switched off.
ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "disabled_features" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
