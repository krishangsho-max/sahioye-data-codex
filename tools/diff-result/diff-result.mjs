import { readFile } from "node:fs/promises";

const arrayRules = new Map([
  ["documents", { identity: "pdf_url", keys: ["cycle", "pdf_date"] }],
  ["documents[].dates", { identity: "label_en", keys: ["kind", "tier"] }],
  ["documents[].stages", { identity: "name_en" }],
  ["notices", { identity: "url", keys: ["type", "date"] }],
  ["extra_facts", { identity: "id", keys: ["kind", "group"] }],
  ["tables", { identity: "id" }],
  ["pattern", { identity: "title_en" }],
  ["pattern[].rows", { identity: "section_en" }],
  ["syllabus.tiers", { identity: "title_en" }],
  ["syllabus.tiers[].subjects", { identity: "name_en" }],
]);
const cycleKeys = ["id", "exam", "year"];
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isText = (value) => typeof value === "string" && value.trim() !== "";
const show = (value) => JSON.stringify(value);

function fieldPath(path, key) {
  if (/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(key)) return path ? `${path}.${key}` : key;
  return `${path}[${show(key)}]`;
}

async function readCycle(path, role) {
  let contents;
  let data;
  try {
    contents = await readFile(path, "utf8");
  } catch (error) {
    throw new Error(`Cannot read ${role} file ${show(path)}: ${error.message}`);
  }
  try {
    data = JSON.parse(contents);
  } catch (error) {
    throw new Error(`Invalid JSON in ${role} file ${show(path)}: ${error.message}`);
  }
  if (data?.version !== 1 || !isObject(data.cycle) || !isText(data.cycle.id)
    || !isText(data.cycle.exam) || !Number.isInteger(data.cycle.year)) {
    throw new Error(`${role} file ${show(path)} must be a Format v1 cycle with cycle.id, cycle.exam and cycle.year`);
  }
  if (isObject(data.exam) && data.exam.id !== data.cycle.exam) {
    throw new Error(`Cycle identity mismatch in ${role} file ${show(path)}: exam.id ${show(data.exam.id)} disagrees with cycle.exam ${show(data.cycle.exam)}`);
  }
  return data;
}

function arrayItems(result, current, rule) {
  const identity = (item) => {
    const value = item?.[rule?.identity];
    return isText(value) ? value : undefined;
  };
  const matches = new Map();
  for (const item of current) {
    const value = identity(item);
    if (value === undefined) continue;
    if (!matches.has(value)) matches.set(value, []);
    matches.get(value).push(item);
  }
  const seen = new Map();
  return result.map((item, index) => {
    const value = identity(item);
    if (value === undefined) {
      const old = current[index];
      return { item, old: identity(old) === undefined ? old : undefined, suffix: `[${index}]` };
    }
    const occurrence = (seen.get(value) ?? 0) + 1;
    seen.set(value, occurrence);
    const old = matches.get(value)?.[occurrence - 1];
    const suffix = `[${rule.identity}=${show(value)}${occurrence > 1 ? `#${occurrence}` : ""}]`;
    return { item, old, suffix, keys: rule.keys };
  });
}

function compare(result, current, report, path = "", schema = "", category = "CHANGED", keys = []) {
  if (Array.isArray(result) && result.length) {
    for (const { item, old, suffix, keys } of arrayItems(result, Array.isArray(current) ? current : [], arrayRules.get(schema))) {
      compare(item, old, report, path + suffix, schema + "[]", category, keys);
    }
    return;
  }

  if (isObject(result) && Object.keys(result).length) {
    for (const [key, value] of Object.entries(result)) {
      const old = isObject(current) && Object.hasOwn(current, key) ? current[key] : undefined;
      compare(value, old, report, fieldPath(path, key), fieldPath(schema, key),
        keys.includes(key) ? "MISMATCH" : category);
    }
    return;
  }

  // Empty containers carry no child values when the current container is the same type.
  if (result === current || (Array.isArray(result) && Array.isArray(current))
    || (isObject(result) && isObject(current))) return;

  if (current === undefined) report.NEW.push(`${path} = ${show(result)}`);
  else report[category].push(`${path}: ${show(current)} -> ${show(result)}`);
}

function printReport(report, write) {
  let total = 0;
  for (const [category, lines] of Object.entries(report)) {
    total += lines.length;
    if (lines.length) write([category, ...lines.map((line) => `  ${line}`)].join("\n"));
  }
  if (!total) write("No differences in the values supplied by the result.");
  write(`Summary: NEW ${report.NEW.length}, CHANGED ${report.CHANGED.length}, MISMATCH ${report.MISMATCH.length}, total ${total}`);
}

async function main(args) {
  if (args.length !== 2) {
    throw new Error("Usage: node tools/diff-result/diff-result.mjs <result-file.json> <current-cycle-file.json>");
  }
  const result = await readCycle(args[0], "Result");
  const current = await readCycle(args[1], "Current cycle");
  const report = { NEW: [], CHANGED: [], MISMATCH: [] };
  for (const key of cycleKeys) {
    compare(result.cycle[key], current.cycle[key], report, `cycle.${key}`, "", "MISMATCH");
  }
  if (report.MISMATCH.length) {
    console.error("Cycle identity mismatch. Choose files for the same cycle.");
    printReport(report, console.error);
    return 1;
  }
  compare(result, current, report);
  printReport(report, console.log);
  return 0;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
