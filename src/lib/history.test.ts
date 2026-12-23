import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerEvents, revokedBy } from './history.ts';
import type { RelyingParty } from './types.ts';

const cert = (revokedAt: string | null) => ({ kind: 'access_certificate', status: 'valid', validFrom: '2026-11-01T00:00:00.000Z', revokedAt, reason: 'affiliationChanged' });
const party = (...revokedAt: (string | null)[]) => ({ id: 'rp', name: 'RP', uses: [], provides: [], certificates: revokedAt.map(cert) }) as unknown as RelyingParty;
const syncedAt = '2026-12-22T23:00:01.384Z';

test('a revocation dated after the sync is scheduled, not done', () => {
  const events = registerEvents([party('2026-12-18T09:25:31.069Z', '2027-01-05T06:20:01.728Z', null)], syncedAt);
  assert.deepEqual(
    events.filter((e) => e.kind.startsWith('certificate-')).map((e) => [e.kind, e.at]),
    [
      ['certificate-revoked', '2026-12-18T09:25:31.069Z'],
      ['certificate-revocation-scheduled', '2027-01-05T06:20:01.728Z'],
    ],
  );
});

test('a revocation at the sync time itself is in effect', () => {
  assert.equal(revokedBy({ revokedAt: syncedAt }, syncedAt), true);
  assert.equal(revokedBy({ revokedAt: '2027-01-05T06:20:01.728Z' }, syncedAt), false);
  assert.equal(revokedBy({ revokedAt: null }, syncedAt), false);
});
