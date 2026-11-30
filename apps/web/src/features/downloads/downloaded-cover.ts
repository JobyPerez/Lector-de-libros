import { fetchBookCover } from "../../app/api";
import { useAuthStore } from "../../app/auth-store";
import { loadDownloadedBookCover, saveDownloadedBookCover } from "../reader/offline-audio-cache";

export async function getDownloadedBookCover(ownerId: string, bookId: string, allowFetch: boolean, signal?: AbortSignal, revision?: string) {
  const stored = await loadDownloadedBookCover(ownerId, bookId);
  if (stored !== undefined) return stored;
  function authorized() {
    return !signal?.aborted && navigator.onLine && useAuthStore.getState().user?.userId === ownerId;
  }
  const token = useAuthStore.getState().accessToken;
  if (!allowFetch || !token || !authorized()) return null;
  const cover = await fetchBookCover(token, bookId, revision, true, signal);
  if (cover && (!cover.size || !cover.type.startsWith("image/"))) return null;
  if (!await saveDownloadedBookCover(ownerId, bookId, cover, authorized)) return null;
  return await loadDownloadedBookCover(ownerId, bookId) ?? null;
}
