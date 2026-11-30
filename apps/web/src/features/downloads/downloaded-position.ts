import type { DownloadedChapter } from "../reader/offline-audio-cache";

type DownloadedPosition = { index: number; seconds: number };

function positionKey(ownerId: string, chapter: DownloadedChapter) {
  return `lector.downloadPosition:${encodeURIComponent(ownerId)}:${encodeURIComponent(chapter.key)}`;
}

function isValidPosition(position: Partial<DownloadedPosition>, chapter: DownloadedChapter): position is DownloadedPosition {
  return typeof position.index === "number" && Number.isInteger(position.index) && position.index >= 0
    && position.index < chapter.blockCount && typeof position.seconds === "number"
    && Number.isFinite(position.seconds) && position.seconds >= 0;
}

export function readDownloadedPosition(ownerId: string, chapter: DownloadedChapter): DownloadedPosition | null {
  try {
    const saved = JSON.parse(localStorage.getItem(positionKey(ownerId, chapter)) ?? "null") as
      (Partial<DownloadedPosition> & { updatedAt?: string }) | null;
    return saved?.updatedAt === chapter.updatedAt && isValidPosition(saved, chapter)
      ? { index: saved.index, seconds: saved.seconds } : null;
  } catch {
    return null;
  }
}

export function saveDownloadedPosition(ownerId: string, chapter: DownloadedChapter, position: DownloadedPosition) {
  try {
    if (isValidPosition(position, chapter)) {
      localStorage.setItem(positionKey(ownerId, chapter), JSON.stringify({ ...position, updatedAt: chapter.updatedAt }));
    }
  } catch {
    // Audio remains usable if local storage is unavailable or full.
  }
}

export function clearDownloadedPosition(ownerId: string, chapter: DownloadedChapter) {
  try {
    if (readDownloadedPosition(ownerId, chapter)) localStorage.removeItem(positionKey(ownerId, chapter));
  } catch {
    // Finishing playback does not depend on storage.
  }
}
