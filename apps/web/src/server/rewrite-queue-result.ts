export type RewriteQueuePayload = {
  items: Array<{
    id: string;
    eventId: string;
    status: string;
    priority: string | null;
    sourceText: string;
    draftText: string | null;
    finalText: string | null;
    model: string | null;
    qaFlags: Array<{ code: string; message: string }>;
    eventTitle: string | null;
    eventSlug: string | null;
    city: string | null;
    updatedAt: string | Date;
  }>;
  counts: Record<string, number>;
};

export type RewriteQueueResult =
  | { kind: 'ready'; data: RewriteQueuePayload }
  | { kind: 'denied' }
  | { kind: 'unavailable' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isQueueItem(value: unknown): value is RewriteQueuePayload['items'][number] {
  if (!isRecord(value)) return false;
  const text = (key: string) => typeof value[key] === 'string';
  const nullableText = (key: string) => value[key] === null || text(key);
  return text('id') && text('eventId') && text('status') && text('sourceText') &&
    ['priority', 'draftText', 'finalText', 'model', 'eventTitle', 'eventSlug', 'city'].every(nullableText) &&
    text('updatedAt') && Array.isArray(value.qaFlags) &&
    value.qaFlags.every((flag: unknown) => isRecord(flag) &&
      typeof flag.code === 'string' && typeof flag.message === 'string');
}

function isQueueCounts(value: unknown): value is Record<string, number> {
  return isRecord(value) && Object.values(value).every((count) =>
    typeof count === 'number' && Number.isSafeInteger(count) && count >= 0);
}

export async function readRewriteQueueResult(fetchQueue: () => Promise<Response>): Promise<RewriteQueueResult> {
  try {
    const response = await fetchQueue();
    if (response.status === 401 || response.status === 403) return { kind: 'denied' };
    if (!response.ok) return { kind: 'unavailable' };
    const body: unknown = await response.json();
    if (!body || typeof body !== 'object') return { kind: 'unavailable' };
    const candidate = body as Record<string, unknown>;
    if (!Array.isArray(candidate.items) || !candidate.items.every(isQueueItem) ||
        !isQueueCounts(candidate.counts)) {
      return { kind: 'unavailable' };
    }
    return { kind: 'ready', data: { items: candidate.items, counts: candidate.counts } };
  } catch {
    return { kind: 'unavailable' };
  }
}

export function combineRewriteQueueResults(a: RewriteQueueResult, b: RewriteQueueResult): RewriteQueueResult {
  if (a.kind === 'denied' || b.kind === 'denied') return { kind: 'denied' };
  if (a.kind !== 'ready' || b.kind !== 'ready') return { kind: 'unavailable' };
  return { kind: 'ready', data: { items: [...a.data.items, ...b.data.items], counts: {} } };
}
