import { randomUUID } from 'node:crypto';

import { decryptTotpSecret, verifyTotp } from './admin-mfa.js';
import {
  generateSessionToken, hashAdminPassword, hashSessionToken, issueAdminSession,
  revokeAllAdminSessions, verifyAdminPasswordSafe, type AdminActor,
} from './admin-session.js';
import { sendAdminPasswordResetEmail } from './mail.js';
import type { DbClient } from './types/db.js';

type Query = Pick<DbClient, 'query'>;
const loginChallengeTtlSeconds = 180;
const maxChallengeFailures = 5;
const challengeDigest = (token: string) => hashSessionToken('owner-login:' + token);
const ownerEligible = `state = 'ACTIVE' and roles = array['SUPERADMIN']::"AdminRole"[]
  and "emailVerifiedAt" is not null and "mfaEnabledAt" is not null and "mfaSecretCiphertext" is not null`;

async function audit(db: Query, userId: string, action: string) {
  await db.query(`insert into "AdminAuditLog" (id, "actorId", action, "targetType", "targetId", outcome)
    values ($1, $2, $3, 'AdminUser', $2, 'SUCCESS')`, [randomUUID(), userId, action]);
}

export function createAdminOwnerRecovery(db: DbClient, origin: URL | null) {
  const ownerId = process.env.DAIBILET_OWNER_RECOVERY_USER_ID?.trim();
  const run = db.transaction?.bind(db);
  if (!origin || !ownerId || !run) return null;

  return {
    async request(email: string): Promise<void> {
      const token = generateSessionToken();
      const digest = hashSessionToken(token);
      const to = await run(async (tx) => {
        const { rows: [owner] } = await tx.query<{email: string; permissionEpoch: number}>(`
          select email, "permissionEpoch" from "AdminUser"
          where id = $1 and lower(email) = $2 and ${ownerEligible}
          for update`, [ownerId, email]);
        if (!owner) return null;
        const reserved = await tx.query(`
          insert into "AdminPasswordReset" ("userId", "tokenHash", email, "permissionEpoch", "createdAt", "expiresAt")
          values ($1, $2, $3, $4, now(), now() + interval '20 minutes')
          on conflict ("userId") do update set "tokenHash" = excluded."tokenHash", email = excluded.email,
            "permissionEpoch" = excluded."permissionEpoch", "createdAt" = excluded."createdAt",
            "expiresAt" = excluded."expiresAt"
          where "AdminPasswordReset"."createdAt" <= now() - interval '1 minute'
             or "AdminPasswordReset"."expiresAt" <= now()
          returning "userId"`, [ownerId, digest, owner.email, owner.permissionEpoch]);
        return reserved.rows.length ? owner.email : null;
      });
      if (!to) return;
      const url = new URL('/admin/reset-password', origin);
      // The fragment is only submitted in the Server Action body, never in a request URL.
      url.hash = token;
      const delivery = await sendAdminPasswordResetEmail(to, url);
      if (!delivery.sent) {
        await db.query('delete from "AdminPasswordReset" where "userId" = $1 and "tokenHash" = $2', [ownerId, digest]);
        console.warn('[admin-owner-recovery] delivery unconfirmed');
      }
    },

    async reset(token: string, password: string): Promise<boolean> {
      return run(async (tx) => {
        const { rows: [owner] } = await tx.query<{email: string; permissionEpoch: number}>(`
          select email, "permissionEpoch" from "AdminUser" where id = $1 and ${ownerEligible}
          for update`, [ownerId]);
        if (!owner) return false;
        const claim = await tx.query(`
          delete from "AdminPasswordReset" where "userId" = $1 and "tokenHash" = $2
            and "expiresAt" > now() and email = $3 and "permissionEpoch" = $4
          returning "userId"`, [ownerId, hashSessionToken(token), owner.email, owner.permissionEpoch]);
        if (!claim.rows.length) return false;
        await tx.query(`update "AdminUser" set "passwordHash" = $2,
          "permissionEpoch" = "permissionEpoch" + 1, "updatedAt" = now()
          where id = $1`, [ownerId, await hashAdminPassword(password)]);
        await revokeAllAdminSessions(tx, ownerId);
        await audit(tx, ownerId, 'admin.owner.password.reset');
        return true;
      });
    },

    async beginLogin(email: string, password: string) {
      return run(async (tx) => {
        const { rows: [owner] } = await tx.query<{
          email: string; passwordHash: string | null; permissionEpoch: number;
        }>(`select email, "passwordHash", "permissionEpoch" from "AdminUser"
          where id = $1 and lower(email) = $2 and ${ownerEligible} for update`, [ownerId, email]);
        if (!owner) return null;
        if (!await verifyAdminPasswordSafe(password, owner.passwordHash)) return { ok: false } as const;
        const token = generateSessionToken();
        await tx.query(`
          insert into "AdminOwnerLoginChallenge" ("userId", "tokenHash", email, "permissionEpoch", "expiresAt")
          values ($1, $2, $3, $4, clock_timestamp() + $5::int * interval '1 second')
          on conflict ("userId") do update set "tokenHash" = excluded."tokenHash", email = excluded.email,
            "permissionEpoch" = excluded."permissionEpoch", "expiresAt" = excluded."expiresAt", "failedAttempts" = 0`,
        [ownerId, challengeDigest(token), owner.email, owner.permissionEpoch, loginChallengeTtlSeconds]);
        return { ok: true, challenge: token, expiresIn: loginChallengeTtlSeconds } as const;
      });
    },

    async completeLogin(token: string, code: string) {
      return run(async (tx) => {
        const { rows: [owner] } = await tx.query<{
          email: string; permissionEpoch: number; mfaSecretCiphertext: string; mfaLastTotpStep: string | null;
        }>(`select email, "permissionEpoch", "mfaSecretCiphertext", "mfaLastTotpStep" from "AdminUser"
          where id = $1 and ${ownerEligible} for update`, [ownerId]);
        if (!owner) return { kind: 'expired' } as const;

        const digest = challengeDigest(token);
        const { rows: [challenge] } = await tx.query<{ failedAttempts: number }>(`
          select "failedAttempts" from "AdminOwnerLoginChallenge"
          where "userId" = $1 and "tokenHash" = $2 and email = $3 and "permissionEpoch" = $4
            and "expiresAt" > clock_timestamp() and "failedAttempts" < $5 for update`,
        [ownerId, digest, owner.email, owner.permissionEpoch, maxChallengeFailures]);
        if (!challenge) return { kind: 'expired' } as const;

        const step = verifyTotp(decryptTotpSecret(owner.mfaSecretCiphertext), code, Date.now(), BigInt(owner.mfaLastTotpStep ?? -1));
        if (step === null && challenge.failedAttempts + 1 < maxChallengeFailures) {
          await tx.query(`update "AdminOwnerLoginChallenge" set "failedAttempts" = "failedAttempts" + 1
            where "userId" = $1 and "tokenHash" = $2`, [ownerId, digest]);
          return { kind: 'invalid_code' } as const;
        }
        const claim = await tx.query(`delete from "AdminOwnerLoginChallenge"
          where "userId" = $1 and "tokenHash" = $2 and "expiresAt" > clock_timestamp() returning "userId"`,
        [ownerId, digest]);
        if (!claim.rows.length || step === null) return { kind: 'expired' } as const;

        const session = await issueAdminSession(tx, { userId: ownerId });
        await tx.query('update "AdminSession" set "mfaVerifiedAt" = now() where id = $1', [session.sessionId]);
        await tx.query('update "AdminUser" set "mfaLastTotpStep" = $2, "lastLoginAt" = now() where id = $1', [ownerId, step.toString()]);
        await audit(tx, ownerId, 'admin.owner.mfa.login');
        return { kind: 'verified', token: session.token } as const;
      });
    },

    async cancelLogin(token: string) {
      await db.query('delete from "AdminOwnerLoginChallenge" where "userId" = $1 and "tokenHash" = $2',
        [ownerId, challengeDigest(token)]);
    },

    async admitsSession(actor: AdminActor): Promise<boolean> {
      if (actor.userId !== ownerId || !actor.roles.includes('SUPERADMIN')) return false;
      const record = await db.query(`select s.id from "AdminSession" s join "AdminUser" u on u.id = s."userId"
        where u.id = $1 and s.id = $2 and ${ownerEligible} and s."mfaVerifiedAt" is not null
          and s."revokedAt" is null and s."expiresAt" > now()`, [ownerId, actor.sessionId]);
      return record.rows.length === 1;
    },
  };
}
