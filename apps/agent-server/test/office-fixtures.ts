import { Zip, ZipDeflate, zipSync } from "fflate";

export const document = "word/document.xml";
export const body = Buffer.from("<w:p><w:t>Office</w:t></w:p>");

export function archive(
  files: Record<string, Uint8Array> = { [document]: body },
  level: 0 | 6 = 6,
) {
  return Buffer.from(zipSync(files, { level }));
}

export function streamedArchive() {
  const chunks: Uint8Array[] = [];
  const zip = new Zip((error, chunk) => {
    if (error) throw error;
    chunks.push(chunk);
  });
  const file = new ZipDeflate(document);
  zip.add(file);
  file.push(body, true);
  zip.end();
  return Buffer.concat(chunks);
}
