import { PrismaClient } from '@prisma/client';
import { withReadableIds } from './readableIds';

declare global {
  // eslint-disable-next-line no-var
  var prisma: PrismaClient | undefined;
}

// New users/orgs/customers get readable ids (USR-00005, ORG-00003…) — see readableIds.ts.
// The extension only hooks create() (it adds no methods), so the client is
// exposed with the plain PrismaClient type that the rest of the code expects.
export const prisma: PrismaClient = global.prisma ?? (withReadableIds(new PrismaClient({ log: ['error'] })) as unknown as PrismaClient);

if (process.env.NODE_ENV !== 'production') {
  global.prisma = prisma;
}
