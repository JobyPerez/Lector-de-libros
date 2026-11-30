import assert from "node:assert/strict";
import { test } from "node:test";

import { buildId3V23Tag, normalizeCoverMimeType, stripExistingId3, tagMp3ForExport } from "./mp3-tags";

function fakeMp3Frame(): Uint8Array {
  // Cabecera de frame MPEG válida para que el audio siga siendo reproducible tras el tag.
  return new Uint8Array([0xff, 0xfb, 0x90, 0x00, 0x01, 0x02, 0x03, 0x04]);
}

function decodeSyncSafe(bytes: Uint8Array, offset: number): number {
  return (((bytes[offset] ?? 0) & 0x7f) << 21)
    | (((bytes[offset + 1] ?? 0) & 0x7f) << 14)
    | (((bytes[offset + 2] ?? 0) & 0x7f) << 7)
    | (((bytes[offset + 3] ?? 0) & 0x7f));
}

test("etiqueta un mp3 con artista, álbum, título, pista y portada", () => {
  const audio = fakeMp3Frame();
  const cover = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x10, 0x20]);
  const tagged = tagMp3ForExport(audio, {
    album: "El libro",
    artist: "El autor",
    comment: "Lector de libros",
    cover: { data: cover, mimeType: "image/jpeg" },
    genre: "Audiobook",
    title: "Capítulo 1 (1/3)",
    track: "1/3",
    year: "2026"
  });

  assert.equal(tagged[0], 0x49);
  assert.equal(tagged[1], 0x44);
  assert.equal(tagged[2], 0x33);
  const tagSize = decodeSyncSafe(tagged, 6);
  assert.ok(tagged.length === 10 + tagSize + audio.length);

  const tagBody = Buffer.from(tagged.subarray(10, 10 + tagSize)).toString("binary");
  for (const frameId of ["TIT2", "TPE1", "TALB", "TRCK", "TYER", "TCON", "COMM", "APIC"]) {
    assert.ok(tagBody.includes(frameId), `falta frame ${frameId}`);
  }
  const taggedBuffer = Buffer.from(tagged);
  const containsUtf16Le = (needle: string) => taggedBuffer.indexOf(Buffer.from(needle, "utf16le")) >= 0;
  assert.ok(containsUtf16Le("Capítulo 1 (1/3)"));
  assert.ok(containsUtf16Le("El autor"));
  assert.ok(containsUtf16Le("El libro"));

  // El audio original queda intacto después de la cabecera ID3.
  assert.deepEqual(tagged.subarray(10 + tagSize), audio);
});

test("no duplica cabeceras al reetiquetar y elimina ID3v1 previo", () => {
  const audio = fakeMp3Frame();
  const once = tagMp3ForExport(audio, { album: "Libro", artist: "Autor", title: "Cap" });
  const twice = tagMp3ForExport(once, { album: "Libro", artist: "Autor", title: "Cap" });
  assert.deepEqual(twice, once);

  const withV1 = new Uint8Array([...audio, ...new Uint8Array(128).fill(0)]);
  withV1.set([0x54, 0x41, 0x47], audio.length);
  const stripped = stripExistingId3(withV1);
  assert.deepEqual(stripped, audio);
});

test("normaliza el mime de la portada por contenido cuando el blob no lo indica", () => {
  assert.equal(normalizeCoverMimeType("", new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), "image/jpeg");
  assert.equal(normalizeCoverMimeType("", new Uint8Array([0x89, 0x50, 0x4e, 0x47])), "image/png");
  assert.equal(normalizeCoverMimeType("image/jpg"), "image/jpeg");
  assert.equal(buildId3V23Tag({ album: "L", artist: "A", title: "T" }).length > 10, true);
});
