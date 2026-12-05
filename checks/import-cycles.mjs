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
// This describes the fields consumed by Format v1, not the fields an input may contain.
const inputShape = {
  version: true, source_type: true, board_name_en: true,
  exam: { id: true, name_en: true, name_hi: true, short_en: true, short_hi: true, level: true },
  cycle: { id: true, exam: true, year: true, name_en: true, name_hi: true, lead_en: true, lead_hi: true },
  documents: [{
    cycle: true, pdf_url: true, pdf_title: true, pdf_title_hi: true, pdf_date: true,
    dates: [{ label_en: true, label_hi: true, start: true, end: true, kind: true, tier: true, page: true }],
    vacancies: { total: true, page: true },
    age: { min: true, max: true, as_on: true, relaxation_note_en: true, page: true },
    fee: { general: true, exempt: true, page: true },
    qualification_en: true, qualification_page: true, stages: [{ name_en: true, page: true }],
  }],
  notices: [{ date: true, type: true, title_en: true, title_hi: true, url: true }],
  extra_facts: [{ id: true, kind: true, label_en: true, label_hi: true, value_en: true, value_hi: true, num: true, group: true, source_url: true }],
  tables: [{ id: true, title_en: true, title_hi: true, head_en: true, head_hi: true, rows: true, note_en: true, note_hi: true, source_url: true }],
  pattern: [{
    title_en: true, title_hi: true, rows: [{ section_en: true, section_hi: true, questions: true, marks: true, minutes: true }],
    minutes: true, notes_en: true, notes_hi: true, source_url: true,
  }],
  syllabus: true,
};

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
    const cleaned = cleanUrl(url);
    if (!/^https?:\/\//.test(cleaned)) return null;
    const u = new URL(cleaned);
    return u.username || u.password ? null : u.hostname.toLowerCase();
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

export const boardPrefix = (id) => typeof id === "string" && SLUG.test(id) && id.includes("-")
  ? id.split("-")[0] : null;

export const nameKey = (name) => name.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, "");
const websiteKey = (host) => host?.replace(/^www\./, "");
export const matchesOfficialWebsite = (url, website) => {
  const host = hostOf(url);
  return !!host && websiteKey(host) === websiteKey(hostOf(website));
};

const verifiedUrl = (url, board, registration) => registration
  ? matchesOfficialWebsite(url, registration.website)
  : (VERIFIED_SITE[board]?.test(url) ?? false);

export function checkBoardRegistration(registry) {
  const usedNames = new Set(Object.values(BOARDS).map(({ name }) => nameKey(name)));
  usedNames.add(nameKey("Railway (RRB)"));
  usedNames.add(nameKey("रेलवे (RRB)"));
  usedNames.add(nameKey("यूपी पुलिस"));
  const usedHosts = new Set();
  const usedIds = new Set(Object.keys(BOARDS));
  if (!Array.isArray(registry)) throw new Error("Board registry must be an array");
  for (const board of registry) {
    if (!isObj(board) || !/^[a-z][a-z0-9]*$/.test(board.id) || usedIds.has(board.id)) {
      throw new Error("Board registry contains an invalid or duplicate board id");
    }
    const names = [board.name?.en, board.name?.hi].map((value) => str(value) ? nameKey(value) : "");
    if (names.some((name) => !name || usedNames.has(name))) {
      throw new Error(`${board.id}: missing name or duplicate board name`);
    }
    const host = str(board.website) && /^https?:\/\//.test(board.website) && hostOf(board.website);
    if (!host || !host.includes(".") || host.endsWith(".") || COMPETITOR_HOSTS.some((rule) => rule.test(host)) ||
        usedHosts.has(websiteKey(host)) || Object.values(VERIFIED_SITE).some((rule) => rule.test(`https://${websiteKey(host)}/`))) {
      throw new Error(`${board.id}: invalid, competitor or duplicate official website`);
    }
    usedIds.add(board.id);
    names.forEach((name) => usedNames.add(name));
    usedHosts.add(websiteKey(host));
  }
  return registry;
}

function allowedUrl(url, sourceType, board, registration, pending) {
  const host = hostOf(url);
  if (!host) return false;
  if (sourceType === "competitor") return COMPETITOR_HOSTS.some((rule) => rule.test(host));
  if (sourceType !== "official") return false;
  if (registration) return matchesOfficialWebsite(url, registration.website);
  if (pending) return !COMPETITOR_HOSTS.some((rule) => rule.test(host));
  return BOARDS[board]?.hosts.some((rule) => rule.test(host)) ?? false;
}

// ---------- validation ----------

/**
 * Every problem in one cycle object, as readable lines. Empty means the object can be imported.
 * `knownExams` is the set of exam ids in exams.json.
 */
export function validate(f, knownExams = new Set(), g = defaultGlossary) {
  return validateInput(f, knownExams, g).map(({ message }) => message);
}

const fieldPath = (location) => location.match(/[^.\[\]]+/g).map((part) => /^\d+$/.test(part) ? Number(part) : part);
const describe = (value) => typeof value === "string" ? value : JSON.stringify(value);

function validateInput(f, knownExams, g, { partial = false, noticeSources = new Map(), registration, pending = false } = {}) {
  const out = [];
  const issue = (location, message, dependent = false) => {
    out.push({ path: fieldPath(location), message: `${location}: ${message}`, dependent });
  };
  if (!isObj(f)) return [{ path: [], message: "not a JSON object" }];
  // The board comes from the exam id; it decides which hosts are official.
  const board = registration?.id ?? (pending ? boardPrefix(f.cycle?.exam) : null) ??
    boardOf(f.cycle?.exam) ?? boardOf(f.exam?.id) ?? "ssc";
  const recognized = (id) => boardOf(id) || ((registration || pending) && boardPrefix(id) === board);
  if (!SOURCE_TYPES.includes(f.source_type)) issue("source_type", 'expected "competitor" or "official"');
  const checkUrl = (at, url) => {
    if (!hostOf(url)) issue(`${at}`, `not a web URL`);
    else if (!allowedUrl(url, f.source_type, board, registration, pending)) issue(`${at}`, `host "${hostOf(url)}" is not allowed for ${f.source_type} (${board})`);
    else return true;
    return false;
  };
  const applicationDates = new Map();
  const collectApplicationDate = (date, { kind, tier }, path) => {
    if (kind !== "apply-start" && kind !== "apply-end") return;
    const window = applicationDates.get(tier) ?? { starts: [], ends: [] };
    if (kind === "apply-start") {
      window.starts.push(date.start);
      if (date.end) window.ends.push({ day: date.end, path: `${path}.end` });
    } else window.ends.push({ day: date.end ?? date.start, path });
    applicationDates.set(tier, window);
  };
  if (f.version !== VERSION) issue("version", `expected ${VERSION}, got ${JSON.stringify(f.version)}`);

  // exam
  let examId = null;
  if (f.exam !== null && f.exam !== undefined) {
    const e = f.exam;
    if (!isObj(e)) issue("exam", "must be null or an object");
    else {
      examId = e.id;
      if (!str(e.id) || !SLUG.test(e.id)) issue("exam.id", "lowercase letters, digits and dashes");
      else if (!recognized(e.id)) issue(`exam.id`, `exam.id "${describe(e.id)}" must start with a board: ${Object.keys(BOARDS).map((b) => `${b}-`).join(" or ")}`);
      for (const k of ["name_en", "name_hi", "short_en", "short_hi"]) if (!str(e[k])) issue(`exam.${k}`, `missing`);
      if (!LEVELS.includes(e.level)) issue(`exam.level`, `"${describe(e.level)}" is not one of ${LEVELS.join(", ")}`);
    }
  }

  // cycle
  const c = f.cycle;
  const docUrls = new Set();
  const noticeUrls = new Set();
  if (!isObj(c)) issue("cycle", "missing");
  else {
    if (!str(c.id) || !SLUG.test(c.id)) issue("cycle.id", "lowercase letters, digits and dashes");
    if (!str(c.exam) || !SLUG.test(c.exam)) issue("cycle.exam", "lowercase letters, digits and dashes");
    if (examId && c.exam !== examId) issue("exam.id", "must match cycle.exam");
    if (str(c.id) && str(c.exam) && !c.id.startsWith(`${describe(c.exam)}-`)) issue(`cycle.id`, `cycle.id must start with "${describe(c.exam)}-"`);
    if (str(c.exam) && SLUG.test(c.exam) && !recognized(c.exam)) issue(`cycle.exam`, `cycle.exam "${describe(c.exam)}" must start with a board: ${Object.keys(BOARDS).map((b) => `${b}-`).join(" or ")}`);
    if (!isInt(c.year) || c.year < 2000 || c.year > 2100) issue(`cycle.year`, `${JSON.stringify(c.year)} is not a year`);
    for (const k of ["name_en", "name_hi"]) if (!str(c[k])) issue(`cycle.${k}`, `missing`);
    for (const k of ["lead_en", "lead_hi"]) if (c[k] !== undefined && c[k] !== null && !str(c[k])) issue(`cycle.${k}`, `empty text`);
    if (!!c.lead_en !== !!c.lead_hi) issue(c.lead_en ? "cycle.lead_en" : "cycle.lead_hi", "both lead translations are required");
    if (str(c.exam) && !examId && !pending && !knownExams.has(c.exam)) issue("exam", `exam "${describe(c.exam)}" is not in exams.json, so the "exam" block must describe it (not null)`);
  }

  // Documents declare source pages and their extracted values.
  const docs = f.documents ?? [];
  if (!Array.isArray(docs)) issue("documents", "must be an array");
  else
    docs.forEach((d, i) => {
      const at = `documents[${i}]`;
      if (!isObj(d)) return issue(`${at}`, `not an object`);
      if (d.cycle !== undefined && isObj(c) && d.cycle !== c.id) issue(`${at}.cycle`, `${at}.cycle "${describe(d.cycle)}" is not cycle.id`);
      if (checkUrl(`${at}.pdf_url`, d.pdf_url) && (d.cycle === undefined || d.cycle === c?.id)) docUrls.add(norm(d.pdf_url));
      if (!(partial && d.pdf_title === undefined) && !str(d.pdf_title)) issue(`${at}.pdf_title`, `missing`);
      if (!(partial && d.pdf_date === undefined) && !isDay(d.pdf_date)) issue(`${at}.pdf_date`, `"${describe(d.pdf_date)}" is not YYYY-MM-DD`);
      if (d.pdf_title_hi != null && !str(d.pdf_title_hi)) issue(`${at}.pdf_title_hi`, "expected text");
      if (d.qualification_en != null && !str(d.qualification_en)) issue(`${at}.qualification_en`, "expected text");
      if (d.dates != null && !Array.isArray(d.dates)) issue(`${at}.dates`, `must be an array`);
      for (const [j, x] of (Array.isArray(d.dates) ? d.dates : []).entries()) {
        const w = `${at}.dates[${j}]`;
        if (!isObj(x)) {
          issue(`${w}`, `not an object`);
          continue;
        }
        if (!str(x.label_en)) issue(`${w}.label_en`, `missing`);
        else {
          const classification = dateKind(g, x);
          if (isDay(x.start) && (x.end == null || isDay(x.end))) collectApplicationDate(x, classification, w);
        }
        if (x.label_hi != null && !str(x.label_hi)) issue(`${w}.label_hi`, "expected text");
        if (x?.start !== null && x?.start !== undefined && !isDay(x.start)) issue(`${w}.start`, `"${describe(x.start)}" is not YYYY-MM-DD or null`);
        if (x?.end !== null && x?.end !== undefined && !isDay(x.end)) issue(`${w}.end`, `"${describe(x.end)}" is not YYYY-MM-DD or null`);
        if (x?.end && !x?.start) issue(`${w}.end`, `end without start`);
        if (isDay(x.start) && isDay(x.end) && x.end < x.start) issue(`${w}.end`, `ends before it starts`);
        if (x?.kind !== undefined && x.kind !== null && !DATE_KINDS.includes(x.kind)) issue(`${w}.kind`, `"${describe(x.kind)}" is not a date kind`);
        if (x?.tier !== undefined && x.tier !== null && (!str(x.tier) || !SLUG.test(x.tier))) issue(`${w}.tier`, `"${describe(x.tier)}" must be like tier-1`);
      }
      if (d.vacancies != null && !isObj(d.vacancies)) issue(`${at}.vacancies`, `must be an object or null`);
      const v = d.vacancies;
      if (v && v.total !== null && v.total !== undefined && !(inRange(v.total, 200_000))) issue(`${at}.vacancies.total`, `must be a whole number from 0 to 200,000, or null`);
      if (d.age != null && !isObj(d.age)) issue(`${at}.age`, `must be an object or null`);
      const a = d.age;
      if (isObj(a) && (a.min != null || a.max != null)) {
        if (!isInt(a.min) || !isInt(a.max) || a.min > a.max) issue(`${at}.age`, `min and max must be whole numbers, min <= max`);
        if (!isDay(a.as_on)) issue(`${at}.age.as_on`, `"${a.as_on}" is not YYYY-MM-DD`);
      }
      if (a?.relaxation_note_en != null && !str(a.relaxation_note_en)) issue(`${at}.age.relaxation_note_en`, "expected text");
      if (d.fee != null && !isObj(d.fee)) issue(`${at}.fee`, `must be an object or null`);
      const fee = d.fee;
      if (fee && fee.general !== null && fee.general !== undefined && !(inRange(fee.general, 5_000))) issue(`${at}.fee.general`, `must be a whole number from 0 to 5,000, or null`);
      if (fee?.exempt != null && !str(fee.exempt)) issue(`${at}.fee.exempt`, "expected text");
      if (d.stages != null && !Array.isArray(d.stages)) issue(`${at}.stages`, `must be an array`);
      for (const [j, s] of (Array.isArray(d.stages) ? d.stages : []).entries()) if (!str(s?.name_en)) issue(`${at}.stages[${j}].name_en`, `missing`);
    });

  // notices (the notices format of data/inbox/notices, without exam and year)
  const notices = f.notices ?? [];
  if (!Array.isArray(notices)) issue("notices", "must be an array");
  else
    notices.forEach((n, i) => {
      const at = `notices[${i}]`;
      if (!isObj(n)) return issue(`${at}`, `not an object`);
      if (!isDay(n.date)) issue(`${at}.date`, `"${describe(n.date)}" is not YYYY-MM-DD`);
      if (!NOTICE_TYPES.includes(n.type)) issue(`${at}.type`, `"${describe(n.type)}" is not one of ${NOTICE_TYPES.join(", ")}`);
      if (!str(n.title_en) || !str(n.title_hi)) issue(`${at}`, `title_en and title_hi are both needed`);
      if (checkUrl(`${at}.url`, n.url)) noticeUrls.add(norm(n.url));
    });

  // blocks that point at a source by URL: the URL must be declared as a document or a notice
  const declared = (u) => docUrls.has(norm(u)) || noticeUrls.has(norm(u)) || noticeSources.has(norm(u));
  const src = (at, url) => {
    if (checkUrl(`${at}.source_url`, url) && !declared(url)) {
      issue(`${at}.source_url`, "must be declared under documents or notices", true);
    }
  };

  const facts = f.extra_facts ?? [];
  if (!Array.isArray(facts)) issue("extra_facts", "must be an array");
  else {
    const ids = new Set();
    facts.forEach((x, i) => {
      const at = `extra_facts[${i}]`;
      if (!isObj(x)) return issue(`${at}`, `not an object`);
      if (!str(x.id) || !SLUG.test(x.id)) issue(`${at}.id`, `lowercase letters, digits and dashes`);
      else if (DERIVED_FACT_IDS.includes(x.id)) issue(`${at}.id`, `"${describe(x.id)}" is made from "documents"; pick another id`);
      else if (ids.has(x.id)) issue(`${at}.id`, `duplicate "${describe(x.id)}"`);
      else ids.add(x.id);
      if (!FACT_KINDS.includes(x.kind)) issue(`${at}.kind`, `"${describe(x.kind)}" is not one of ${FACT_KINDS.join(", ")}`);
      if (!str(x.label_en) || !str(x.label_hi)) issue(`${at}`, `label_en and label_hi are both needed`);
      if (!str(x.value_en)) issue(`${at}.value_en`, `missing`);
      if (x.value_hi != null && !str(x.value_hi)) issue(`${at}.value_hi`, "expected text");
      if (x.group != null && !str(x.group)) issue(`${at}.group`, "expected text");
      if (x.num !== undefined && x.num !== null && !Number.isFinite(x.num)) issue(`${at}.num`, `must be a number`);
      if (x.num != null && x.kind === "fee" && !inRange(x.num, 5_000)) issue(`${at}.num`, `fee must be a whole number from 0 to 5,000`);
      if (x.num != null && x.kind === "vacancies" && !inRange(x.num, 200_000)) issue(`${at}.num`, `vacancies must be a whole number from 0 to 200,000`);
      const date = dateFromFact(g, x);
      if (date?.start) collectApplicationDate(date, date, at);
      src(at, x.source_url);
    });
  }

  for (const [tier, { starts, ends }] of applicationDates) {
    const firstStart = starts.sort()[0];
    for (const { day, path } of ends) {
      if (firstStart && day < firstStart) {
        out.push({
          path: fieldPath(path),
          message: `application end precedes application start${tier ? ` (${tier})` : ""}`,
          dependent: true,
        });
      }
    }
  }

  const tables = f.tables ?? [];
  if (!Array.isArray(tables)) issue("tables", "must be an array");
  else {
    const ids = new Set();
    tables.forEach((t, i) => {
      const at = `tables[${i}]`;
      if (!isObj(t)) return issue(`${at}`, `not an object`);
      if (!str(t.id) || !SLUG.test(t.id)) issue(`${at}.id`, `lowercase letters, digits and dashes`);
      else if (ids.has(t.id)) issue(`${at}.id`, `duplicate "${t.id}"`);
      else ids.add(t.id);
      if (!str(t.title_en) || !str(t.title_hi)) issue(`${at}`, `title_en and title_hi are both needed`);
      if (!Array.isArray(t.head_en) || !Array.isArray(t.head_hi) || !t.head_en.length || t.head_en.length !== t.head_hi.length || ![...t.head_en, ...t.head_hi].every(str)) issue(`${at}`, `head_en and head_hi must be lists of text of the same length`);
      if (!Array.isArray(t.rows) || !t.rows.length) issue(`${at}.rows`, `need at least one row`);
      else
        t.rows.forEach((r, j) => {
          if (!Array.isArray(r) || r.length !== t.head_en?.length) issue(`${at}.rows[${j}]`, `${Array.isArray(r) ? r.length : "not a list"} cells, head has ${t.head_en?.length}`);
          else if (!r.every((x) => typeof x === "number" || typeof x === "string")) issue(`${at}.rows[${j}]`, `cells are text or numbers`);
        });
      if (t.note_en !== undefined && t.note_en !== null && (!str(t.note_en) || !str(t.note_hi))) issue(`${at}.note_en`, `note_en and note_hi go together`);
      src(at, t.source_url);
    });
  }

  const pattern = f.pattern ?? [];
  if (!Array.isArray(pattern)) issue("pattern", "must be an array");
  else
    pattern.forEach((p, i) => {
      const at = `pattern[${i}]`;
      if (!isObj(p)) return issue(`${at}`, `not an object`);
      if (!str(p.title_en) || !str(p.title_hi)) issue(`${at}`, `title_en and title_hi are both needed`);
      if (!Array.isArray(p.rows) || !p.rows.length) issue(`${at}.rows`, `need at least one row`);
      else
        p.rows.forEach((r, j) => {
          if (!str(r?.section_en) || !str(r?.section_hi)) issue(`${at}.rows[${j}]`, `section_en and section_hi are both needed`);
          if (r?.questions !== undefined && (!isInt(r.questions) || r.questions < 0)) issue(`${at}.rows[${j}].questions`, `whole number`);
          if (!Number.isFinite(r?.marks) || r.marks < 0) issue(`${at}.rows[${j}].marks`, `number`);
          if (r?.minutes !== undefined && r.minutes !== null && !isInt(r.minutes)) issue(`${at}.rows[${j}].minutes`, `whole number or null`);
        });
      if (p.minutes !== undefined && p.minutes !== null && !isInt(p.minutes)) issue(`${at}.minutes`, `whole number or null`);
      const ne = p.notes_en ?? [];
      const nh = p.notes_hi ?? [];
      if (!Array.isArray(ne) || !Array.isArray(nh) || ne.length !== nh.length || ![...ne, ...nh].every(str)) issue(`${at}.notes_en`, `notes_en and notes_hi must be lists of text of the same length`);
      src(at, p.source_url);
    });

  if (f.syllabus !== null && f.syllabus !== undefined && !isObj(f.syllabus)) issue("syllabus", "must be null or an object");
  return out;
}

// JSON Pointer preserves unusual keys and lets later mappers target a field precisely.
const pointer = (path) => "/" + path.map((key) => String(key).replaceAll("~", "~0").replaceAll("/", "~1")).join("/");
const get = (obj, path) => path.reduce((node, key) => node && Object.hasOwn(node, key) ? node[key] : undefined, obj);

function sourceAt(input, path) {
  for (let n = path.length; n >= 0; n--) {
    const node = get(input, path.slice(0, n));
    if (!isObj(node)) continue;
    if (Object.hasOwn(node, "source_url")) return node.source_url;
    if (n === 2 && path[0] === "documents") return node.pdf_url;
    if (n === 2 && path[0] === "notices") return node.url;
  }
  return null;
}

function addOther(cycle, entry) {
  const other = cycle.other ??= [];
  if (!other.some((old) => same(old, entry))) other.push(entry);
}

function prepare(input, knownExams, g, { registration, pending = false } = {}) {
  if (!isObj(input)) return { errors: ["not a JSON object"] };
  const f = structuredClone(input);
  const board = registration?.id ?? (pending ? boardPrefix(f.cycle?.exam) : boardOf(f.cycle?.exam));
  const other = [];
  // Notice claims require a valid date and titles. The URL can still cite
  // independently valid facts if notice metadata is malformed.
  const noticeSources = new Map();
  if (board && Array.isArray(input.notices)) {
    for (const n of input.notices) {
      if (!isObj(n) || !allowedUrl(n.url, input.source_type, board, registration, pending)) continue;
      const url = cleanUrl(n.url);
      noticeSources.set(norm(url), {
        title: bi(str(n.title_en) ? n.title_en : url, str(n.title_hi) ? n.title_hi : undefined),
        url, date: isDay(n.date) ? n.date : undefined, prefix: "A",
      });
    }
  }
  const originalIndexes = new WeakMap();
  const originalPath = (path) => {
    let node = f;
    return path.map((key) => {
      const original = originalIndexes.get(node)?.[key] ?? key;
      node = node?.[key];
      return original;
    });
  };
  const capture = (path, reason, invalid = false) => {
    const rawUrl = sourceAt(input, path);
    const source_url = hostOf(rawUrl) ? cleanUrl(rawUrl) : null;
    const sourced = board && allowedUrl(source_url, f.source_type, board, registration, pending);
    other.push({
      path: pointer(path),
      value: get(input, path) ?? null,
      source_url,
      verified: Boolean(!invalid && sourced && f.source_type === "official" && verifiedUrl(source_url, board, registration)),
      ...((reason || !sourced) && { reason: reason ?? "Missing or unrecognized source" }),
    });
  };
  const collectUnknown = (node, shape, path) => {
    if (shape === true) return;
    if (Array.isArray(shape)) {
      if (Array.isArray(node)) node.forEach((value, i) => collectUnknown(value, shape[0], [...path, i]));
    } else if (isObj(node)) {
      for (const key of Object.keys(node)) {
        const next = [...path, key];
        if (Object.hasOwn(shape, key)) collectUnknown(node[key], shape[key], next);
        else {
          capture(next);
          delete node[key];
        }
      }
    }
  };
  collectUnknown(f, inputShape, []);

  const remove = (path, reason) => {
    capture(originalPath(path), reason, true);
    const parent = get(f, path.slice(0, -1));
    const key = path.at(-1);
    if (Array.isArray(parent)) {
      if (!originalIndexes.has(parent)) originalIndexes.set(parent, parent.map((_, index) => index));
      originalIndexes.get(parent).splice(key, 1);
      parent.splice(key, 1);
    } else delete parent[key];
  };

  // Required parts of a record are quarantined together. Optional fields can
  // be removed independently, leaving their sibling values available to merge.
  const quarantinePath = ([block, index, field, part, nested]) => {
    const path = [block, index, field, part, nested].filter((key) => key !== undefined);
    if (block === "exam") return ["exam"];
    if (block === "cycle") return path;
    if (field === undefined) return path;
    if (block === "documents") {
      if (["pdf_url", "cycle"].includes(field)) return path.slice(0, 2);
      if (field === "dates" && part !== undefined && !["end", "label_hi", "tier"].includes(nested)) return path.slice(0, 4);
      if (field === "age" && (part === "as_on" || part === undefined) && isObj(f.documents[index].age)) {
        return ["min", "max", "as_on"].filter((key) => Object.hasOwn(f.documents[index].age, key)).map((key) => [...path.slice(0, 3), key]);
      }
      if (field === "stages" && part !== undefined) return path.slice(0, 4);
      return path;
    }
    if (block === "pattern" && field.startsWith("notes_")) {
      return ["notes_en", "notes_hi"].filter((key) => Object.hasOwn(f.pattern[index], key)).map((key) => [block, index, key]);
    }
    if ((block === "pattern" || block === "tables") && field === "rows" && part !== undefined) {
      return ["questions", "minutes"].includes(nested) ? path : path.slice(0, 4);
    }
    if (block === "tables" && field === "note_en") return [[block, index, "note_en"], ...(Object.hasOwn(f.tables[index], "note_hi") ? [[block, index, "note_hi"]] : [])];
    if (block === "extra_facts" && ["value_hi", "group"].includes(field)) return path;
    if (block === "extra_facts" && field === "num" && !["fee", "vacancies"].includes(f.extra_facts[index].kind)) return path;
    if (block === "pattern" && field === "minutes") return path;
    return path.slice(0, 2);
  };

  // Re-evaluate dependencies after pruning a record, so an invalid application
  // start or source declaration cannot contaminate a separate good field.
  for (;;) {
    const issues = validateInput(f, knownExams, g, { partial: true, noticeSources, registration, pending });
    const fatal = issues.filter(({ path: [block, field] }) =>
      !block || block === "version" || block === "source_type" ||
      (block === "cycle" && !["lead_en", "lead_hi"].includes(field)) ||
      (block === "exam" && !knownExams.has(f.cycle?.exam)));
    if (fatal.length) return { errors: fatal.map(({ message }) => message) };
    const issue = issues.find(({ dependent }) => !dependent) ?? issues[0];
    if (!issue) break;
    const target = quarantinePath(issue.path);
    for (const path of Array.isArray(target[0]) ? target : [target]) remove(path, issue.message);
  }

  // "Other" is an input classification, not a structured site field.
  for (let d = 0; d < (f.documents?.length ?? 0); d++) {
    const dates = f.documents[d].dates ?? [];
    for (let i = dates.length - 1; i >= 0; i--) {
      if (!dates[i].start || dateKind(g, dates[i]).kind === "other") {
        const path = ["documents", d, "dates", i];
        capture(originalPath(path), "Unmapped or undated document date");
        dates.splice(i, 1);
      }
    }
  }
  for (let i = (f.extra_facts?.length ?? 0) - 1; i >= 0; i--) {
    const fact = f.extra_facts[i];
    if (fact.kind === "other" && !dateFromFact(g, fact)) {
      const path = ["extra_facts", i];
      capture(originalPath(path), "Unmapped or unusable date fact", Boolean(classifyFactLabel(fact.label_en) || classifyFactLabel(fact.label_hi)));
      f.extra_facts.splice(i, 1);
    }
  }
  if (f.syllabus != null) capture(["syllabus"], "Syllabus requires a separate mapping");
  return { input: f, other, noticeSources, errors: [] };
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

// Match complete date labels. The document glossary's substring rules also match
// labels such as "cutoff marks" and "candidates appeared CBT" in extra_facts.
const FACT_DATE_LABELS = {
  notification: /^(?:notification(?: release)?|अधिसूचना(?: जारी)?)$/u,
  "apply-start": /^(?:apply start|(?:online )?(?:application|registration) (?:starts?|begins?|opening)|(?:ऑनलाइन )?(?:आवेदन|पंजीकरण) (?:शुरू|प्रारंभ|प्रारम्भ))$/u,
  "apply-end": /^(?:apply end|(?:online )?(?:application|registration) (?:ends?|closing|deadline|last date)|last date (?:to apply|for (?:online )?applications?)|(?:ऑनलाइन )?(?:आवेदन|पंजीकरण) की अंतिम तिथि)$/u,
  "fee-end": /^(?:fee (?:payment )?(?:end|deadline|last date)|last date (?:to pay (?:the )?fee|for fee payment)|शुल्क(?: भुगतान)? की अंतिम तिथि)$/u,
  correction: /^(?:(?:application )?correction(?: window)?|(?:आवेदन )?सुधार(?: विंडो)?)$/u,
  "city-slip": /^(?:(?:exam )?city (?:slip|intimation(?: slip)?)|(?:परीक्षा )?शहर (?:पर्ची|सूचना))$/u,
  "admit-card": /^(?:admit card(?: release)?|hall ticket(?: release)?|प्रवेश पत्र(?: जारी)?)$/u,
  exam: /^(?:exam(?:ination)?|re ?exam(?:ination)?|परीक्षा|पुनर्परीक्षा)$/u,
  "answer-key": /^(?:(?:provisional |tentative )?answer key(?: provisional| release)?|(?:अस्थायी |अनंतिम )?उत्तर कुंजी(?: जारी)?)$/u,
  "objection-end": /^(?:objection (?:window|end|deadline|last date)|last date for objections|आपत्ति (?:विंडो|की अंतिम तिथि))$/u,
  result: /^(?:(?:final |revised )?result(?: release)?|result date frta|(?:अंतिम |संशोधित )?परिणाम(?: जारी)?)$/u,
  "final-answer-key": /^(?:final answer key(?: release)?|अंतिम उत्तर कुंजी(?: जारी)?)$/u,
  marks: /^(?:(?:marks|scorecard)(?: release| last date)?|(?:अंक|स्कोरकार्ड)(?: जारी| की अंतिम तिथि)?)$/u,
  "document-verification": /^(?:document verification|dv|दस्तावेज़? सत्यापन)$/u,
};

const FACT_DATE_TIERS = [
  [/tier ?(?:ii|2)|टियर ?[2२]/u, "tier-2"],
  [/tier ?(?:i|1)|टियर ?[1१]/u, "tier-1"],
  [/paper ?(?:ii|2)|पेपर ?[2२]/u, "paper-2"],
  [/paper ?(?:i|1)|पेपर ?[1१]/u, "paper-1"],
  [/pet(?: pst)?|pst|पीईटी(?: पीएसटी)?/u, "pet"],
  [/skill test|typing test|कौशल परीक्षा|टाइपिंग टेस्ट/u, "skill-test"],
  [/cbt|सीबीटी/u, undefined],
];

function classifyFactLabel(label) {
  let text = label.normalize("NFC").toLowerCase().replace(/[\s-]+/g, " ").trim()
    .replace(/^date of /, "").replace(/ जारी होने की (?:तिथि|तारीख)$/u, " जारी");
  let tier;
  for (const [stage, name] of FACT_DATE_TIERS) {
    const edge = new RegExp(`^(?:${stage.source})(?: |$)| (?:${stage.source})$`, "u");
    if (!edge.test(text)) continue;
    tier = name;
    text = text.replace(edge, "").trim();
    if (!text || /^(?:dates?|तिथि|तारीख)$/u.test(text)) {
      return name?.startsWith("tier-") || name?.startsWith("paper-") ? null : { kind: "exam", tier };
    }
    break;
  }
  const withoutSuffix = text.replace(/(?: dates?| (?:की )?(?:तिथि|तारीख))$/u, "");
  const kind = Object.entries(FACT_DATE_LABELS).find(([, rule]) => rule.test(text) || rule.test(withoutSuffix))?.[0];
  return kind ? { kind, tier } : null;
}

const MONTH = "(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)";
const CLOCK = "(?: \\(\\d{1,2}(?::\\d{2})? [AP]M\\))?";
const DAY = `(?:\\d{4}-\\d{2}-\\d{2}|\\d{1,2} ${MONTH} \\d{4})`;
const DATE_TEXT = new RegExp(
  `^(?:(?<first>${DAY}|\\d{1,2}(?: ${MONTH})?)(?<firstClock>${CLOCK})\\s*[-–—]\\s*)?(?<last>${DAY})(?<clock>${CLOCK})(?<note>.*)$`, "i",
);

function calendarDay(text) {
  if (isDay(text)) return text;
  const [day, month, year] = text.split(" ");
  if (!month || !year) return null;
  const index = MONTHS_EN.findIndex((name) => name.toLowerCase() === month.slice(0, 3).toLowerCase());
  const iso = `${year}-${String(index + 1).padStart(2, "0")}-${day.padStart(2, "0")}`;
  return isDay(iso) ? iso : null;
}

function dateFromFact(g, fact) {
  if (fact.kind !== "other" || !str(fact.label_en) || !str(fact.label_hi) || !str(fact.value_en)) return null;
  const en = classifyFactLabel(fact.label_en);
  const hi = classifyFactLabel(fact.label_hi);
  if (en && hi && (en.kind !== hi.kind || en.tier && hi.tier && en.tier !== hi.tier)) return null;
  const kind = (en ?? hi)?.kind;
  if (!kind) return null;
  const tier = en?.tier ?? hi?.tier;
  const variant = /\b(?:final result|revised|re[- ]?exam|frta|(?:marks|scorecard) last date)\b/i.test(fact.label_en) ||
    /अंतिम परिणाम|संशोधित|पुनर्परीक्षा/u.test(fact.label_hi);
  const label = variant ? bi(fact.label_en, fact.label_hi) : dateLabel(g, kind, tier, fact);
  const value = fact.value_en.trim().replace(/\s+/g, " ");
  if (/\bconflict\b/i.test(value) || /^not[_ ]announced\b/i.test(value)) return null;

  const match = DATE_TEXT.exec(value);
  if (match) {
    const { first, firstClock, last, clock, note } = match.groups;
    const end = calendarDay(last);
    // Compact ranges share the month/year as printed (e.g. 18–19 Jan 2026).
    const shared = last.split(" ");
    const firstParts = first?.split(" ");
    const start = !first ? end : isDay(first) ? first
      : calendarDay(firstParts.concat(shared.slice(firstParts.length)).join(" "));
    if (!start || !end || end < start) return null;
    // Preserve complex values verbatim without turning qualifiers or lists into a date window.
    if (note && !/^(?: \(| onwards\b|,| and \d)/i.test(note)) return null;
    if (/^ and /i.test(note)) return { kind, tier, label, variant, raw: fact.value_en };
    return {
      kind, tier, label, variant, start,
      ...(end !== start ? { end } : {}),
      ...(firstClock ? { note: bi(fact.value_en, fact.value_hi) } : {}),
      ...(clock || note ? { endNote: bi((clock + note).trim().replace(/^,\s*/, "")) } : {}),
    };
  }

  // Dates in a non-ISO form can still be displayed as source text.
  if (new RegExp(`\\b${MONTH} \\d{4}\\b`, "i").test(value) ||
      /\d{1,2}\s+[\p{L}\p{M}]+\s+\d{4}|\d{1,2}[-/.]\d{1,2}[-/.]\d{4}|^\d+(?:[-–]\d+)? days? before\b/u.test(value)) {
    return { kind, tier, label, variant, raw: fact.value_en };
  }
  return null;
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
 * A held field keeps its previous value and emits a review task.
 */
export function mergeCycle(base, input, g = defaultGlossary, today = istToday()) {
  const prepared = prepare(input, new Set([base.exam]), g);
  if (prepared.errors.length) throw new Error(prepared.errors.join("\n"));
  return mergePrepared(base, prepared, g, today);
}

function mergePrepared(base, { input: f, other, noticeSources }, g, today, registration) {
  const cy = structuredClone(base);
  const report = newReport();
  const id = cy.id;
  const board = boardOf(cy.exam) ?? "ssc";
  const before = JSON.stringify(cy);
  const official = f.source_type === "official";
  for (const entry of other) addOther(cy, entry);

  const c = f.cycle;
  if (!cy.lead && c.lead_en) cy.lead = bi(c.lead_en, c.lead_hi);

  // Declared sources by URL: documents and notices of this file.
  const declared = new Map(noticeSources);
  for (const d of f.documents ?? []) declared.set(norm(d.pdf_url), { title: bi(d.pdf_title ?? cleanUrl(d.pdf_url), d.pdf_title_hi), url: cleanUrl(d.pdf_url), date: d.pdf_date, prefix: "P" });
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
    return { id: key, verified: official && s.official && verifiedUrl(s.url, board, registration) };
  };

  const addHold = (old, incoming) => {
    addOther(cy, {
      path: pointer(["review_hold", incoming.id]), value: incoming,
      source_url: cy.sources[incoming.source].url, verified: false,
      reason: "Review hold",
    });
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
    const occupied = (id) => [cy.dates, cy.facts, cy.tables, cy.notices].some((items) =>
      items !== list && items.some((item) => item.id === id));
    const preferred = rec.id;
    for (let suffix = 2; occupied(rec.id); suffix++) rec.id = `${preferred}-${suffix}`;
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

  const insertDate = (list, rec) => {
    const at = rec.start ? list.findIndex((old) => old.start && old.start > rec.start) : -1;
    list.splice(at < 0 ? list.length : at, 0, rec);
  };

  // Older cycles can store their deadline as the end of the application window.
  const keepsApplicationDeadline = (rec) => {
    if (rec.kind !== "apply-end" || cy.dates.some((old) => old.id === rec.id)) return false;
    const window = cy.dates.find((old) => old.kind === "apply-start" && old.tier === rec.tier && old.end && old.verified);
    if (!window) return false;
    const deadline = rec.end ?? rec.start;
    if (window.end === deadline) return true;
    report.conflicts.push(`${rec.id}: existing verified application deadline ${window.end}, incoming ${deadline ?? rec.raw}`);
    if (!rec.verified || !deadline) return true;
    const old = { start: window.end };
    const incoming = { ...rec, start: deadline, end: undefined };
    if (!reviewChange(old, incoming)) return false;
    addHold(old, incoming);
    return true;
  };

  // ---- documents: dates and facts ----
  const seenDate = new Map();
  for (const d of f.documents ?? []) {
    const s = sourceFor(d.pdf_url);
    const v = s.verified;
    const tag = `${id}`;

    for (const x of d.dates ?? []) {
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
      if (keepsApplicationDeadline(rec)) continue;
      put(cy.dates, rec, `${did}`, (o, r) => o.start === r.start && o.end === r.end, insertDate);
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
    }
    if (a?.relaxation_note_en) fact("age-relaxation", "age", bi("Age relaxation", "आयु में छूट"), bi(a.relaxation_note_en)); else if (a && (a.min != null || a.max != null)) report.skipped.push(`${tag}: age: min, max or date missing`);
    const fe = d.fee;
    if (fe && isInt(fe.general)) {
      fact("fee", "fee", bi("Application fee", "आवेदन शुल्क"), `₹${fe.general}`, { num: fe.general });
    }
    if (fe?.exempt) fact("fee-exempt", "fee", bi("Fee exempt for", "इनके लिए शुल्क माफ़"), bi(fe.exempt)); else if (fe?.exempt) report.skipped.push(`${tag}: fee: exempt group given but no amount`);
    if (d.qualification_en) fact("qualification", "qualification", bi("Qualification", "योग्यता"), bi(d.qualification_en));
    const stages = (d.stages ?? []).filter((x) => x.name_en);
    if (stages.length) fact("stages", "stages", bi("Exam stages", "परीक्षा चरण"), bi(stages.map((x) => x.name_en).join(" → ")), { short: String(stages.length), shortLabel: bi("Stages", "चरण"), num: stages.length });
  }

  // ---- extra facts ----
  for (const x of f.extra_facts ?? []) {
    if (x.kind === "other") {
      const mapped = dateFromFact(g, x);
      const { variant, ...date } = mapped;
      const { kind, tier } = date;
      const dateId = `${id}.date.${x.id}`;
      const compatible = (old) => old.kind === kind && (!tier || !old.tier || old.tier === tier);
      const equal = (old, incoming) => old.kind === incoming.kind && old.start === incoming.start &&
        old.end === incoming.end && old.raw === incoming.raw;
      const day = (iso) => iso?.slice(0, 10);
      const release = !["apply-end", "fee-end", "objection-end"].includes(kind);
      const covered = (old) => {
        if (!date.start || !old.start) return false;
        if (!release) {
          return day(old.end ?? old.start) === (date.end ?? date.start);
        }
        return day(old.start) === date.start && (!date.end || day(old.end) === date.end);
      };
      const existing = cy.dates.find((old) => old.id === dateId) ??
        cy.dates.find((old) => compatible(old) && (equal(old, date) || covered(old)));
      // A less precise incoming date cannot replace or confirm a published window.
      if (existing && existing.id !== dateId && !equal(existing, date)) continue;

      const sameSlot = (old) => old.kind === kind && old.tier === tier;
      const slot = cy.dates.find((old) => sameSlot(old) && (old.start || old.raw || old.note));
      const pending = cy.dates.find((old) => sameSlot(old) && !old.start && !old.raw && !old.note);
      const old = existing ?? (variant ? undefined : slot);
      if (old?.start && !date.start) {
        report.conflicts.push(`${dateId}: kept dated entry ${old.start}, incoming ${date.raw}`);
        continue;
      }
      const s = sourceFor(x.source_url);
      const rec = { ...date, id: old?.id ?? (!variant && pending ? pending.id : dateId), verified: s.verified, source: s.id };
      // Keep a published stage when the incoming label omits it.
      if (old?.tier && !tier) rec.tier = old.tier;
      if (!rec.tier) delete rec.tier;
      if (keepsApplicationDeadline(rec)) continue;
      if (!old && !variant && pending) {
        cy.dates.splice(cy.dates.indexOf(pending), 1);
        insertDate(cy.dates, rec);
        if (!rec.verified) report.tentative++;
      } else put(cy.dates, rec, dateId, equal, insertDate);
      continue;
    }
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

  // ---- pattern: use the existing title identity and hold differing versions ----
  for (const p of f.pattern ?? []) {
    const s = sourceFor(p.source_url);
    const rec = {
      title: bi(p.title_en, p.title_hi),
      rows: p.rows.map((r) => ({ section: bi(r.section_en, r.section_hi), ...(r.questions !== undefined ? { questions: r.questions } : {}), marks: r.marks, ...(r.minutes ? { minutes: r.minutes } : {}) })),
      ...(p.minutes ? { minutes: p.minutes } : {}),
      notes: (p.notes_en ?? []).map((n, i) => bi(n, p.notes_hi[i])),
      source: s.id, verified: s.verified,
    };
    const old = cy.pattern.find((o) => o.title.en === rec.title.en);
    if (!old) {
      cy.pattern.push(rec);
    } else if (same({ ...old, source: 0, verified: false }, { ...rec, source: 0, verified: false })) {
      if (rec.verified && !old.verified) {
        Object.assign(old, { verified: true, source: rec.source });
        report.confirmed++;
      } else report.same++;
    } else report.conflicts.push(`${id} pattern "${rec.title.en}": kept the existing table, incoming differs`);
  }

  // The site model reserves its public notice list for official sources. Competitor URLs can still supply facts.
  const noticesBefore = new Set(cy.notices.map((n) => n.id));
  for (const e of official ? f.notices ?? [] : []) {
    const url = cleanUrl(e.url);
    const s0 = Object.keys(cy.sources).find((k) => norm(cy.sources[k].url) === norm(url));
    if (s0 && !cy.sources[s0].official) {
      report.conflicts.push(`${id} notice: existing source ${url} is not official`);
      continue;
    }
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
    for (let k = 2; [cy.notices, cy.facts, cy.dates, cy.tables].some((items) => items.some((n) => n.id === nid)); k++) nid = `${id}.notice-${s.id.toLowerCase()}-${k}`;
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
export const examRecord = (e, board = boardOf(e.id) ?? "ssc") => ({ id: e.id, body: board, name: bi(e.name_en, e.name_hi), short: bi(e.short_en, e.short_hi), level: e.level });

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

/**
 * Preview Format v1 files against the current site cycles or the synced data-repo reference.
 * @param {{ inbox?: string, content?: string, today?: string, registry?: { id: string, name: { en: string, hi: string }, website: string }[] }} options
 */
export async function run({ inbox = "cycles", content = "ref/content", today = istToday(), registry } = {}) {
  const registrations = new Map(checkBoardRegistration(registry ?? await readOptionalJson(join(content, "boards.json")) ?? [])
    .map((board) => [board.id, board]));
  const boards = new Map();
  for (const board of [...Object.keys(BOARDS), ...registrations.keys()]) {
    const exams = await readOptionalJson(join(content, board, "exams.json"));
    if (exams) boards.set(board, new Set(exams.exams.map(({ id }) => id)));
  }
  const legacyExams = boards.size ? null : await readJson(join(content, "exams.json"));
  const legacyIds = new Set(legacyExams?.exams.map(({ id }) => id));
  const entries = await readdir(inbox, { recursive: true });
  const files = entries.filter((path) => path.endsWith(".json")).sort();
  /** @type {Record<string, ReturnType<typeof mergePrepared> & { isNew?: boolean, exam?: ReturnType<typeof examRecord> }>} */
  const cycles = {};
  const report = { bad: [], conflicts: [], skipped: [], reviewHolds: [], pendingBoards: [], cycles };
  const proposals = [];
  const originals = new Map();
  const newCycles = new Set();
  const exams = new Map();
  for (const path of files) {
    try {
      proposals.push({ path, input: await readJson(join(inbox, path)) });
    } catch (error) {
      report.bad.push(`${path}: ${error.message}`);
    }
  }

  proposals.sort((a, b) => Number(!a.input?.exam) - Number(!b.input?.exam));
  for (const { path, input } of proposals) {
    const prefix = boardPrefix(input?.cycle?.exam);
    const registration = registrations.get(prefix);
    const board = registration?.id ?? boardOf(input?.cycle?.exam) ?? prefix;
    const pending = Boolean(prefix && /^[a-z][a-z0-9]*$/.test(prefix) && !registration && !boardOf(input?.cycle?.exam));
    if (registration && !boards.has(board)) boards.set(board, new Set());
    const knownExams = boards.get(board) ?? (pending ? new Set() : legacyIds);
    if (input?.board_name_en !== undefined &&
        (!str(input.board_name_en) || !nameKey(input.board_name_en))) {
      report.bad.push(`${path}: board_name_en must be a non-empty board name`);
      continue;
    }
    if (registration && input.board_name_en && nameKey(input.board_name_en) !== nameKey(registration.name.en)) {
      report.bad.push(`${path}: board_name_en does not match the confirmed English name for ${board}`);
      continue;
    }
    const prepared = prepare(input, knownExams, defaultGlossary, { registration, pending });
    const { errors } = prepared;
    if (errors.length) {
      report.bad.push(...errors.map((error) => `${path}: ${error}`));
      continue;
    }

    if (pending) {
      report.pendingBoards.push({ board, path, input });
      continue;
    }

    const id = input.cycle.id;
    const reference = legacyExams && !registration ? content : join(content, board);
    let base = report.cycles[id]?.cycle;
    if (!base) {
      try {
        base = await readOptionalJson(join(reference, "cycles", `${id}.json`));
      } catch (error) {
        report.bad.push(`${path}: cannot read stored cycle: ${error.message}`);
        continue;
      }
      if (!base) {
        newCycles.add(id);
        base = skeleton(prepared.input, today);
      }
    }
    if (!originals.has(id)) originals.set(id, base);
    const result = mergePrepared(base, prepared, defaultGlossary, today, registration);
    result.changed = !same(result.cycle, originals.get(id));
    result.isNew = newCycles.has(id);
    if (prepared.input.exam && !knownExams.has(prepared.input.exam.id)) {
      exams.set(prepared.input.exam.id, examRecord(prepared.input.exam, board));
    }
    result.exam = exams.get(result.cycle.exam);
    report.cycles[id] = result;
    for (const item of prepared.other) {
      report.skipped.push(`${path} ${item.path}: ${item.reason ?? "Unmapped field"} (saved in other)`);
    }
    if (prepared.input.exam) knownExams.add(prepared.input.exam.id);
    report.conflicts.push(...result.report.conflicts);
    report.skipped.push(...result.report.skipped);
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
  for (const skipped of report.skipped) console.warn(skipped);
  for (const task of report.reviewHolds) console.log(JSON.stringify({ status: "needs_review", ...task }));
  for (const error of report.bad) console.error(error);
  for (const { board, path } of report.pendingBoards) console.log(`${path}: ${board} pending board confirmation`);
  console.log(`G1 preview: ${Object.keys(report.cycles).length} cycles, ${report.bad.length} errors, ${report.reviewHolds.length} review holds.`);
  if (report.bad.length && !Object.keys(report.cycles).length && !report.pendingBoards.length) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await cli();
