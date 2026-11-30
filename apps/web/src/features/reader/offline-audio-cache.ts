import type { ChapterAudioOfflinePlan, ReaderAudioBlockParagraph } from "../../app/api";

type OfflineAudioManifest = {
  blockKeys: string[];
  bookId: string;
  bookTitle?: string;
  chapterId: string;
  createdAt: string;
  endSequenceNumber: number;
  globalTrackOffset?: number;
  globalTrackTotal?: number;
  globalTrackVersion?: number;
  ownerId?: string;
  startSequenceNumber?: number;
  title: string;
  totalBlockCount: number;
  updatedAt: string;
  voiceModel: string;
};

type OfflineAudioBlock = {
  nextSequenceNumber?: number | null | undefined;
  blob: Blob;
  bookId: string;
  chapterId: string;
  key: string;
  paragraphCount: number;
  paragraphs: ReaderAudioBlockParagraph[];
  startSequenceNumber: number;
  voiceModel: string;
};

export type OfflineAudioBlockPlayback = Pick<OfflineAudioBlock, "blob" | "paragraphCount" | "paragraphs" | "startSequenceNumber" | "nextSequenceNumber">;
export type OfflineChapterAudioExportBlock = OfflineAudioBlockPlayback;
export type OfflineChapterAudioExport = {
  blocks: OfflineChapterAudioExportBlock[];
  manifest: OfflineAudioManifest & { key: string };
};

const DATABASE_NAME = "lector-reader-audio-offline";
const DATABASE_VERSION = 3;
const MANIFEST_STORE = "manifests";
const BLOCK_STORE = "blocks";
const REVISION_STORE = "revisions";
const COVER_STORE = "covers";

type OfflineBookCover = { key: string; bookId: string; blob: Blob | null };

function coverKey(ownerId: string, bookId: string) {
  return `${encodeURIComponent(ownerId)}|${bookId}`;
}

export class OfflineAudioRevisionError extends Error {
  readonly code = "OFFLINE_AUDIO_STALE_REVISION";

  constructor() {
    super("La revisión del libro cambió o no está disponible. Recarga el lector antes de continuar.");
    this.name = "OfflineAudioRevisionError";
  }
}

export function isOfflineAudioRevisionError(error: unknown): error is OfflineAudioRevisionError {
  return error instanceof Error && "code" in error && error.code === "OFFLINE_AUDIO_STALE_REVISION";
}

function createManifestKey(bookId: string, chapterId: string, voiceModel: string, ownerId?: string) {
  const key = `${bookId}|${chapterId}|${voiceModel}`;
  return ownerId ? `${encodeURIComponent(ownerId)}|${key}` : key;
}

function createBlockKey(manifestKey: string, startSequenceNumber: number, paragraphCount: number) {
  return `${manifestKey}|${startSequenceNumber}|${paragraphCount}`;
}

function openDatabase() {
  if (typeof indexedDB === "undefined") {
    return Promise.reject(new Error("Este navegador no permite guardar audio offline."));
  }

  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(MANIFEST_STORE)) {
        database.createObjectStore(MANIFEST_STORE, { keyPath: "key" });
      }
      if (!database.objectStoreNames.contains(BLOCK_STORE)) {
        database.createObjectStore(BLOCK_STORE, { keyPath: "key" });
      }
      if (!database.objectStoreNames.contains(REVISION_STORE)) {
        database.createObjectStore(REVISION_STORE, { keyPath: "bookId" });
      }
      if (!database.objectStoreNames.contains(COVER_STORE)) {
        database.createObjectStore(COVER_STORE, { keyPath: "key" });
      }
    };
    request.onerror = () => reject(request.error ?? new Error("No se pudo abrir el almacenamiento offline."));
    request.onsuccess = () => resolve(request.result);
  });
}

function transactionDone(transaction: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("No se pudo completar la operación offline."));
    transaction.onabort = () => reject(transaction.error ?? new Error("La operación offline fue cancelada."));
  });
}

function requestResult<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onerror = () => reject(request.error ?? new Error("No se pudo leer el almacenamiento offline."));
    request.onsuccess = () => resolve(request.result);
  });
}

export function normalizeContentRevision(revision: string): string {
  const match = revision.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?Z$/u);
  return match ? `${match[1]}.${(match[2] ?? "").padEnd(6, "0")}Z` : revision;
}

export function resolveExportTrackNumbers(
  manifest: Pick<ChapterAudioOfflinePlan, "globalTrackOffset" | "globalTrackTotal" | "globalTrackVersion">,
  totalBlocks: number
): { trackOffset: number; trackTotal: number } | null {
  const storedOffset = manifest.globalTrackOffset;
  const storedTotal = manifest.globalTrackTotal;
  if (manifest.globalTrackVersion === 2
    && totalBlocks > 0
    && storedOffset !== undefined
    && storedTotal !== undefined
    && Number.isInteger(storedOffset)
    && Number.isInteger(storedTotal)
    && storedOffset >= 0
    && storedTotal >= storedOffset + totalBlocks) {
    return { trackOffset: storedOffset, trackTotal: storedTotal };
  }
  return null;
}

export async function resolveChapterExportTrackNumbers(
  exportData: OfflineChapterAudioExport,
  loadPlan: () => Promise<ChapterAudioOfflinePlan>
) {
  const { blocks, manifest } = exportData;
  const cached = resolveExportTrackNumbers(manifest, blocks.length);
  if (cached) return cached;

  const plan = await loadPlan();
  if (plan.chapterId !== manifest.chapterId || plan.voiceModel !== manifest.voiceModel
    || plan.blocks.length !== blocks.length
    || plan.blocks.some((block, index) => block.startSequenceNumber !== blocks[index]?.startSequenceNumber
      || block.paragraphCount !== blocks[index]?.paragraphCount)) {
    throw new Error("La descarga offline ya no coincide con el capítulo. Actualiza la descarga antes de exportar los MP3.");
  }
  const tracks = resolveExportTrackNumbers(plan, blocks.length);
  if (!tracks) throw new Error("El servidor no pudo proporcionar la numeración de pistas del libro.");
  return tracks;
}

// Await before reading or downloading audio for the observed content revision.
export async function invalidateOfflineBookAudioIfChanged(bookId: string, contentRevision: string): Promise<void> {
  if (!contentRevision.trim()) throw new OfflineAudioRevisionError();
  contentRevision = normalizeContentRevision(contentRevision);
  const database = await openDatabase();
  try {
    const transaction = database.transaction([MANIFEST_STORE, BLOCK_STORE, REVISION_STORE, COVER_STORE], "readwrite");
    const completion = transactionDone(transaction);
    let staleRevision = false;
    const revisions = transaction.objectStore(REVISION_STORE);
    const revisionRequest = revisions.get(bookId) as IDBRequest<{ bookId: string; contentRevision: string } | undefined>;
    revisionRequest.onsuccess = () => {
      // ISO6Z revisions are lexically ordered. Compare under the same write lock
      // as saves so an older tab cannot delete newer audio or downgrade its revision.
      const storedRevision = revisionRequest.result && normalizeContentRevision(revisionRequest.result.contentRevision);
      if (storedRevision && contentRevision < storedRevision) {
        staleRevision = true;
        transaction.abort();
        return;
      }
      if (storedRevision === contentRevision) {
        if (revisionRequest.result!.contentRevision !== contentRevision) revisions.put({ bookId, contentRevision });
        return;
      }

      // A missing stored revision also invalidates legacy audio. Scan blocks independently
      // so orphaned downloads cannot survive a content change.
      for (const storeName of [MANIFEST_STORE, BLOCK_STORE, COVER_STORE]) {
        const cursorRequest = transaction.objectStore(storeName).openCursor();
        cursorRequest.onsuccess = () => {
          const cursor = cursorRequest.result;
          if (!cursor) {
            return;
          }
          if (cursor.value.bookId === bookId) {
            cursor.delete();
          }
          cursor.continue();
        };
      }
      revisions.put({ bookId, contentRevision });
    };
    try {
      await completion;
    } catch (error) {
      if (staleRevision) throw new OfflineAudioRevisionError();
      throw error;
    }
  } finally {
    database.close();
  }
}

export async function saveChapterAudioBlock(
  bookId: string,
  plan: ChapterAudioOfflinePlan,
  block: OfflineAudioBlockPlayback,
  expectedRevision?: string,
  owner?: { userId: string; bookTitle: string }
) {
  const database = await openDatabase();
  try {
    const now = new Date().toISOString();
    const manifestKey = createManifestKey(bookId, plan.chapterId, plan.voiceModel, owner?.userId);
    const blockKey = createBlockKey(manifestKey, block.startSequenceNumber, block.paragraphCount);
    const plannedSuffixes = plan.blocks.map((entry) => `|${entry.startSequenceNumber}|${entry.paragraphCount}`);
    const transaction = database.transaction([MANIFEST_STORE, BLOCK_STORE, REVISION_STORE], "readwrite");
    const completion = transactionDone(transaction);
    const manifestStore = transaction.objectStore(MANIFEST_STORE);
    let revisionChanged = false;
    const revisionRequest = transaction.objectStore(REVISION_STORE).get(bookId) as IDBRequest<{ contentRevision: string } | undefined>;
    revisionRequest.onsuccess = () => {
      if (expectedRevision !== undefined && (!revisionRequest.result || normalizeContentRevision(revisionRequest.result.contentRevision) !== normalizeContentRevision(expectedRevision))) {
        revisionChanged = true;
        transaction.abort();
        return;
      }

      // Read and merge under the same write lock as invalidation and other saves.
      const manifestRequest = manifestStore.get(manifestKey) as IDBRequest<OfflineAudioManifest & { key: string } | undefined>;
      manifestRequest.onsuccess = () => {
        const existingManifest = manifestRequest.result;
        const blockKeys = new Set(existingManifest?.blockKeys ?? []);
        blockKeys.add(blockKey);
        const legacyKey = createManifestKey(bookId, plan.chapterId, plan.voiceModel);
        const replacedLegacyBlock = createBlockKey(legacyKey, block.startSequenceNumber, block.paragraphCount);
        if (owner && blockKeys.delete(replacedLegacyBlock)) {
          transaction.objectStore(BLOCK_STORE).delete(replacedLegacyBlock);
        }
        manifestStore.put({
          blockKeys: owner ? plannedSuffixes.flatMap((suffix) => {
            if (blockKeys.has(manifestKey + suffix)) return [manifestKey + suffix];
            if (blockKeys.has(legacyKey + suffix)) return [legacyKey + suffix];
            return [];
          }) : Array.from(blockKeys),
          bookId,
          ...(owner ? {
            bookTitle: owner.bookTitle,
            ownerId: owner.userId,
            startSequenceNumber: plan.blocks[0]?.startSequenceNumber
          } : {}),
          chapterId: plan.chapterId,
          createdAt: existingManifest?.createdAt ?? now,
          endSequenceNumber: plan.endSequenceNumber,
          ...(plan.globalTrackOffset !== undefined ? { globalTrackOffset: plan.globalTrackOffset } : {}),
          ...(plan.globalTrackTotal !== undefined ? { globalTrackTotal: plan.globalTrackTotal } : {}),
          ...(plan.globalTrackVersion !== undefined ? { globalTrackVersion: plan.globalTrackVersion } : {}),
          key: manifestKey,
          title: plan.title,
          totalBlockCount: plan.blocks.length,
          updatedAt: now,
          voiceModel: plan.voiceModel
        });
        transaction.objectStore(BLOCK_STORE).put({
          blob: block.blob,
          bookId,
          chapterId: plan.chapterId,
          key: blockKey,
          paragraphCount: block.paragraphCount,
          paragraphs: block.paragraphs,
          nextSequenceNumber: block.nextSequenceNumber,
          startSequenceNumber: block.startSequenceNumber,
          voiceModel: plan.voiceModel
        });
      };
    };
    try {
      await completion;
    } catch (error) {
      if (revisionChanged) {
        throw new OfflineAudioRevisionError();
      }
      throw error;
    }
  } finally {
    database.close();
  }
}

export async function loadOfflineAudioBlockContaining(bookId: string, voiceModel: string, sequenceNumber: number, ownerId?: string) {
  const database = await openDatabase();
  try {
    const manifests = await requestResult<Array<OfflineAudioManifest & { key: string }>>(
      database.transaction([MANIFEST_STORE], "readonly").objectStore(MANIFEST_STORE).getAll()
    );
    for (const manifest of manifests) {
      if (manifest.ownerId !== ownerId || manifest.bookId !== bookId || manifest.voiceModel !== voiceModel) {
        continue;
      }

      for (const blockKey of manifest.blockKeys) {
        const block = await requestResult<OfflineAudioBlock | undefined>(
          database.transaction([BLOCK_STORE], "readonly").objectStore(BLOCK_STORE).get(blockKey)
        );
        if (!block) {
          continue;
        }

        const containsSequence = block.paragraphs.some((paragraph) => paragraph.sequenceNumber === sequenceNumber);
        if (containsSequence) {
          return {
            blob: block.blob,
            paragraphCount: block.paragraphCount,
            paragraphs: block.paragraphs,
            nextSequenceNumber: block.nextSequenceNumber,
            startSequenceNumber: block.startSequenceNumber
          } satisfies OfflineAudioBlockPlayback;
        }
      }
    }

    return null;
  } finally {
    database.close();
  }
}

export async function getOfflineChapterAudioStatus(bookId: string, chapterId: string, voiceModel: string, ownerId?: string) {
  const database = await openDatabase();
  try {
    const manifestKey = createManifestKey(bookId, chapterId, voiceModel, ownerId);
    const transaction = database.transaction([MANIFEST_STORE], "readonly");
    const manifest = await requestResult<OfflineAudioManifest & { key: string } | undefined>(transaction.objectStore(MANIFEST_STORE).get(manifestKey));
    return manifest ? { blockCount: manifest.blockKeys.length, isComplete: manifest.blockKeys.length >= manifest.totalBlockCount, totalBlockCount: manifest.totalBlockCount, updatedAt: manifest.updatedAt } : null;
  } finally {
    database.close();
  }
}

export async function loadOfflineChapterAudioExport(bookId: string, chapterId: string, voiceModel: string, ownerId?: string): Promise<OfflineChapterAudioExport | null> {
  const database = await openDatabase();
  try {
    const manifestKey = createManifestKey(bookId, chapterId, voiceModel, ownerId);
    const manifest = await requestResult<OfflineAudioManifest & { key: string } | undefined>(
      database.transaction([MANIFEST_STORE], "readonly").objectStore(MANIFEST_STORE).get(manifestKey)
    );
    if (!manifest) {
      return null;
    }

    const blocks: OfflineChapterAudioExportBlock[] = [];
    for (const blockKey of manifest.blockKeys) {
      const block = await requestResult<OfflineAudioBlock | undefined>(
        database.transaction([BLOCK_STORE], "readonly").objectStore(BLOCK_STORE).get(blockKey)
      );
      if (!block) {
        continue;
      }

      blocks.push({
        blob: block.blob,
        paragraphCount: block.paragraphCount,
        paragraphs: block.paragraphs,
        nextSequenceNumber: block.nextSequenceNumber,
        startSequenceNumber: block.startSequenceNumber
      });
    }

    blocks.sort((left, right) => left.startSequenceNumber - right.startSequenceNumber);

    return {
      blocks,
      manifest
    };
  } finally {
    database.close();
  }
}

type StoredManifest = OfflineAudioManifest & { key: string };

export type DownloadedChapter = {
  key: string;
  bookId: string;
  bookTitle: string;
  title: string;
  voiceModel: string;
  startSequenceNumber: number;
  blockCount: number;
  updatedAt: string;
};

function hasAllBlockKeys(manifest: StoredManifest) {
  return manifest.totalBlockCount > 0 && manifest.blockKeys.length === manifest.totalBlockCount
    && new Set(manifest.blockKeys).size === manifest.totalBlockCount;
}

export async function listDownloadedChapters(ownerId: string): Promise<DownloadedChapter[]> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction([MANIFEST_STORE, BLOCK_STORE], "readonly");
    const store = transaction.objectStore(BLOCK_STORE);
    const manifests = await requestResult<StoredManifest[]>(transaction.objectStore(MANIFEST_STORE).getAll());
    const chapters = await Promise.all(manifests.flatMap((manifest) => {
      if (manifest.ownerId !== ownerId || manifest.startSequenceNumber === undefined || !hasAllBlockKeys(manifest)) return [];
      const { bookId, bookTitle, key, startSequenceNumber, title, totalBlockCount: blockCount, updatedAt, voiceModel } = manifest;
      return [Promise.all(manifest.blockKeys.map((blockKey) => requestResult(store.getKey(blockKey))))
        .then((keys) => keys.every((storedKey) => storedKey !== undefined)
          ? [{ bookId, bookTitle: bookTitle || "Libro sin título", key, startSequenceNumber, title, blockCount, updatedAt, voiceModel }]
          : [])];
    }));
    return chapters.flat().sort((left, right) => left.bookTitle.localeCompare(right.bookTitle, "es")
      || left.bookId.localeCompare(right.bookId) || left.startSequenceNumber - right.startSequenceNumber
      || left.voiceModel.localeCompare(right.voiceModel));
  } finally {
    database.close();
  }
}

export async function loadDownloadedChapterTrack(ownerId: string, chapter: DownloadedChapter, index: number) {
  const database = await openDatabase();
  try {
    const transaction = database.transaction([MANIFEST_STORE, BLOCK_STORE], "readonly");
    const manifest = await requestResult<StoredManifest | undefined>(transaction.objectStore(MANIFEST_STORE).get(chapter.key));
    if (manifest?.ownerId !== ownerId || manifest.updatedAt !== chapter.updatedAt || !hasAllBlockKeys(manifest)) return null;
    const blockKey = manifest.blockKeys[index];
    if (!blockKey) return null;
    const block = await requestResult<OfflineAudioBlock | undefined>(transaction.objectStore(BLOCK_STORE).get(blockKey));
    return block?.blob.size ? { blob: block.blob, nextSequenceNumber: block.nextSequenceNumber ?? null } : null;
  } finally {
    database.close();
  }
}

export async function loadDownloadedBookCover(ownerId: string, bookId: string) {
  const database = await openDatabase();
  try {
    const cover = await requestResult<OfflineBookCover | undefined>(
      database.transaction(COVER_STORE).objectStore(COVER_STORE).get(coverKey(ownerId, bookId))
    );
    return cover?.blob;
  } finally {
    database.close();
  }
}

export async function saveDownloadedBookCover(ownerId: string, bookId: string, blob: Blob | null, canSave: () => boolean) {
  const database = await openDatabase();
  try {
    const transaction = database.transaction([MANIFEST_STORE, COVER_STORE], "readwrite");
    const done = transactionDone(transaction);
    try {
      const entries = await requestResult<StoredManifest[]>(transaction.objectStore(MANIFEST_STORE).getAll());
      if (!canSave() || !entries.some((entry) => entry.ownerId === ownerId && entry.bookId === bookId)) return false;
      const store = transaction.objectStore(COVER_STORE);
      const key = coverKey(ownerId, bookId);
      const existing = await requestResult<OfflineBookCover | undefined>(store.get(key));
      if (!canSave()) return false;
      if (!existing?.blob || blob) store.put({ key, bookId, blob } satisfies OfflineBookCover);
      return true;
    } finally {
      await done;
    }
  } finally {
    database.close();
  }
}

export async function deleteDownloadedChapter(ownerId: string, chapter: DownloadedChapter) {
  const database = await openDatabase();
  try {
    const transaction = database.transaction([MANIFEST_STORE, BLOCK_STORE, COVER_STORE], "readwrite");
    const done = transactionDone(transaction);
    try {
      const manifests = transaction.objectStore(MANIFEST_STORE);
      const entry = await requestResult<StoredManifest | undefined>(manifests.get(chapter.key));
      if (entry?.ownerId !== ownerId || entry.updatedAt !== chapter.updatedAt) return false;
      const blocks = transaction.objectStore(BLOCK_STORE);
      const [entries, keys] = await Promise.all([
        requestResult<StoredManifest[]>(manifests.getAll()), requestResult(blocks.getAllKeys())
      ]);
      const blockKeys = new Set(entry.blockKeys);
      // Include orphaned blocks from prior download attempts; adopted blocks
      // have legacy keys and are included explicitly through the manifest.
      for (const key of keys) {
        if (typeof key === "string" && key.startsWith(`${entry.key}|`)) blockKeys.add(key);
      }
      for (const key of blockKeys) blocks.delete(key);
      manifests.delete(entry.key);
      if (!entries.some((other) => other.key !== entry.key && other.ownerId === ownerId && other.bookId === entry.bookId)) {
        transaction.objectStore(COVER_STORE).delete(coverKey(ownerId, entry.bookId));
      }
      return true;
    } finally {
      await done;
    }
  } finally {
    database.close();
  }
}

export async function listUnassignedDownloadBooks() {
  const database = await openDatabase();
  try {
    const manifests = await requestResult<StoredManifest[]>(database.transaction(MANIFEST_STORE).objectStore(MANIFEST_STORE).getAll());
    return [...new Set(manifests.filter((manifest) => !manifest.ownerId && hasAllBlockKeys(manifest)).map((manifest) => manifest.bookId))];
  } finally {
    database.close();
  }
}

// Called only for a book in the authenticated account's fresh library. Adopt the legacy copy once,
// and only if its revision still matches. Leave existing account downloads alone.
export async function adoptUnassignedDownloads(
  ownerId: string,
  book: { bookId: string; title: string; updatedAt?: string | null },
  stillAuthorized: () => boolean
) {
  if (!book.updatedAt) return;
  const database = await openDatabase();
  try {
    const transaction = database.transaction([MANIFEST_STORE, BLOCK_STORE, REVISION_STORE], "readwrite");
    const done = transactionDone(transaction);
    const manifests = transaction.objectStore(MANIFEST_STORE);
    const blocks = transaction.objectStore(BLOCK_STORE);
    try {
      const [revision, entries] = await Promise.all([
        requestResult<{ contentRevision: string } | undefined>(transaction.objectStore(REVISION_STORE).get(book.bookId)),
        requestResult<StoredManifest[]>(manifests.getAll())
      ]);
      if (revision && normalizeContentRevision(revision.contentRevision) === normalizeContentRevision(book.updatedAt)) {
        await Promise.all(entries.filter((entry) => entry.bookId === book.bookId && !entry.ownerId && hasAllBlockKeys(entry)).map(async (entry) => {
          const key = createManifestKey(entry.bookId, entry.chapterId, entry.voiceModel, ownerId);
          const ordered = entry.blockKeys.map((blockKey) => {
            const suffix = blockKey.startsWith(`${entry.key}|`) && blockKey.slice(entry.key.length + 1);
            const match = suffix && /^(\d+)\|[1-9]\d*$/u.exec(suffix);
            return { blockKey, start: match ? Number(match[1]) : 0 };
          }).sort((left, right) => left.start - right.start);
          if (ordered.some((block, index) => !block.start || block.start > entry.endSequenceNumber
            || ordered[index - 1]?.start === block.start)) return;
          const [current, savedKeys] = await Promise.all([
            requestResult<StoredManifest | undefined>(manifests.get(key)),
            Promise.all(ordered.map(({ blockKey }) => requestResult(blocks.getKey(blockKey))))
          ]);
          if (!stillAuthorized() || (current && hasAllBlockKeys(current))
            || savedKeys.some((storedKey) => storedKey === undefined)) return;
          // Keep the existing blob keys; the account-scoped manifest is the only
          // path to them, so adopting a book does not load or duplicate its audio.
          manifests.put({
            ...entry, key, blockKeys: ordered.map(({ blockKey }) => blockKey),
            bookTitle: book.title, ownerId, startSequenceNumber: ordered[0]!.start
          });
          manifests.delete(entry.key);
        }));
      }
    } finally {
      await done;
    }
  } finally {
    database.close();
  }
}
