/**
 * The /api/poc actions the compliance controls own (all POST: same-origin, refused on a view-only copy).
 * Runs inside the store's mutate(). Controls in place; legal review required.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR } from "../../arcrail/keystore.server.ts";
import type { Books } from "../books.ts";
import { NOT_MINE } from "../xero.ts";
import { eraseContact, exportContact } from "./privacy.ts";
import { auditFile, journalIndex } from "./records.ts";
import { decideReview } from "./review.ts";
import { saveTravelInfo, setTravelThreshold } from "./travel.ts";
import { MAX_RECORD_YEARS, MIN_RECORD_YEARS, complianceOf } from "./state.ts";

type Body = Record<string, unknown>;
const s = (x: unknown) => String(x ?? "");

function journal() {
  try { return journalIndex(readFileSync(join(DATA_DIR, "journal.jsonl"), "utf8")); } catch { return new Map(); }
}

export function complianceAction(b: Books, type: string, body: Body): unknown {
  switch (type) {
    case "compliance.auditFile":
      return auditFile(b, { from: s(body.from), to: s(body.to), format: body.format === "json" ? "json" : "csv", journal: journal() });
    case "compliance.retention": {
      const c = complianceOf(b);
      if (body.recordsYears !== undefined) {
        const y = Number(body.recordsYears);
        if (!Number.isInteger(y) || y < MIN_RECORD_YEARS || y > MAX_RECORD_YEARS) throw new Error(`Records are kept ${MIN_RECORD_YEARS} to ${MAX_RECORD_YEARS} years; ${MIN_RECORD_YEARS} is the legal floor`);
        c.retention.recordsYears = y;
      }
      if (body.erasure !== undefined) {
        if (body.erasure !== "anonymise" && body.erasure !== "hold") throw new Error("Erasure is anonymise or hold");
        c.retention.erasure = body.erasure;
      }
      return c.retention;
    }
    case "compliance.exportContact": return exportContact(b, s(body.contactId));
    case "compliance.eraseContact": return eraseContact(b, s(body.contactId));
    case "compliance.travelInfo": return saveTravelInfo(b, s(body.subject), { originator: body.originator, beneficiary: body.beneficiary });
    case "compliance.travelThreshold": return { thresholdZar: setTravelThreshold(b, s(body.thresholdZar)) };
    case "compliance.review": return decideReview(b, { riskId: s(body.riskId), outcome: body.outcome === "rejected" ? "rejected" : "released", reason: s(body.reason), by: s(body.by) });
    default: return NOT_MINE;
  }
}

/** Before the demo books are reset, write their full audit file beside the journal, so a reset never loses evidence. */
export function archiveBeforeReset(b: Books, now = new Date()): string | null {
  try {
    const dir = join(DATA_DIR, "records");
    mkdirSync(dir, { recursive: true });
    const f = auditFile(b, { from: "2000-01-01", to: "2999-12-31", format: "json", journal: journal(), now });
    const path = join(dir, `before-reset-${now.toISOString().replace(/[:.]/g, "-")}.json`);
    writeFileSync(path, f.body);
    return path;
  } catch { return null; }
}
