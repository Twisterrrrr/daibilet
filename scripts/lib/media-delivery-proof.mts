import { parseVerifiedMediaInventory, type MediaInventoryDescriptor } from './media-inventory.mts';
import type { VerifiedCutMedia } from './review-catalog-media.mts';

export const MEDIA_INVENTORY_FILE = 'media-inventory.json';
export const MAX_MEDIA_INVENTORY = 64 * 1024 * 1024;
export type CutMediaProof = VerifiedCutMedia | { cutDigest: string; inventory: MediaInventoryDescriptor };

/** The only separately delivered source permitted is the fixed-name inventory
 * bound by the independent manifest; authority/rights are still validated separately. */
export async function resolveCutMediaProof(media: CutMediaProof, cutDigest: string,
  readInventory: (limit: number) => Promise<Uint8Array>): Promise<{ review: VerifiedCutMedia; inventoryBytes?: Uint8Array }> {
  if (!media || media.cutDigest !== cutDigest) throw Error('MEDIA_CUT_HOLD');
  const hasInventory = Object.hasOwn(media, 'inventory');
  if (hasInventory === Object.hasOwn(media, 'bindings')) throw Error('MEDIA_INVENTORY_HOLD');
  if (hasInventory) {
    if (Object.hasOwn(media,'providerUrls')) throw Error('MEDIA_INVENTORY_HOLD');
    const descriptor = (media as {inventory: MediaInventoryDescriptor}).inventory;
    if (!descriptor || descriptor.version !== 1 || !Number.isSafeInteger(descriptor.bytes) ||
        descriptor.bytes < 1 || descriptor.bytes > MAX_MEDIA_INVENTORY) throw Error('MEDIA_INVENTORY_HOLD');
    const inventoryBytes = await readInventory(descriptor.bytes);
    return { review: parseVerifiedMediaInventory(inventoryBytes, descriptor, cutDigest), inventoryBytes };
  }
  if (!Array.isArray((media as VerifiedCutMedia).bindings)) throw Error('MEDIA_CUT_HOLD');
  return { review: media as VerifiedCutMedia };
}
