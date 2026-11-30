import { useEffect, useMemo, useRef, useState } from "react";

import { fetchBooks } from "../../app/api";
import { useAuthStore, type OfflineAccount } from "../../app/auth-store";
import {
  adoptUnassignedDownloads, deleteDownloadedChapter, listDownloadedChapters, listUnassignedDownloadBooks, loadDownloadedChapterTrack,
  type DownloadedChapter
} from "../reader/offline-audio-cache";
import { getDownloadedBookCover } from "./downloaded-cover";
import { findNextDownloadedChapter, groupDownloadedChapters } from "./downloaded-playlist";
import { clearDownloadedPosition, readDownloadedPosition, saveDownloadedPosition } from "./downloaded-position";

export type DownloadsPageProps = {
  account: OfflineAccount;
  canCheckDownloads: boolean;
  offline: boolean;
  retryConnection: (() => void) | null;
};

type Selection = { chapter: DownloadedChapter; index: number; startAt: number; userSelected: boolean; playOnLoad: boolean };

function DownloadedBookCover({ ownerId, bookId, canCheckDownloads }: { ownerId: string; bookId: string; canCheckDownloads: boolean }) {
  const [cover, setCover] = useState<Blob | null>(null);
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void getDownloadedBookCover(ownerId, bookId, canCheckDownloads, controller.signal).then((blob) => {
      if (!controller.signal.aborted) setCover(blob);
    }).catch(() => undefined);
    return () => controller.abort();
  }, [ownerId, bookId, canCheckDownloads]);

  useEffect(() => {
    if (!cover) {
      setUrl(null);
      return;
    }
    const next = URL.createObjectURL(cover);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [cover]);

  return <div className="downloads-cover" aria-hidden="true">
    {url ? <img alt="" decoding="async" onError={() => setCover(null)} src={url} /> : (
      <svg fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" viewBox="0 0 24 24">
        <path d="M5 5a2 2 0 0 1 2-2h12v18H7a2 2 0 0 1 0-4h12M5 5v14m4-11h6m-6 4h6" />
      </svg>
    )}
  </div>;
}

export function DownloadsPage({ account, canCheckDownloads, offline, retryConnection }: DownloadsPageProps) {
  const [chapters, setChapters] = useState<DownloadedChapter[] | null>(null);
  const [listError, setListError] = useState(false);
  const [checking, setChecking] = useState(false);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [continuous, setContinuous] = useState(false);
  const [status, setStatus] = useState("");
  const [playbackError, setPlaybackError] = useState("");
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const [deleteMessage, setDeleteMessage] = useState<{ text: string; error: boolean } | null>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const speedRef = useRef(1);
  const deletedDownloads = useRef(new Set<string>());
  const loaded = useRef<{ selection: Selection; nextSequenceNumber: number | null; savePosition: () => void } | null>(null);
  const ownerId = account.userId;
  const books = useMemo(() => groupDownloadedChapters(chapters ?? []), [chapters]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    function stillAuthorized() {
      return active && navigator.onLine && useAuthStore.getState().user?.userId === ownerId;
    }

    void (async () => {
      setChecking(false);
      setListError(false);
      const localChapters = await listDownloadedChapters(ownerId);
      if (!active) return;
      setChapters(localChapters.filter((chapter) => !deletedDownloads.current.has(chapter.key)));
      if (!canCheckDownloads || !stillAuthorized()) return;

      const bookIds = new Set(await listUnassignedDownloadBooks());
      const token = useAuthStore.getState().accessToken;
      if (!bookIds.size || !token || !stillAuthorized()) return;
      setChecking(true);
      const { books } = await fetchBooks(token, { scope: "all", signal: controller.signal });
      for (const book of books) {
        if (!stillAuthorized()) return;
        if (bookIds.has(book.bookId)) await adoptUnassignedDownloads(ownerId, book, stillAuthorized);
      }
      const updatedChapters = await listDownloadedChapters(ownerId);
      if (active) setChapters(updatedChapters.filter((chapter) => !deletedDownloads.current.has(chapter.key)));
    })().catch(() => {
      if (active) setListError(true);
    }).finally(() => {
      if (active) setChecking(false);
    });

    return () => {
      active = false;
      controller.abort();
    };
  }, [canCheckDownloads, ownerId]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !selection) return;
    let active = true;
    let url: string | null = null;
    let restored = false;
    let lastSavedSecond = -1;
    loaded.current = null;
    setPlaybackError("");
    setStatus("Preparando audio…");

    function persistPosition(force: boolean) {
      if (!audio || !selection || !restored || audio.ended || deletedDownloads.current.has(selection.chapter.key)) return;
      const seconds = audio.currentTime;
      const currentSecond = Math.floor(seconds);
      if (!force && lastSavedSecond === currentSecond) return;
      saveDownloadedPosition(ownerId, selection.chapter, { index: selection.index, seconds });
      lastSavedSecond = currentSecond;
    }

    const savePosition = () => persistPosition(true);
    const onTimeUpdate = () => persistPosition(false);
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") savePosition();
    };

    function restorePosition() {
      if (!active || !audio || !selection || audio.getAttribute("src") !== url) return;
      audio.removeEventListener("loadedmetadata", restorePosition);
      if (selection.startAt > 0) {
        const latestPosition = Number.isFinite(audio.duration) ? Math.max(0, audio.duration - 0.1) : selection.startAt;
        audio.currentTime = Math.min(selection.startAt, latestPosition);
      }
      restored = true;
      savePosition();
    }

    void (async () => {
      const track = await loadDownloadedChapterTrack(ownerId, selection.chapter, selection.index);
      if (!active) return;
      if (!track) throw new Error("La descarga ya no está disponible. Vuelve a descargar el capítulo con conexión.");
      url = URL.createObjectURL(track.blob);
      loaded.current = { selection, nextSequenceNumber: track.nextSequenceNumber, savePosition };
      audio.addEventListener("loadedmetadata", restorePosition);
      audio.addEventListener("timeupdate", onTimeUpdate);
      audio.addEventListener("pause", savePosition);
      audio.addEventListener("seeked", savePosition);
      document.addEventListener("visibilitychange", onVisibilityChange);
      window.addEventListener("pagehide", savePosition);
      audio.src = url;
      audio.playbackRate = speedRef.current;
      setStatus("");
      if (selection.userSelected) audio.focus();
      if (!selection.playOnLoad) return;
      try {
        await audio.play();
      } catch {
        if (active) setStatus("Pulsa Reproducir para continuar.");
      }
    })().catch((error: unknown) => {
      if (!active) return;
      setStatus("");
      setPlaybackError(error instanceof Error ? error.message : "No se pudo cargar el audio guardado.");
    });

    return () => {
      savePosition();
      active = false;
      loaded.current = null;
      if (url) {
        audio.removeEventListener("loadedmetadata", restorePosition);
        audio.removeEventListener("timeupdate", onTimeUpdate);
        audio.removeEventListener("pause", savePosition);
        audio.removeEventListener("seeked", savePosition);
        document.removeEventListener("visibilitychange", onVisibilityChange);
        window.removeEventListener("pagehide", savePosition);
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
        URL.revokeObjectURL(url);
      }
    };
  }, [ownerId, selection]);

  function selectChapter(chapter: DownloadedChapter) {
    loaded.current?.savePosition();
    const saved = readDownloadedPosition(ownerId, chapter);
    setSelection({ chapter, index: saved?.index ?? 0, startAt: saved?.seconds ?? 0, playOnLoad: true, userSelected: true });
  }

  async function removeChapter(chapter: DownloadedChapter) {
    if (deletingKey || !window.confirm(`¿Borrar la descarga de «${chapter.title}» (${chapter.voiceModel}) de este dispositivo?`)) return;
    setDeletingKey(chapter.key);
    setDeleteMessage(null);
    try {
      if (!await deleteDownloadedChapter(ownerId, chapter)) {
        const latest = await listDownloadedChapters(ownerId);
        setChapters(latest.filter((item) => !deletedDownloads.current.has(item.key)));
        setDeleteMessage({ text: "La descarga cambió o ya no está disponible.", error: true });
        return;
      }
      deletedDownloads.current.add(chapter.key);
      clearDownloadedPosition(ownerId, chapter);
      setSelection((current) => current?.chapter.key === chapter.key ? null : current);
      setChapters((current) => current?.filter((item) => item.key !== chapter.key) ?? []);
      setDeleteMessage({ text: `Descarga de «${chapter.title}» borrada.`, error: false });
    } catch {
      setDeleteMessage({ text: "No se pudo borrar la descarga. Vuelve a intentarlo.", error: true });
    } finally {
      setDeletingKey(null);
    }
  }

  function moveTrack(direction: -1 | 1) {
    if (!selection) return;
    const index = selection.index + direction;
    if (index < 0 || index >= selection.chapter.blockCount) return;

    const audio = audioRef.current;
    const playOnLoad = audio && loaded.current?.selection === selection
      ? !audio.paused || audio.ended
      : selection.playOnLoad;
    setSelection({ ...selection, index, startAt: 0, playOnLoad, userSelected: false });
  }

  function advance() {
    const track = loaded.current;
    if (!selection || track?.selection !== selection || !audioRef.current?.ended || deletedDownloads.current.has(selection.chapter.key)) return;
    if (selection.index + 1 < selection.chapter.blockCount) {
      saveDownloadedPosition(ownerId, selection.chapter, { index: selection.index + 1, seconds: 0 });
      setSelection({ ...selection, index: selection.index + 1, startAt: 0, userSelected: false, playOnLoad: true });
      return;
    }
    clearDownloadedPosition(ownerId, selection.chapter);
    const next = continuous && findNextDownloadedChapter(chapters ?? [], selection.chapter, track.nextSequenceNumber);
    if (next) setSelection({ chapter: next, index: 0, startAt: 0, userSelected: false, playOnLoad: true });
    else setStatus("Fin del capítulo.");
  }

  return (
    <section className="panel downloads-page" aria-labelledby="downloads-title">
      <header>
        <p className="eyebrow">{offline ? "Sin conexión" : "Audio guardado en este dispositivo"}</p>
        <h2 id="downloads-title">Descargas</h2>
        <p className="subdued">Capítulos de {account.name} disponibles para escuchar sin internet.</p>
        {retryConnection ? <button className="secondary-button" onClick={retryConnection} type="button">Reintentar conexión</button> : null}
      </header>

      {selection ? (
        <section className="downloads-player" aria-label="Reproductor de descargas">
          <div>
            <h3>{selection.chapter.title}</h3>
            <p className="subdued">{selection.chapter.bookTitle} · <span aria-live="polite">Pista {selection.index + 1} de {selection.chapter.blockCount}</span></p>
          </div>
          <audio aria-label={`Audio de ${selection.chapter.title}`} controls onEnded={advance} onError={() => {
            if (loaded.current?.selection === selection) {
              setStatus("");
              setPlaybackError("No se pudo reproducir esta pista guardada.");
            }
          }} ref={audioRef} />
          <div className="downloads-player-controls">
            {selection.chapter.blockCount > 1 ? <div className="downloads-track-controls" role="group" aria-label="Cambiar de pista">
              <button aria-label="Pista anterior" className="secondary-button" disabled={selection.index === 0} onClick={() => moveTrack(-1)} type="button">
                <svg aria-hidden="true" fill="currentColor" viewBox="0 0 24 24"><path d="M5 5h2v14H5zm3 7 11 7V5z" /></svg>
                Anterior
              </button>
              <button aria-label="Pista siguiente" className="secondary-button" disabled={selection.index + 1 === selection.chapter.blockCount} onClick={() => moveTrack(1)} type="button">
                Siguiente
                <svg aria-hidden="true" fill="currentColor" viewBox="0 0 24 24"><path d="M17 5h2v14h-2zM5 5l11 7-11 7z" /></svg>
              </button>
            </div> : null}
            <label className="downloads-playback-speed">
              Velocidad
              <select defaultValue="1" onChange={(event) => {
                speedRef.current = Number(event.currentTarget.value);
                if (audioRef.current) audioRef.current.playbackRate = speedRef.current;
              }}>
                {[0.75, 1, 1.25, 1.5, 1.75, 2].map((rate) => <option key={rate} value={rate}>{rate.toLocaleString("es")}×</option>)}
              </select>
            </label>
          </div>
          {status ? <p role="status">{status}</p> : null}
          {playbackError ? <p className="error-text" role="alert">{playbackError}</p> : null}
        </section>
      ) : null}

      {chapters?.length ? <label className="downloads-continuous">
        <span className="downloads-switch">
          <input
            aria-describedby="downloads-continuous-description"
            aria-labelledby="downloads-continuous-title"
            checked={continuous}
            onChange={(event) => setContinuous(event.currentTarget.checked)}
            role="switch"
            type="checkbox"
          />
          <span aria-hidden="true" className="downloads-switch-track" />
        </span>
        <span className="downloads-continuous-copy">
          <strong id="downloads-continuous-title">Reproducción continua</strong>
          <span className="subdued" id="downloads-continuous-description">Pasa al siguiente capítulo si está descargado con la misma voz.</span>
        </span>
      </label> : null}
      {listError ? <p className="error-text" role="alert">No se pudieron consultar todas las descargas de este navegador.</p> : null}
      {!listError && (checking || chapters === null) ? <p role="status">Buscando descargas guardadas…</p> : null}
      {deleteMessage ? <p className={deleteMessage.error ? "error-text" : "subdued"} role={deleteMessage.error ? "alert" : "status"}>{deleteMessage.text}</p> : null}
      {books.length ? (
        <div className="downloads-books">
          {books.map((book) => (
            <section aria-label={book.title} className="downloads-book" key={book.bookId}>
              <div className="downloads-book-heading">
                <DownloadedBookCover ownerId={ownerId} bookId={book.bookId} canCheckDownloads={canCheckDownloads} />
                <div>
                  <h3>{book.title}</h3>
                  <p className="subdued">{book.chapters.length === 1 ? "1 descarga" : `${book.chapters.length} descargas`}</p>
                </div>
              </div>
              <ul className="downloaded-chapters">
                {book.chapters.map((chapter) => (
                  <li key={chapter.key}>
                    <div className="downloaded-chapter-title">
                      <strong>{chapter.title}</strong>
                      <span className="subdued">{chapter.voiceModel}</span>
                    </div>
                    <div className="downloaded-chapter-actions">
                      <button
                        aria-label={`Reproducir: ${chapter.title} (${chapter.voiceModel})`}
                        className="secondary-button"
                        disabled={deletingKey === chapter.key}
                        onClick={() => selectChapter(chapter)}
                        title="Reproducir"
                        type="button"
                      >
                        <svg aria-hidden="true" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5v14l11-7z" /></svg>
                      </button>
                      <button
                        aria-label={`Borrar descarga: ${chapter.title} (${chapter.voiceModel})`}
                        className="secondary-button downloaded-chapter-delete"
                        disabled={deletingKey !== null}
                        onClick={() => void removeChapter(chapter)}
                        title="Borrar descarga"
                        type="button"
                      >
                        <svg aria-hidden="true" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.7" viewBox="0 0 24 24">
                          <path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5" />
                        </svg>
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      ) : null}
      {chapters?.length === 0 && !checking ? <p className="subdued">
        {offline ? "No hay capítulos disponibles aquí. Conéctate para comprobar descargas anteriores o descargar desde el lector."
          : "No hay capítulos completos guardados. Abre un libro y usa Opciones de audio → Descargar capítulo."}
      </p> : null}
    </section>
  );
}
