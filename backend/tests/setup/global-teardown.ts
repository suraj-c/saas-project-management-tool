export default async function globalTeardown(): Promise<void> {
  const containers = (globalThis as Record<string, unknown>).__PMTOOL_CONTAINERS__ as
    | { stop: () => Promise<unknown> }[]
    | undefined;
  if (containers) await Promise.allSettled(containers.map((c) => c.stop()));
}
