#!/usr/bin/env node
// Check G1 scope against the PR merge base, including local edits and untracked files.
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";

export const MAX_BYTES = 300_000;
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const SYNC_REF = /^sync\/g1-[0-9a-f]{7,40}$/;
const SYNC_PATH = /^(?:AGENTS\.md|docs\/format\.md|\.github\/workflows\/(?:data-check|merge-fetch|import-bridge)\.yml|(?:checks|scripts)\/.+|ref\/content\/(?:boards\.json|(?:ssc|rrb|upsc|ibps|uppolice)\/(?:exams\.json|cycles\/[^/]+\.json)))$/;

const BOARD_REFERENCE = /^ref\/content\/([a-z][a-z0-9]*)\/(?:exams\.json|cycles\/[^/]+\.json)$/;

export function checkChanges(changes, read, { dir = "cycles", sync = false } = {}) {
  // A tools-only PR can add or update the diff tool without submitting cycle data.
  if (changes.every(({ status, path }) =>
    (status === "A" || status === "M") && path.startsWith("tools/diff-result/"),
  )) return [];

  const folder = dir.replace(/\/+$/, "");
  const problems = [];
  let registered;
  const isRegisteredReference = (path) => {
    const id = path.match(BOARD_REFERENCE)?.[1];
    if (!id) return false;
    if (!registered) {
      try {
        registered = new Set(JSON.parse(read("ref/content/boards.json")).map((board) => board.id));
      } catch {
        registered = new Set();
      }
    }
    return registered.has(id);
  };
  for (const { status, path } of changes) {
    // Allow documentation edits and updates to this scope checker on ordinary PRs.
    if (/^docs\/.+/.test(path)) continue;
    if (path === "checks/check-data-pr.mjs" && (status === "A" || status === "M")) continue;
    if (sync && (status === "A" || status === "M") && (SYNC_PATH.test(path) || isRegisteredReference(path))) continue;
    if (!path.startsWith(`${folder}/`) || !path.endsWith(".json")) {
      problems.push(`${path}: a data PR may only change JSON files under ${folder}/`);
      continue;
    }
    if (status !== "A" && status !== "M") {
      problems.push(`${path}: a data PR may only add or modify cycle files`);
      continue;
    }
    try {
      const text = read(path);
      if (Buffer.byteLength(text, "utf8") > MAX_BYTES) {
        problems.push(`${path}: exceeds ${MAX_BYTES / 1000} KB`);
        continue;
      }
      const data = JSON.parse(text);
      if (!data || typeof data !== "object" || Array.isArray(data)) {
        problems.push(`${path}: each file must hold one cycle object`);
        continue;
      }
      const id = data.cycle?.id;
      const name = basename(path, ".json");
      if (typeof id !== "string" || !SLUG.test(id)) problems.push(`${path}: needs a lowercase cycle.id`);
      else if (name !== id && !(name.startsWith(`${id}-`) && SLUG.test(name.slice(id.length + 1)))) {
        problems.push(`${path}: file name must be ${id}.json or ${id}-<part>.json`);
      }
    } catch (error) {
      problems.push(`${path}: ${error.message}`);
    }
  }
  return problems;
}

function isSyncBranch() {
  // Actions checks out a merge commit. Use the PR head only for same-repository PRs.
  if (process.env.GITHUB_EVENT_NAME === "pull_request") {
    const { pull_request: pr } = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
    return pr?.head?.repo?.full_name === process.env.GITHUB_REPOSITORY && SYNC_REF.test(pr?.head?.ref);
  }
  const branch = execFileSync("git", ["branch", "--show-current"], { encoding: "utf8" }).trim();
  return SYNC_REF.test(branch);
}

function gitChanges(base) {
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
  const mergeBase = git("merge-base", base, "HEAD").trim();
  const fields = git("diff", "--name-status", "--no-renames", "-z", mergeBase).split("\0");
  const changes = [];
  for (let i = 0; i + 1 < fields.length; i += 2) changes.push({ status: fields[i], path: fields[i + 1] });
  for (const path of git("ls-files", "--others", "--exclude-standard", "-z").split("\0").filter(Boolean)) {
    changes.push({ status: "A", path });
  }
  return changes;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (name) => process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined;
  const changes = gitChanges(arg("--base") ?? "origin/main");
  const problems = checkChanges(changes, (path) => {
    if (!lstatSync(path).isFile()) throw new Error("expected a regular file");
    return readFileSync(path, "utf8");
  }, { dir: arg("--dir"), sync: isSyncBranch() });
  for (const problem of problems) console.error(problem);
  if (problems.length) process.exitCode = 1;
  else console.log(`G1 scope: ${changes.length} changed files. Layout OK.`);
}
