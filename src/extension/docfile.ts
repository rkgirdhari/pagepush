// Local text extraction for a client brief: .txt, .md, .docx, and .pdf. Everything runs in the
// side panel with built-in browser APIs (TextDecoder, DecompressionStream). Nothing is uploaded and
// no library or network call is involved.
//
// .docx is a ZIP; its text lives in word/document.xml. .pdf support reads text drawn with standard
// fonts (Tj/TJ operators in plain or Flate-compressed content streams). Scanned PDFs and PDFs with
// custom font encodings have no readable text here; the person is asked to paste it instead.

export const MAX_BRIEF_BYTES = 10 * 1024 * 1024;

export type DocResult = { ok: true; text: string; kind: "text" | "docx" | "pdf" } | { ok: false; message: string };

export interface FileLike {
  name: string;
  size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export async function readBriefFile(file: FileLike): Promise<DocResult> {
  if (file.size > MAX_BRIEF_BYTES) return { ok: false, message: "That file is over 10 MB. Paste the text instead." };
  const name = file.name.toLowerCase();
  const bytes = new Uint8Array(await file.arrayBuffer());
  try {
    if (name.endsWith(".docx")) return await readDocx(bytes);
    if (name.endsWith(".pdf")) return await readPdf(bytes);
    if (/\.(txt|md|markdown|text)$/.test(name)) return { ok: true, kind: "text", text: new TextDecoder("utf-8").decode(bytes) };
  } catch {
    return { ok: false, message: "That file could not be read. Paste the text instead." };
  }
  return { ok: false, message: "Use a .txt, .md, .docx, or .pdf file, or paste the text." };
}

// ---------- inflate ----------

async function inflate(bytes: Uint8Array, format: "deflate" | "deflate-raw"): Promise<Uint8Array> {
  const Stream = (globalThis as { DecompressionStream?: new (format: string) => TransformStream<Uint8Array, Uint8Array> }).DecompressionStream;
  if (!Stream) throw new Error("This browser cannot decompress files.");
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new Stream(format));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// ---------- .docx ----------

/** Reads word/document.xml out of a .docx (ZIP) and turns paragraphs, tabs, and breaks into text. */
export async function readDocx(bytes: Uint8Array): Promise<DocResult> {
  const entry = await zipEntry(bytes, "word/document.xml");
  if (!entry) return { ok: false, message: "That .docx has no document text. Paste the text instead." };
  const xml = new TextDecoder("utf-8").decode(entry);
  const text = xml
    .replace(/<w:tab\/>/g, "\t")
    .replace(/<w:(br|cr)\/>/g, "\n")
    .replace(/<\/w:p>/g, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return text ? { ok: true, kind: "docx", text } : { ok: false, message: "That .docx has no text. Paste the text instead." };
}

/** One file out of a ZIP archive, by name, via its central directory. */
export async function zipEntry(bytes: Uint8Array, wanted: string): Promise<Uint8Array | null> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 0xffff); at -= 1) {
    if (view.getUint32(at, true) === 0x06054b50) { eocd = at; break; }
  }
  if (eocd < 0) return null;
  const count = view.getUint16(eocd + 10, true);
  let at = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder("utf-8");
  for (let index = 0; index < count && at + 46 <= bytes.length; index += 1) {
    if (view.getUint32(at, true) !== 0x02014b50) return null;
    const method = view.getUint16(at + 10, true);
    const compressedSize = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const localOffset = view.getUint32(at + 42, true);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    if (name === wanted) {
      if (view.getUint32(localOffset, true) !== 0x04034b50) return null;
      const start = localOffset + 30 + view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true);
      const data = bytes.subarray(start, start + compressedSize);
      if (method === 0) return data;
      if (method === 8) return inflate(data, "deflate-raw");
      return null;
    }
    at += 46 + nameLength + extraLength + commentLength;
  }
  return null;
}

// ---------- .pdf ----------

/** Text drawn with Tj/TJ/'/" in the PDF's content streams. Font and image streams are skipped. */
export async function readPdf(bytes: Uint8Array): Promise<DocResult> {
  const raw = latin1(bytes);
  if (!raw.startsWith("%PDF")) return { ok: false, message: "That is not a PDF file." };
  const chunks: string[] = [];
  // Linear scan: each "stream" keyword (not "endstream"); its dictionary runs back to "obj".
  const streamRe = /(?<!end)stream\r?\n/g;
  let match: RegExpExecArray | null;
  while ((match = streamRe.exec(raw))) {
    const objStart = raw.lastIndexOf("obj", match.index);
    const dict = raw.slice(objStart < 0 ? Math.max(0, match.index - 2048) : objStart, match.index);
    const start = match.index + match[0].length;
    const end = raw.indexOf("endstream", start);
    if (end < 0) break;
    streamRe.lastIndex = end;
    if (/\/Subtype\s*\/(Image|Form)|\/Length1|\/Length2|\/Type\s*\/(XObject|Font|FontFile|Metadata|XRef|ObjStm)/.test(dict)) continue;
    let data = bytes.subarray(start, end);
    if (/\/Filter\s*(\[\s*)?\/FlateDecode/.test(dict)) {
      try {
        data = await inflate(trimEol(data), "deflate");
      } catch {
        continue;
      }
    } else if (/\/Filter/.test(dict)) {
      continue;
    }
    const text = contentText(latin1(data));
    if (text.trim()) chunks.push(text);
  }
  const text = chunks.join("\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const letters = (text.match(/[A-Za-z]/g) ?? []).length;
  if (letters < 10) {
    return { ok: false, message: "No readable text in that PDF (it may be scanned or use custom fonts). Paste the text instead." };
  }
  return { ok: true, kind: "pdf", text };
}

function trimEol(data: Uint8Array): Uint8Array {
  let end = data.length;
  while (end > 0 && (data[end - 1] === 0x0a || data[end - 1] === 0x0d)) end -= 1;
  return data.subarray(0, end);
}

function latin1(bytes: Uint8Array): string {
  let out = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    out += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return out;
}

/** Walks a content stream's text operators and returns the text with line breaks. */
export function contentText(stream: string): string {
  let out = "";
  const operands: string[] = [];
  let index = 0;
  const newline = (): void => { if (out && !out.endsWith("\n")) out += "\n"; };
  while (index < stream.length) {
    const ch = stream[index]!;
    if (ch === "(") {
      const [value, next] = literal(stream, index);
      operands.push(value);
      index = next;
      continue;
    }
    if (ch === "<" && stream[index + 1] !== "<") {
      const close = stream.indexOf(">", index);
      operands.push(hexString(stream.slice(index + 1, close < 0 ? stream.length : close)));
      index = close < 0 ? stream.length : close + 1;
      continue;
    }
    if (ch === "[") {
      // A TJ array: strings plus kerning numbers; a large negative kern is a word space.
      let depth = 1;
      let cursor = index + 1;
      let joined = "";
      while (cursor < stream.length && depth > 0) {
        const c = stream[cursor]!;
        if (c === "(") {
          const [value, next] = literal(stream, cursor);
          joined += value;
          cursor = next;
          continue;
        }
        if (c === "<") {
          const close = stream.indexOf(">", cursor);
          joined += hexString(stream.slice(cursor + 1, close < 0 ? stream.length : close));
          cursor = close < 0 ? stream.length : close + 1;
          continue;
        }
        if (c === "]") { depth -= 1; cursor += 1; continue; }
        const number = /^-?\d*\.?\d+/.exec(stream.slice(cursor, cursor + 12));
        if (number) {
          if (Number(number[0]) < -200) joined += " ";
          cursor += number[0].length;
          continue;
        }
        cursor += 1;
      }
      operands.push(joined);
      index = cursor;
      continue;
    }
    if (/[A-Za-z'"*]/.test(ch)) {
      const word = /^[A-Za-z'"*]+/.exec(stream.slice(index))![0];
      index += word.length;
      if (word === "Tj" || word === "TJ") out += operands.at(-1) ?? "";
      else if (word === "'" || word === "\"") { newline(); out += operands.at(-1) ?? ""; }
      else if (word === "T*" || word === "ET") newline();
      else if (word === "Td" || word === "TD") {
        const ty = Number(operands.at(-1) ?? "0");
        if (Math.abs(ty) > 0.01) newline();
        else if (out && !/\s$/.test(out)) out += " ";
      }
      operands.length = 0;
      continue;
    }
    if (/[-\d.]/.test(ch)) {
      const number = /^-?\d*\.?\d+/.exec(stream.slice(index, index + 16));
      if (number) {
        operands.push(number[0]);
        index += number[0].length;
        continue;
      }
    }
    index += 1;
  }
  return out;
}

function literal(stream: string, start: number): [string, number] {
  let depth = 1;
  let index = start + 1;
  let value = "";
  while (index < stream.length && depth > 0) {
    const ch = stream[index]!;
    if (ch === "\\") {
      const next = stream[index + 1] ?? "";
      const escapes: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", "(": "(", ")": ")", "\\": "\\" };
      if (next in escapes) { value += escapes[next]; index += 2; continue; }
      const octal = /^[0-7]{1,3}/.exec(stream.slice(index + 1, index + 4));
      if (octal) { value += String.fromCharCode(parseInt(octal[0], 8)); index += 1 + octal[0].length; continue; }
      index += 2;
      continue;
    }
    if (ch === "(") depth += 1;
    if (ch === ")") { depth -= 1; if (depth === 0) { index += 1; break; } }
    value += ch;
    index += 1;
  }
  return [value, index];
}

function hexString(hex: string): string {
  const clean = hex.replace(/[^0-9a-f]/gi, "");
  if (clean.toUpperCase().startsWith("FEFF")) {
    let out = "";
    for (let index = 4; index + 4 <= clean.length; index += 4) out += String.fromCharCode(parseInt(clean.slice(index, index + 4), 16));
    return out;
  }
  let out = "";
  for (let index = 0; index + 2 <= clean.length; index += 2) out += String.fromCharCode(parseInt(clean.slice(index, index + 2), 16));
  return out;
}
