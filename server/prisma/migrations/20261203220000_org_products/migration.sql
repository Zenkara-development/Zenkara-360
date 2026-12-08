-- Products the platform admin has switched on per organization.
-- Every existing organization keeps all four products.
ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "enabled_products" TEXT[] NOT NULL DEFAULT ARRAY['CRM', 'IT_DESK', 'HR', 'PAYROLL']::TEXT[];
