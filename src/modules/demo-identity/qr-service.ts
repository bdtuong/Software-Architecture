import { createHash, randomUUID } from 'node:crypto';
import { errors, jwtVerify, SignJWT } from 'jose';
import type { Factory } from '../attendance/domain/attendance';
import { DemoError } from '../demo-shared/demo-error';

export interface DemoIdentity {
  issue(
    employeeId: string,
    factory: Factory,
  ): Promise<{ qr: string; expiresAt: string }>;
  verify(
    qr: string,
  ): Promise<{ qrId: string; employeeId: string; factory: Factory }>;
}

export class SignedDemoIdentity implements DemoIdentity {
  private readonly key: Uint8Array;

  constructor(secret: string) {
    this.key = createHash('sha256').update(`tmc-demo-qr:${secret}`).digest();
  }

  async issue(employeeId: string, factory: Factory) {
    const now = Math.floor(Date.now() / 1000);
    const qr = await new SignJWT({ employeeId, factory })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('tmc-demo-identity')
      .setAudience('tmc-demo-gate')
      .setJti(randomUUID())
      .setIssuedAt(now)
      .setExpirationTime(now + 60)
      .sign(this.key);
    return { qr, expiresAt: new Date((now + 60) * 1000).toISOString() };
  }

  async verify(qr: string) {
    try {
      const { payload } = await jwtVerify(qr, this.key, {
        issuer: 'tmc-demo-identity',
        audience: 'tmc-demo-gate',
        algorithms: ['HS256'],
        requiredClaims: ['jti', 'iat', 'exp'],
      });
      if (
        typeof payload.jti !== 'string' ||
        typeof payload.employeeId !== 'string' ||
        !['BINH_DUONG', 'LONG_AN'].includes(String(payload.factory))
      )
        throw new Error('Invalid demo QR claims');
      return {
        qrId: payload.jti,
        employeeId: payload.employeeId,
        factory: payload.factory as Factory,
      };
    } catch (error) {
      if (error instanceof errors.JWTExpired)
        throw new DemoError('QR_EXPIRED', 'QR has expired', 400);
      throw new DemoError('QR_INVALID', 'QR is invalid', 400);
    }
  }
}
