import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createFakeDb } from "./helpers/fake-firestore.ts";

process.env.FIREBASE_PROJECT_ID = "test-project";

const cert = await import("../api/_lib/certificate.ts");
const pdf = await import("../src/lib/certificatePdf.ts");
const li = await import("../src/lib/linkedin.ts");

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const ts = (iso: string) => ({ toDate: () => new Date(iso) });

// ── verification endpoint ────────────────────────────────────────────────────

const seeded = () => {
  const db = createFakeDb();
  db.seed("certificates", "CERT_uid123_ai-strategy-leaders", {
    userId: "uid123",
    courseId: "ai-strategy-leaders",
    courseTitle: "AI Strategy for Leaders",
    userName: "Olakunle Oladiran",
    issuedAt: ts("2026-11-02T10:00:00.000Z"),
    certificateId: "CERT_uid123_ai-strategy-leaders",
    curriculumVersion: 2,
    email: "private@example.com",
  });
  return db;
};

test("verification returns only the name, course, date and id: never the user id or anything else", async () => {
  const out = await cert.lookupCertificate(seeded(), "CERT_uid123_ai-strategy-leaders");
  assert.equal(out.status, 200);
  assert.deepEqual(out.body, {
    valid: true,
    certificateId: "CERT_uid123_ai-strategy-leaders",
    name: "Olakunle Oladiran",
    courseTitle: "AI Strategy for Leaders",
    issuedAt: "2026-11-02T10:00:00.000Z",
  });
  const text = JSON.stringify(out.body);
  for (const secret of ["uid123\"", "userId", "private@example.com", "curriculumVersion"]) assert.ok(!text.includes(secret), `${secret} must not be returned`);
});

test("verification rejects malformed ids without touching the database, and reports unknown ids as not valid", async () => {
  const db = seeded();
  let reads = 0;
  const spy = { collection: (n: string) => { reads++; return db.collection(n); } };
  for (const bad of ["", "   ", "abc", "cert_lower", "CERT_", "CERT_a/b", "CERT_a b", "../CERT_x", undefined, null, 42, "CERT_" + "x".repeat(201)]) {
    const out = await cert.lookupCertificate(spy, bad as any);
    assert.equal(out.status, 400, String(bad));
    assert.equal(out.body.valid, false);
  }
  assert.equal(reads, 0, "bad input never reaches Firestore");
  const missing = await cert.lookupCertificate(db, "CERT_nobody_nothing");
  assert.equal(missing.status, 404);
  assert.equal(missing.body.valid, false);
});

test("a record missing the holder or course is not reported as valid", async () => {
  const db = createFakeDb();
  db.seed("certificates", "CERT_x_y", { userName: "", courseTitle: "T", issuedAt: ts("2026-01-01T00:00:00Z") });
  assert.equal((await cert.lookupCertificate(db, "CERT_x_y")).status, 404);
});

test("a record with no issue date still verifies, with a null date", async () => {
  const db = createFakeDb();
  db.seed("certificates", "CERT_x_y", { userName: "A B", courseTitle: "T" });
  const out = await cert.lookupCertificate(db, "CERT_x_y");
  assert.equal(out.status, 200);
  assert.equal(out.body.issuedAt, null);
});

// ── PDF ──────────────────────────────────────────────────────────────────────

const base = { name: "Olakunle Oladiran", courseTitle: "AI Strategy for Leaders", issuedLabel: "2 November 2026", certificateId: "CERT_uid123_ai-strategy-leaders", verifyUrl: "https://www.mylearninglaunchpad.com/verify/CERT_uid123_ai-strategy-leaders" };
const raw = (doc: any) => Buffer.from(doc.output("arraybuffer")).toString("latin1");

test("certificate PDF: one landscape page containing the holder, course, date, id and verification link", async () => {
  const { doc } = await pdf.buildCertificatePdf(base);
  assert.equal(doc.getNumberOfPages(), 1);
  assert.ok(doc.internal.pageSize.getWidth() > doc.internal.pageSize.getHeight(), "landscape");
  const text = raw(doc);
  for (const piece of ["Olakunle Oladiran", "AI Strategy for Leaders", "2 November 2026", "CERT_uid123_ai-strategy-leaders", "/verify/CERT_uid123", "CERTIFICATE OF COMPLETION".split("").join(" ")]) {
    assert.ok(text.includes(piece), `PDF contains ${piece}`);
  }
  assert.match(Buffer.from(doc.output("arraybuffer")).subarray(0, 5).toString(), /%PDF-/);
});

test("certificate PDF: a very long name shrinks to fit and a long course title wraps, still one page", async () => {
  const long = "Oluwafunmilayo Chidinma Abimbola Nwachukwu-Okonkwo-Adewale Ogunbanjo-Fashola";
  const a = await pdf.buildCertificatePdf({ ...base, name: long });
  assert.ok(a.nameFontSize < 38, `name shrank (${a.nameFontSize}pt)`);
  assert.ok(a.nameFontSize >= 16);
  const b = await pdf.buildCertificatePdf({ ...base, courseTitle: "Enterprise AI Implementation: From Strategy to Scalable Solutions and Responsible Governance at Scale" });
  assert.equal(b.doc.getNumberOfPages(), 1);
  const short = await pdf.buildCertificatePdf(base);
  assert.equal(short.nameFontSize, 38, "a normal name keeps the full size");
});

test("certificate PDF: characters the built-in fonts cannot draw are transliterated, and a missing date hides that line", async () => {
  const { doc } = await pdf.buildCertificatePdf({ ...base, name: "Ọláṣùpọ̀ Adéyẹmí", issuedLabel: "" });
  const text = raw(doc);
  assert.ok(!text.includes("ISSUED ON"));
  assert.ok(text.includes("CERTIFICATE ID"));
  assert.equal(doc.getNumberOfPages(), 1);
});

test("certificate file names are safe and descriptive", () => {
  assert.equal(pdf.certificateFileName("AI Strategy for Leaders"), "Certificate-ai-strategy-for-leaders.pdf");
  assert.equal(pdf.certificateFileName("../../etc/passwd: x"), "Certificate-etc-passwd-x.pdf");
  assert.equal(pdf.certificateFileName(""), "Certificate-course.pdf");
});

// ── LinkedIn ─────────────────────────────────────────────────────────────────

test("LinkedIn add-to-profile link carries the certification details, encoded", () => {
  const url = new URL(li.linkedInAddToProfileUrl({ name: "AI Strategy for Leaders", organizationName: "MyLearningLaunchpad AI Leadership Academy", issuedAt: new Date("2026-11-02T10:00:00Z"), certificateId: "CERT_uid_x", certificateUrl: "https://www.mylearninglaunchpad.com/verify/CERT_uid_x?a=1&b=2" }));
  assert.equal(url.origin + url.pathname, "https://www.linkedin.com/profile/add");
  const p = url.searchParams;
  assert.equal(p.get("startTask"), "CERTIFICATION_NAME");
  assert.equal(p.get("name"), "AI Strategy for Leaders");
  assert.equal(p.get("organizationName"), "MyLearningLaunchpad AI Leadership Academy");
  assert.equal(p.get("issueYear"), "2026");
  assert.equal(p.get("issueMonth"), "11");
  assert.equal(p.get("certId"), "CERT_uid_x");
  assert.equal(p.get("certUrl"), "https://www.mylearninglaunchpad.com/verify/CERT_uid_x?a=1&b=2", "the nested URL round-trips intact");
});

test("LinkedIn link omits the date when there is none", () => {
  const p = new URL(li.linkedInAddToProfileUrl({ name: "N", organizationName: "O", issuedAt: null, certificateId: "C", certificateUrl: "https://x.test/v" })).searchParams;
  assert.equal(p.get("issueYear"), null);
  assert.equal(p.get("issueMonth"), null);
});

// ── wiring guards ────────────────────────────────────────────────────────────

test("the certificate buttons are wired (they were dead before), and the verify page, route and rewrite exist", () => {
  const page = read("../src/components/Certificate.tsx");
  assert.match(page, /onClick=\{downloadPdf\}/);
  assert.match(page, /onClick=\{addToLinkedIn\}/);
  assert.match(read("../src/App.tsx"), /path="\/verify\/:certificateId"/);
  assert.match(read("../vercel.json"), /"\/api\/verify-certificate"/);
  assert.match(read("../api/verify-certificate.ts"), /lookupCertificate/);
  assert.doesNotMatch(page, /Verify this certificate at mylearninglaunchpad\.com\/verify/, "no dead verification promise");
});
