# plumi-mcp-server

Read-only MCP server for the [Plumi](https://tryplumi.app/question-bank) GCSE and A-Level question bank (about 195k past-paper questions with mark schemes and examiner's reports). Local, stdio, no API key.

Plumi has no official API. This reads the static data its own website serves:
subject pages embed content hashes, and question data lives at `<bucket>/bank-data/<slug>/<kind>.<hash>.json`.
If Plumi changes its page format the server will say so in the error text. Requests are cached for 30 minutes and spaced 250 ms apart.

## Tools

| Tool | Use |
|---|---|
| `plumi_list_subjects` | Find subject slugs, e.g. `edexcel-a-level-maths` |
| `plumi_get_subject` | Topics (with codes), papers, sittings |
| `plumi_search_questions` | Filter by topic, paper, sitting, marks, keyword; sort or randomise for practice sets |
| `plumi_get_question` | One question in full: OCR text with mark scheme, optional examiner's report, PDF links |
| `plumi_get_paper_pdfs` | Whole-paper question paper, mark scheme and examiner's report PDFs |

Question text is OCR, so diagrams and some symbols are missing. Use the PDF links for those.

## Install

```bash
npm install && npm run build
claude mcp add --scope user plumi -- node "$PWD/dist/index.js"
```

## Verify

```bash
npm run build && npm run smoke   # hits live Plumi
```
