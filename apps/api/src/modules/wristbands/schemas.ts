import { z } from 'zod';
import { optText } from '../../core/schemas';

/** código lido do QR: maiúsculas, sem espaços */
export const code = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[0-9A-Z]{6,32}$/, 'Código de pulseira inválido');
export const codeParam = z.object({ code });

const unitId = z.string().min(1);
const amount = z.coerce.number().int().min(1).max(100_000_000);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const activateSchema = z.object({
  unitId,
  holderName: optText(100),
  phone: optText(30),
  /** carregamento inicial (opcional) */
  amount: amount.optional(),
  paymentMethodId: z.string().min(1).optional(),
});

export const topupSchema = z.object({ unitId, amount, paymentMethodId: z.string().min(1) });

export const chargeSchema = z.object({
  unitId,
  /** id gerado no telemóvel por cobrança: repetir o pedido não cobra duas vezes */
  clientRef: z.string().trim().min(8).max(64),
  items: z
    .array(z.object({ id: z.string().min(1), qty: z.coerce.number().int().min(1).max(99) }))
    .min(1)
    .max(50),
});

export const releaseSchema = z.object({ unitId });
export const shiftSchema = z.object({ unitId });
export const transferSchema = z.object({ unitId, toCode: code });
export const voidSchema = z.object({ unitId });
export const batchSchema = z.object({ count: z.coerce.number().int().min(1).max(200) });
export const qrQuery = z.object({
  codes: z
    .string()
    .transform((s) => s.split(',').filter(Boolean))
    .pipe(z.array(code).min(1).max(200)),
});
export const listQuery = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.enum(['FREE', 'ACTIVE', 'BLOCKED']).optional(),
});
export const txsQuery = z.object({ unitId: unitId.optional(), from: day, to: day });

const posText = (max: number) => z.string().trim().min(1).max(max);
/** Catálogo enviado pelo agente POS (lista completa: o que não vier fica inactivo). */
/** agente: consumos impressos */
export const printedSchema = z.object({ ids: z.array(z.string().min(1)).max(200) });

export const catalogSchema = z.object({
  posName: posText(50),
  items: z
    .array(
      z.object({
        code: posText(50),
        name: posText(200),
        /** com IVA */
        price: z.number().min(0).max(1e9),
      }),
    )
    .max(20000),
});
export const menuQuery = z.object({ unitId });
