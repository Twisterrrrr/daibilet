import { cache } from 'react';

// Keep only a completed, usable directory read in this server render.
// Pending reads are deliberately independent: a fast failure in one caller
// must not force another concurrent caller to use its fallback.
export function memoizeSuccessfulPublicRead<T>(read: () => Promise<T>): () => Promise<T> {
  const getSlot = cache((): { value?: T } => ({}));
  return () => {
    const slot = getSlot();
    if (slot.value != null) return Promise.resolve(slot.value);
    const pending = read();
    void pending.then((value) => {
      if (value != null) slot.value = value;
    }, () => { /* A later caller can retry; do not retain the failure. */ });
    return pending;
  };
}
