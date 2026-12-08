import { Prisma } from '@prisma/client';
import { prisma } from './prisma';

/**
 * Keeps HR Settings → Office Locations and the HR "Location" list in step.
 *
 * An employee is assigned to a Location (employees.location_id). An office
 * geofence points at the same Location (office_locations.location_id), which
 * is how attendance finds "the employee's office". Office locations used to
 * be created without that link, so they never appeared in the Add Person
 * Location dropdown and could never be anyone's assigned office.
 *
 * Linking reuses a Location with the same name in the same organization if
 * one exists, otherwise creates one. Everything is scoped by orgId.
 */
type OfficeRef = { id: string; name: string; isActive: boolean; locationId: string | null };

async function findOrCreateLocation(orgId: string, name: string, isActive: boolean): Promise<string> {
  const existing = await prisma.location.findUnique({ where: { orgId_name: { orgId, name } }, select: { id: true } });
  if (existing) return existing.id;
  try {
    const created = await prisma.location.create({
      data: { orgId, name, type: 'BRANCH', isActive },
      select: { id: true },
    });
    return created.id;
  } catch (e) {
    // Another request created it at the same moment — use that one.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      const again = await prisma.location.findUnique({ where: { orgId_name: { orgId, name } }, select: { id: true } });
      if (again) return again.id;
    }
    throw e;
  }
}

/** Links one office location to an HR Location (no-op if already linked). */
export async function linkOfficeToLocation(orgId: string, office: OfficeRef): Promise<string> {
  if (office.locationId) return office.locationId;
  const locationId = await findOrCreateLocation(orgId, office.name.trim() || office.name, office.isActive);
  await prisma.officeLocation.updateMany({
    where: { id: office.id, orgId, locationId: null },
    data: { locationId },
  });
  return locationId;
}

/**
 * After an office is switched on/off, its HR Location follows: it stays
 * selectable while at least one of its linked offices is active. Existing
 * employee assignments are not touched.
 */
export async function syncLocationActive(orgId: string, locationId: string): Promise<void> {
  const activeOffices = await prisma.officeLocation.count({ where: { orgId, locationId, isActive: true } });
  await prisma.location.updateMany({ where: { id: locationId, orgId }, data: { isActive: activeOffices > 0 } });
}

/** Links every not-yet-linked office location of one organization. */
export async function linkUnlinkedOfficeLocations(orgId: string): Promise<void> {
  const unlinked = await prisma.officeLocation.findMany({
    where: { orgId, locationId: null },
    select: { id: true, name: true, isActive: true, locationId: true },
    orderBy: { createdAt: 'asc' },
  });
  for (const office of unlinked) await linkOfficeToLocation(orgId, office);
}
