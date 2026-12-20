/**
 * The legacy public frontend is retired. City hub data is maintained only
 * in apps/web; this compatibility entry point intentionally performs no writes.
 */
console.error(
  'Deprecated sync: edit the canonical city data under apps/web/src/lib instead.',
);
process.exitCode = 1;
