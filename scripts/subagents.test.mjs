import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const names = ["backend-reliability", "frontend-acceptance", "infrastructure-recovery"];
const readOnlyTools = ["Glob", "Grep", "LSP", "Read"];

async function definition(name) {
  const url = new URL(`../.claude/agents/${name}.md`, import.meta.url);
  const source = await readFile(url, "utf8");
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]+)$/.exec(source);
  assert.ok(match, `${name} must start with frontmatter and include a task prompt`);
  const metadata = {};
  for (const line of match[1].split(/\r?\n/)) {
    const field = /^([A-Za-z][A-Za-z0-9]*): (.+)$/.exec(line);
    assert.ok(field, `${name} uses only flat scalar metadata`);
    assert.ok(!Object.hasOwn(metadata, field[1]), `${name} repeats a metadata field`);
    metadata[field[1]] = field[2];
  }
  return { metadata, prompt: match[2] };
}

for (const name of names) {
  test(`${name}: declares an inherited model and supported effort`, async () => {
    const { metadata, prompt } = await definition(name);
    assert.equal(metadata.name, name);
    assert.equal(metadata.model, "inherit");
    assert.equal(metadata.effort, "xhigh");
    assert.ok(metadata.description?.trim(), "The coordinator needs a role description");
    assert.ok(prompt.trim(), "The worker needs a role prompt");
    assert.deepEqual(Object.keys(metadata).sort(), [
      "description",
      "effort",
      "model",
      "name",
      "tools",
    ]);
  });

  test(`${name}: configures only read tools without tool inheritance`, async () => {
    const { metadata } = await definition(name);
    assert.ok(metadata.tools, "Omitting tools would inherit the parent's tool surface");
    const tools = metadata.tools.split(",").map((value) => value.trim());
    assert.deepEqual([...tools].sort(), readOnlyTools);
    assert.equal(new Set(tools).size, tools.length);
  });
}

test("custom roles have unique dispatch identities", async () => {
  const agents = await Promise.all(names.map(definition));
  const identities = agents.map(({ metadata }) => metadata.name);
  assert.equal(new Set(identities).size, 3);
});
