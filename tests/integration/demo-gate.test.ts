import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, describe, expect, it } from 'vitest';
import { SignedDemoIdentity } from '../../src/modules/demo-identity/qr-service';
import { DemoGateScan } from '../../src/modules/demo-gate/gate-scan';
import { PrismaDemoGateStore } from '../../src/modules/demo-gate/prisma-demo-gate-store';

const enabled = Boolean(
  process.env.TEST_DATABASE_URL?.includes('/tmc_attendance_test'),
);
const prisma = enabled
  ? new PrismaClient({
      datasources: { db: { url: process.env.TEST_DATABASE_URL! } },
    })
  : null;
afterAll(async () => {
  await prisma?.$disconnect();
});

describe.skipIf(!enabled)('demo QR-to-gate with PostgreSQL', () => {
  it('separates retry, used QR, already inside, exit, and re-entry', async () => {
    const db = prisma!;
    const employeeId = `demo-${randomUUID()}`;
    const identity = new SignedDemoIdentity('a'.repeat(40));
    const gate = new DemoGateScan(identity, new PrismaDemoGateStore(db));
    const factory = 'BINH_DUONG' as const;
    const gateId = 'G1';
    const qr = (await identity.issue(employeeId, factory)).qr;
    const requestId = randomUUID();
    const scan = {
      requestId,
      qr,
      factory,
      gateId,
      direction: 'ENTRY' as const,
    };
    try {
      const firstExitQr = (await identity.issue(employeeId, factory)).qr;
      expect(
        await gate.execute({
          ...scan,
          requestId: randomUUID(),
          qr: firstExitQr,
          direction: 'EXIT',
        }),
      ).toMatchObject({ outcome: 'NOT_INSIDE', recordId: null });
      await expect(
        gate.execute({ ...scan, requestId: randomUUID(), factory: 'LONG_AN' }),
      ).rejects.toMatchObject({ status: 403 });
      const first = await gate.execute(scan);
      expect(first).toMatchObject({ outcome: 'RECORDED', replayed: false });
      expect(Number.isNaN(Date.parse(first.processedAt))).toBe(false);
      expect(await gate.execute(scan)).toMatchObject({
        recordId: first.recordId,
        processedAt: first.processedAt,
        replayed: true,
      });
      await expect(
        gate.execute({ ...scan, requestId: randomUUID() }),
      ).rejects.toMatchObject({ status: 409, code: 'QR_USED' });
      await expect(
        gate.execute({ ...scan, direction: 'EXIT' }),
      ).rejects.toMatchObject({ status: 409, code: 'REQUEST_REUSED' });

      const qr2 = (await identity.issue(employeeId, factory)).qr;
      expect(
        await gate.execute({ ...scan, qr: qr2, requestId: randomUUID() }),
      ).toMatchObject({ outcome: 'ALREADY_IN', recordId: null });
      const qr3 = (await identity.issue(employeeId, factory)).qr;
      expect(
        await gate.execute({
          ...scan,
          qr: qr3,
          requestId: randomUUID(),
          direction: 'EXIT',
        }),
      ).toMatchObject({ outcome: 'RECORDED' });
      const repeatedExitQr = (await identity.issue(employeeId, factory)).qr;
      expect(
        await gate.execute({
          ...scan,
          qr: repeatedExitQr,
          requestId: randomUUID(),
          direction: 'EXIT',
        }),
      ).toMatchObject({ outcome: 'ALREADY_OUT', recordId: null });
      const qr4 = (await identity.issue(employeeId, factory)).qr;
      expect(
        await gate.execute({ ...scan, qr: qr4, requestId: randomUUID() }),
      ).toMatchObject({ outcome: 'RECORDED' });
      expect(await db.attendanceRecord.count({ where: { employeeId } })).toBe(
        3,
      );
    } finally {
      const records = await db.attendanceRecord.findMany({
        where: { employeeId },
        select: { id: true },
      });
      await db.auditOutbox.deleteMany({
        where: { aggregateId: { in: records.map((r) => r.id) } },
      });
      await db.demoGateScan.deleteMany({ where: { employeeId } });
      await db.attendanceRecord.deleteMany({ where: { employeeId } });
    }
  });

  it('serializes two simultaneous scans for one employee', async () => {
    const db = prisma!;
    const employeeId = `demo-${randomUUID()}`;
    const identity = new SignedDemoIdentity('b'.repeat(40));
    const gate = new DemoGateScan(identity, new PrismaDemoGateStore(db));
    const factory = 'LONG_AN' as const;
    const inputs = await Promise.all(
      [1, 2].map(async () => ({
        requestId: randomUUID(),
        qr: (await identity.issue(employeeId, factory)).qr,
        factory,
        gateId: 'G2',
        direction: 'ENTRY' as const,
      })),
    );
    try {
      const outcomes = await Promise.all(
        inputs.map((input) => gate.execute(input)),
      );
      expect(outcomes.map((o) => o.outcome).sort()).toEqual([
        'ALREADY_IN',
        'RECORDED',
      ]);
      expect(await db.attendanceRecord.count({ where: { employeeId } })).toBe(
        1,
      );
    } finally {
      const records = await db.attendanceRecord.findMany({
        where: { employeeId },
        select: { id: true },
      });
      await db.auditOutbox.deleteMany({
        where: { aggregateId: { in: records.map((r) => r.id) } },
      });
      await db.demoGateScan.deleteMany({ where: { employeeId } });
      await db.attendanceRecord.deleteMany({ where: { employeeId } });
    }
  });
});
