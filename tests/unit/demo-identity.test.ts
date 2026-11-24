import { describe, expect, it, vi } from 'vitest';
import { SignedDemoIdentity } from '../../src/modules/demo-identity/qr-service';

describe('demo identity QR', () => {
  it('signs factory-bound short-lived codes and rejects tampering or expiration', async () => {
    vi.useFakeTimers().setSystemTime(new Date('2026-11-24T00:00:00Z'));
    try {
      const identity = new SignedDemoIdentity('secret'.repeat(8));
      const issued = await identity.issue('E1', 'BINH_DUONG');
      await expect(identity.verify(issued.qr)).resolves.toMatchObject({
        employeeId: 'E1',
        factory: 'BINH_DUONG',
      });
      await expect(identity.verify(`${issued.qr}x`)).rejects.toMatchObject({
        status: 400,
        code: 'QR_INVALID',
      });
      vi.setSystemTime(new Date('2026-11-24T00:01:01Z'));
      await expect(identity.verify(issued.qr)).rejects.toMatchObject({
        status: 400,
        code: 'QR_EXPIRED',
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
