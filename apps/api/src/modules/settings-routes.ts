import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { protect } from '../core/auth';
import { AppError } from '../core/errors';
import { setTenantLogo } from '../core/logo';
import { getSettings, updateSettings } from '../core/settings';

const time = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Hora inválida (HH:MM)')
  .nullable()
  .or(z.literal('').transform(() => null));

const schema = z
  .object({
    negativeStockPolicy: z.enum(['ALLOW', 'BLOCK']),
    smsQuietStart: time,
    smsQuietEnd: time,
    smsDigest: z.boolean(),
    payrollWeeklyHours: z.coerce.number().int().min(1).max(80).nullable(),
    payrollOvertimeRate: z.coerce.number().min(1).max(5).nullable(),
    payrollMonthDays: z.coerce.number().int().min(20).max(31).nullable(),
    cashDifferenceLimit: z.coerce.number().int().min(0).nullable(),
    kdsWarnMinutes: z.coerce.number().int().min(1).max(240),
    kdsLateMinutes: z.coerce.number().int().min(1).max(240),
    wristbandVatPct: z.coerce.number().min(0).max(100).nullable(),
  })
  .partial();

export async function settingsRoutes(app: FastifyInstance) {
  app.get('/settings', protect(), async (req) => ({ data: await getSettings(req.auth.tenantId) }));
  app.patch('/settings', protect({ permission: 'settings.manage' }), async (req) => ({
    data: await updateSettings(req.auth.tenantId, req.auth.userId, schema.parse(req.body), req.ip),
  }));

  // Logotipo da empresa (multipart, campo "file"); DELETE remove
  app.put('/settings/logo', protect({ permission: 'settings.manage' }), async (req) => {
    const file = await req.file();
    if (!file) throw new AppError('VALIDATION_ERROR', 'Ficheiro em falta');
    return {
      data: await setTenantLogo(req.auth.tenantId, await file.toBuffer(), {
        userId: req.auth.userId,
        ip: req.ip,
      }),
    };
  });
  app.delete('/settings/logo', protect({ permission: 'settings.manage' }), async (req) => ({
    data: await setTenantLogo(req.auth.tenantId, null, { userId: req.auth.userId, ip: req.ip }),
  }));
}
