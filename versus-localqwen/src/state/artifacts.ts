// Parsing of the specs/ artifacts the gates read.
//
// These are the same shapes the downstream analysis parses, so the tokens are
// part of a contract, not a local convention: the iteration marker is matched by
// `itera[cç][aã]o\s*(\d+)`, the lens declaration by its marker in either
// language, and the architecture version by `V(N)`. Changing a token here
// silently changes what an external reader can see.

/** The lens declaration is accepted in either language — the marker is the join key. */
export const LENS_MARKER = /LENTES\s+ATIVADAS|ACTIVATED\s+LENSES/i;

/**
 * The iteration number. The Portuguese spelling is the one downstream matches,
 * so it is the one the guidance asks for; the English spelling is accepted here
 * rather than rejected, since a build that only fails downstream fails silently.
 */
export const ITERATION_MARK = /itera[cç][aã]o\s*(\d+)|iteration\s*(\d+)/i;

/** The architecture version a declaration or section was written against. */
export const VERSION_MARK = /V\s*\(?(\d+)\)?/i;

/** A row whose first cell is a finding id: the coverage matrix. `M-` is a module. */
const FINDING_ROW = /^\s*\|\s*((?!M-)[A-Za-z]{1,4}-\d+)\s*\|/;

/** The frozen finding format: id | module | lens | severity | description. */
const FINDING_CELLS = /^\s*\|\s*((?!M-)[A-Za-z]{1,4}-\d+)\s*\|([^|]*)\|([^|]*)\|([^|]*)/;

export interface MatrixFinding {
  id: string;
  module: string;
  /** Verbatim, so a rejection can quote what was actually written. */
  lens: string;
  /** Verbatim too, and "" when the cell is missing entirely — which must block. */
  severity: string;
  /** Everything after the severity cell — where `duplica: <id>` is written. */
  description: string;
  /** The round whose heading this row sits under; null when there is none. */
  iteration: number | null;
}

/** A Phase 3 resolution or a Phase 2 review row: id | status | text (0.16.0). */
export interface MatrixVerdict {
  id: string;
  /** First word of the status cell, accent/case-folded, mapped to the Portuguese form. */
  status: string;
  /** The cells after the id, verbatim, joined by " | ". */
  rest: string;
  iteration: number | null;
}

export const RESOLUTION_STATUSES = ["resolvido", "aceito", "adiado"];
export const REVIEW_STATUSES = ["mantido", "regrediu", "obsoleto"];
const STATUS_SYNONYMS: Record<string, string> = {
  resolvido: "resolvido", resolved: "resolvido",
  aceito: "aceito", accepted: "aceito",
  adiado: "adiado", deferred: "adiado",
  mantido: "mantido", held: "mantido", holds: "mantido",
  regrediu: "regrediu", regressed: "regrediu", regressao: "regrediu", regression: "regrediu",
  obsoleto: "obsoleto", obsolete: "obsoleto",
};

export function normalizeStatus(cell: string): string {
  const w = (cell ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().match(/[a-z]+/);
  if (!w) return "";
  return STATUS_SYNONYMS[w[0]] ?? w[0];
}

const ITER_HEADING = /^\s*#{1,6}\s*(?:itera[cç][aã]o|iteration)\s*(\d+)/i;
const RESOLUTIONS_HEADING = /^\s*#{1,6}\s*(?:resolu[cç](?:[õo]es|[ãa]o)|resolutions?)\b/i;
const REVIEW_HEADING = /^\s*#{1,6}\s*(?:revis[ãa]o|review)\b/i;

/**
 * The coverage matrix as its three kinds of rows (0.16.0). A row whose first cell is
 * a finding id is a FINDING unless it sits under one of the two subsections the 2↔3
 * loop writes inside an iteration: `### Resoluções` (Phase 3's answer to each
 * finding: id | resolvido/aceito/adiado | how) or `### Revisão` (Phase 2's re-check,
 * from round 2 on, of what earlier rounds resolved: id | mantido/regrediu/obsoleto |
 * evidence). Before 0.16.0 such a row would have read as a finding with a nonsense
 * lens. An `## Iteração N` heading, or any other heading, closes the subsection.
 */
export function parseMatrix(text: string): { findings: MatrixFinding[]; resolutions: MatrixVerdict[]; reviews: MatrixVerdict[] } {
  const findings: MatrixFinding[] = [];
  const resolutions: MatrixVerdict[] = [];
  const reviews: MatrixVerdict[] = [];
  let iteration: number | null = null;
  let mode: "findings" | "resolutions" | "reviews" = "findings";
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*#{1,6}\s/.test(line)) {
      const h = ITER_HEADING.exec(line);
      if (h) { iteration = Number(h[1]); mode = "findings"; continue; }
      mode = RESOLUTIONS_HEADING.test(line) ? "resolutions" : REVIEW_HEADING.test(line) ? "reviews" : "findings";
      continue;
    }
    if (mode === "findings") {
      const m = FINDING_CELLS.exec(line);
      if (m) {
        const tail = line.slice(m[0].length).replace(/^\|/, "").replace(/\|\s*$/, "").trim();
        findings.push({ id: m[1], module: m[2].trim(), lens: m[3].trim(), severity: (m[4] ?? "").trim(), description: tail, iteration });
      }
      continue;
    }
    const r = FINDING_ROW.exec(line);
    if (!r) continue;
    const cells = line.split("|").map((c) => c.trim());
    if (cells.length && cells[0] === "") cells.shift();
    if (cells.length && cells[cells.length - 1] === "") cells.pop();
    const v: MatrixVerdict = { id: r[1], status: normalizeStatus(cells[1] ?? ""), rest: cells.slice(1).join(" | "), iteration };
    (mode === "resolutions" ? resolutions : reviews).push(v);
  }
  return { findings, resolutions, reviews };
}

/**
 * Every finding row, tagged with the round it was raised in. The lens comes from
 * the 3rd cell of the frozen format — a column inserted before the id would break
 * this and the row gate alike, which is why the format is frozen.
 */
export function parseMatrixFindings(text: string): MatrixFinding[] {
  return parseMatrix(text).findings;
}

export interface MatrixIteration {
  /** null when the matrix carries no iteration heading at all. */
  iteration: number | null;
  /** Finding ids, in file order. */
  ids: string[];
}

/**
 * The coverage matrix as a list of rounds, oldest first. A matrix with no
 * `## Iteração N` heading yields a single section with `iteration: null` — which
 * is exactly the silent collapse the heading exists to prevent, so callers that
 * care about the round should treat null as "unknown", not as 1.
 */
export function parseMatrixIterations(text: string): MatrixIteration[] {
  // Finding rows only: resolution and review rows (0.16.0) are not findings of a round.
  const out: MatrixIteration[] = [];
  for (const f of parseMatrix(text).findings) {
    let it = out.find((x) => x.iteration === f.iteration);
    if (!it) { it = { iteration: f.iteration, ids: [] }; out.push(it); }
    it.ids.push(f.id);
  }
  return out;
}
