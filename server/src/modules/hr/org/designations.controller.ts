import { Response, NextFunction } from 'express';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { prisma } from '../../../utils/prisma';
import { AuthRequest } from '../../../middleware/authenticate';
import { AppError } from '../../../middleware/errorHandler';
import { logAction } from '../../../utils/auditLog';
import { getLadder, callerLevel, assertCanEditRung, LadderRow } from '../../../utils/designationLadder';

/**
 * The designation ladder (CEO → CTO → HR Manager → … → Team Member).
 * Rules for using it live in utils/designationLadder.ts.
 */

const NOT_MIGRATED = 'The designation ladder is not set up on this database yet (migration pending).';

async function ladderOr503(orgId: string): Promise<LadderRow[]> {
  const ladder = await getLadder(orgId);
  if (!ladder) throw new AppError(503, NOT_MIGRATED);
  return ladder;
}

/** Employees per designation, matched case-insensitively like the ladder rules. */
async function headcounts(orgId: string): Promise<Map<string, number>> {
  const groups = await prisma.employee.groupBy({
    by: ['designation'],
    where: { orgId, employmentStatus: { not: 'EXITED' } as any },
    _count: { _all: true },
  });
  const out = new Map<string, number>();
  for (const g of groups) {
    if (!g.designation) continue;
    const k = g.designation.trim().toLowerCase();
    out.set(k, (out.get(k) ?? 0) + g._count._all);
  }
  return out;
}

/** GET /hr/org/designations — the ladder, most senior first, with headcount and whether the caller may edit each rung. */
export async function listDesignations(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const ladder = await getLadder(orgId);
    if (!ladder) return res.json({ data: [], available: false, message: NOT_MIGRATED });
    const counts = await headcounts(orgId).catch(() => new Map<string, number>());
    const me = await callerLevel(req, ladder);
    res.json({
      available: true,
      myLevel: Number.isFinite(me.level) ? me.level : null,
      data: ladder.map(d => ({
        ...d,
        employees: counts.get(d.name.trim().toLowerCase()) ?? 0,
        canEdit: d.level > me.level,
      })),
    });
  } catch (err) { next(err); }
}

const RungSchema = z.object({
  name: z.string().trim().min(1).max(80),
  level: z.coerce.number().int().min(1).max(50),
  description: z.string().trim().max(200).optional().nullable(),
});

function uniqueClash(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
}

export async function createDesignation(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const data = RungSchema.parse(req.body);
    const ladder = await ladderOr503(orgId);
    await assertCanEditRung(req, ladder, data.level);
    if (ladder.some(d => d.name.trim().toLowerCase() === data.name.toLowerCase())) {
      throw new AppError(409, `"${data.name}" is already on the ladder`);
    }
    const row = await prisma.designation
      .create({ data: { orgId, name: data.name, level: data.level, description: data.description || null } })
      .catch(e => { if (uniqueClash(e)) throw new AppError(409, `"${data.name}" is already on the ladder`); throw e; });
    logAction(req.user!.id, 'CREATE', 'Designation', row.id, { name: row.name, level: row.level });
    res.status(201).json(row);
  } catch (err) { next(err); }
}

/** PATCH /hr/org/designations/:id — rename and/or move. A rename carries every employee with that title along. */
export async function updateDesignation(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const data = RungSchema.partial().parse(req.body);
    const ladder = await ladderOr503(orgId);
    const existing = ladder.find(d => d.id === req.params.id);
    if (!existing) throw new AppError(404, 'Designation not found');
    await assertCanEditRung(req, ladder, existing.level);
    if (data.level !== undefined) await assertCanEditRung(req, ladder, data.level);

    const renaming = data.name !== undefined && data.name !== existing.name;
    if (renaming && ladder.some(d => d.id !== existing.id && d.name.trim().toLowerCase() === data.name!.toLowerCase())) {
      throw new AppError(409, `"${data.name}" is already on the ladder`);
    }

    const row = await prisma.$transaction(async tx => {
      const updated = await tx.designation.update({
        where: { id: existing.id },
        data: {
          ...(data.name !== undefined ? { name: data.name } : {}),
          ...(data.level !== undefined ? { level: data.level } : {}),
          ...(data.description !== undefined ? { description: data.description || null } : {}),
        },
      });
      if (renaming) {
        await tx.employee.updateMany({
          where: { orgId, designation: { equals: existing.name, mode: 'insensitive' } },
          data: { designation: data.name },
        });
      }
      return updated;
    }).catch(e => { if (uniqueClash(e)) throw new AppError(409, `"${data.name}" is already on the ladder`); throw e; });

    logAction(req.user!.id, 'UPDATE', 'Designation', row.id, { from: { name: existing.name, level: existing.level }, to: { name: row.name, level: row.level } });
    res.json(row);
  } catch (err) { next(err); }
}

export async function deleteDesignation(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const ladder = await ladderOr503(orgId);
    const existing = ladder.find(d => d.id === req.params.id);
    if (!existing) throw new AppError(404, 'Designation not found');
    await assertCanEditRung(req, ladder, existing.level);
    const inUse = await prisma.employee.count({
      where: { orgId, designation: { equals: existing.name, mode: 'insensitive' } },
    });
    if (inUse) throw new AppError(409, `${inUse} employee${inUse === 1 ? ' has' : 's have'} the designation "${existing.name}" — change theirs first.`);
    if (ladder.length === 1) throw new AppError(400, 'The ladder needs at least one designation');
    await prisma.designation.delete({ where: { id: existing.id } });
    logAction(req.user!.id, 'DELETE', 'Designation', existing.id, { name: existing.name });
    res.json({ ok: true });
  } catch (err) { next(err); }
}
