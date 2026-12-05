import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("./diff-result.mjs", import.meta.url));
const current = "ssc-demo-2099";
const fixture = (name) => fileURLToPath(new URL(`./fixtures/${name}.json`, import.meta.url));

function run(result, cycle = current) {
  return spawnSync(process.execPath, [cli, fixture(result), fixture(cycle)], { encoding: "utf8" });
}

test("groups each differing leaf once and matches reordered arrays by identity", () => {
  const { status, stdout, stderr } = run("ssc-demo-2099-result");
  assert.equal(status, 0);
  assert.equal(stderr, "");
  assert.equal(stdout.trimEnd(), `NEW
  notices[url="https://ssc.gov.in/demo/dv.pdf"].url = "https://ssc.gov.in/demo/dv.pdf"
  notices[url="https://ssc.gov.in/demo/dv.pdf"].type = "notice"
  notices[url="https://ssc.gov.in/demo/dv.pdf"].date = "2099-06-02"
  notices[url="https://ssc.gov.in/demo/dv.pdf"].title_en = "Document verification"
  notices[url="https://ssc.gov.in/demo/dv.pdf"].title_hi = "Document verification"
CHANGED
  documents[pdf_url="https://ssc.gov.in/demo/result.pdf"].pdf_title: "Result" -> "Tier I result"
  tables[id="cut-offs"].rows[0][1]: 80 -> 82
MISMATCH
  notices[url="https://ssc.gov.in/demo/result.pdf"].type: "notice" -> "result"
Summary: NEW 5, CHANGED 2, MISMATCH 1, total 8`);
});

test("reports a cycle identity mismatch on stderr and stops the comparison", () => {
  const { status, stdout, stderr } = run("ssc-demo-2098-result");
  assert.equal(status, 1);
  assert.equal(stdout, "");
  assert.match(stderr, /^Cycle identity mismatch/);
  assert.match(stderr, /cycle\.id: "ssc-demo-2099" -> "ssc-demo-2098"/);
  assert.match(stderr, /cycle\.year: 2099 -> 2098/);
  assert.match(stderr, /NEW 0, CHANGED 0, MISMATCH 2, total 2/);
});

for (const result of [current, "ssc-demo-2099-partial"]) {
  test(`reports no differences for ${result}`, () => {
    const { status, stdout, stderr } = run(result);
    assert.equal(status, 0);
    assert.equal(stderr, "");
    assert.match(stdout, /^No differences in the values supplied by the result\./);
    assert.match(stdout, /NEW 0, CHANGED 0, MISMATCH 0, total 0/);
  });
}

for (const [name, message] of [
  ["invalid", /Invalid JSON in Result file/],
  ["missing", /Cannot read Result file .*ENOENT/],
]) {
  test(`handles ${name} input with a readable error`, () => {
    const { status, stdout, stderr } = run(name);
    assert.equal(status, 1);
    assert.equal(stdout, "");
    assert.match(stderr, message);
    assert.doesNotMatch(stderr, /^\s+at\s/m);
  });
}
