import { describe, expect, it, vi } from 'vitest';
import { DemoGateScan } from '../../src/modules/demo-gate/gate-scan';
import type { DemoGateStore } from '../../src/modules/demo-gate/gate-scan';

describe('demo gate use case', () => {
  it('does not claim acceptance after storage failure and can retry the same request', async () => {
    const verify = vi.fn().mockResolvedValue({
      qrId: 'qr-1',
      employeeId: 'E1',
      factory: 'BINH_DUONG',
    });
    const record = vi
      .fn()
      .mockRejectedValueOnce(new Error('database offline'))
      .mockResolvedValueOnce({
        requestId: 'request-1',
        employeeId: 'E1',
        factory: 'BINH_DUONG',
        direction: 'ENTRY',
        outcome: 'RECORDED',
        recordId: 'record-1',
        replayed: false,
        processedAt: '2026-12-07T10:00:00.000Z',
      });
    const store = {
      findByRequestId: vi.fn().mockResolvedValue(null),
      record,
    } satisfies DemoGateStore;
    const gate = new DemoGateScan({ verify }, store);
    const input = {
      requestId: 'request-1',
      qr: 'a-signed-demo-qr',
      factory: 'BINH_DUONG' as const,
      gateId: 'G1',
      direction: 'ENTRY' as const,
    };
    await expect(gate.execute(input)).rejects.toThrow('database offline');
    await expect(gate.execute(input)).resolves.toMatchObject({
      outcome: 'RECORDED',
    });
    expect(record).toHaveBeenCalledTimes(2);
  });
});
