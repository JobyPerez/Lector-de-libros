import type { DownloadedChapter } from "../reader/offline-audio-cache";

export function groupDownloadedChapters(chapters: DownloadedChapter[]) {
  const books = new Map<string, { bookId: string; title: string; updatedAt: string; chapters: DownloadedChapter[] }>();
  for (const chapter of chapters) {
    let book = books.get(chapter.bookId);
    if (!book) {
      book = { bookId: chapter.bookId, title: chapter.bookTitle, updatedAt: chapter.updatedAt, chapters: [] };
      books.set(chapter.bookId, book);
    } else if (chapter.updatedAt > book.updatedAt) {
      book.title = chapter.bookTitle;
      book.updatedAt = chapter.updatedAt;
    }
    book.chapters.push(chapter);
  }
  for (const book of books.values()) {
    book.chapters.sort((left, right) => left.startSequenceNumber - right.startSequenceNumber || left.voiceModel.localeCompare(right.voiceModel, "es"));
  }
  return [...books.values()].sort((left, right) => left.title.localeCompare(right.title, "es") || left.bookId.localeCompare(right.bookId));
}

export function findNextDownloadedChapter(chapters: DownloadedChapter[], current: DownloadedChapter, nextSequenceNumber: number | null) {
  if (nextSequenceNumber === null || nextSequenceNumber <= current.startSequenceNumber) return undefined;
  // The final track knows the next narratable position in this book. Do not jump
  // over a missing chapter, replay a nested section, or switch books/voices.
  return chapters.find((chapter) => chapter.bookId === current.bookId && chapter.voiceModel === current.voiceModel
    && chapter.startSequenceNumber === nextSequenceNumber && chapter.key !== current.key);
}
