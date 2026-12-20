/** Share the same city DTO only inside one cold blog build, including its failures. */
export function makeBlogCityRequest<T>(fetchOneCity: (slug: string) => Promise<T>): (slug: string) => Promise<T> {
  const reads = new Map<string, Promise<T>>();
  return (slug) => {
    const key = slug.trim().toLowerCase();
    const reuse = reads.get(key);
    if (reuse) return reuse;
    const pending = Promise.resolve().then(() => fetchOneCity(key));
    reads.set(key, pending);
    return pending;
  };
}
