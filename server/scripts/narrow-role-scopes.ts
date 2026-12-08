/**
 * One-off: gives the built-in Sales Rep and IT Technician roles their
 * own-records defaults (utils/permissions.ts ROLE_SCOPE_DEFAULTS) in a database
 * seeded before those defaults existed. Only grants still at ALL are narrowed,
 * so a scope an admin already changed is left alone. Safe to re-run.
 *
 *   cd server && npx ts-node --transpile-only scripts/narrow-role-scopes.ts
 */
import { prisma } from '../src/utils/prisma';
import { ROLE_SCOPE_DEFAULTS } from '../src/utils/permissions';

(async () => {
  for (const [key, grants] of Object.entries(ROLE_SCOPE_DEFAULTS)) {
    const roles = await prisma.role.findMany({ where: { key, isSystem: true }, select: { id: true, orgId: true } });
    for (const role of roles) {
      for (const [permissionKey, scope] of Object.entries(grants)) {
        const r = await prisma.rolePermission.updateMany({ where: { roleId: role.id, permissionKey, scope: 'ALL' }, data: { scope } });
        if (r.count) console.log(`${key}${role.orgId ? ` (org ${role.orgId})` : ''}: ${permissionKey} → ${scope}`);
      }
    }
  }
})().finally(() => prisma.$disconnect());
