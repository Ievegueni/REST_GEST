import { logoUrl } from '../../core/logo';
import { randomBytes } from 'node:crypto';
import argon2 from 'argon2';
import { sha256 } from '../../core/crypto';
import { AppError } from '../../core/errors';
import { prisma } from '../../core/prisma';
import { audit } from '../../core/audit';
import { effectiveFeatures } from '@restgest/shared';

export const REFRESH_TTL_MS = 30 * 24 * 3600 * 1000;
const RESET_TTL_MS = 3600 * 1000;

const newToken = () => randomBytes(32).toString('base64url');

// Hash fixo para igualar o tempo de resposta quando o utilizador não existe.
let dummyHash: Promise<string> | undefined;
const getDummyHash = () => (dummyHash ??= argon2.hash('dummy-password'));

const invalid = () => new AppError('UNAUTHORIZED', 'Utilizador ou senha incorrectos');

export async function login(username: string, password: string, ip?: string) {
  const user = await prisma.user.findUnique({ where: { username }, include: { tenant: true } });
  const ok = await argon2.verify(user?.passwordHash ?? (await getDummyHash()), password);
  if (!user || !ok || !user.active) throw invalid();
  if (user.tenant.status !== 'ACTIVE') throw new AppError('FORBIDDEN', 'Conta suspensa');

  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  await audit({
    tenantId: user.tenantId,
    userId: user.id,
    action: 'auth.login',
    entity: 'User',
    entityId: user.id,
    ip,
  });
  return { user, refreshToken: await createRefreshToken(user.id, user.tenantId) };
}

// ---------- Terminal das pulseiras: escolher o utilizador e PIN de 4 números

const WRISTBAND_PERMS = ['wristbands.charge', 'wristbands.manage'];
const PIN_MAX_FAILURES = 5;
const PIN_LOCK_MS = 5 * 60_000;

/** Unidade ligada a este terminal (chave gerada no RestoGest, Definições → Pulseiras). */
async function terminalUnit(key: string) {
  const unit = key
    ? await prisma.unit.findUnique({
        where: { wristbandKeyHash: sha256(key) },
        include: { tenant: true },
      })
    : null;
  if (!unit?.active || unit.tenant.status !== 'ACTIVE')
    throw new AppError('UNAUTHORIZED', 'Terminal não ligado');
  const features = effectiveFeatures(unit.tenant.plan, unit.tenant.featureOverrides as never);
  if (!features.has('wristbands'))
    throw new AppError('FEATURE_NOT_IN_PLAN', 'Funcionalidade não incluída no plano');
  return unit;
}

/**
 * Utilizadores com acesso às pulseiras nesta unidade (botões do ecrã de entrada).
 * Quem ainda não tem PIN também aparece: escolhe-o no primeiro acesso.
 */
const terminalUserWhere = (unit: { id: string; tenantId: string }) => ({
  tenantId: unit.tenantId,
  active: true,
  role: { permissions: { some: { code: { in: WRISTBAND_PERMS } } } },
  OR: [{ allUnits: true }, { userUnits: { some: { unitId: unit.id } } }],
});

export async function terminalUsers(key: string) {
  const unit = await terminalUnit(key);
  const users = await prisma.user.findMany({
    where: terminalUserWhere(unit),
    select: { id: true, name: true, pinHash: true },
    orderBy: { name: 'asc' },
  });
  return {
    unit: { id: unit.id, name: unit.name },
    users: users.map(({ pinHash, ...u }) => ({ ...u, hasPin: !!pinHash })),
  };
}

/**
 * Entrada por PIN; 5 erros seguidos bloqueiam o PIN desse utilizador 5 minutos.
 * Sem PIN ainda (primeiro acesso): o PIN enviado passa a ser o dele.
 */
export async function pinLogin(key: string, userId: string, pin: string, ip?: string) {
  const unit = await terminalUnit(key);
  const user = await prisma.user.findFirst({ where: { id: userId, ...terminalUserWhere(unit) } });
  if (!user) throw new AppError('UNAUTHORIZED', 'Utilizador sem acesso a este terminal');
  if (user.pinLockedUntil && user.pinLockedUntil > new Date()) {
    const min = Math.ceil((user.pinLockedUntil.getTime() - Date.now()) / 60_000);
    throw new AppError('FORBIDDEN', `PIN bloqueado. Tente daqui a ${min} min.`);
  }
  if (!user.pinHash) {
    await prisma.user.update({ where: { id: user.id }, data: { pinHash: await argon2.hash(pin) } });
    await audit({
      tenantId: user.tenantId,
      userId: user.id,
      action: 'auth.pin_set',
      entity: 'User',
      entityId: user.id,
      after: { unitId: unit.id },
      ip,
    });
  } else if (!(await argon2.verify(user.pinHash, pin))) {
    const failures = user.pinFailures + 1;
    const lock = failures >= PIN_MAX_FAILURES;
    await prisma.user.update({
      where: { id: user.id },
      data: lock
        ? { pinFailures: 0, pinLockedUntil: new Date(Date.now() + PIN_LOCK_MS) }
        : { pinFailures: failures },
    });
    await audit({
      tenantId: user.tenantId,
      userId: user.id,
      action: lock ? 'auth.pin_locked' : 'auth.pin_failed',
      entity: 'User',
      entityId: user.id,
      ip,
    });
    throw new AppError('UNAUTHORIZED', 'PIN errado');
  }
  await prisma.user.update({
    where: { id: user.id },
    data: { pinFailures: 0, pinLockedUntil: null, lastLoginAt: new Date() },
  });
  await audit({
    tenantId: user.tenantId,
    userId: user.id,
    action: 'auth.pin_login',
    entity: 'User',
    entityId: user.id,
    after: { unitId: unit.id },
    ip,
  });
  return { user, refreshToken: await createRefreshToken(user.id, user.tenantId) };
}

async function createRefreshToken(userId: string, tenantId: string) {
  const token = newToken();
  await prisma.refreshToken.create({
    data: {
      userId,
      tenantId,
      tokenHash: sha256(token),
      expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
    },
  });
  return token;
}

const REUSE_GRACE_MS = 30_000;

/**
 * Roda o refresh token. Reutilização de um token já revogado = roubo → revoga todos do utilizador.
 * Margem de 30 s para pedidos concorrentes legítimos (várias abas a arrancar ao mesmo tempo).
 */
export async function rotateRefreshToken(token: string) {
  const row = await prisma.refreshToken.findUnique({
    where: { tokenHash: sha256(token) },
    include: { user: { include: { tenant: true } } },
  });
  if (!row) throw new AppError('UNAUTHORIZED', 'Sessão expirada');
  if (row.revokedAt) {
    if (Date.now() - row.revokedAt.getTime() > REUSE_GRACE_MS) await revokeAll(row.userId);
    throw new AppError('UNAUTHORIZED', 'Sessão expirada');
  }
  if (row.expiresAt < new Date() || !row.user.active || row.user.tenant.status !== 'ACTIVE') {
    throw new AppError('UNAUTHORIZED', 'Sessão expirada');
  }
  await prisma.refreshToken.update({ where: { id: row.id }, data: { revokedAt: new Date() } });
  return { user: row.user, refreshToken: await createRefreshToken(row.userId, row.tenantId) };
}

export async function revokeRefreshToken(token: string) {
  await prisma.refreshToken.updateMany({
    where: { tokenHash: sha256(token), revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

const revokeAll = (userId: string) =>
  prisma.refreshToken.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });

/** Devolve o token em claro para ser entregue ao utilizador (ou null se o utilizador não existe). */
export async function createPasswordReset(username: string) {
  const user = await prisma.user.findUnique({ where: { username } });
  if (!user || !user.active) return null;
  const token = newToken();
  await prisma.passwordReset.create({
    data: {
      userId: user.id,
      tenantId: user.tenantId,
      tokenHash: sha256(token),
      expiresAt: new Date(Date.now() + RESET_TTL_MS),
    },
  });
  return { user, token };
}

export async function resetPassword(token: string, password: string, ip?: string) {
  const row = await prisma.passwordReset.findUnique({ where: { tokenHash: sha256(token) } });
  if (!row || row.usedAt || row.expiresAt < new Date()) {
    throw new AppError('VALIDATION_ERROR', 'Link inválido ou expirado');
  }
  const passwordHash = await argon2.hash(password);
  await prisma.$transaction(async (tx) => {
    await tx.passwordReset.update({ where: { id: row.id }, data: { usedAt: new Date() } });
    await tx.user.update({ where: { id: row.userId }, data: { passwordHash } });
    await tx.refreshToken.updateMany({
      where: { userId: row.userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await audit(
      {
        tenantId: row.tenantId,
        userId: row.userId,
        action: 'auth.password_reset',
        entity: 'User',
        entityId: row.userId,
        ip,
      },
      tx,
    );
  });
}

/** Dados da sessão para o frontend (utilizador, permissões, plano, features, unidades). */
export async function getSession(userId: string) {
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    include: {
      tenant: { omit: { logoData: true } },
      role: { include: { permissions: true } },
      userUnits: { include: { unit: true } },
    },
  });
  const units = user.allUnits
    ? await prisma.unit.findMany({
        where: { tenantId: user.tenantId, active: true },
        orderBy: { name: 'asc' },
      })
    : user.userUnits.map((u) => u.unit).filter((u) => u.active);
  return {
    user: { id: user.id, name: user.name, username: user.username, email: user.email },
    role: user.role.name,
    permissions: user.role.permissions.map((p) => p.code),
    tenant: {
      id: user.tenantId,
      name: user.tenant.name,
      plan: user.tenant.plan,
      logoUrl: logoUrl(user.tenant),
    },
    units: units.map((u) => ({ id: u.id, name: u.name })),
  };
}
