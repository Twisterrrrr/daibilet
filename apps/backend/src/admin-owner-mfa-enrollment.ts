import { randomUUID } from 'node:crypto';

import { generateSessionToken, hashSessionToken, revokeAllAdminSessions, verifyAdminPasswordSafe } from './admin-session.js';
import { decryptTotpSecret, encryptTotpSecret, generateTotpSecret, verifyTotp } from './admin-mfa.js';
import type { DbClient } from './types/db.js';

type Query = Pick<DbClient, 'query'>;
type Owner = { email: string; passwordHash: string; permissionEpoch: number };
const maxFailures = 5;
const proofDigest = (proof: string) => hashSessionToken('owner-mfa-enrollment:' + proof);

async function lockOwner(db: Query, ownerId: string) {
  const { rows: [owner] } = await db.query<Owner>(`
    select email, "passwordHash", "permissionEpoch" from "AdminUser"
    where id = $1 and state = 'ACTIVE' and roles = array['SUPERADMIN']::"AdminRole"[]
      and "emailVerifiedAt" is not null and "passwordHash" is not null
      and "mfaEnabledAt" is null and "mfaSecretCiphertext" is null and "mfaLastTotpStep" is null
      and "mfaPendingSecretCiphertext" is null and "mfaPendingExpiresAt" is null
      and not exists (select 1 from "AdminMfaRecoveryCode" where "userId" = $1)
    for update`, [ownerId]);
  return owner;
}

async function audit(db: Query, targetId: string, action: string, outcome: 'SUCCESS' | 'DENIED',
  actorId: string | null, approvalRef: string | null = null) {
  await db.query(`insert into "AdminAuditLog"
    (id, "actorId", action, "targetType", "targetId", outcome, "correlationId")
    values ($1, $2, $3, 'AdminUser', $4, $5, $6)`,
  [randomUUID(), actorId, action, targetId, outcome, approvalRef]);
}

function configuredOwner() {
  return process.env.DAIBILET_OWNER_MFA_ENROLLMENT_ENABLED === '1'
    ? process.env.DAIBILET_OWNER_RECOVERY_USER_ID?.trim() || undefined : undefined;
}

/** Trusted operator boundary only. The caller has independently verified the account and approval. */
export async function authorizeOwnerMfaEnrollment(db: DbClient, ownerId: string, approvalRef: string) {
  if (configuredOwner() !== ownerId || !/^[a-zA-Z0-9._:-]{1,80}$/u.test(approvalRef) || !db.transaction) return null;
  return db.transaction(async tx => {
    const owner = await lockOwner(tx, ownerId);
    if (!owner) return null;
    const proof = generateSessionToken();
    await tx.query(`insert into "AdminOwnerMfaEnrollment"
      ("userId", "tokenHash", email, "permissionEpoch", "expiresAt")
      values ($1, $2, $3, $4, clock_timestamp() + interval '10 minutes')
      on conflict ("userId") do update set "tokenHash" = excluded."tokenHash", email = excluded.email,
        "permissionEpoch" = excluded."permissionEpoch", "expiresAt" = excluded."expiresAt",
        "secretCiphertext" = null, "failedAttempts" = 0`,
    [ownerId, proofDigest(proof), owner.email, owner.permissionEpoch]);
    await audit(tx, ownerId, 'admin.owner.mfa.enrollment.approve', 'SUCCESS', null, approvalRef);
    return proof;
  });
}

export function createOwnerMfaEnrollment(db: DbClient, origin: URL | null) {
  const ownerId = configuredOwner();
  const run = db.transaction?.bind(db);
  if (!origin || !ownerId || !run) return null;

  return (input: { token: string; password: string; code?: string }) => run(async tx => {
    const owner = await lockOwner(tx, ownerId);
    if (!owner) return null;
    const digest = proofDigest(input.token);
    const { rows: [grant] } = await tx.query<{ secretCiphertext: string | null }>(`
      select "secretCiphertext" from "AdminOwnerMfaEnrollment"
      where "userId" = $1 and "tokenHash" = $2 and email = $3 and "permissionEpoch" = $4
        and "expiresAt" > clock_timestamp() and "failedAttempts" < $5`,
    [ownerId, digest, owner.email, owner.permissionEpoch, maxFailures]);
    if (!grant) return null;

    const deny = async () => {
      await tx.query(`update "AdminOwnerMfaEnrollment" set "failedAttempts" = "failedAttempts" + 1
        where "userId" = $1`, [ownerId]);
      await audit(tx, ownerId, 'admin.owner.mfa.enrollment', 'DENIED', null);
      return null;
    };

    if (!await verifyAdminPasswordSafe(input.password, owner.passwordHash)) return deny();
    if (input.code === undefined) {
      const secret = grant.secretCiphertext ? decryptTotpSecret(grant.secretCiphertext) : generateTotpSecret();
      const saved = await tx.query(`update "AdminOwnerMfaEnrollment" set "secretCiphertext" = $2
        where "userId" = $1 and "expiresAt" > clock_timestamp() returning "userId"`,
      [ownerId, grant.secretCiphertext ?? encryptTotpSecret(secret)]);
      if (!saved.rows.length) return null;
      if (!grant.secretCiphertext) await audit(tx, ownerId, 'admin.owner.mfa.enrollment.start', 'SUCCESS', ownerId);
      return { secret };
    }

    if (!grant.secretCiphertext) return deny();
    const step = verifyTotp(decryptTotpSecret(grant.secretCiphertext), input.code);
    if (step === null) return deny();
    const claim = await tx.query(`delete from "AdminOwnerMfaEnrollment"
      where "userId" = $1 and "expiresAt" > clock_timestamp() returning "userId"`, [ownerId]);
    if (!claim.rows.length) return null;
    await tx.query(`update "AdminUser" set "mfaEnabledAt" = now(), "mfaSecretCiphertext" = $2,
      "mfaLastTotpStep" = $3, "permissionEpoch" = "permissionEpoch" + 1, "updatedAt" = now() where id = $1`,
    [ownerId, grant.secretCiphertext, step.toString()]);
    await revokeAllAdminSessions(tx, ownerId);
    await audit(tx, ownerId, 'admin.owner.mfa.enrollment.confirm', 'SUCCESS', ownerId);
    return { enabled: true as const };
  });
}
