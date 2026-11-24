/**
 * Self-check: starts the built server over stdio, calls its tools against live Plumi, and exits non-zero on failure.
 * Run with: npm run build && npm run smoke
 */
import { strict as assert } from "node:assert";
import { Client } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const client = new Client({ name: "smoke-test", version: "1.0.0" });
await client.connect(new StdioClientTransport({ command: "node", args: ["dist/index.js"], env: { ...getDefaultEnvironment() } }));

const { tools } = await client.listTools();
assert.deepEqual(
  tools.map((t) => t.name).sort(),
  ["plumi_get_paper_pdfs", "plumi_get_question", "plumi_get_subject", "plumi_list_subjects", "plumi_search_questions"]
);

const call = async (name: string, args: Record<string, unknown>) => {
  const r = await client.callTool({ name, arguments: args });
  assert.ok(!r.isError, `${name} failed: ${JSON.stringify(r.content)}`);
  return r;
};

const subjects = (await call("plumi_list_subjects", { query: "edexcel a-level maths", response_format: "json" })).structuredContent as { subjects: { slug: string }[] };
assert.ok(subjects.subjects.some((s) => s.slug === "edexcel-a-level-maths"), "should list edexcel-a-level-maths");

const sub = (await call("plumi_get_subject", { slug: "edexcel-a-level-maths", response_format: "json" })).structuredContent as { question_count: number; topics: { code: string }[] };
assert.ok(sub.question_count > 1000 && sub.topics.length > 50, "subject overview looks wrong");

const search = (await call("plumi_search_questions", { slug: "edexcel-a-level-maths", topic: "surds", sitting: "2019", limit: 3, response_format: "json" })).structuredContent as { total: number; questions: { id: string }[] };
assert.ok(search.questions.length > 0, "surds 2019 search returned nothing");

const kw = (await call("plumi_search_questions", { slug: "edexcel-a-level-maths", keyword: "perpendicular", min_marks: 4, sort: "random", limit: 2, response_format: "json" })).structuredContent as { questions: { id: string }[] };
assert.ok(kw.questions.length > 0, "keyword search returned nothing");

const q = (await call("plumi_get_question", { slug: "edexcel-a-level-maths", id: search.questions[0].id, include_report: true, response_format: "json" })).structuredContent as { text_with_mark_scheme: string };
assert.ok(q.text_with_mark_scheme.length > 50, "question text too short");

await call("plumi_get_paper_pdfs", { slug: "edexcel-a-level-maths", paper: "9MA0-01", sitting: "JUN23" });
await call("plumi_search_questions", { slug: "aqa-a-level-economics", limit: 2 });

const bad = await client.callTool({ name: "plumi_search_questions", arguments: { slug: "edexcel-a-level-maths", topic: "zzzznotatopic" } });
assert.equal(bad.isError, true, "unknown topic should be a tool error");
const badSlug = await client.callTool({ name: "plumi_get_subject", arguments: { slug: "not-a-real-subject" } });
assert.equal(badSlug.isError, true, "unknown subject should be a tool error");

await client.close();
console.error("Smoke test passed");
