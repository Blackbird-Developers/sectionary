// Where a Watch look leaves from (BLIMP-67): the country of the AWS region the crawler's task is running in, read for
// each look from the task's own metadata, never from a setting. ECS puts the address of that metadata in
// ECS_CONTAINER_METADATA_URI_V4 for every container it starts; its "/task" answer names the task's Availability Zone
// ("eu-west-1b"), and the region's country is where AWS places the addresses its tasks go out from.
//
// Off AWS (a laptop, a test) there is no such address, so the answer is null and the look is never compared
// (watchObservation: "unverified-market"). A region missing from the table below gives null too: a new region is
// added here on purpose, never guessed.
//
// Known limit: stores tell a visitor's country from its address, using their own lookup. AWS addresses are placed in
// their region's country by the common lookups, but a store whose lookup is wrong for one of them would serve another
// market. That shows as "other-market" when the page says so, and is a known limit when it does not (CONTRACTS.md).

/** The country each AWS region's addresses are placed in. Only regions Blimp may run in are listed. */
export const REGION_COUNTRY: Readonly<Record<string, string>> = {
  'eu-west-1': 'IE',
  'eu-west-2': 'GB',
  'eu-west-3': 'FR',
  'eu-central-1': 'DE',
  'eu-north-1': 'SE',
  'eu-south-1': 'IT',
  'eu-south-2': 'ES',
  'us-east-1': 'US',
  'us-east-2': 'US',
  'us-west-1': 'US',
  'us-west-2': 'US',
  'ca-central-1': 'CA',
  'ap-southeast-2': 'AU',
};

export type WorkerPlace =
  | { market: string; region: string; from: 'ecs-task-metadata' }
  | { market: null; region: string | null; why: string };

/** The region of an Availability Zone: "eu-west-1b" is eu-west-1. Local and Wavelength zones keep their region prefix. */
export function regionOfZone(zone: string): string | null {
  const m = /^([a-z]{2}(?:-gov)?-[a-z]+-\d)[a-z]?(?:-|$)/.exec(zone.trim());
  return m ? m[1] : null;
}

/**
 * Measures where this look leaves from. `env` and `fetchImpl` are for tests; the defaults are the process's own.
 * Never throws: anything that goes wrong is a null market with the reason, for staff.
 */
export async function measureWorker(
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 2000,
): Promise<WorkerPlace> {
  const base = env.ECS_CONTAINER_METADATA_URI_V4;
  if (!base) return { market: null, region: null, why: 'not running as an AWS task: no task metadata to read' };
  let zone: unknown;
  try {
    const res = await fetchImpl(`${base.replace(/\/+$/, '')}/task`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return { market: null, region: null, why: `the task metadata answered ${res.status}` };
    zone = ((await res.json()) as { AvailabilityZone?: unknown }).AvailabilityZone;
  } catch (err) {
    return { market: null, region: null, why: `the task metadata could not be read (${(err as Error).message})` };
  }
  if (typeof zone !== 'string') return { market: null, region: null, why: 'the task metadata names no Availability Zone' };
  const region = regionOfZone(zone);
  if (!region) return { market: null, region: null, why: `an Availability Zone it cannot read: ${zone}` };
  const market = REGION_COUNTRY[region];
  if (!market) return { market: null, region, why: `${region} is not in the table of regions (src/watch-worker.ts)` };
  return { market, region, from: 'ecs-task-metadata' };
}
