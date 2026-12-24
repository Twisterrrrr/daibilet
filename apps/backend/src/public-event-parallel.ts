/**
 * Parallel EventPage loader operations (detail and schedule share the loader).
 *
 * `Promise.all` rejects as soon as one child fails while its siblings keep
 * running in the database. For the EventPage build limiter that is wrong: the
 * build settles, its concurrency slot is released, and the next independent
 * build starts while the sibling query is still alive - so real concurrent
 * database work exceeds the configured build concurrency.
 *
 * `settleAllOrThrow` keeps `Promise.all` semantics (same tuple values, same
 * first-in-time error) but waits for every child to actually settle before the
 * rejection is propagated. Children are bounded by the dedicated EventPage DB
 * deadline (connection destroy), so waiting cannot hang forever.
 */
export async function settleAllOrThrow<A, B>(
  operations: readonly [A | PromiseLike<A>, B | PromiseLike<B>],
): Promise<[A, B]>;
export async function settleAllOrThrow<A, B, C>(
  operations: readonly [A | PromiseLike<A>, B | PromiseLike<B>, C | PromiseLike<C>],
): Promise<[A, B, C]>;
export async function settleAllOrThrow<A, B, C, D>(
  operations: readonly [
    A | PromiseLike<A>,
    B | PromiseLike<B>,
    C | PromiseLike<C>,
    D | PromiseLike<D>,
  ],
): Promise<[A, B, C, D]>;
export async function settleAllOrThrow(
  operations: readonly (unknown | PromiseLike<unknown>)[],
): Promise<unknown[]> {
  const failures: unknown[] = [];
  const outcomes = await Promise.all(operations.map((operation) =>
    Promise.resolve(operation).then(
      (value) => ({ value }),
      (reason: unknown) => {
        // Callback order is rejection time order, so failures[0] stays the
        // error `Promise.all` would have thrown.
        failures.push(reason);
        return { value: undefined };
      },
    ),
  ));
  if (failures.length > 0) throw failures[0];
  return outcomes.map((outcome) => outcome.value);
}

