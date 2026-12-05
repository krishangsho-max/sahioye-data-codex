# Compare a Sahi result with the current cycle

Download the Sahi result and save the current Format v1 cycle JSON locally. From
the repository root, pass the result first. The tool reads both files offline
and prints only the differences and their counts.

```sh
node tools/diff-result/diff-result.mjs <result-file.json> <current-cycle-file.json>
```

For example, use the bundled fixtures to try the comparison.

```sh
node tools/diff-result/diff-result.mjs tools/diff-result/fixtures/ssc-demo-2099-result.json tools/diff-result/fixtures/ssc-demo-2099.json
```

## Reading the report

- **NEW** means the result supplies a value at a path missing from the current
  cycle. Each supplied leaf in a new array item gets its own line.
- **CHANGED** means a value at a shared path differs. The report shows the path
  and values in current → result order.
- **MISMATCH** means the files disagree on `cycle.id`, `cycle.exam`, or
  `cycle.year`, or a matched item disagrees on a key field listed below.
  Both sides must supply the key field for an item mismatch. Resolve mismatches
  before applying the result.

Only supplied paths are compared. Explicit `null` is a supplied value. Empty
objects and arrays contribute no child paths. An empty container is reported
as a value if its path is missing or the current value has a different type.

## Array matching

Identity fields use exact string matches within their array. Repeated identities
pair in occurrence order. A supplied identity without a match starts a new item.
Items without an identity pair by zero-based position when the current item at
that position also has no identity. Table rows, cells, and other arrays without
a listed identity match by position.

| Array | Identity | Other key fields |
| --- | --- | --- |
| `documents` | `pdf_url` | `pdf_date`, `cycle` |
| `documents[].dates` | `label_en` | `kind`, `tier` |
| `documents[].stages` | `name_en` | |
| `notices` | `url` | `type`, `date` |
| `extra_facts` | `id` | `kind`, `group` |
| `tables` | `id` | |
| `pattern`, `syllabus.tiers` | `title_en` | |
| `pattern[].rows` | `section_en` | |
| `syllabus.tiers[].subjects` | `name_en` | |

## Exit codes

- **0** means the comparison completed, including reports with differences or
  item-level mismatches. If every supplied value matches, the tool says so.
- **1** means wrong arguments, unreadable files, invalid JSON, missing Format v1
  identity metadata, or a cycle identity conflict. A supplied exam object must
  agree with its file's `cycle.exam`. Conflicting cycles produce the identity
  differences on stderr and stop before comparing their data.

Run the fixture tests from the repository root with
`node --test tools/diff-result/diff-result.test.mjs`.
