import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(3000),
  /** produção atrás do Nginx: 127.0.0.1 */
  HOST: z.string().default('0.0.0.0'),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32),
  CLOUDINARY_URL: z
    .string()
    .optional()
    .transform((v) => v || undefined),
  FUTURIX_SMS_API_URL: z.string().default('https://sms-api.futurix.ao'),
  FUTURIX_SMS_API_KEY: z
    .string()
    .optional()
    .transform((v) => v || undefined),
  FUTURIX_SMS_SENDER: z
    .string()
    .optional()
    .transform((v) => v || undefined),
  TZ_DISPLAY: z.string().default('Africa/Luanda'),
  ENCRYPTION_KEY: z
    .string()
    .optional()
    .transform((v) => v || undefined),
  ANTHROPIC_API_KEY: z
    .string()
    .optional()
    .transform((v) => v || undefined),
  ANTHROPIC_MODEL: z
    .string()
    .optional()
    .transform((v) => v || 'claude-opus-5'),
  /** true atrás do Nginx: IP real do cliente (rate limit, logs) vem de X-Forwarded-For */
  TRUST_PROXY: z.enum(['true', 'false']).default('false'),
  RUN_WORKERS: z.enum(['true', 'false']).default('true'),
  APP_URL: z.string().default('http://localhost:5173'),
  /**
   * off = os consumos das pulseiras não são entregues ao agente POS para imprimir nas impressoras
   * do POS (o pedido sai só no terminal), mesmo com POS_PRINT=on no agente
   */
  WRISTBAND_POS_PRINT: z.enum(['on', 'off']).default('on'),
  /** zonas do POS que não vão para o ecrã de cozinha (separadas por vírgula, ex.: "Bar") */
  KDS_IGNORED_ZONES: z
    .string()
    .optional()
    .transform((v) =>
      (v ?? '')
        .split(',')
        .map((z) => z.trim().toLowerCase())
        .filter(Boolean),
    ),
});

export const env = schema.parse(process.env);
