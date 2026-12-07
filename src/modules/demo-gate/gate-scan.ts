import { createHash } from 'node:crypto';
import type {
  AttendanceDirection,
  Factory,
} from '../attendance/domain/attendance';
import type { DemoIdentity } from '../demo-identity/qr-service';
import { DemoError } from '../demo-shared/demo-error';

export interface DemoScanInput {
  requestId: string;
  qr: string;
  factory: Factory;
  gateId: string;
  direction: AttendanceDirection;
}

export type DemoScanOutcome =
  'RECORDED' | 'ALREADY_IN' | 'ALREADY_OUT' | 'NOT_INSIDE';

export interface DemoScanResult {
  requestId: string;
  employeeId: string;
  factory: Factory;
  direction: AttendanceDirection;
  outcome: DemoScanOutcome;
  recordId: string | null;
  replayed: boolean;
  processedAt: string;
}

export interface DemoGateStore {
  findByRequestId(requestId: string): Promise<{
    qrHash: string;
    factory: Factory;
    gateId: string;
    direction: AttendanceDirection;
    result: DemoScanResult;
  } | null>;
  record(
    input: DemoScanInput & {
      qrId: string;
      qrHash: string;
      employeeId: string;
    },
  ): Promise<DemoScanResult>;
}

export class DemoGateScan {
  constructor(
    private readonly identity: Pick<DemoIdentity, 'verify'>,
    private readonly store: DemoGateStore,
  ) {}

  async execute(input: DemoScanInput): Promise<DemoScanResult> {
    const qrHash = createHash('sha256').update(input.qr).digest('hex');
    const previous = await this.store.findByRequestId(input.requestId);
    if (previous) {
      if (
        previous.qrHash !== qrHash ||
        previous.factory !== input.factory ||
        previous.gateId !== input.gateId ||
        previous.direction !== input.direction
      )
        throw new DemoError(
          'REQUEST_REUSED',
          'Request ID belongs to another scan',
          409,
        );
      return { ...previous.result, replayed: true };
    }
    const qr = await this.identity.verify(input.qr);
    if (qr.factory !== input.factory)
      throw new DemoError(
        'QR_FACTORY_MISMATCH',
        'QR is for another factory',
        403,
      );
    return this.store.record({ ...input, ...qr, qrHash });
  }
}
