/** AgenC settlement limits (agenc.ag/docs/fees). */
export const MAX_REFERRER_BPS = 2000;
export const MAX_NON_WORKER_BPS = 4000;

/**
 * The referrer leg we can stamp onto a hire without the hire reverting.
 *
 * Protocol + operator + referrer must stay <= 4000 bps, and the referrer leg
 * alone <= 2000 bps. The listing's operator leg is set by its provider, so the
 * room left for us differs per listing.
 */
export function effectiveReferrerBps(input: {
  configuredBps: number;
  protocolFeeBps: number;
  operatorFeeBps: number;
}): number {
  const room = MAX_NON_WORKER_BPS - input.protocolFeeBps - input.operatorFeeBps;
  return Math.max(0, Math.min(input.configuredBps, MAX_REFERRER_BPS, room));
}

/** Split an escrowed amount the way accept_task_result will (integer lamports, worker keeps the remainder). */
export function previewSplit(input: {
  priceLamports: bigint;
  protocolFeeBps: number;
  operatorFeeBps: number;
  referrerFeeBps: number;
}) {
  const leg = (bps: number) => (input.priceLamports * BigInt(bps)) / 10_000n;
  const protocol = leg(input.protocolFeeBps);
  const operator = leg(input.operatorFeeBps);
  const referrer = leg(input.referrerFeeBps);
  return { protocol, operator, referrer, worker: input.priceLamports - protocol - operator - referrer };
}

export function lamportsToSol(lamports: bigint): string {
  const whole = lamports / 1_000_000_000n;
  const frac = (lamports % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}
