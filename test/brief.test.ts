import assert from "node:assert/strict";
import { test } from "node:test";
import { deflateRawSync, deflateSync } from "node:zlib";
import { applyBrief, checkModelValue, extractBrief, parseBrief, parseTimeRange } from "../src/draft/brief.ts";
import type { CopyRunner } from "../src/draft/copy.ts";
import { readBriefFile } from "../src/extension/docfile.ts";
import { starterPack, tierFields } from "../src/extension/packs.ts";

// A fictional client brief, the kind an operator pastes from an intake email.
const BRIEF = `# Northline Studio

Northline Studio helps small agencies track retainer hours so clients see the burn early.

Category: Software Company, Consulting Agency
Website: https://northline.example
Phone: (503) 555-0142
Email: hello@northline.example
Address: 211 SE Ankeny St, Portland, OR 97214

Hours:
Mon-Fri 9am-5pm
Saturday: 10:00 - 14:00
Sunday closed

Action button: Book now - https://northline.example/book
`;

test("the offline parser fills every pack field from a plain brief", () => {
  const fields = parseBrief(BRIEF);
  assert.deepEqual(fields, {
    email: "hello@northline.example",
    actionButtonUrl: "https://northline.example/book",
    website: "https://northline.example",
    phone: "(503) 555-0142",
    streetAddress: "211 SE Ankeny St",
    city: "Portland, Oregon",
    zip: "97214",
    hours: {
      mode: "Open on selected hours",
      schedule: {
        monday: "09:00-17:00", tuesday: "09:00-17:00", wednesday: "09:00-17:00", thursday: "09:00-17:00",
        friday: "09:00-17:00", saturday: "10:00-14:00", sunday: "Closed",
      },
    },
    pageName: "Northline Studio",
    categories: ["Software Company", "Consulting Agency"],
    bio: "Northline Studio helps small agencies track retainer hours so clients see the burn early.",
    actionButtonLabel: "Book now",
  });
});

test("time ranges read the way people write them", () => {
  assert.equal(parseTimeRange("9-5"), "09:00-17:00");
  assert.equal(parseTimeRange("1-5pm"), "13:00-17:00");
  assert.equal(parseTimeRange("9:30 am to 6 pm"), "09:30-18:00");
  assert.equal(parseTimeRange("noon-8pm"), "12:00-20:00");
  assert.equal(parseTimeRange("Closed"), "Closed");
  assert.equal(parseTimeRange("8pm-2am"), null, "overnight hours are left for the person");
  assert.deepEqual(parseBrief("Northline Studio\nOpen 24/7").hours, { mode: "Always open" });
});

test("a brief with no labels still yields name, contact facts, and a bio candidate", () => {
  const fields = parseBrief("Northline Studio\nWe track retainer hours for small agencies across the city.\ncall 503.555.0142 or visit www.northline.example.");
  assert.equal(fields.pageName, "Northline Studio");
  assert.equal(fields.phone, "503.555.0142");
  assert.equal(fields.website, "https://www.northline.example");
  assert.equal(fields.bio, "We track retainer hours for small agencies across the city.");
  assert.equal(fields.email, undefined);
});

function runner(reply: string): CopyRunner & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async complete(input) {
      calls.push(input.user);
      return { ok: true, text: reply };
    },
  };
}

test("Ollama refines the brief, its thinking trace is stripped, and invented facts are set aside", async () => {
  const model = runner(`<think>The brief lists Northline... I should also add an award.</think>${JSON.stringify({
    pageName: "Northline Studio",
    categories: ["Software Company", "Business Consultant"],
    bio: "Retainer-hour tracking for small agencies, so clients see the burn early.",
    phone: "(503) 555-9999",
    email: "sales@northline.example",
    actionButtonLabel: "Book now",
    actionButtonUrl: "https://northline.example/book",
    hours: { mode: "Open on selected hours", schedule: { monday: "07:00-17:00" } },
  })}`);
  const result = await extractBrief(BRIEF, model);
  assert.equal(result.usedModel, true);
  assert.match(model.calls[0]!, /Values an exact parser already found/);
  // Grounded paraphrase and categories come from the model.
  assert.equal(result.fields.bio, "Retainer-hour tracking for small agencies, so clients see the burn early.");
  assert.equal(result.sources.bio, "ollama");
  assert.deepEqual(result.fields.categories, ["Software Company", "Business Consultant"]);
  // Contact facts the model changed or made up are set aside; the parser's stay.
  assert.equal(result.fields.phone, "(503) 555-0142");
  assert.equal(result.fields.email, "hello@northline.example");
  const rejected = result.issues.filter((item) => item.code === "model-rejected").map((item) => item.fieldId).sort();
  assert.deepEqual(rejected, ["email", "hours", "phone"]);
  // The parser's schedule wins over the model's invented 7 am opening.
  assert.equal(result.fields.hours?.schedule?.monday, "09:00-17:00");
});

test("without Ollama, or with a brief that holds a credential, only the parser runs", async () => {
  const offline = await extractBrief(BRIEF);
  assert.equal(offline.usedModel, false);
  assert.equal(offline.fields.pageName, "Northline Studio");
  const model = runner("{}");
  const guarded = await extractBrief(`${BRIEF}\napi_key: sk_live_123`, model);
  assert.equal(model.calls.length, 0, "nothing was sent to the model");
  assert.ok(guarded.issues.some((item) => item.code === "secret"));
});

test("model values are checked against the brief", () => {
  assert.equal(checkModelValue("website", "https://elsewhere.example", BRIEF).ok, false);
  assert.equal(checkModelValue("actionButtonLabel", "Order food", BRIEF).ok, false);
  assert.equal(checkModelValue("city", "Seattle, Washington", BRIEF).ok, false);
  assert.equal(checkModelValue("pageName", "Northline Studio, LLC", BRIEF).ok, false);
  assert.equal(checkModelValue("bio", "Award-winning agency tools since 2009.", BRIEF).ok, false);
  assert.equal(checkModelValue("hours", { mode: "Always open" }, BRIEF).ok, false);
});

test("applyBrief fills only the fields the tier covers", () => {
  const fields = parseBrief(BRIEF);
  const essentials = applyBrief(starterPack("essentials"), fields, tierFields("essentials"));
  assert.equal(essentials.pack.page.name, "Northline Studio");
  assert.equal(essentials.pack.contact?.phone, "(503) 555-0142");
  assert.deepEqual(essentials.outOfTier.sort(), ["actionButtonLabel", "actionButtonUrl", "city", "hours", "streetAddress", "zip"]);
  assert.equal(essentials.pack.hours, undefined);

  const standard = applyBrief(starterPack("standard"), fields, tierFields("standard"));
  assert.equal(standard.pack.hours?.mode, "Open on selected hours");
  assert.equal(standard.pack.hours?.schedule?.saturday, "10:00-14:00");
  assert.deepEqual(standard.pack.cta, { type: "Book now", url: "https://northline.example/book" });
  assert.equal(standard.pack.contact?.address, "211 SE Ankeny St");
});

// ---------- file formats ----------

function zip(files: Record<string, string>): Uint8Array {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = deflateRawSync(Buffer.from(content, "utf8"));
    const nameBytes = Buffer.from(name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(Buffer.byteLength(content), 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(Buffer.byteLength(content), 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, ...centrals, end]));
}

function fileOf(name: string, bytes: Uint8Array) {
  return { name, size: bytes.length, arrayBuffer: async () => bytes.slice().buffer };
}

test("a .docx brief is read locally from word/document.xml", async () => {
  const paragraphs = BRIEF.trim().split("\n").map((line) => `<w:p><w:r><w:t xml:space="preserve">${line.replace(/&/g, "&amp;")}</w:t></w:r></w:p>`).join("");
  const docx = zip({
    "[Content_Types].xml": "<Types/>",
    "word/document.xml": `<?xml version="1.0"?><w:document xmlns:w="w"><w:body>${paragraphs}</w:body></w:document>`,
  });
  const read = await readBriefFile(fileOf("northline-brief.docx", docx));
  assert.ok(read.ok, JSON.stringify(read));
  assert.equal(read.ok && read.kind, "docx");
  assert.deepEqual(parseBrief(read.ok ? read.text : ""), parseBrief(BRIEF));
});

test("a .pdf brief with a compressed text stream is read locally", async () => {
  const lines = ["Northline Studio", "Website: https://northline.example", "Phone: (503) 555-0142", "Mon-Fri 9am-5pm"];
  const content = `BT /F1 12 Tf 72 720 Td ${lines.map((line, index) => `${index ? "0 -16 Td " : ""}(${line.replace(/[()\\]/g, "\\$&")}) Tj`).join(" ")} ET`;
  const stream = deflateSync(Buffer.from(content, "latin1"));
  const pdf = Buffer.concat([
    Buffer.from("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n4 0 obj\n<< /Length " + stream.length + " /Filter /FlateDecode >>\nstream\n", "latin1"),
    stream,
    Buffer.from("\nendstream\nendobj\ntrailer << /Root 1 0 R >>\n%%EOF\n", "latin1"),
  ]);
  const read = await readBriefFile(fileOf("brief.pdf", new Uint8Array(pdf)));
  assert.ok(read.ok, JSON.stringify(read));
  const fields = parseBrief(read.ok ? read.text : "");
  assert.equal(fields.website, "https://northline.example");
  assert.equal(fields.phone, "(503) 555-0142");
  assert.equal(fields.hours?.schedule?.friday, "09:00-17:00");
});

test("unreadable or unsupported files ask for pasted text instead", async () => {
  const scanned = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Subtype /Image /Length 3 >>\nstream\nabc\nendstream\nendobj\n%%EOF", "latin1");
  const pdf = await readBriefFile(fileOf("scan.pdf", new Uint8Array(scanned)));
  assert.equal(pdf.ok, false);
  assert.match(pdf.ok ? "" : pdf.message, /Paste the text instead/);
  const image = await readBriefFile(fileOf("logo.png", new Uint8Array([1, 2, 3])));
  assert.equal(image.ok, false);
  const text = await readBriefFile(fileOf("notes.md", new TextEncoder().encode(BRIEF)));
  assert.equal(text.ok && text.text, BRIEF);
});
