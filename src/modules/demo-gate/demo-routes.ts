import { Router } from 'express';
import { z } from 'zod';
import type { AttendanceQueryService } from '../attendance/application/attendance-query-service';
import type { DemoIdentity } from '../demo-identity/qr-service';
import type { DemoGateScan } from './gate-scan';

const id = z.string().trim().min(1).max(128);
const factory = z.enum(['BINH_DUONG', 'LONG_AN']);
const issueSchema = z.object({ employeeId: id, factory }).strict();
const scanSchema = z
  .object({
    requestId: z.string().uuid(),
    qr: z.string().min(20).max(4096),
    factory,
    gateId: id,
    direction: z.enum(['ENTRY', 'EXIT']),
  })
  .strict();

export function demoRoutes(
  identity: DemoIdentity,
  gate: DemoGateScan,
  query: AttendanceQueryService,
) {
  const router = Router();
  router.post('/qr', async (request, response, next) => {
    const parsed = issueSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: 'Invalid employee or factory' });
      return;
    }
    try {
      response.json(
        await identity.issue(parsed.data.employeeId, parsed.data.factory),
      );
    } catch (error) {
      next(error);
    }
  });
  router.post('/scans', async (request, response, next) => {
    const parsed = scanSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: 'Invalid scan request' });
      return;
    }
    try {
      response.json(await gate.execute(parsed.data));
    } catch (error) {
      next(error);
    }
  });
  router.get('/attendance', async (request, response, next) => {
    const parsed = issueSchema.safeParse(request.query);
    if (!parsed.success) {
      response.status(400).json({ error: 'Invalid employee or factory' });
      return;
    }
    const principal = {
      sub: 'demo-hr',
      role: 'HR' as const,
      factories: [parsed.data.factory],
      employeeIds: [],
    };
    try {
      const [history, state] = await Promise.all([
        query.effective(
          parsed.data.employeeId,
          principal,
          undefined,
          undefined,
          20,
        ),
        query.state(parsed.data.employeeId, principal),
      ]);
      response.json({
        state,
        history: history.entries.map((entry) => ({
          ...entry,
          occurredAt: entry.occurredAt.toISOString(),
        })),
      });
    } catch (error) {
      next(error);
    }
  });
  return router;
}
