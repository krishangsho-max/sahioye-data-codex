#!/usr/bin/env node
// Shared Format v1 validator and merge preview for Sahioye and its data repos.
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import glossary from "./glossary.json" with { type: "json" };

export const VERSION = 1;
// These lists mirror app/lib/data/model.ts.
export const DATE_KINDS = ["notification", "apply-start", "apply-end", "fee-end", "correction", "city-slip", "admit-card", "exam", "answer-key", "objection-end", "result", "final-answer-key", "marks", "document-verification", "other"];
export const FACT_KINDS = ["vacancies", "fee", "age", "qualification", "stages", "pay", "other"];
export const NOTICE_TYPES = ["notice", "admit-card", "answer-key", "result", "cut-off", "marks"];
export const LEVELS = ["10th", "12th", "graduate", "diploma", "mixed"];
// Derived fact ids (from the documents). `extra_facts` may not reuse them.
const DERIVED_FACT_IDS = ["vacancies", "vacancies-in-the-notification", "age", "age-relaxation", "fee", "fee-exempt", "qualification", "stages"];
/** Official input hosts by board. Verification uses the narrower siteRule below. */
export const BOARDS = {
  ssc: { name: "SSC", hosts: [/(^|\.)ssc\.gov\.in$/, /(^|\.)nic\.in$/] },
  rrb: { name: "RRB", hosts: [/(^|\.)rrbcdg\.gov\.in$/, /(^|\.)rrbapply\.gov\.in$/, /(^|\.)indianrailways\.gov\.in$/, /(^|\.)rrb[a-z0-9-]*\.gov\.in$/, /(^|\.)nic\.in$/] },
  upsc: { name: "UPSC", hosts: [/(^|\.)upsc\.gov\.in$/, /^upsconline\.nic\.in$/] },
  ibps: { name: "IBPS", hosts: [/^ibps\.in$/, /^ibpsreg\.ibps\.in$/] },
  uppolice: { name: "UP Police", hosts: [/^uppbpb\.gov\.in$/, /^(apply\.)?upprpb\.in$/] },
};
/** The board part of an exam or cycle id ("rrb-ntpc-2099" -> "rrb"), or null. */
export const boardOf = (id) => {
  const b = typeof id === "string" ? id.split("-")[0] : "";
  return Object.hasOwn(BOARDS, b) ? b : null;
};
const TOP_KEYS = ["version", "source_type", "exam", "cycle", "documents", "notices", "extra_facts", "tables", "pattern", "syllabus"];

// ---------- small helpers ----------

// Same 1-space layout as the other importers, with { "en", "hi" } pairs on one line.
export const json = (x) =>
  JSON.stringify(x, null, 1).replace(/\{\s*"en": ("(?:[^"\\]|\\.)*"),\s*"hi": ("(?:[^"\\]|\\.)*"\s*)\}/g, (_, en, hi) => `{ "en": ${en}, "hi": ${hi.trim()} }`) + "\n";

export const istToday = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);

const bi = (en, hi) => ({ en, hi: hi ?? en });
const MONTHS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_HI = ["जनवरी", "फ़रवरी", "मार्च", "अप्रैल", "मई", "जून", "जुलाई", "अगस्त", "सितंबर", "अक्टूबर", "नवंबर", "दिसंबर"];
const dayEn = (iso) => `${+iso.slice(8, 10)} ${MONTHS_EN[+iso.slice(5, 7) - 1]} ${iso.slice(0, 4)}`;
const dayHi = (iso) => `${+iso.slice(8, 10)} ${MONTHS_HI[+iso.slice(5, 7) - 1]} ${iso.slice(0, 4)}`;

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const str = (v) => typeof v === "string" && v.trim() !== "";
const isDay = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toJSON()?.slice(0, 10) === s;
const isInt = (v) => Number.isInteger(v);
const inRange = (v, max) => isInt(v) && v >= 0 && v <= max;
const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);

/** The real URL out of a markdown link "[url](url)" (the notices inbox has these), or the string as it is. */
export const cleanUrl = (s) => {
  if (typeof s !== "string") return "";
  const t = s.trim();
  return (t.match(/\((https?:\/\/[^)\s]+)\)\s*$/) ?? t.match(/^\[?(https?:\/\/[^\]\s]+)\]?$/))?.[1] ?? t;
};
const norm = (u) => cleanUrl(u).replace(/\/+$/, "");
export const hostOf = (url) => {
  try {
    const u = new URL(cleanUrl(url));
    return /^https?:$/.test(u.protocol) ? u.hostname.toLowerCase() : null;
  } catch {
    return null;
  }
};
const COMPETITOR_HOSTS = [/(^|\.)sarkariresult\.com$/, /(^|\.)sarkariresults\.org\.in$/, /(^|\.)testbook\.com$/];
const SOURCE_TYPES = ["competitor", "official"];

// Mirror app/lib/data/model.ts siteRule. The data repo check also runs outside the app checkout.
const VERIFIED_SITE = {
  ssc: /^https?:\/\/([a-z0-9-]+\.)*ssc\.gov\.in(\/|$)/i,
  rrb: /^https?:\/\/(([a-z0-9-]+\.)*rrb[a-z0-9-]*\.gov\.in|rrb\.indianrailways\.gov\.in)(\/|$)/i,
  upsc: /^https?:\/\/([a-z0-9-]+\.)*upsc\.gov\.in(\/|$)/i,
  ibps: /^https?:\/\/ibps\.in(\/|$)/i,
  uppolice: /^https?:\/\/uppbpb\.gov\.in(\/|$)/i,
};

function allowedUrl(url, sourceType, board) {
  const host = hostOf(url);
  const hosts = sourceType === "competitor" ? COMPETITOR_HOSTS : BOARDS[board].hosts;
  return !!host && SOURCE_TYPES.includes(sourceType) && hosts.some((rule) => rule.test(host));
}

// ---------- validation ----------

/**
 * Every problem in one cycle object, as readable lines. Empty means the object can be imported.
 * `knownExams` is the set of exam ids in exams.json.
 */
export function validate(f, knownExams = new Set(), g = defaultGlossary) {
  const out = [];
  if (!isObj(f)) return ["not a JSON object"];
  // The board comes from the exam id; it decides which hosts are official.
  const board = boardOf(f.cycle?.exam) ?? boardOf(f.exam?.id) ?? "ssc";
  if (!SOURCE_TYPES.includes(f.source_type)) out.push('source_type: expected "competitor" or "official"');
  const checkUrl = (at, url) => {
    if (!hostOf(url)) out.push(`${at}: not a web URL`);
    else if (!allowedUrl(url, f.source_type, board)) out.push(`${at}: host "${hostOf(url)}" is not allowed for ${f.source_type} (${board})`);
    else return true;
    return false;
  };
  const applicationDates = new Map();
  const collectApplicationDate = (date, { kind, tier }) => {
    if (kind !== "apply-start" && kind !== "apply-end") return;
    const window = applicationDates.get(tier) ?? { starts: [], ends: [] };
    if (kind === "apply-start") {
      window.starts.push(date.start);
      if (date.end) window.ends.push(date.end);
    } else window.ends.push(date.end ?? date.start);
    applicationDates.set(tier, window);
  };
  if (f.version !== VERSION) out.push(`version is ${JSON.stringify(f.version)}, expected ${VERSION}`);
  for (const k of Object.keys(f)) if (!TOP_KEYS.includes(k)) out.push(`unknown top-level key "${k}"`);

  // exam
  let examId = null;
  if (f.exam !== null && f.exam !== undefined) {
    const e = f.exam;
    if (!isObj(e)) out.push("exam: must be null or an object");
    else {
      examId = e.id;
      if (!str(e.id) || !SLUG.test(e.id)) out.push("exam.id: lowercase letters, digits and dashes");
      else if (!boardOf(e.id)) out.push(`exam.id "${e.id}" must start with a board: ${Object.keys(BOARDS).map((b) => `${b}-`).join(" or ")}`);
      for (const k of ["name_en", "name_hi", "short_en", "short_hi"]) if (!str(e[k])) out.push(`exam.${k}: missing`);
      if (!LEVELS.includes(e.level)) out.push(`exam.level: "${e.level}" is not one of ${LEVELS.join(", ")}`);
    }
  }

  // cycle
  const c = f.cycle;
  const docUrls = new Set();
  const noticeUrls = new Set();
  if (!isObj(c)) out.push("cycle: missing");
  else {
    if (!str(c.id) || !SLUG.test(c.id)) out.push("cycle.id: lowercase letters, digits and dashes");
    if (!str(c.exam) || !SLUG.test(c.exam)) out.push("cycle.exam: lowercase letters, digits and dashes");
    if (examId && c.exam !== examId) out.push(`cycle.exam "${c.exam}" is not exam.id "${examId}"`);
    if (str(c.id) && str(c.exam) && !c.id.startsWith(`${c.exam}-`)) out.push(`cycle.id must start with "${c.exam}-"`);
    if (str(c.exam) && SLUG.test(c.exam) && !boardOf(c.exam)) out.push(`cycle.exam "${c.exam}" must start with a board: ${Object.keys(BOARDS).map((b) => `${b}-`).join(" or ")}`);
    if (!isInt(c.year) || c.year < 2000 || c.year > 2100) out.push(`cycle.year: ${JSON.stringify(c.year)} is not a year`);
    for (const k of ["name_en", "name_hi"]) if (!str(c[k])) out.push(`cycle.${k}: missing`);
    for (const k of ["lead_en", "lead_hi"]) if (c[k] !== undefined && c[k] !== null && !str(c[k])) out.push(`cycle.${k}: empty text`);
    if (!!c.lead_en !== !!c.lead_hi) out.push("cycle.lead_en and cycle.lead_hi go together");
    if (c.exam && !examId && !knownExams.has(c.exam)) out.push(`exam "${c.exam}" is not in exams.json, so the "exam" block must describe it (not null)`);
  }

  // Documents declare source pages and their extracted values.
  const docs = f.documents ?? [];
  if (!Array.isArray(docs)) out.push("documents: must be an array");
  else
    docs.forEach((d, i) => {
      const at = `documents[${i}]`;
      if (!isObj(d)) return out.push(`${at}: not an object`);
      if (d.cycle !== undefined && isObj(c) && d.cycle !== c.id) out.push(`${at}.cycle "${d.cycle}" is not cycle.id`);
      if (checkUrl(`${at}.pdf_url`, d.pdf_url)) docUrls.add(norm(d.pdf_url));
      if (!str(d.pdf_title)) out.push(`${at}.pdf_title: missing`);
      if (!isDay(d.pdf_date)) out.push(`${at}.pdf_date: "${d.pdf_date}" is not YYYY-MM-DD`);
      if (d.dates != null && !Array.isArray(d.dates)) out.push(`${at}.dates: must be an array`);
      for (const [j, x] of (Array.isArray(d.dates) ? d.dates : []).entries()) {
        const w = `${at}.dates[${j}]`;
        if (!isObj(x)) {
          out.push(`${w}: not an object`);
          continue;
        }
        if (!str(x.label_en)) out.push(`${w}.label_en: missing`);
        else {
          const classification = dateKind(g, x);
          if (classification.kind === "other") out.push(`${w}.label_en: unmapped date label "${x.label_en}"`);
          if (isDay(x.start) && (x.end == null || isDay(x.end))) collectApplicationDate(x, classification);
        }
        if (x?.start !== null && x?.start !== undefined && !isDay(x.start)) out.push(`${w}.start: "${x.start}" is not YYYY-MM-DD or null`);
        if (x?.end !== null && x?.end !== undefined && !isDay(x.end)) out.push(`${w}.end: "${x.end}" is not YYYY-MM-DD or null`);
        if (x?.end && !x?.start) out.push(`${w}: end without start`);
        if (x?.start && x?.end && x.end < x.start) out.push(`${w}: ends before it starts`);
        if (x?.kind !== undefined && x.kind !== null && !DATE_KINDS.includes(x.kind)) out.push(`${w}.kind: "${x.kind}" is not a date kind`);
        if (x?.tier !== undefined && x.tier !== null && !SLUG.test(String(x.tier))) out.push(`${w}.tier: "${x.tier}" must be like tier-1`);
      }
      if (d.vacancies != null && !isObj(d.vacancies)) out.push(`${at}.vacancies: must be an object or null`);
      const v = d.vacancies;
      if (v && v.total !== null && v.total !== undefined && !(inRange(v.total, 200_000))) out.push(`${at}.vacancies.total: must be a whole number from 0 to 200,000, or null`);
      if (d.age != null && !isObj(d.age)) out.push(`${at}.age: must be an object or null`);
      const a = d.age;
      if (a && (a.min !== null || a.max !== null)) {
        if (!isInt(a.min) || !isInt(a.max) || a.min > a.max) out.push(`${at}.age: min and max must be whole numbers, min <= max`);
        if (!isDay(a.as_on)) out.push(`${at}.age.as_on: "${a.as_on}" is not YYYY-MM-DD`);
      }
      if (d.fee != null && !isObj(d.fee)) out.push(`${at}.fee: must be an object or null`);
      const fee = d.fee;
      if (fee && fee.general !== null && fee.general !== undefined && !(inRange(fee.general, 5_000))) out.push(`${at}.fee.general: must be a whole number from 0 to 5,000, or null`);
      if (d.stages != null && !Array.isArray(d.stages)) out.push(`${at}.stages: must be an array`);
      for (const [j, s] of (Array.isArray(d.stages) ? d.stages : []).entries()) if (!str(s?.name_en)) out.push(`${at}.stages[${j}].name_en: missing`);
    });

  for (const [tier, { starts, ends }] of applicationDates) {
    const firstStart = starts.sort()[0];
    if (firstStart && ends.some((end) => end < firstStart)) {
      out.push(`application end precedes application start${tier ? ` (${tier})` : ""}`);
    }
  }

  // notices (the notices format of data/inbox/notices, without exam and year)
  const notices = f.notices ?? [];
  if (!Array.isArray(notices)) out.push("notices: must be an array");
  else
    notices.forEach((n, i) => {
      const at = `notices[${i}]`;
      if (!isObj(n)) return out.push(`${at}: not an object`);
      if (!isDay(n.date)) out.push(`${at}.date: "${n.date}" is not YYYY-MM-DD`);
      if (!NOTICE_TYPES.includes(n.type)) out.push(`${at}.type: "${n.type}" is not one of ${NOTICE_TYPES.join(", ")}`);
      if (!str(n.title_en) || !str(n.title_hi)) out.push(`${at}: title_en and title_hi are both needed`);
      if (checkUrl(`${at}.url`, n.url)) noticeUrls.add(norm(n.url));
    });

  // blocks that point at a source by URL: the URL must be declared as a document or a notice
  const declared = (u) => docUrls.has(norm(u)) || noticeUrls.has(norm(u));
  const src = (at, url) => {
    if (checkUrl(`${at}.source_url`, url) && !declared(url)) {
      out.push(`${at}.source_url: must be declared under documents or notices`);
    }
  };

  const facts = f.extra_facts ?? [];
  if (!Array.isArray(facts)) out.push("extra_facts: must be an array");
  else {
    const ids = new Set();
    facts.forEach((x, i) => {
      const at = `extra_facts[${i}]`;
      if (!isObj(x)) return out.push(`${at}: not an object`);
      if (!str(x.id) || !SLUG.test(x.id)) out.push(`${at}.id: lowercase letters, digits and dashes`);
      else if (DERIVED_FACT_IDS.includes(x.id)) out.push(`${at}.id: "${x.id}" is made from "documents"; pick another id`);
      else if (ids.has(x.id)) out.push(`${at}.id: duplicate "${x.id}"`);
      else ids.add(x.id);
      if (x.kind === "other" || !FACT_KINDS.includes(x.kind)) out.push(`${at}.kind: "${x.kind}" is not one of ${FACT_KINDS.join(", ")}`);
      if (!str(x.label_en) || !str(x.label_hi)) out.push(`${at}: label_en and label_hi are both needed`);
      if (!str(x.value_en)) out.push(`${at}.value_en: missing`);
      if (x.num !== undefined && x.num !== null && typeof x.num !== "number") out.push(`${at}.num: must be a number`);
      if (x.num != null && x.kind === "fee" && !inRange(x.num, 5_000)) out.push(`${at}.num: fee must be a whole number from 0 to 5,000`);
      if (x.num != null && x.kind === "vacancies" && !inRange(x.num, 200_000)) out.push(`${at}.num: vacancies must be a whole number from 0 to 200,000`);
      src(at, x.source_url);
    });
  }

  const tables = f.tables ?? [];
  if (!Array.isArray(tables)) out.push("tables: must be an array");
  else {
    const ids = new Set();
    tables.forEach((t, i) => {
      const at = `tables[${i}]`;
      if (!isObj(t)) return out.push(`${at}: not an object`);
      if (!str(t.id) || !SLUG.test(t.id)) out.push(`${at}.id: lowercase letters, digits and dashes`);
      else if (ids.has(t.id)) out.push(`${at}.id: duplicate "${t.id}"`);
      else ids.add(t.id);
      if (!str(t.title_en) || !str(t.title_hi)) out.push(`${at}: title_en and title_hi are both needed`);
      if (!Array.isArray(t.head_en) || !Array.isArray(t.head_hi) || !t.head_en.length || t.head_en.length !== t.head_hi.length || ![...t.head_en, ...t.head_hi].every(str)) out.push(`${at}: head_en and head_hi must be lists of text of the same length`);
      if (!Array.isArray(t.rows) || !t.rows.length) out.push(`${at}.rows: need at least one row`);
      else
        t.rows.forEach((r, j) => {
          if (!Array.isArray(r) || r.length !== t.head_en?.length) out.push(`${at}.rows[${j}]: ${Array.isArray(r) ? r.length : "not a list"} cells, head has ${t.head_en?.length}`);
          else if (!r.every((x) => typeof x === "number" || typeof x === "string")) out.push(`${at}.rows[${j}]: cells are text or numbers`);
        });
      if (t.note_en !== undefined && t.note_en !== null && (!str(t.note_en) || !str(t.note_hi))) out.push(`${at}: note_en and note_hi go together`);
      src(at, t.source_url);
    });
  }

  const pattern = f.pattern ?? [];
  if (!Array.isArray(pattern)) out.push("pattern: must be an array");
  else
    pattern.forEach((p, i) => {
      const at = `pattern[${i}]`;
      if (!isObj(p)) return out.push(`${at}: not an object`);
      if (!str(p.title_en) || !str(p.title_hi)) out.push(`${at}: title_en and title_hi are both needed`);
      if (!Array.isArray(p.rows) || !p.rows.length) out.push(`${at}.rows: need at least one row`);
      else
        p.rows.forEach((r, j) => {
          if (!str(r?.section_en) || !str(r?.section_hi)) out.push(`${at}.rows[${j}]: section_en and section_hi are both needed`);
          if (r?.questions !== undefined && (!isInt(r.questions) || r.questions < 0)) out.push(`${at}.rows[${j}].questions: whole number`);
          if (typeof r?.marks !== "number" || r.marks < 0) out.push(`${at}.rows[${j}].marks: number`);
          if (r?.minutes !== undefined && r.minutes !== null && !isInt(r.minutes)) out.push(`${at}.rows[${j}].minutes: whole number or null`);
        });
      if (p.minutes !== undefined && p.minutes !== null && !isInt(p.minutes)) out.push(`${at}.minutes: whole number or null`);
      const ne = p.notes_en ?? [];
      const nh = p.notes_hi ?? [];
      if (!Array.isArray(ne) || !Array.isArray(nh) || ne.length !== nh.length || ![...ne, ...nh].every(str)) out.push(`${at}: notes_en and notes_hi must be lists of text of the same length`);
      src(at, p.source_url);
    });

  if (f.syllabus !== null && f.syllabus !== undefined && !isObj(f.syllabus)) out.push("syllabus: must be null or an object");
  return out;
}

// ---------- building records ----------

const slugOf = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);

/** Compiles the Format v1 glossary rules once. */
export function glossaryRules(glossary) {
  return {
    glossary,
    labelRules: glossary.labelRules.map((r) => ({ re: new RegExp(r.match, "i"), kind: r.kind })),
    tierRules: glossary.tierRules.map((r) => ({ re: new RegExp(r.match, "i"), tier: r.tier })),
  };
}

const defaultGlossary = glossaryRules(glossary);

/** Kind and tier of a date: the file's own `kind` / `tier` when given, else the same label rules as import-facts.mjs. */
export function dateKind(g, d) {
  const label = d.label_en;
  let kind = d.kind;
  if (!kind) {
    const l = label.toLowerCase();
    if (/submission of (the )?online|dates? for (the )?(online )?(submission|application)/.test(l)) kind = "apply-start";
    else if (/receipt of (the )?online/.test(l)) kind = "apply-end";
    else if (/fee payment/.test(l)) kind = "fee-end";
    else if (/correction/.test(l)) kind = "correction";
    else kind = g.labelRules.find((r) => r.re.test(label))?.kind ?? "other";
  }
  const tier = d.tier ?? g.tierRules.find((r) => r.re.test(label))?.tier ?? undefined;
  return { kind, tier };
}

function dateLabel(g, kind, tier, d) {
  if (kind === "exam" && tier === "interview") return bi("Interview", "साक्षात्कार");
  const base = g.glossary.dateKinds[kind];
  const t = tier ? g.glossary.tiers[tier] : undefined;
  if (kind === "other" || !base) return bi(d.label_en, d.label_hi);
  return t ? { en: `${t.en} ${base.en.toLowerCase()}`, hi: `${t.hi} ${base.hi}` } : base;
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function reviewChange(old, incoming) {
  if (incoming.kind === "vacancies" && Number.isFinite(old.num) && Number.isFinite(incoming.num)
    && 2 * Math.abs(incoming.num - old.num) >= Math.abs(old.num) && incoming.num !== old.num) {
    return { old_value: old.num, new_value: incoming.num, reason: "vacancies_changed_by_50_percent" };
  }
  for (const field of ["start", "end"]) {
    const previous = old[field] ?? (field === "end" ? old.start : undefined);
    const next = incoming[field] ?? (field === "end" ? incoming.start : undefined);
    const days = Math.abs(Date.parse(previous?.slice(0, 10)) - Date.parse(next?.slice(0, 10))) / 86_400_000;
    if (days >= 60) return { old_value: previous, new_value: next, reason: `${field}_changed_by_60_days` };
  }
  return null;
}

export function resolve(old, incoming, equal, sourceType = incoming.verified ? "official" : "competitor") {
  if (equal) return incoming.verified && !old.verified ? "confirm" : "same";
  if (old.verified && sourceType === "official" && reviewChange(old, incoming)) return "hold";
  return sourceType === "official" && (!old.verified || incoming.verified) ? "replace" : "keep";
}

/** The mutable report of one merge. */
export const newReport = () => ({ added: { dates: 0, facts: 0, notices: 0, tables: 0, pattern: 0 }, confirmed: 0, replaced: 0, tentative: 0, same: 0, conflicts: [], skipped: [], reviewHolds: [] });

/**
 * Merges one validated cycle object into `base`, a cycle record (a new skeleton or the existing one).
 * A held proposal leaves the stored cycle untouched and returns a review task in the report.
 */
export function mergeCycle(base, f, g = defaultGlossary, today = istToday()) {
  const cy = structuredClone(base);
  const report = newReport();
  const id = cy.id;
  const board = boardOf(cy.exam) ?? "ssc";
  const before = JSON.stringify(cy);
  const official = f.source_type === "official";

  const c = f.cycle;
  if (!cy.lead && c.lead_en) cy.lead = bi(c.lead_en, c.lead_hi);

  // Declared sources by URL: documents and notices of this file.
  const declared = new Map();
  for (const d of f.documents ?? []) declared.set(norm(d.pdf_url), { title: bi(d.pdf_title, d.pdf_title_hi), url: cleanUrl(d.pdf_url), date: d.pdf_date, prefix: "P" });
  for (const n of f.notices ?? []) if (!declared.has(norm(n.url))) declared.set(norm(n.url), { title: bi(n.title_en, n.title_hi), url: cleanUrl(n.url), date: n.date, prefix: "A" });

  /** The source id for a declared URL: an existing source with the same URL is reused. */
  const sourceFor = (url) => {
    const d = declared.get(norm(url));
    let key = Object.keys(cy.sources).find((k) => norm(cy.sources[k].url) === norm(url));
    if (!key) {
      let n = 1;
      while (cy.sources[`${d.prefix}${n}`]) n++;
      key = `${d.prefix}${n}`;
      cy.sources[key] = { title: d.title, url: d.url, date: d.date, official, ...(official ? {} : { site: hostOf(url).replace(/^www\./, "") }) };
    }
    const s = cy.sources[key];
    return { id: key, verified: official && s.official && VERIFIED_SITE[board].test(s.url) };
  };

  const addHold = (old, incoming) => {
    report.reviewHolds.push({
      type: "review_hold",
      payload: {
        record_id: id,
        field: incoming.id,
        ...reviewChange(old, incoming),
        expires_at: new Date(Date.now() + 48 * 3600_000).toISOString(),
      },
    });
  };

  /** Puts `rec` (with `verified` and `source`) into `list` by id, following the merge rules. `place` is where a new one goes. */
  const put = (list, rec, label, equal, place) => {
    const old = list.find((x) => x.id === rec.id);
    if (!old) {
      if (place) place(list, rec);
      else list.push(rec);
      if (!rec.verified) report.tentative++;
      return "add";
    }
    const eq = equal(old, rec);
    const act = resolve(old, rec, eq, f.source_type);
    if (act === "hold") addHold(old, rec);
    if (act === "same") report.same++;
    else if (act === "confirm") {
      Object.assign(old, { verified: true, source: rec.source });
      report.confirmed++;
    } else {
      // A record can carry none of value/start/rows (a date with only `raw`); JSON.stringify(undefined) is undefined.
      const show = (x) => String(JSON.stringify(x.value ?? x.start ?? x.rows ?? x.raw ?? x.label ?? null)).slice(0, 60);
      const o = show(old);
      const n = show(rec);
      report.conflicts.push(`${label}: ${act === "hold" ? "held" : act === "keep" ? "kept" : "replaced"} ${o} (${old.verified ? "verified" : "tentative"}), incoming ${n} (${rec.verified ? "verified" : "tentative"})`);
      if (act === "replace") {
        const keep = old.id;
        for (const k of Object.keys(old)) delete old[k];
        Object.assign(old, rec, { id: keep });
        report.replaced++;
      }
    }
    return act;
  };

  // ---- documents: dates and facts ----
  const seenDate = new Map();
  for (const d of f.documents ?? []) {
    const s = sourceFor(d.pdf_url);
    const v = s.verified;
    const tag = `${id}`;

    for (const x of d.dates ?? []) {
      if (!x.start) {
        report.skipped.push(`${tag}: date without a value: ${x.label_en}`);
        continue;
      }
      const { kind, tier } = dateKind(g, x);
      const base = `${id}.${kind === "other" ? `other-${slugOf(x.label_en)}` : kind}${tier ? `-${tier}` : ""}`;
      const n = (seenDate.get(base) ?? 0) + 1;
      seenDate.set(base, n);
      const did = n > 1 ? `${base}-${n}` : base;
      const rec = { id: did, kind, label: dateLabel(g, kind, tier, x), start: x.start, ...(x.end && x.end !== x.start ? { end: x.end } : {}), ...(tier ? { tier } : {}), verified: v, source: s.id };
      // A hand-written file may use another id for the first date of this kind and tier; match it by kind and tier.
      if (n === 1 && kind !== "other" && !cy.dates.some((o) => o.id === did)) {
        const alt = cy.dates.find((o) => o.kind === kind && (o.tier ?? undefined) === tier);
        if (alt) rec.id = alt.id;
      }
      // Older cycles can store their deadline as the end of the application window.
      if (kind === "apply-end" && !cy.dates.some((old) => old.id === rec.id)) {
        const window = cy.dates.find((old) => old.kind === "apply-start" && old.tier === tier && old.end && old.verified);
        if (window) {
          const deadline = rec.end ?? rec.start;
          if (window.end === deadline) continue;
          report.conflicts.push(`${did}: existing verified application deadline ${window.end}, incoming ${deadline}`);
          if (!rec.verified) continue;
          const old = { start: window.end };
          const incoming = { ...rec, start: deadline, end: undefined };
          if (reviewChange(old, incoming)) {
            addHold(old, incoming);
            continue;
          }
        }
      }
      put(cy.dates, rec, `${did}`, (o, r) => o.start === r.start && o.end === r.end, (list, r) => {
        const at = list.findIndex((o) => o.start && o.start > r.start);
        list.splice(at < 0 ? list.length : at, 0, r);
      });
    }

    const fact = (fid, kind, label, value, extra = {}) => {
      const rec = { id: `${id}.${fid}`, kind, label, value, ...extra, verified: v, source: s.id };
      if (fid === "vacancies" && !cy.facts.some((old) => old.id === rec.id)) {
        const alternate = cy.facts.find((old) => old.id === `${id}.vacancies-total`);
        if (alternate) rec.id = alternate.id;
      }
      put(cy.facts, rec, rec.id, (o, r) => same(o.value, r.value) && o.num === r.num);
    };
    const total = d.vacancies?.total;
    if (isInt(total)) fact("vacancies", "vacancies", bi("Vacancies (tentative)", "रिक्तियाँ (अस्थायी)"), total.toLocaleString("en-US"), { num: total });
    else if (d.vacancies) report.skipped.push(`${tag}: vacancies: no total stated`);
    const a = d.age;
    if (a && isInt(a.min) && isInt(a.max)) {
      fact("age", "age", { en: `Age limit (as on ${dayEn(a.as_on)})`, hi: `आयु सीमा (${dayHi(a.as_on)} तक)` }, `${a.min}–${a.max}`);
      if (a.relaxation_note_en) fact("age-relaxation", "age", bi("Age relaxation", "आयु में छूट"), bi(a.relaxation_note_en));
    } else if (a && (a.min != null || a.max != null)) report.skipped.push(`${tag}: age: min, max or date missing`);
    const fe = d.fee;
    if (fe && isInt(fe.general)) {
      fact("fee", "fee", bi("Application fee", "आवेदन शुल्क"), `₹${fe.general}`, { num: fe.general });
      if (fe.exempt) fact("fee-exempt", "fee", bi("Fee exempt for", "इनके लिए शुल्क माफ़"), bi(fe.exempt));
    } else if (fe?.exempt) report.skipped.push(`${tag}: fee: exempt group given but no amount`);
    if (d.qualification_en) fact("qualification", "qualification", bi("Qualification", "योग्यता"), bi(d.qualification_en));
    const stages = (d.stages ?? []).filter((x) => x.name_en);
    if (stages.length) fact("stages", "stages", bi("Exam stages", "परीक्षा चरण"), bi(stages.map((x) => x.name_en).join(" → ")), { short: String(stages.length), shortLabel: bi("Stages", "चरण"), num: stages.length });
  }

  // ---- extra facts ----
  for (const x of f.extra_facts ?? []) {
    const s = sourceFor(x.source_url);
    const value = x.value_hi ? bi(x.value_en, x.value_hi) : x.value_en;
    const rec = { id: `${id}.${x.id}`, kind: x.kind, label: bi(x.label_en, x.label_hi), value, ...(typeof x.num === "number" ? { num: x.num } : {}), ...(x.group ? { group: x.group } : {}), verified: s.verified, source: s.id };
    put(cy.facts, rec, rec.id, (o, r) => same(o.value, r.value) && o.num === r.num);
  }

  // ---- tables (cut-offs, vacancy tables) ----
  for (const t of f.tables ?? []) {
    const s = sourceFor(t.source_url);
    const rec = {
      id: `${id}.${t.id}`, title: bi(t.title_en, t.title_hi), head: t.head_en.map((h, i) => bi(h, t.head_hi[i])), rows: t.rows,
      ...(t.note_en ? { note: bi(t.note_en, t.note_hi) } : {}), verified: s.verified, source: s.id,
    };
    put(cy.tables, rec, rec.id, (o, r) => same([o.title, o.head, o.rows], [r.title, r.head, r.rows]));
  }

  // ---- pattern: no id and no verified flag, so an existing table with the same title always stays ----
  for (const p of f.pattern ?? []) {
    const s = sourceFor(p.source_url);
    const rec = {
      title: bi(p.title_en, p.title_hi),
      rows: p.rows.map((r) => ({ section: bi(r.section_en, r.section_hi), ...(r.questions !== undefined ? { questions: r.questions } : {}), marks: r.marks, ...(r.minutes ? { minutes: r.minutes } : {}) })),
      ...(p.minutes ? { minutes: p.minutes } : {}),
      notes: (p.notes_en ?? []).map((n, i) => bi(n, p.notes_hi[i])),
      source: s.id,
    };
    const old = cy.pattern.find((o) => o.title.en === rec.title.en);
    if (!old) {
      cy.pattern.push(rec);
    } else if (same({ ...old, source: 0 }, { ...rec, source: 0 })) report.same++;
    else report.conflicts.push(`${id} pattern "${rec.title.en}": kept the existing table, incoming differs`);
  }

  // The site model reserves its public notice list for official sources. Competitor URLs can still supply facts.
  const noticesBefore = new Set(cy.notices.map((n) => n.id));
  for (const e of official ? f.notices ?? [] : []) {
    const url = cleanUrl(e.url);
    const s0 = Object.keys(cy.sources).find((k) => norm(cy.sources[k].url) === norm(url));
    if (s0 && cy.notices.some((n) => n.source === s0)) {
      report.same++;
      continue;
    }
    const clash = cy.notices.find((n) => noticesBefore.has(n.id) && n.date === e.date && n.type === e.type);
    if (clash) {
      report.conflicts.push(`${id} ${e.date} ${e.type}: kept notice "${clash.title.en}", skipped "${e.title_en}" (${url})`);
      continue;
    }
    const s = sourceFor(url);
    let nid = `${id}.notice-${s.id.toLowerCase()}`;
    for (let k = 2; cy.notices.some((n) => n.id === nid); k++) nid = `${id}.notice-${s.id.toLowerCase()}-${k}`;
    cy.notices.push({ id: nid, date: e.date, type: e.type, title: bi(e.title_en, e.title_hi), source: s.id });
    cy.notices.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)); // stable
    report.added.notices++;
  }

  // Counts of new records, from the ids that were not there before.
  const count = (list, prior) => list.filter((x) => !prior.has(x.id)).length;
  const was = JSON.parse(before);
  report.added.dates = count(cy.dates, new Set(was.dates.map((x) => x.id)));
  report.added.facts = count(cy.facts, new Set(was.facts.map((x) => x.id)));
  report.added.tables = count(cy.tables, new Set(was.tables.map((x) => x.id)));
  report.added.pattern = cy.pattern.length - was.pattern.length;

  if (report.reviewHolds.length) return { cycle: base, changed: false, status: "needs_review", report };

  // A discarded value must not leave an unused source or make an otherwise unchanged cycle look updated.
  const usedSources = new Set([...cy.dates, ...cy.facts, ...cy.tables, ...cy.pattern, ...cy.notices].map((item) => item.source));
  for (const key of Object.keys(cy.sources)) {
    if (!Object.hasOwn(base.sources, key) && !usedSources.has(key)) delete cy.sources[key];
  }
  for (const [section, populated] of Object.entries({
    dates: cy.dates.some((date) => date.start),
    vacancies: cy.facts.some((fact) => fact.kind === "vacancies" && !fact.section) || cy.tables.some((table) => table.id === `${id}.vacancies`),
    pattern: cy.pattern.length > 0,
    cutoffs: cy.tables.some((table) => /\.cut-?offs?$/.test(table.id)),
    notices: cy.notices.length > 0,
  })) {
    if (populated && cy.sectionState) delete cy.sectionState[section];
  }
  const changed = JSON.stringify(cy) !== before;
  if (changed) cy.updatedAt = today;
  return { cycle: cy, changed, report };
}

/** A new, empty cycle record for a validated object. */
export function skeleton(f, today = istToday()) {
  const c = f.cycle;
  return {
    version: VERSION, id: c.id, exam: c.exam, year: c.year, name: bi(c.name_en, c.name_hi),
    ...(c.lead_en ? { lead: bi(c.lead_en, c.lead_hi) } : {}),
    updatedAt: today, sources: {}, dates: [], facts: [], notices: [], tables: [], pattern: [],
  };
}

/** The exam record for exams.json from the file's `exam` block. */
export const examRecord = (e) => ({ id: e.id, body: boardOf(e.id) ?? "ssc", name: bi(e.name_en, e.name_hi), short: bi(e.short_en, e.short_hi), level: e.level });

async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

async function readOptionalJson(path) {
  try {
    return await readJson(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return null;
  }
}

/** Preview Format v1 files against the current site cycles or the synced data-repo reference. */
export async function run({ inbox = "cycles", content = "ref/content", today = istToday() } = {}) {
  const boards = new Map();
  for (const board of Object.keys(BOARDS)) {
    const exams = await readOptionalJson(join(content, board, "exams.json"));
    if (exams) boards.set(board, new Set(exams.exams.map(({ id }) => id)));
  }
  const legacyExams = boards.size ? null : await readJson(join(content, "exams.json"));
  const legacyIds = new Set(legacyExams?.exams.map(({ id }) => id));
  const entries = await readdir(inbox, { recursive: true });
  const files = entries.filter((path) => path.endsWith(".json")).sort();
  const report = { bad: [], conflicts: [], reviewHolds: [], cycles: {} };
  const proposals = [];
  const originals = new Map();
  for (const path of files) {
    try {
      proposals.push({ path, input: await readJson(join(inbox, path)) });
    } catch (error) {
      report.bad.push(`${path}: ${error.message}`);
    }
  }

  proposals.sort((a, b) => Number(!a.input?.exam) - Number(!b.input?.exam));
  for (const { path, input } of proposals) {
    const board = boardOf(input?.cycle?.exam);
    const knownExams = boards.get(board) ?? legacyIds;
    const errors = validate(input, knownExams);
    if (errors.length) {
      report.bad.push(...errors.map((error) => `${path}: ${error}`));
      continue;
    }

    const id = input.cycle.id;
    if (report.cycles[id]?.status === "needs_review") continue;
    const reference = boards.size ? join(content, board) : content;
    const base = report.cycles[id]?.cycle ?? await readOptionalJson(join(reference, "cycles", `${id}.json`)) ?? skeleton(input, today);
    if (!originals.has(id)) originals.set(id, base);
    const result = mergeCycle(base, input, defaultGlossary, today);
    if (result.status === "needs_review") result.cycle = originals.get(id);
    report.cycles[id] = result;
    if (input.exam) knownExams.add(input.exam.id);
    report.conflicts.push(...result.report.conflicts);
    report.reviewHolds.push(...result.report.reviewHolds);
  }
  return report;
}

export async function cli(args = process.argv.slice(2), defaults = {}) {
  const arg = (name) => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
  const report = await run({
    inbox: arg("--inbox") ?? defaults.inbox,
    content: arg("--content") ?? defaults.content,
  });
  for (const conflict of report.conflicts) console.log(`Conflict: ${conflict}`);
  for (const task of report.reviewHolds) console.log(JSON.stringify({ status: "needs_review", ...task }));
  for (const error of report.bad) console.error(error);
  console.log(`G1 preview: ${Object.keys(report.cycles).length} cycles, ${report.bad.length} errors, ${report.reviewHolds.length} review holds.`);
  if (report.bad.length || report.reviewHolds.length) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await cli();
