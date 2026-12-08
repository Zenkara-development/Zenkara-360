#!/usr/bin/env node
/*
 * Manage Raspberry Pi attendance terminals from the server's command line.
 * (The same actions exist as an API for managers: /api/devices/admin.)
 *
 * Run from the server folder (it reads DATABASE_URL from server/.env):
 *   sudo node scripts/attendance-device.cjs offices   --org <slug>
 *   sudo node scripts/attendance-device.cjs list      --org <slug>
 *   sudo node scripts/attendance-device.cjs register  --org <slug> --office "<office name or id>" --name "<terminal name>"
 *   sudo node scripts/attendance-device.cjs reset     --org <slug> --id <deviceId>     (new activation code; old secret stops working)
 *   sudo node scripts/attendance-device.cjs disable   --org <slug> --id <deviceId>
 *   sudo node scripts/attendance-device.cjs enable    --org <slug> --id <deviceId>
 *   sudo node scripts/attendance-device.cjs delete    --org <slug> --id <deviceId>
 *
 * The activation code is printed once and is valid for 24 hours. Type it on
 * the Pi during installation (zenkara-terminal activate). Nothing secret is
 * stored in plain form: codes and device secrets are kept as SHA-256 hashes.
 */
'use strict';
const path = require('path');
const crypto = require('crypto');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();
const [cmd, ...rest] = process.argv.slice(2);
const opt = (name) => { const i = rest.indexOf(`--${name}`); return i >= 0 ? rest[i + 1] : undefined; };

// Must match server/src/modules/devices/devices.codes.ts
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ACTIVATION_TTL_MS = 24 * 60 * 60 * 1000;
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const newCode = () => { const c = Array.from(crypto.randomBytes(8), b => CODE_ALPHABET[b % CODE_ALPHABET.length]).join(''); return `${c.slice(0, 4)}-${c.slice(4)}`; };
const normalize = (c) => c.toUpperCase().replace(/[^A-Z0-9]/g, '');

function die(msg) { console.error(`error: ${msg}`); process.exit(1); }

async function org() {
  const slug = opt('org');
  if (!slug) die('--org <slug> is required');
  const o = await prisma.organization.findUnique({ where: { slug }, select: { id: true, name: true } });
  if (!o) die(`organization "${slug}" not found`);
  return o;
}

async function device(orgId) {
  const id = opt('id');
  if (!id) die('--id <deviceId> is required');
  const d = await prisma.attendanceDevice.findFirst({ where: { id, orgId } });
  if (!d) die(`terminal ${id} not found in this organization`);
  return d;
}

async function adminUserId(orgId) {
  const u = await prisma.user.findFirst({ where: { orgId, role: 'SUPER_ADMIN', isActive: true }, orderBy: { createdAt: 'asc' }, select: { id: true } });
  if (!u) die('organization has no active SUPER_ADMIN to own the terminal');
  return u.id;
}

function printCode(code, expires) {
  console.log('');
  console.log(`  Activation code:  ${code}`);
  console.log(`  Valid until:      ${expires.toISOString()} (24 hours, single use)`);
  console.log('');
}

async function main() {
  switch (cmd) {
    case 'offices': {
      const o = await org();
      const rows = await prisma.officeLocation.findMany({ where: { orgId: o.id }, select: { id: true, name: true, isActive: true }, orderBy: { name: 'asc' } });
      console.log(`Offices of ${o.name}:`);
      rows.forEach(r => console.log(`  ${r.id}  ${r.isActive ? 'active  ' : 'inactive'}  ${r.name}`));
      break;
    }
    case 'list': {
      const o = await org();
      const rows = await prisma.attendanceDevice.findMany({ where: { orgId: o.id }, include: { officeLocation: { select: { name: true } } }, orderBy: { createdAt: 'asc' } });
      console.log(`Terminals of ${o.name}:`);
      if (!rows.length) console.log('  (none)');
      rows.forEach(r => console.log(`  ${r.id}  ${r.status.padEnd(8)}  ${r.name}  @ ${r.officeLocation.name}  last seen: ${r.lastSeenAt ? r.lastSeenAt.toISOString() : 'never'}  ${r.appVersion || ''}`));
      break;
    }
    case 'register': {
      const o = await org();
      const name = opt('name');
      const officeArg = opt('office');
      if (!name || !officeArg) die('--office and --name are required');
      const office = await prisma.officeLocation.findFirst({ where: { orgId: o.id, OR: [{ id: officeArg }, { name: officeArg }] } });
      if (!office) die(`office "${officeArg}" not found (run: offices --org ${opt('org')})`);
      const code = newCode();
      const expires = new Date(Date.now() + ACTIVATION_TTL_MS);
      const d = await prisma.attendanceDevice.create({
        data: { orgId: o.id, officeLocationId: office.id, name, status: 'PENDING', createdBy: await adminUserId(o.id), activationCodeHash: sha256(normalize(code)), activationExpiresAt: expires },
      });
      console.log(`Registered terminal "${name}" (${d.id}) at ${office.name}, ${o.name}.`);
      printCode(code, expires);
      break;
    }
    case 'reset': {
      const o = await org();
      const d = await device(o.id);
      const code = newCode();
      const expires = new Date(Date.now() + ACTIVATION_TTL_MS);
      await prisma.attendanceDevice.update({ where: { id: d.id }, data: { status: 'PENDING', secretHash: null, activationCodeHash: sha256(normalize(code)), activationExpiresAt: expires } });
      console.log(`Terminal "${d.name}" reset — its old credentials no longer work.`);
      printCode(code, expires);
      break;
    }
    case 'disable':
    case 'enable': {
      const o = await org();
      const d = await device(o.id);
      const status = cmd === 'disable' ? 'DISABLED' : (d.secretHash ? 'ACTIVE' : 'PENDING');
      await prisma.attendanceDevice.update({ where: { id: d.id }, data: { status } });
      console.log(`Terminal "${d.name}" is now ${status}.`);
      break;
    }
    case 'delete': {
      const o = await org();
      const d = await device(o.id);
      await prisma.attendanceDevice.delete({ where: { id: d.id } });
      console.log(`Terminal "${d.name}" deleted.`);
      break;
    }
    default:
      console.log('usage: node scripts/attendance-device.cjs <offices|list|register|reset|disable|enable|delete> --org <slug> [--office <name|id>] [--name <name>] [--id <deviceId>]');
      process.exit(cmd ? 1 : 0);
  }
}

main().catch(e => die(e.message)).finally(() => prisma.$disconnect());
