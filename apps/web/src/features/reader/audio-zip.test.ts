import assert from "node:assert/strict";
import { test } from "node:test";

import { createChapterAudioExportNames, createStoredZip, sanitizeExportPathSegment } from "./audio-zip";

test("sanitiza nombres de ZIP/carpeta manteniendo tildes y mayúsculas", () => {
  assert.equal(
    sanitizeExportPathSegment("Dersu Uzala - Capítulo II", "capitulo"),
    "Dersu Uzala - Capítulo II"
  );
  assert.equal(
    sanitizeExportPathSegment("Libro: el / inicio * final?", "capitulo"),
    "Libro- el - inicio - final-"
  );
  assert.equal(sanitizeExportPathSegment("   ", "capitulo"), "capitulo");
  assert.equal(sanitizeExportPathSegment("Nombre. ", "capitulo"), "Nombre");
  const long = sanitizeExportPathSegment(`${"a".repeat(200)} - Capítulo`, "capitulo");
  assert.ok(long.length <= 120);
});

test("el zip conserva subcarpetas con UTF-8 en los nombres", async () => {
  const { folderName: folder, trackFileName } = createChapterAudioExportNames("Dersu Uzala", "Capítulo II", 315, 648);
  const zip = await createStoredZip([
    { data: "{}", name: `${folder}/manifest.json` },
    { data: new Uint8Array([1, 2, 3]), name: `${folder}/${trackFileName(0)}` }
  ]);
  const bytes = Buffer.from(await zip.arrayBuffer());
  assert.ok(bytes.includes(Buffer.from("000316 - Dersu Uzala - Capítulo II/manifest.json")));
  assert.ok(bytes.includes(Buffer.from("000316 - Dersu Uzala - Capítulo II/000316 - Capítulo II.mp3")));
});

test("los nombres se ordenan por pista global, incluso al juntar archivos de distintos capítulos", () => {
  const first = createChapterAudioExportNames("Dersu Uzala", "Capítulo I", 308, 648);
  const second = createChapterAudioExportNames("Dersu Uzala", "Capítulo II", 315, 648);
  assert.deepEqual([second.folderName, first.folderName].sort(), [first.folderName, second.folderName]);
  assert.deepEqual([second.zipName, first.zipName].sort(), [first.zipName, second.zipName]);
  assert.deepEqual([second.trackFileName(0), first.trackFileName(6), first.trackFileName(0)].sort(), [
    "000309 - Capítulo I.mp3",
    "000315 - Capítulo I.mp3",
    "000316 - Capítulo II.mp3"
  ]);
  const crossing = createChapterAudioExportNames("Libro", "Capítulo", 998, 1000);
  assert.deepEqual([crossing.trackFileName(1), crossing.trackFileName(0)].sort(), [
    "000999 - Capítulo.mp3",
    "001000 - Capítulo.mp3"
  ]);
});
