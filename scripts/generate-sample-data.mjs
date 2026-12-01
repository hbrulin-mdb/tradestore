import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Entirely fictional records, created without reading customer files or credentials.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "data", "sample");
const count = 120;
const referenceDay = new Date();
referenceDay.setUTCHours(0, 0, 0, 0);

function day(offset) {
  return new Date(referenceDay.getTime() + offset * 86400000);
}
function csvDate(date) {
  return `${String(date.getUTCDate()).padStart(2, "0")}/${String(date.getUTCMonth() + 1).padStart(2, "0")}/${date.getUTCFullYear()}`;
}
function encode(value) {
  const text = String(value ?? "");
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}
function csv(rows) {
  const headers = Object.keys(rows[0]);
  return [headers.join(","), ...rows.map(row => headers.map(key => encode(row[key])).join(","))].join("\n") + "\n";
}

const scenarios = [
  { status: "CAND", reason: "REJT", matching: "YESO", pending: "CRJT" },
  { status: "PSTL", reason: "LACK", matching: "YESO", pending: "NONE" },
  { status: "PROV", reason: "MISS", matching: "YESO", pending: "NONE" },
  { status: "PROV", reason: "CSDR", matching: "YESO", pending: "NONE" },
  { status: "COMP", reason: "NARR", matching: "CMIS", pending: "NONE" },
  { status: "SETT", reason: "NONE", matching: "YESO", pending: "NONE", repaired: true },
  { status: "SETT", reason: "NONE", matching: "YESO", pending: "NONE" },
  { status: "CAND", reason: "CANC", matching: "YESO", pending: "CANC" }
];
const instructions = [];
const events = [];
for (let index = 0; index < count; index++) {
  const id = `DEMO-${String(index + 1).padStart(6, "0")}`;
  const scenario = scenarios[index % scenarios.length];
  const date = csvDate(day(-(index % 35)));
  const platform = ["FR-DEMO", "DE-DEMO", "US-DEMO"][index % 3];
  instructions.push({
    "OUR REFERENCE": id, "CLIENT ID": `Fictional Client ${String(index % 8 + 1).padStart(2, "0")}`,
    WAY: index % 2 ? "DEL" : "REC", "PAYMENT METHOD": "DVP", SC: "DEMO", "SUB SC": "DEMO",
    BRANCH: `DEMO-BRANCH-${index % 3 + 1}`, "SETT PLAT": platform, PSET: platform,
    "SFK ACC": `DEMO-ACCOUNT-${index % 8 + 1}`, STATUS: scenario.status,
    "REASON CODE": scenario.reason, "MATCHING RESULT": scenario.matching,
    "AGENT LOCATION": "FICTIONAL", "MOVEMENT TYPE": "SETTLEMENT", ESD: date, TD: date,
    "MEDIA IN": scenario.repaired || index % 2 ? "MANUAL" : "SWIFT",
    ASD: scenario.status === "SETT" ? date : "", SUBTYPE: "DEMO", BO_SECTOR_CODE: "DEMO", TYPE: "DEMO"
  });
  for (let step = 0; step < 10; step++) {
    const final = step >= 8;
    const repair = scenario.repaired && step === 5;
    events.push({
      "OUR REFERENCE": id, DATE: date, TIME: `${String(8 + step).padStart(2, "0")}:00:00`,
      "USER ID": `DEMO-OPERATOR-${index % 5 + 1}`,
      "PROCESS NAME": `${["OMS", "Matching", "Custody", "Tax", "Settlement"][step % 5]}.${final ? "StatusUpdate" : "Validation"}`,
      "STATUS AFTER": final ? scenario.status : "PROV",
      "REASON CODE AFTER": final ? scenario.reason : repair ? "LACK" : "NONE",
      "MATCHING RESULT AFTER": final ? scenario.matching : "YESO",
      "PENDING CALL AND CANCEL AFTER": final ? scenario.pending : "NONE",
      FLAG: "FICTIONAL_SAMPLE"
    });
  }
}
await fs.mkdir(out, { recursive: true });
for (const name of ["instructions.csv", "audit-trail.csv"]) {
  try {
    await fs.access(path.join(out, name));
    throw new Error(`${name} already exists. Move the existing sample directory before generating a new one.`);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}
await fs.writeFile(path.join(out, "instructions.csv"), csv(instructions), { flag: "wx" });
await fs.writeFile(path.join(out, "audit-trail.csv"), csv(events), { flag: "wx" });
console.log(`Created ${count} fictional trades and ${events.length} fictional events in data/sample/.`);
console.log("Example: DEMO-000001. No customer data, MongoDB connection, or AI call was used.");
