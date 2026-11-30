import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { IDBFactory } from "fake-indexeddb";
import { JSDOM } from "jsdom";

import type { ChapterAudioOfflinePlan } from "../src/app/api";
import { useAuthStore, type SessionUser } from "../src/app/auth-store";
import { findNextDownloadedChapter, groupDownloadedChapters } from "../src/features/downloads/downloaded-playlist";
import { clearDownloadedPosition, readDownloadedPosition, saveDownloadedPosition } from "../src/features/downloads/downloaded-position";
import {
  adoptUnassignedDownloads, deleteDownloadedChapter, getOfflineChapterAudioStatus, invalidateOfflineBookAudioIfChanged, listDownloadedChapters,
  listUnassignedDownloadBooks, loadDownloadedBookCover, loadDownloadedChapterTrack, loadOfflineAudioBlockContaining,
  saveChapterAudioBlock, saveDownloadedBookCover
} from "../src/features/reader/offline-audio-cache";

const revision = "2026-01-02T03:04:05.001000Z";
const book = { bookId: "book-a", title: "Libro A", updatedAt: "2026-01-02T03:04:05.001Z" };
const ownerA = { userId: "owner-a", bookTitle: book.title };
const ownerB = { userId: "owner-b", bookTitle: book.title };

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory();
  await invalidateOfflineBookAudioIfChanged(book.bookId, revision);
});

function plan(chapterId: string, starts: number[], voiceModel = "voz"): ChapterAudioOfflinePlan {
  return {
    blocks: starts.map((startSequenceNumber) => ({
      cachedCharacters: 10, missingCharacters: 0, paragraphCount: 1, startSequenceNumber, totalCharacters: 10
    })),
    chapterId, endSequenceNumber: starts.at(-1)!, startSequenceNumber: starts[0]!, title: chapterId, voiceModel,
    cachedCharacters: 10 * starts.length, estimatedCostUsd: 0, missingCharacters: 0, totalCharacters: 10 * starts.length
  };
}

function save(chapter: ChapterAudioOfflinePlan, index: number, next: number | null, owner?: typeof ownerA) {
  const { startSequenceNumber } = chapter.blocks[index]!;
  return saveChapterAudioBlock(book.bookId, chapter, {
    blob: new Blob([`${owner?.userId ?? "legacy"}/${startSequenceNumber}`], { type: "audio/mpeg" }),
    nextSequenceNumber: next,
    paragraphCount: 1,
    paragraphs: [{ pageNumber: 1, paragraphId: `p-${startSequenceNumber}`, paragraphNumber: 1, sequenceNumber: startSequenceNumber, textLength: 10 }],
    startSequenceNumber
  }, revision, owner);
}

test("downloads list only complete chapters per account and serve tracks in narration order", async () => {
  const chapter = plan("Capítulo 1", [2, 8]);
  await save(chapter, 1, 10, ownerA);
  assert.deepEqual(await listDownloadedChapters(ownerA.userId), []);
  await save(chapter, 0, 8, ownerA);
  await save(chapter, 0, 8, ownerB);
  await save(plan("Capítulo 2", [10]), 0, null, ownerA);

  const chapters = await listDownloadedChapters(ownerA.userId);
  const first = chapters[0]!;
  assert.deepEqual(chapters.map(({ title, blockCount }) => [title, blockCount]), [["Capítulo 1", 2], ["Capítulo 2", 1]]);
  assert.deepEqual(await listDownloadedChapters(ownerB.userId), []);
  assert.equal(await loadDownloadedChapterTrack(ownerB.userId, first, 0), null);
  assert.equal(await (await loadDownloadedChapterTrack(ownerA.userId, first, 0))?.blob.text(), "owner-a/2");
  assert.equal(await (await loadDownloadedChapterTrack(ownerA.userId, first, 1))?.blob.text(), "owner-a/8");
  assert.equal(await loadOfflineAudioBlockContaining(book.bookId, "voz", 8, ownerB.userId), null);
  assert.equal(findNextDownloadedChapter(chapters, first, 10)?.title, "Capítulo 2");
  assert.equal(findNextDownloadedChapter(chapters, first, 9), undefined);
  assert.equal(findNextDownloadedChapter([{ ...chapters[1]!, voiceModel: "otra voz" }], first, 10), undefined);
  assert.equal(findNextDownloadedChapter([{ ...chapters[1]!, bookId: "other-book" }], first, 10), undefined);

  await invalidateOfflineBookAudioIfChanged(book.bookId, "2026-01-02T03:04:06Z");
  assert.equal(await loadDownloadedChapterTrack(ownerA.userId, first, 0), null);
  assert.deepEqual(await listDownloadedChapters(ownerA.userId), []);
});

test("a legacy chapter can be adopted once, with a matching verified revision and active account", async () => {
  const chapter = plan("Descarga anterior", [2, 8]);
  await save(chapter, 1, 10);
  await save(chapter, 0, 8);
  assert.deepEqual(await listUnassignedDownloadBooks(), [book.bookId]);
  assert.deepEqual(await listDownloadedChapters(ownerA.userId), []);
  await adoptUnassignedDownloads(ownerA.userId, { ...book, updatedAt: "2026-01-02T03:04:08Z" }, () => true);
  await adoptUnassignedDownloads(ownerA.userId, book, () => false);
  assert.deepEqual(await listDownloadedChapters(ownerA.userId), []);

  await adoptUnassignedDownloads(ownerA.userId, book, () => true);
  await adoptUnassignedDownloads(ownerB.userId, book, () => true);
  const [download] = await listDownloadedChapters(ownerA.userId);
  assert.equal(download?.bookTitle, book.title);
  assert.equal(await (await loadDownloadedChapterTrack(ownerA.userId, download!, 0))?.blob.text(), "legacy/2");
  assert.deepEqual(await listUnassignedDownloadBooks(), []);
  assert.deepEqual(await listDownloadedChapters(ownerB.userId), []);
  assert.equal(await getOfflineChapterAudioStatus(book.bookId, chapter.chapterId, chapter.voiceModel, ownerA.userId).then((status) => status?.isComplete), true);

  await save(chapter, 0, 8, ownerA);
  const [updated] = await listDownloadedChapters(ownerA.userId);
  assert.equal(await (await loadDownloadedChapterTrack(ownerA.userId, updated!, 0))?.blob.text(), "owner-a/2");
  assert.equal(await (await loadDownloadedChapterTrack(ownerA.userId, updated!, 1))?.blob.text(), "legacy/8");
});

test("only the minimal offline identity survives reload and logout clears it", () => {
  const dom = new JSDOM("", { url: "https://synthetic.invalid" });
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: dom.window.localStorage });
  try {
    const user: SessionUser = { userId: "owner-a", username: "lector", displayName: "Lectura", email: "private@example.invalid", role: "ADMIN" };
    const session = useAuthStore.getState();
    session.setSession({ accessToken: "access", refreshToken: "refresh", user });
    useAuthStore.setState({ accessToken: null, refreshToken: null, user: null, offlineAccount: null });
    session.hydrateFromStorage();
    assert.deepEqual(useAuthStore.getState().offlineAccount, { userId: "owner-a", name: "Lectura" });
    assert.equal(useAuthStore.getState().user, null, "the offline identity does not restore online roles");
    session.clearSession();
    session.confirmUser("access", user);
    session.hydrateFromStorage();
    assert.equal(useAuthStore.getState().offlineAccount, null);
    assert.equal(useAuthStore.getState().user, null);
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else Reflect.deleteProperty(globalThis, "localStorage");
    dom.window.close();
  }
});

test("the saved track and exact time are isolated by account and download", async () => {
  const dom = new JSDOM("", { url: "https://synthetic.invalid" });
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: dom.window.localStorage });
  try {
    const first = plan("Capítulo 1", [2, 8]);
    await save(first, 0, 8, ownerA);
    await save(first, 1, 10, ownerA);
    await save(plan("Capítulo 2", [10]), 0, null, ownerA);
    const [download, next] = await listDownloadedChapters(ownerA.userId);
    const position = { index: 1, seconds: 17.625 };
    saveDownloadedPosition(ownerA.userId, download!, position);
    assert.deepEqual(readDownloadedPosition(ownerA.userId, download!), position);
    assert.equal(readDownloadedPosition(ownerB.userId, download!), null);
    assert.equal(readDownloadedPosition(ownerA.userId, next!), null);
    assert.equal(readDownloadedPosition(ownerA.userId, { ...download!, updatedAt: "different-version" }), null);

    saveDownloadedPosition(ownerA.userId, download!, { index: 2, seconds: 1 });
    saveDownloadedPosition(ownerA.userId, download!, { index: 0, seconds: Infinity });
    assert.deepEqual(readDownloadedPosition(ownerA.userId, download!), position);
    clearDownloadedPosition(ownerA.userId, download!);
    assert.equal(readDownloadedPosition(ownerA.userId, download!), null);
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else Reflect.deleteProperty(globalThis, "localStorage");
    dom.window.close();
  }
});

test("groups chapters by book ID and keeps them in reading order", async () => {
  await save(plan("Capítulo 2", [10]), 0, null, ownerA);
  await save(plan("Capítulo 1", [2]), 0, 10, ownerA);
  const [first, second] = await listDownloadedChapters(ownerA.userId);
  const books = groupDownloadedChapters([second!, { ...first!, bookId: "another-book" }, first!]);
  assert.equal(books.length, 2, "books with the same title remain separate");
  assert.deepEqual(books.find((group) => group.bookId === book.bookId)?.chapters.map((chapter) => chapter.title), ["Capítulo 1", "Capítulo 2"]);
});

test("deletion removes just the selected voice and keeps the cover until the last download", async () => {
  const firstVoice = plan("Capítulo 1", [2, 8]);
  await save(firstVoice, 1, 10);
  await save(firstVoice, 0, 8);
  await adoptUnassignedDownloads(ownerA.userId, book, () => true);
  await save(plan("Capítulo 1", [2], "otra voz"), 0, null, ownerA);
  await save(firstVoice, 0, 8, ownerB);
  await save(firstVoice, 1, 10, ownerB);
  const cover = new Blob(["cover"], { type: "image/webp" });
  assert.equal(await saveDownloadedBookCover(ownerA.userId, book.bookId, cover, () => false), false);
  assert.equal(await saveDownloadedBookCover(ownerA.userId, book.bookId, cover, () => true), true);
  assert.equal(await saveDownloadedBookCover(ownerB.userId, book.bookId, null, () => true), true);
  const [otherVoice, first] = await listDownloadedChapters(ownerA.userId);
  assert.equal(first?.voiceModel, "voz");
  assert.equal(await deleteDownloadedChapter(ownerB.userId, first!), false);
  assert.equal(await deleteDownloadedChapter(ownerA.userId, { ...first!, updatedAt: "different-version" }), false);
  assert.equal(await deleteDownloadedChapter(ownerA.userId, first!), true);
  assert.deepEqual(await listDownloadedChapters(ownerA.userId), [otherVoice]);
  assert.equal(await loadDownloadedChapterTrack(ownerA.userId, first!, 0), null);
  assert.equal(await (await loadDownloadedBookCover(ownerA.userId, book.bookId))?.text(), "cover");
  assert.equal(await deleteDownloadedChapter(ownerA.userId, otherVoice!), true);
  assert.equal(await loadDownloadedBookCover(ownerA.userId, book.bookId), undefined);
  assert.equal(await saveDownloadedBookCover(ownerA.userId, book.bookId, cover, () => true), false, "an in-flight fetch cannot recreate the cover");
  const [untouched] = await listDownloadedChapters(ownerB.userId);
  assert.equal(await (await loadDownloadedChapterTrack(ownerB.userId, untouched!, 1))?.blob.text(), "owner-b/8");
  assert.equal(await loadDownloadedBookCover(ownerB.userId, book.bookId), null);

  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("lector-reader-audio-offline");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
      const request = database.transaction("blocks").objectStore("blocks").getAllKeys();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    assert.equal(keys.length, 2, "both adopted and account-owned audio are physically removed");
    assert.ok(keys.every((key) => String(key).startsWith("owner-b|")));
  } finally {
    database.close();
  }
});
