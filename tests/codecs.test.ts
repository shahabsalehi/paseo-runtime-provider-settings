import assert from "node:assert/strict";
import { it } from "node:test";
import { JsoncCodec } from "../server/codecs/jsonc";
import { TomlCodec } from "../server/codecs/toml";
import { YamlCodec } from "../server/codecs/yaml";

it("resets JSONC properties and array elements without losing neighboring comments", () => {
  const codec = new JsoncCodec();
  const single = '{\r\n  "nested": { "only": 1, },\r\n}\r\n';
  const reset = codec.deletePath(single, ["nested", "only"]);
  assert.deepEqual(codec.parse(reset), { data: { nested: {} }, errors: [] });
  assert.ok(!reset.replaceAll("\r\n", "").includes("\n"));

  const text = '{\n  "first": 1, // first comment\n  "second": 2, // second comment\n  "items": [1, /* preserve */ 2, 3,],\n}\n';
  const first = codec.deletePath(text, ["first"]);
  assert.match(first, /\/\/ second comment/);
  assert.deepEqual(codec.parse(first).data, { second: 2, items: [1, 2, 3] });
  const second = codec.deletePath(text, ["second"]);
  assert.match(second, /\/\/ first comment/);
  assert.deepEqual(codec.parse(second).data, { first: 1, items: [1, 2, 3] });
  const item = codec.deletePath(text, ["items", 1]);
  assert.match(item, /\/\* preserve \*\//);
  assert.deepEqual(codec.parse(item).data, { first: 1, second: 2, items: [1, 3] });
  assert.deepEqual(codec.parse(codec.deletePath('{"a":[1,]}', ["a", 0])).data, { a: [] });
});

it("rejects blank strict JSON while allowing new JSONC documents", () => {
  assert.notEqual(new JsoncCodec("json").parse(" \r\n").errors.length, 0);
  assert.deepEqual(new JsoncCodec().parse(" \r\n").errors, []);
});

it("redacts malformed YAML and TOML from parse and mutation errors", () => {
  for (const [codec, source] of [
    [new YamlCodec(), 'key: [\n  secret_example\n'],
    [new TomlCodec(), 'key = "secret_example\n'],
  ] as const) {
    const result = codec.parse(source);
    assert.ok(result.errors.length);
    assert.ok(result.errors[0]!.line > 0);
    assert.ok(result.errors[0]!.column > 0);
    assert.doesNotMatch(JSON.stringify(result.errors), /secret_example/);
    assert.throws(() => codec.setPath(source, ["key"], 1), (error: Error) => !error.message.includes("secret_example"));
    assert.throws(() => codec.deletePath(source, ["key"]), (error: Error) => !error.message.includes("secret_example"));
  }
});

it("preserves large TOML integers and exposes a separate numeric validation view", () => {
  const codec = new TomlCodec();
  const source = 'model_context_window = 9007199254740993\nname = "old"\n';
  const parsed = codec.parse(source);
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.data.model_context_window, "9007199254740993");
  assert.equal(typeof parsed.validationData?.model_context_window, "number");
  const updated = codec.setPath(source, ["name"], "new");
  assert.match(updated, /model_context_window\s*=\s*9007199254740993(?:\s|$)/);
  assert.equal(codec.parse(updated).data.model_context_window, "9007199254740993");
  const edited = codec.setPath(source, ["model_context_window"], "9007199254740995");
  assert.match(edited, /model_context_window\s*=\s*9007199254740995(?:\s|$)/);
  assert.throws(() => codec.setPath(source, ["model_context_window"], 9007199254740993), /unsafe integer/i);
  assert.equal(codec.parse('x = 42\n').validationData, undefined);
  const nested = '[settings]\nvalues = [9007199254740993, 2]\nname = "old"\n';
  const nestedUpdated = codec.setPath(nested, ["settings", "name"], "new");
  assert.deepEqual(codec.parse(nestedUpdated).data.settings, { values: ["9007199254740993", 2], name: "new" });
  assert.match(nestedUpdated, /9007199254740993/);
  const deleted = codec.deletePath(nestedUpdated, ["settings", "name"]);
  assert.deepEqual(codec.parse(deleted).data.settings, { values: ["9007199254740993", 2] });
  const replaced = codec.setPath(nested, ["settings"], { values: ["9007199254740995", 2], name: "new" });
  assert.deepEqual(codec.parse(replaced).data.settings, { values: ["9007199254740995", 2], name: "new" });
  assert.match(replaced, /9007199254740995/);
  assert.throws(() => codec.setPath(nested, ["settings"], { values: [9007199254740993, 2] }), /unsafe integer/i);
  const object = '[settings.nested]\nlimit = 9007199254740993\n';
  const objectEdit = codec.setPath(object, ["settings"], { nested: { limit: "9007199254740995" } });
  assert.deepEqual(codec.parse(objectEdit).data.settings, { nested: { limit: "9007199254740995" } });
  assert.match(objectEdit, /limit\s*=\s*9007199254740995(?:\s|$)/);
});
