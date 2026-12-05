# Cycle file format v1

A data PR adds or edits JSON under `cycles/`. Each file contains one cycle object and is named
`<cycle-id>.json` or `<cycle-id>-<part>.json` for a partial update. SSC, RRB, UPSC, IBPS and UP Police use this format.
A partial update carries the cycle metadata and just the blocks it supplies. Omitted values leave existing data in place.

## Fields

| Field | Meaning |
| --- | --- |
| `version` | Must be `1`. |
| `source_type` | Required on the cycle file. Use `competitor` or `official`. |
| `board_name_en` | Optional English display name for a new board. Supply it on the first submission when known. |
| `exam` | `null` for a known exam, or its id, EN/HI names and short names, and level. |
| `cycle` | Id, exam id, year, EN/HI names, and optional EN/HI lead. The exam id identifies the board. |
| `documents[]` | Source documents or pages with `pdf_url`, `pdf_title`, optional `pdf_title_hi`, and `pdf_date`. Dates, vacancy total, age, fee, qualification and stages use the existing document fields. |
| `notices[]` | Date, type, EN/HI titles and URL. In a competitor file these can declare a source for other blocks. The site notice list uses official links. |
| `extra_facts[]` | Id, kind, EN/HI labels, EN value, optional HI value, number and group, and `source_url`. |
| `tables[]` | Id, EN/HI titles and column labels, rows, optional EN/HI notes, and `source_url`. |
| `pattern[]` | EN/HI titles, rows with EN/HI section names, marks, optional question counts and minutes, EN/HI notes, and `source_url`. |
| `syllabus` | An object or null. The cycle preview leaves syllabus data to its separate mapping. |

Every `source_url` must be declared by a document or notice in the same file. Use HTTP(S) URLs.
Allowed subdomains depend on the board. Each URL must match the allowlist for the file's `source_type`.

| Source type | Allowed domains |
| --- | --- |
| Competitor | `sarkariresult.com`, `sarkariresults.org.in`, `testbook.com` |
| Official, SSC | `ssc.gov.in`, `nic.in` |
| Official, RRB | `rrb*.gov.in`, `indianrailways.gov.in`, `nic.in` |
| Official, UPSC | `upsc.gov.in`, `upsconline.nic.in` |
| Official, IBPS | `ibps.in`, `ibpsreg.ibps.in` (apply portal) |
| Official, UP Police | `uppbpb.gov.in`, `upprpb.in` and `apply.upprpb.in` (apply links only) |

For `upsc-cse`, use `kind: "exam"` and `tier: "interview"` for interview dates.
List descriptive Mains papers as pattern rows with marks and omit `questions` when the source
provides no fixed count. Record qualifying-paper treatment in the bilingual pattern notes.
For vacancy splits, use `kind: "vacancies"` and groups of the form `service: <service>`
or `post: <post>`. Keep the overall vacancy total ungrouped.

For `ibps-po`, use `kind: "exam"` and `tier: "interview"` for interview dates.
Record the non-qualifying Personality Test in `stages`.
List the Mains descriptive paper as a pattern row with `questions: 2` and `marks: 25`.
Use `kind: "vacancies"` and groups of the form `bank: <bank>` for bank-wise splits.
Keep the overall vacancy total ungrouped.
IBPS never releases an answer key, so omit answer-key and objection dates.
Only official `ibps.in` sources can verify records. Use `ibpsreg.ibps.in` for apply links.
Result and scorecard links can expire after their display window.

For `uppolice-constable`, the stages described in issue #69 are the written exam, document
verification and Physical Standard Test (DV/PST), Physical Efficiency Test (PET), medical
examination and final merit. Omit an interview stage. Record DV/PST and PET in `stages` and
treat PET as qualifying only.

The study describes a written pattern of 150 questions, 300 marks and 120 minutes with no
negative marking. Omit subject-wise `questions` where the notice provides no count.
Use `kind: "vacancies"` and groups of the form `post: <post>` for post-wise splits.
Keep the overall vacancy total ungrouped. Record provisional and final answer keys and
the objection window when supplied. Treat result and scorecard links as windowed links
that expire.

The study details in issue #69 are unverified. Check them against the official notification
before adding the first cycle. Only official `uppbpb.gov.in` sources can verify records.
Use `upprpb.in` and `apply.upprpb.in` only for apply links.

## New board submissions

Use a new lowercase board prefix of letters and digits in the exam and cycle ids. Keep it consistent across
submissions. Include the `exam` object when introducing an exam. The dry run reports unknown boards as pending.
The site importer's `--write` saves the original submissions under `data/pending-boards/<board>/`. This folder is
outside the public build. An import PR can carry these drafts alongside updates for existing boards.

Harsh reviews the pending board's name and official website. Run the confirmation in a site checkout containing
the queued submissions. Use `--name-en` only when the English name was omitted.

```sh
node scripts/import-cycles.mjs --confirm-board <board> --name-hi '<Hindi name>' --website '<official website URL>'
```

Confirmation checks the names and website against existing boards, replays the queued inputs through the normal
importer, and removes the drafts after saving the accepted data. If the name or website is already registered,
review the incoming ids and submit them with the existing board prefix. A new board's official source URL must match
its confirmed hostname, with or without `www.`. Competitor data stays unverified. After the data changes pass normal
review and deploy, the board appears in the homepage filters and its cycle pages are available. Sync the G1 checks
and reference data with `node scripts/data-repos.mjs sync` for data repositories using the separate G1 gate.

## Format v1 validator rules

The importer enforces these rules in [`checks/import-cycles.mjs`](../checks/import-cycles.mjs).

- **Exam.** Use `exam: null` for an existing exam. An exam object requires non-blank strings for
  `name_en`, `name_hi`, `short_en`, and `short_hi`. Its `level` must be one of `10th`, `12th`,
  `graduate`, `diploma`, or `mixed`.
- **Documents.** Every `documents[]` entry requires a real publication date in `pdf_date`, as a
  `YYYY-MM-DD` string. Omitting the field or setting it to `null` fails validation.
- **Notices.** Every `notices[]` entry requires both `title_en` and `title_hi` as non-blank strings.
- **Extra facts.** Every `extra_facts[]` entry must use a `kind` from `FACT_KINDS` — `vacancies`,
  `fee`, `age`, `qualification`, `stages`, or `pay`. Unmapped labels stay unpublished until code supports them.
- **Tables.** Each table requires non-blank `title_en` and `title_hi`. The `head_en` and `head_hi`
  properties must be non-empty arrays of non-blank strings with the same number of columns.
  The `rows` array must contain at least one row. Each row is an array with one cell per column,
  in header order. Cells may be strings or numbers.

## G1 checks

- Dates use real ISO calendar days (`YYYY-MM-DD`). The application end must be on or after its start.
- Numeric fees are whole rupees from 0 through 5,000. Numeric vacancy counts are integers from 0 through 200,000.
- A value can be verified only when its source is official and matches the board's `siteRule` in
  `app/lib/data/model.ts`. Competitor values are tentative. A competitor disagreement is reported
  as a conflict, and the existing value stays, with a passing check.
- When an official proposal changes a verified vacancy count by at least 50% or a verified date by
  at least 60 days, the preview returns `needs_review`, preserves the published cycle, and emits a
  `review_hold` task for manual handoff. The check fails while a hold is required.
- Run `node checks/check-data-pr.mjs --base origin/main` and
  `node checks/import-cycles.mjs --dry --inbox cycles --content ref/content` in a data repo.
  In sahioye, `node scripts/import-cycles.mjs --dry --inbox <folder>` previews against the current site data.

A short synthetic example (made-up exam and URLs):

```json
{
  "version": 1,
  "source_type": "official",
  "exam": {
    "id": "ssc-demo",
    "name_en": "SSC Demo Exam",
    "name_hi": "SSC डेमो परीक्षा",
    "short_en": "Demo",
    "short_hi": "डेमो",
    "level": "graduate"
  },
  "cycle": {
    "id": "ssc-demo-2099",
    "exam": "ssc-demo",
    "year": 2099,
    "name_en": "SSC Demo Exam 2099",
    "name_hi": "SSC डेमो परीक्षा 2099"
  },
  "documents": [
    {
      "pdf_url": "https://ssc.gov.in/api/attachment/uploads/masterData/NoticeBoards/Notice_of_demo_2099.pdf",
      "pdf_title": "Demo Examination, 2099",
      "pdf_date": "2099-01-10",
      "dates": [
        { "label_en": "Dates for submission of online applications", "start": "2099-01-10", "end": "2099-02-09", "page": 1 },
        { "label_en": "Computer Based Examination", "start": "2099-05-04", "end": null, "kind": "exam", "tier": "tier-1", "page": 1 }
      ],
      "vacancies": { "total": 1200, "page": 2 },
      "age": { "min": 18, "max": 27, "as_on": "2099-08-01", "relaxation_note_en": "SC/ST: 5 years, OBC: 3 years", "page": 3 },
      "fee": { "general": 100, "exempt": "Women, SC, ST and ex-servicemen", "page": 4 },
      "qualification_en": "Bachelor's degree from a recognised university.",
      "qualification_page": 3,
      "stages": [{ "name_en": "Tier-I", "page": 5 }, { "name_en": "Tier-II", "page": 5 }]
    }
  ],
  "notices": [
    {
      "date": "2099-01-10",
      "type": "notice",
      "title_en": "Demo Examination notice",
      "title_hi": "डेमो परीक्षा सूचना",
      "url": "https://ssc.gov.in/api/attachment/uploads/masterData/NoticeBoards/Notice_of_demo_2099.pdf"
    }
  ],
  "extra_facts": [
    {
      "id": "pay-level",
      "kind": "pay",
      "label_en": "Pay level",
      "label_hi": "वेतन स्तर",
      "value_en": "Level-6 (Rs.35400-112400)",
      "source_url": "https://ssc.gov.in/api/attachment/uploads/masterData/NoticeBoards/Notice_of_demo_2099.pdf"
    }
  ],
  "tables": [],
  "pattern": [
    {
      "title_en": "Tier-I",
      "title_hi": "टियर-I",
      "rows": [{ "section_en": "General Awareness", "section_hi": "सामान्य जागरूकता", "questions": 25, "marks": 50 }],
      "minutes": 60,
      "notes_en": ["Negative marking: 0.50 per wrong answer"],
      "notes_hi": ["गलत उत्तर पर 0.50 अंक कटेंगे"],
      "source_url": "https://ssc.gov.in/api/attachment/uploads/masterData/NoticeBoards/Notice_of_demo_2099.pdf"
    }
  ],
  "syllabus": null
}
```
