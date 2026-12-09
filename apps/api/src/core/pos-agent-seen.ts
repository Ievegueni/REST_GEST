/**
 * Último contacto do agente POS de cada unidade, no Redis (hash restgest:pos-agent:last-seen,
 * campo = nome da unidade, valor = epoch ms). Lido pelo monitor do servidor para alertar
 * por unidade. Escreve no máximo a cada 30 s por unidade; falhas do Redis são ignoradas.
 */
import IORedis from 'ioredis';
import { env } from './env';

export const POS_AGENT_SEEN_KEY = 'restgest:pos-agent:last-seen';
const EVERY_MS = 30_000;
const lastWrite = new Map<string, number>();
let redis: IORedis | null = null;

export function notePosAgentSeen(unitId: string, unitName: string) {
  if (env.NODE_ENV === 'test') return;
  const now = Date.now();
  if (now - (lastWrite.get(unitId) ?? 0) < EVERY_MS) return;
  lastWrite.set(unitId, now);
  if (!redis) {
    const u = new URL(env.REDIS_URL); // como em jobs/queue.ts: senha codificada e /db
    redis = new IORedis({
      host: u.hostname,
      port: Number(u.port || 6379),
      username: u.username ? decodeURIComponent(u.username) : undefined,
      password: u.password ? decodeURIComponent(u.password) : undefined,
      db: Number(u.pathname.slice(1)) || 0,
      maxRetriesPerRequest: 1,
    });
    redis.on('error', () => {});
  }
  redis.hset(POS_AGENT_SEEN_KEY, unitName, String(now)).catch(() => {});
}
