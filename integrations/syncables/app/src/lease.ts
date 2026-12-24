// @wc-ignore-file
/**
 * One sync of an account at a time, whoever runs it: a page, a page on
 * another device, or a background slice. A run holds a lease that is kept in
 * the account's status, with who holds it and until when. It is short, so a
 * closed tab blocks nobody for long, and renewed while the run goes on.
 *
 * Two runs that start together both write their lease. The drive keeps one of
 * them, so each reads it back after `SETTLE` and only its owner goes on.
 */
import type { WorkspaceStore } from './hostTypes.js';
import { isPlainObject } from './util.js';

/** How long a lease (and the host's claim beside it) lasts without renewal. */
export const LEASE_MS = 90_000;
const RENEW_MS = 30_000;
const SETTLE_MS = 1_000;
/** The first renewal is early: it finds a lease that was written very late. */
const FIRST_MS = 5_000;

/** Another run holds the account, or took it over from this one. */
export class SyncBusyError extends Error {
  readonly code = 'busy';

  constructor() {
    super('Another page or the server is syncing this account');
  }
}

/** Until when a run holds the account of this status, if one does now. */
export function leasedUntil(status: unknown, at: number): number | undefined {
  const lease = isPlainObject(status) ? status.lease : undefined;

  return isPlainObject(lease) &&
    typeof lease.until === 'number' &&
    lease.until > at
    ? lease.until
    : undefined;
}

export interface Lease {
  /** Before every request and write: renews when it is time, throws when lost. */
  tick(force?: boolean): Promise<void>;
  /** Replaces the status, and gives the account back, if still held. */
  release(status: Record<string, unknown>): Promise<void>;
}

export async function takeLease(
  store: Pick<WorkspaceStore, 'getResource'>,
  args: {
    subject: string;
    statusProperty: string;
    /** The same for every run of one page, different for every page and slice. */
    owner: string;
    now: () => number;
    sleep: (ms: number) => Promise<void>;
    /** The host's own claim, renewed with the lease. False: lost. */
    claim?: () => Promise<boolean>;
  },
): Promise<Lease> {
  const { subject, statusProperty, owner, now, sleep, claim } = args;
  let renewed = 0;
  let lost = false;

  const read = async () => {
    const row = await store.getResource(subject);
    const value = row.get(statusProperty);
    const status = isPlainObject(value) ? value : {};

    return {
      row,
      status,
      owner: isPlainObject(status.lease) ? status.lease.owner : undefined,
    };
  };

  const write = async ({ row, status }: Awaited<ReturnType<typeof read>>) => {
    const at = now();
    row.set(statusProperty, {
      ...status,
      lease: { owner, until: at + LEASE_MS },
    });
    await row.save();
    renewed = at;
  };

  /** The account as it is now, held by this run. */
  const mine = async () => {
    const current = lost ? undefined : await read();

    if (current?.owner !== owner) {
      lost = true;
      throw new SyncBusyError();
    }

    return current;
  };

  const found = await read();
  if (found.owner !== owner && leasedUntil(found.status, now()))
    throw new SyncBusyError();
  await write(found);
  await sleep(SETTLE_MS);
  await mine();
  renewed -= RENEW_MS - FIRST_MS;

  return {
    async tick(force = false) {
      if (!lost && !force && now() - renewed < RENEW_MS) return;
      const claimed = lost || !claim || (await claim());
      const current = await mine();

      if (!claimed) {
        lost = true;
        throw new SyncBusyError();
      }

      await write(current);
    },
    async release(status) {
      const { row } = await mine();
      row.set(statusProperty, status);
      await row.save();
    },
  };
}
