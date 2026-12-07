import { PrismaClient } from '@prisma/client';
import { DemoError } from '../demo-shared/demo-error';
import { applyCorrections } from '../attendance/domain/correction-effect';
import { insertAttendanceInTransaction } from '../attendance/infrastructure/prisma-attendance-repository';
import type { DemoGateStore, DemoScanInput, DemoScanResult } from './gate-scan';

type StoredScan = NonNullable<
  Awaited<ReturnType<PrismaClient['demoGateScan']['findUnique']>>
>;

function asResult(row: StoredScan, replayed: boolean): DemoScanResult {
  return {
    requestId: row.requestId,
    employeeId: row.employeeId,
    factory: row.factory,
    direction: row.direction,
    outcome: row.outcome,
    recordId: row.recordId,
    replayed,
    processedAt: row.createdAt.toISOString(),
  };
}

export class PrismaDemoGateStore implements DemoGateStore {
  constructor(private readonly prisma: PrismaClient) {}

  async findByRequestId(requestId: string) {
    const row = await this.prisma.demoGateScan.findUnique({
      where: { requestId },
    });
    return (
      row && {
        qrHash: row.qrHash,
        factory: row.factory,
        gateId: row.gateId,
        direction: row.direction,
        result: asResult(row, false),
      }
    );
  }

  async record(
    input: DemoScanInput & {
      qrId: string;
      qrHash: string;
      employeeId: string;
    },
  ) {
    return this.prisma.$transaction(async (tx) => {
      // Serializes scans for one employee at one factory, including two kiosks.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${input.factory}:${input.employeeId}`}, 0))`;
      const previous = await tx.demoGateScan.findUnique({
        where: { requestId: input.requestId },
      });
      if (previous) {
        if (
          previous.qrHash !== input.qrHash ||
          previous.factory !== input.factory ||
          previous.gateId !== input.gateId ||
          previous.direction !== input.direction
        )
          throw new DemoError(
            'REQUEST_REUSED',
            'Request ID belongs to another scan',
            409,
          );
        return asResult(previous, true);
      }
      const used = await tx.demoGateScan.findUnique({
        where: { qrId: input.qrId },
      });
      if (used)
        throw new DemoError('QR_USED', 'QR already used for another scan', 409);

      const [records, corrections] = await Promise.all([
        tx.attendanceRecord.findMany({
          where: { employeeId: input.employeeId, factory: input.factory },
        }),
        tx.attendanceCorrection.findMany({
          where: {
            employeeId: input.employeeId,
            factory: input.factory,
            status: 'APPROVED',
          },
        }),
      ]);
      const latest = applyCorrections(records, corrections)[0];
      const outcome =
        input.direction === 'ENTRY'
          ? latest?.direction === 'ENTRY'
            ? 'ALREADY_IN'
            : 'RECORDED'
          : !latest
            ? 'NOT_INSIDE'
            : latest.direction === 'EXIT'
              ? 'ALREADY_OUT'
              : 'RECORDED';
      let recordId: string | null = null;
      if (outcome === 'RECORDED') {
        const record = await insertAttendanceInTransaction(
          tx,
          {
            eventId: `demo-${input.qrId}`,
            passageEvidenceId: `demo-passage-${input.qrId}`,
            employeeId: input.employeeId,
            factory: input.factory,
            gateId: input.gateId,
            direction: input.direction,
            occurredAt: new Date(),
          },
          `demo-gate-${input.factory}`,
        );
        recordId = record.id;
      }
      const row = await tx.demoGateScan.create({
        data: {
          requestId: input.requestId,
          qrId: input.qrId,
          qrHash: input.qrHash,
          employeeId: input.employeeId,
          factory: input.factory,
          gateId: input.gateId,
          direction: input.direction,
          outcome,
          recordId,
        },
      });
      return asResult(row, false);
    });
  }
}
