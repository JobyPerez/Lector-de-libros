export type Mp3CoverAsset = {
  data: Uint8Array;
  mimeType: string;
} | null | undefined;

export type Mp3ChapterTagOptions = {
  /** TIT2: título de la pista (para N>1 incluye la parte, p. ej. "Capítulo (1/4)"). */
  title: string;
  /** TPE1: artista (autor del libro). */
  artist: string;
  /** TALB: álbum (título del libro). */
  album: string;
  /** TPE2: artista del álbum. Por defecto el mismo artista. */
  albumArtist?: string;
  /** TRCK: pista, p. ej. "1/4". */
  track?: string;
  /** TYER: año, p. ej. "2026". */
  year?: string;
  /** TCON: género. Por defecto "Audiobook". */
  genre?: string;
  /** COMM: comentario libre (voz, ids...). */
  comment?: string;
  /** APIC: portada embebida. */
  cover?: Mp3CoverAsset;
};

function encodeLatin1(value: string): Uint8Array {
  const bytes = new Uint8Array(value.length);
  for (let index = 0; index < value.length; index += 1) {
    bytes[index] = value.charCodeAt(index) & 0xff;
  }
  return bytes;
}

function encodeUtf16LeWithBom(value: string): Uint8Array {
  const bytes = new Uint8Array(2 + value.length * 2);
  bytes[0] = 0xff;
  bytes[1] = 0xfe;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    bytes[2 + index * 2] = code & 0xff;
    bytes[2 + index * 2 + 1] = (code >>> 8) & 0xff;
  }
  return bytes;
}

function encodeSyncSafeSize(size: number): Uint8Array {
  const safeSize = Math.max(0, Math.min(size, 0x0fffffff));
  return new Uint8Array([
    (safeSize >>> 21) & 0x7f,
    (safeSize >>> 14) & 0x7f,
    (safeSize >>> 7) & 0x7f,
    safeSize & 0x7f
  ]);
}

function decodeSyncSafeSize(bytes: Uint8Array, offset: number): number {
  return (((bytes[offset] ?? 0) & 0x7f) << 21)
    | (((bytes[offset + 1] ?? 0) & 0x7f) << 14)
    | (((bytes[offset + 2] ?? 0) & 0x7f) << 7)
    | (((bytes[offset + 3] ?? 0) & 0x7f));
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const output = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function createFrame(frameId: string, payload: Uint8Array): Uint8Array {
  const header = new Uint8Array(10);
  const id = encodeLatin1(frameId);
  header.set(id.subarray(0, 4), 0);
  header[4] = (payload.length >>> 24) & 0xff;
  header[5] = (payload.length >>> 16) & 0xff;
  header[6] = (payload.length >>> 8) & 0xff;
  header[7] = payload.length & 0xff;
  header[8] = 0;
  header[9] = 0;
  return concatBytes([header, payload]);
}

function createTextFrame(frameId: string, text: string): Uint8Array | null {
  const normalized = text.trim();
  if (!normalized) return null;
  // 0x01 = UTF-16 con BOM, para soportar tildes y eñes.
  return createFrame(frameId, concatBytes([new Uint8Array([0x01]), encodeUtf16LeWithBom(normalized)]));
}

function createCommentFrame(comment: string, language = "spa"): Uint8Array | null {
  const normalized = comment.trim();
  if (!normalized) return null;
  const lang = encodeLatin1((language.trim() || "spa").slice(0, 3).padEnd(3, " "));
  return createFrame("COMM", concatBytes([
    new Uint8Array([0x01]),
    lang,
    // Descripción corta vacía en UTF-16 (terminador doble cero).
    new Uint8Array([0x00, 0x00]),
    encodeUtf16LeWithBom(normalized)
  ]));
}

export function normalizeCoverMimeType(mimeType: string | null | undefined, data?: Uint8Array): string {
  const normalized = (mimeType ?? "").trim().toLowerCase();
  if (normalized === "image/jpeg" || normalized === "image/jpg") return "image/jpeg";
  if (normalized === "image/png" || normalized === "image/webp") return normalized;
  if (data && data.length >= 4) {
    if (data[0] === 0xff && data[1] === 0xd8) return "image/jpeg";
    if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return "image/png";
    if (data[0] === 0x52 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x46) return "image/webp";
  }
  return "image/jpeg";
}

function createCoverFrame(cover: Exclude<Mp3CoverAsset, null | undefined>): Uint8Array | null {
  if (cover.data.length === 0) return null;
  const mimeType = normalizeCoverMimeType(cover.mimeType, cover.data);
  return createFrame("APIC", concatBytes([
    new Uint8Array([0x01]),
    encodeLatin1(mimeType),
    new Uint8Array([0x00]),
    // 0x03 = portada frontal.
    new Uint8Array([0x03]),
    // Descripción vacía en UTF-16.
    new Uint8Array([0x00, 0x00]),
    cover.data
  ]));
}

/** Elimina una cabecera ID3v2 previa y un posible pie ID3v1 para no duplicar tags al reetiquetar. */
export function stripExistingId3(data: Uint8Array): Uint8Array {
  let start = 0;
  if (data.length >= 10 && data[0] === 0x49 && data[1] === 0x44 && data[2] === 0x33) {
    const tagSize = decodeSyncSafeSize(data, 6);
    start = Math.min(data.length, 10 + tagSize);
  }
  let end = data.length;
  if (end - start >= 128 && data[end - 128] === 0x54 && data[end - 127] === 0x41 && data[end - 126] === 0x47) {
    end -= 128;
  }
  return data.subarray(start, end);
}

export function buildId3V23Tag(options: Mp3ChapterTagOptions): Uint8Array {
  const frames: Uint8Array[] = [];
  const push = (frame: Uint8Array | null) => {
    if (frame) frames.push(frame);
  };

  push(createTextFrame("TIT2", options.title));
  push(createTextFrame("TPE1", options.artist));
  push(createTextFrame("TALB", options.album));
  const albumArtist = (options.albumArtist ?? options.artist).trim();
  if (albumArtist && albumArtist !== options.artist.trim()) {
    push(createTextFrame("TPE2", albumArtist));
  } else if (options.albumArtist?.trim()) {
    push(createTextFrame("TPE2", options.albumArtist));
  }
  if (options.track?.trim()) push(createTextFrame("TRCK", options.track));
  if (options.year?.trim()) push(createTextFrame("TYER", options.year));
  push(createTextFrame("TCON", options.genre?.trim() || "Audiobook"));
  push(createCommentFrame(options.comment ?? ""));
  if (options.cover) push(createCoverFrame(options.cover));

  const body = concatBytes(frames);
  const header = new Uint8Array(10);
  header.set(encodeLatin1("ID3"), 0);
  header[3] = 3;
  header[4] = 0;
  header[5] = 0;
  header.set(encodeSyncSafeSize(body.length), 6);
  return concatBytes([header, body]);
}

/** Devuelve el MP3 con una cabecera ID3v2.3 nueva (portada, artista, álbum...). */
export function tagMp3ForExport(audio: Uint8Array, options: Mp3ChapterTagOptions): Uint8Array {
  const stripped = stripExistingId3(audio);
  return concatBytes([buildId3V23Tag(options), stripped]);
}

export async function readCoverForId3(cover: Blob): Promise<{ data: Uint8Array; mimeType: string }> {
  const data = new Uint8Array(await cover.arrayBuffer());
  const mimeType = normalizeCoverMimeType(cover.type, data);
  return { data, mimeType };
}
