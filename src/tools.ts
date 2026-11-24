import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { getParts, getReports, getSubject, getTexts, listSubjectSlugs, pdfUrl, type Part, type Subject } from "./api.js";

const CHARACTER_LIMIT = 25_000;

enum ResponseFormat {
  MARKDOWN = "markdown",
  JSON = "json"
}
const formatField = z.enum(ResponseFormat).default(ResponseFormat.MARKDOWN).describe("'markdown' for readable text, 'json' for structured data");
const slugField = z.string().min(3).max(80).describe("Subject slug from plumi_list_subjects, e.g. 'edexcel-a-level-maths', 'aqa-a-level-economics'");

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

// ---- helpers ----

const clean = (s: string) => s.replace(/[-]/g, "").replace(/\s+/g, " ").trim();

function seriesLabel(subject: Subject, id: string): string {
  return subject.series.find((s) => s.id === id)?.label ?? id;
}
function paperName(subject: Subject, id: string): string {
  const p = subject.papers.find((x) => x.id === id);
  if (!p) return id;
  return p.title.toLowerCase().startsWith(p.name.toLowerCase()) ? p.title : `${p.name} (${p.title})`;
}
function topicTitles(subject: Subject, codes: string[]): string {
  return codes.map((c) => subject.topics.find((t) => t.code === c)?.title ?? c).join("; ");
}

/** Resolves a topic code, section code, ref or title fragment to the set of matching topic codes. */
function resolveTopics(subject: Subject, input: string): Set<string> {
  const q = input.trim().toLowerCase();
  const out = new Set<string>();
  for (const t of subject.topics) {
    if (t.code.toLowerCase() === q || t.ref?.toLowerCase() === q || t.section.toLowerCase() === q || t.slug === q || t.title.toLowerCase().includes(q)) {
      out.add(t.code);
    }
  }
  return out;
}

function matchesSitting(subject: Subject, part: Part, input: string): boolean {
  const q = input.trim().toLowerCase();
  const label = seriesLabel(subject, part.s).toLowerCase();
  return part.s.toLowerCase() === q || label === q || label.includes(q);
}

function matchesPaper(subject: Subject, part: Part, input: string): boolean {
  const q = input.trim().toLowerCase();
  const paper = subject.papers.find((p) => p.id === part.p);
  return part.p.toLowerCase() === q || (paper?.name.toLowerCase().includes(q) ?? false) || (paper?.title.toLowerCase().includes(q) ?? false);
}

function shuffle<T>(items: T[]): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function textResult(text: string) {
  return { content: [{ type: "text" as const, text }] };
}
function jsonResult(data: Record<string, unknown>) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }], structuredContent: data };
}

// ---- tools ----

export function registerPlumiTools(server: McpServer): void {
  server.registerTool(
    "plumi_list_subjects",
    {
      title: "List Plumi Subjects",
      description: `List the subject slugs available in Plumi's question bank (GCSE, IGCSE, A-Level, IAL and more, across AQA, Edexcel, OCR, WJEC, Eduqas and Cambridge).

Slugs look like '<board>-<level>-<subject>'. Use the slug in every other plumi_ tool.

Examples:
  - "What A-level economics specs does Plumi have?" -> query="economics a-level"
  - "Edexcel history" -> query="edexcel history"`,
      inputSchema: z.strictObject({
        query: z.string().max(100).optional().describe("Space-separated words that must all appear in the slug, e.g. 'edexcel a-level maths'. Omit to list everything."),
        response_format: formatField
      }),
      annotations: { title: "List Plumi Subjects", ...READ_ONLY }
    },
    async ({ query, response_format }, ctx) => {
      let subjects = await listSubjectSlugs(ctx.mcpReq.signal);
      if (query) {
        const words = query.toLowerCase().split(/\s+/).filter(Boolean).map((w) => w.replace(/\s/g, "-"));
        subjects = subjects.filter((s) => words.every((w) => s.slug.includes(w)));
      }
      if (response_format === ResponseFormat.JSON) return jsonResult({ total: subjects.length, subjects });
      if (!subjects.length) return textResult("No subjects matched. Try fewer words, e.g. 'maths' or 'history'.");
      return textResult([`# Plumi subjects (${subjects.length})`, ...subjects.map((s) => `- ${s.name} (\`${s.slug}\`)`)].join("\n"));
    }
  );

  server.registerTool(
    "plumi_get_subject",
    {
      title: "Get Plumi Subject Overview",
      description: `Get a subject's topic list (with codes and question counts), papers and exam sittings.

Use this before plumi_search_questions to learn the valid topic codes, paper names and sittings.

Examples:
  - "What topics does Edexcel A-level maths have?" -> slug="edexcel-a-level-maths"`,
      inputSchema: z.strictObject({ slug: slugField, response_format: formatField }),
      annotations: { title: "Get Plumi Subject Overview", ...READ_ONLY }
    },
    async ({ slug, response_format }, ctx) => {
      const s = await getSubject(slug, ctx.mcpReq.signal);
      if (response_format === ResponseFormat.JSON) {
        return jsonResult({
          slug: s.slug,
          board: s.board,
          level: s.level,
          subject: s.subject,
          question_count: s.count,
          first_year: s.firstYear,
          last_year: s.lastYear,
          note: s.note ?? null,
          papers: s.papers.map((p) => ({ id: p.id, name: p.name, title: p.title })),
          sittings: s.series.map((x) => ({ id: x.id, label: x.label })),
          topics: s.topics.map((t) => ({ code: t.code, title: t.title, section: t.section, question_count: t.count }))
        });
      }
      const lines = [
        `# ${s.board} ${s.level} ${s.subject} (\`${s.slug}\`)`,
        `${s.count} questions, ${s.firstYear} to ${s.lastYear}. Specs: ${s.specs.join(", ")}`,
        ...(s.note ? [`Note: ${s.note}`] : []),
        "",
        "## Papers",
        ...s.papers.map((p) => `- ${p.name} (${p.title})`),
        "",
        "## Sittings",
        s.series.map((x) => x.label).join(", "),
        "",
        "## Topics"
      ];
      for (const sec of s.sections) {
        lines.push(`### ${sec.code} ${sec.title}`);
        for (const t of s.topics.filter((x) => x.section === sec.code)) lines.push(`- \`${t.code}\` ${t.title} (${t.count})`);
      }
      return textResult(lines.join("\n"));
    }
  );

  server.registerTool(
    "plumi_search_questions",
    {
      title: "Search Plumi Questions",
      description: `Search and filter a subject's past-paper questions. Returns question IDs with paper, sitting, marks, topics and a text preview. Use plumi_get_question to read one in full with its mark scheme.

All filters are optional and combine with AND. Use sort="random" to build a practice set.

Examples:
  - "10 random surds questions" -> slug="edexcel-a-level-maths", topic="surds", sort="random", limit=10
  - "6+ mark integration questions from 2023" -> topic="integration", sitting="2023", min_marks=6
  - "Questions mentioning elasticity" -> keyword="elasticity" (searches full question and mark scheme text)`,
      inputSchema: z.strictObject({
        slug: slugField,
        topic: z.string().max(100).optional().describe("Topic code ('P2.8'), section code ('P.2'), or title fragment ('integration')"),
        paper: z.string().max(60).optional().describe("Paper id or name fragment, e.g. 'Pure 1', '9MA0-01'"),
        sitting: z.string().max(40).optional().describe("Year or sitting, e.g. '2023', 'June 2019', 'JUN19'"),
        min_marks: z.number().int().min(0).max(200).optional().describe("Minimum marks for the question"),
        max_marks: z.number().int().min(0).max(200).optional().describe("Maximum marks for the question"),
        keyword: z.string().min(2).max(100).optional().describe("Case-insensitive text to find in the full question and mark scheme text"),
        sort: z.enum(["newest", "oldest", "most_marks", "fewest_marks", "random"]).default("newest").describe("Result order"),
        limit: z.number().int().min(1).max(50).default(10).describe("Maximum questions to return"),
        offset: z.number().int().min(0).default(0).describe("Questions to skip, for pagination (ignored for random)"),
        response_format: formatField
      }),
      annotations: { title: "Search Plumi Questions", ...READ_ONLY }
    },
    async (args, ctx) => {
      const { slug, topic, paper, sitting, min_marks, max_marks, keyword, sort, limit, offset, response_format } = args;
      const signal = ctx.mcpReq.signal;
      const [subject, parts] = await Promise.all([getSubject(slug, signal), getParts(slug, signal)]);

      let topicCodes: Set<string> | undefined;
      if (topic) {
        topicCodes = resolveTopics(subject, topic);
        if (!topicCodes.size) {
          throw new Error(`No topic matched '${topic}' in ${slug}. Call plumi_get_subject to see valid topic codes and titles.`);
        }
      }

      let hits = parts.filter(
        (p) =>
          (!topicCodes || p.t.some((c) => topicCodes!.has(c))) &&
          (!paper || matchesPaper(subject, p, paper)) &&
          (!sitting || matchesSitting(subject, p, sitting)) &&
          (min_marks === undefined || p.m >= min_marks) &&
          (max_marks === undefined || p.m <= max_marks)
      );

      if (keyword) {
        const texts = await getTexts(slug, signal);
        const k = keyword.toLowerCase();
        hits = hits.filter((p) => texts[p.id]?.toLowerCase().includes(k));
      }

      const seriesRank = new Map(subject.series.map((s, i) => [s.id, i]));
      const byDate = (a: Part, b: Part) => (seriesRank.get(a.s) ?? 999) - (seriesRank.get(b.s) ?? 999) || a.p.localeCompare(b.p) || a.id.localeCompare(b.id, undefined, { numeric: true });
      if (sort === "newest") hits.sort(byDate);
      else if (sort === "oldest") hits.sort((a, b) => byDate(b, a));
      else if (sort === "most_marks") hits.sort((a, b) => b.m - a.m || byDate(a, b));
      else if (sort === "fewest_marks") hits.sort((a, b) => a.m - b.m || byDate(a, b));
      else hits = shuffle(hits);

      const total = hits.length;
      const start = sort === "random" ? 0 : offset;
      let page = hits.slice(start, start + limit);

      const render = (items: Part[]) => {
        const next = start + items.length;
        const hasMore = sort !== "random" && total > next;
        const rows = items.map((p) => ({
          id: p.id,
          paper: paperName(subject, p.p),
          sitting: seriesLabel(subject, p.s),
          question: p.l,
          marks: p.m,
          topics: topicTitles(subject, p.t),
          has_mark_scheme: !!p.ms,
          has_examiner_report: !!p.er,
          preview: clean(p.x)
        }));
        if (response_format === ResponseFormat.JSON) {
          return jsonResult({ total, count: rows.length, offset: start, questions: rows, has_more: hasMore, ...(hasMore ? { next_offset: next } : {}) });
        }
        if (!rows.length) return textResult("No questions matched those filters. Loosen a filter, or check topic and paper names with plumi_get_subject.");
        const lines = [`# ${total} matching questions (showing ${rows.length}${sort === "random" ? ", random" : `, from ${start}`})`, ""];
        for (const r of rows) {
          lines.push(`## \`${r.id}\`: ${r.sitting}, ${r.paper}, Q${r.question} (${r.marks} marks)`);
          lines.push(`Topics: ${r.topics}${r.has_mark_scheme ? " | mark scheme" : ""}${r.has_examiner_report ? " | examiner report" : ""}`);
          lines.push(`> ${r.preview}`, "");
        }
        if (hasMore) lines.push(`More results: call again with offset=${next}.`);
        return textResult(lines.join("\n"));
      };

      let result = render(page);
      const length = () => result.content[0].text.length;
      while (page.length > 1 && length() > CHARACTER_LIMIT) {
        page = page.slice(0, Math.ceil(page.length / 2));
        result = render(page);
      }
      return result;
    }
  );

  server.registerTool(
    "plumi_get_question",
    {
      title: "Get Plumi Question",
      description: `Read one past-paper question in full: question text with the mark scheme text, and optionally the examiner's report. Also returns the whole-paper PDF links (question paper, mark scheme, examiner's report) when Plumi has them.

Text is OCR from the exam PDFs, so symbols and diagrams may be garbled. Diagrams are not included; open the PDF for those. Get IDs from plumi_search_questions.

Examples:
  - "Show me 9ma0-01-jun25-03 with the examiner's report" -> id="9ma0-01-jun25-03", include_report=true`,
      inputSchema: z.strictObject({
        slug: slugField,
        id: z.string().min(5).max(80).describe("Question id from plumi_search_questions, e.g. '9ma0-01-jun25-03'"),
        include_report: z.boolean().default(false).describe("Also include the examiner's report commentary for this question, when available"),
        response_format: formatField
      }),
      annotations: { title: "Get Plumi Question", ...READ_ONLY }
    },
    async ({ slug, id, include_report, response_format }, ctx) => {
      const signal = ctx.mcpReq.signal;
      const [subject, parts, texts] = await Promise.all([getSubject(slug, signal), getParts(slug, signal), getTexts(slug, signal)]);
      const part = parts.find((p) => p.id === id.toLowerCase());
      if (!part) throw new Error(`No question '${id}' in ${slug}. Use plumi_search_questions to find valid ids.`);

      const report = include_report && part.er ? ((await getReports(slug, signal))[part.id] ?? null) : null;
      const whole = subject.wholes[`${part.p}-${part.s}`];
      const links = whole ? { question_paper: whole.qp ? pdfUrl(whole.qp) : null, mark_scheme: whole.ms ? pdfUrl(whole.ms) : null, examiner_report: whole.er ? pdfUrl(whole.er) : null } : null;
      const body = clean(texts[part.id] ?? part.x);

      if (response_format === ResponseFormat.JSON) {
        return jsonResult({ id: part.id, paper: paperName(subject, part.p), sitting: seriesLabel(subject, part.s), question: part.l, marks: part.m, topics: topicTitles(subject, part.t), text_with_mark_scheme: body, examiner_report: report, paper_pdfs: links });
      }
      const lines = [
        `# \`${part.id}\`: ${seriesLabel(subject, part.s)}, ${paperName(subject, part.p)}, Q${part.l} (${part.m} marks)`,
        `Topics: ${topicTitles(subject, part.t)}`,
        "",
        "## Question and mark scheme text (OCR)",
        body
      ];
      if (include_report) lines.push("", "## Examiner's report", report ? clean(report) : "No examiner's report for this question.");
      if (links) lines.push("", "## Whole-paper PDFs", ...Object.entries(links).filter(([, v]) => v).map(([k, v]) => `- ${k.replace("_", " ")}: ${v}`));
      let text = lines.join("\n");
      if (text.length > CHARACTER_LIMIT) text = `${text.slice(0, CHARACTER_LIMIT)}\n\n[Truncated at ${CHARACTER_LIMIT} characters. Use response_format='json' or the PDF links for the full text.]`;
      return textResult(text);
    }
  );

  server.registerTool(
    "plumi_get_paper_pdfs",
    {
      title: "Get Plumi Whole-Paper PDFs",
      description: `Get the whole-paper PDF links (question paper, mark scheme, examiner's report) for a paper and sitting. Use this to open full past papers, including diagrams that the text tools cannot show.

Examples:
  - "Edexcel Pure 1 June 2023 paper" -> slug="edexcel-a-level-maths", paper="9MA0-01", sitting="JUN23"
  - "All 2022 papers for AQA economics" -> sitting="2022" (paper optional)`,
      inputSchema: z.strictObject({
        slug: slugField,
        paper: z.string().max(60).optional().describe("Paper id or name fragment, e.g. '9MA0-01' or 'Pure 1'. Omit for all papers."),
        sitting: z.string().max(40).optional().describe("Year or sitting, e.g. '2023', 'JUN23', 'June 2023'. Omit for all sittings."),
        response_format: formatField
      }),
      annotations: { title: "Get Plumi Whole-Paper PDFs", ...READ_ONLY }
    },
    async ({ slug, paper, sitting, response_format }, ctx) => {
      const subject = await getSubject(slug, ctx.mcpReq.signal);
      const rows = Object.entries(subject.wholes)
        .map(([key, w]) => {
          const i = key.lastIndexOf("-");
          return { paperId: key.slice(0, i), seriesId: key.slice(i + 1), w };
        })
        .filter(({ paperId, seriesId }) => {
          const stub = { p: paperId, s: seriesId } as Part;
          return (!paper || matchesPaper(subject, stub, paper)) && (!sitting || matchesSitting(subject, stub, sitting));
        })
        .map(({ paperId, seriesId, w }) => ({
          paper: paperName(subject, paperId),
          sitting: seriesLabel(subject, seriesId),
          question_paper: w.qp ? pdfUrl(w.qp) : null,
          mark_scheme: w.ms ? pdfUrl(w.ms) : null,
          examiner_report: w.er ? pdfUrl(w.er) : null
        }));
      if (response_format === ResponseFormat.JSON) return jsonResult({ count: rows.length, papers: rows });
      if (!rows.length) return textResult("No whole-paper PDFs matched. Check paper and sitting names with plumi_get_subject.");
      const lines = [`# ${rows.length} papers`];
      for (const r of rows.slice(0, 40)) {
        lines.push(`## ${r.sitting}, ${r.paper}`);
        for (const [k, v] of [["Question paper", r.question_paper], ["Mark scheme", r.mark_scheme], ["Examiner's report", r.examiner_report]] as const) if (v) lines.push(`- ${k}: ${v}`);
      }
      if (rows.length > 40) lines.push("", `${rows.length - 40} more not shown. Narrow with paper or sitting.`);
      return textResult(lines.join("\n"));
    }
  );
}
