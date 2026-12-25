import { expect, it } from "vitest";
import { extract, LimitError } from "../../apps/agent-server/src/attachments/extract.ts";
import {
  archive,
  body,
  document,
  streamedArchive,
} from "../../apps/agent-server/test/office-fixtures.ts";

function read(zip: Buffer, name = "a.docx") {
  return extract({ name, data: zip.toString("base64") });
}

function directory(zip: Buffer) {
  return zip.readUInt32LE(zip.length - 6);
}

it("accepts stored, deflated and streamed Office XML", async () => {
  for (const zip of [archive(undefined, 0), archive(), streamedArchive()]) {
    expect((await read(zip)).text).toBe("Office");
  }
  expect((await read(archive({ "ppt/slides/slide1.xml": body }), "a.pptx")).text).toBe(
    "幻灯片 1\nOffice",
  );
  const workbook = archive({
    "xl/sharedStrings.xml": Buffer.from("<si><t>Office</t></si>"),
    "xl/worksheets/sheet1.xml": Buffer.from('<row><c t="s"><v>0</v></c></row>'),
  });
  expect((await read(workbook, "a.xlsx")).text).toBe("工作表 1\nOffice");
});

it("aborts actual deflate output even when both headers agree on a readable prefix", async () => {
  const zip = archive({ [document]: Buffer.concat([body, Buffer.alloc(13 * 1024 * 1024, 32)]) });
  zip.writeUInt32LE(body.length, 22);
  zip.writeUInt32LE(body.length, directory(zip) + 24);
  await expect(read(zip)).rejects.toThrow(LimitError);
});

it.each([0, 6] as const)("rejects false sizes for compression level %i", async (level) => {
  for (const declared of [1, body.length + 1]) {
    const zip = archive(undefined, level);
    zip.writeUInt32LE(declared, directory(zip) + 24);
    await expect(read(zip)).rejects.toThrow();
    zip.writeUInt32LE(declared, 22);
    await expect(read(zip)).rejects.toThrow();
  }
});

it("rejects a forged descriptor, mismatched name, bad CRC and overlapping entries", async () => {
  const descriptor = streamedArchive();
  descriptor.writeUInt32LE(0, directory(descriptor) - 4);
  const name = archive();
  name[30] = 0;
  const crc = archive();
  crc.writeUInt32LE(0, 14);
  crc.writeUInt32LE(0, directory(crc) + 16);
  const overlap = archive({ [document]: body, "ignored.xml": body });
  const size = overlap.readUInt32LE(18) + 1;
  overlap.writeUInt32LE(size, 18);
  overlap.writeUInt32LE(size, directory(overlap) + 20);
  for (const zip of [descriptor, name, crc, overlap, archive().subarray(0, -1)]) {
    await expect(read(zip)).rejects.toThrow("Invalid Office archive");
  }
});

it("rejects duplicate target names and extra bytes after a deflate stream", async () => {
  const zip = archive({ "ppt/slides/slide1.xml": body, "ppt/slides/slide2.xml": body });
  const second = Buffer.from("ppt/slides/slide2.xml");
  for (const offset of [zip.indexOf(second), zip.lastIndexOf(second)])
    zip.write("ppt/slides/slide1.xml", offset);
  await expect(read(zip, "a.pptx")).rejects.toThrow("Invalid Office archive");

  const original = archive();
  const start = directory(original);
  const trailing = Buffer.concat([
    original.subarray(0, start),
    Buffer.alloc(1),
    original.subarray(start),
  ]);
  trailing.writeUInt32LE(start + 1, trailing.length - 6);
  const size = original.readUInt32LE(18) + 1;
  trailing.writeUInt32LE(size, 18);
  trailing.writeUInt32LE(size, directory(trailing) + 20);
  await expect(read(trailing)).rejects.toThrow("Invalid Office archive");
});

it("enforces cumulative XML limits across slides and skips media", async () => {
  const media = Buffer.alloc(7 * 1024 * 1024, 32);
  const slides = archive({ "ppt/slides/slide1.xml": media, "ppt/slides/slide2.xml": media });
  await expect(read(slides, "a.pptx")).rejects.toThrow(LimitError);
  const many = Object.fromEntries(
    Array.from({ length: 101 }, (_, i) => [`ppt/slides/slide${i}.xml`, body]),
  );
  await expect(read(archive(many), "a.pptx")).rejects.toThrow(LimitError);
  expect((await read(archive({ [document]: body, "media/1": media, "media/2": media }))).text).toBe(
    "Office",
  );
});
