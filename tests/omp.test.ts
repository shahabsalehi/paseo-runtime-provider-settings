import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { YamlCodec } from "../server/codecs/yaml";
import { OmpConfigDriver } from "../server/drivers/omp";
import { mergeScopedLayers } from "../server/provenance";

it("updates and removes a YAML setting without losing adjacent values or comments", () => {
  const codec = new YamlCodec();
  const original = "# preferences\r\ntheme:\r\n  light: ivory # keep light theme\r\n  dark: titanium # dark theme\r\n";
  const changed = codec.setPath(original, ["theme", "dark"], "carbon");
  assert.match(changed, /# preferences\r\n/);
  assert.match(changed, /light: ivory # keep light theme\r\n/);
  assert.match(changed, /dark: carbon # dark theme\r\n/);
  const reset = codec.deletePath(changed, ["theme", "dark"]);
  assert.deepEqual(codec.parse(reset).data, { theme: { light: "ivory" } });
  assert.deepEqual(codec.parse(reset).errors, []);
  assert.equal(codec.parse("theme:\n  dark: [\n").errors[0]?.line, 3);
  assert.match(codec.parse("cycle: &map {self: *map}\n").errors[0]?.message ?? "", /cyclic/i);
});

it("selects profile YAML and does not let workspace config symlinks leave the workspace", async () => {
  const root = await mkdtemp(join(tmpdir(), "paseo-omp-test-"));
  try {
    const driver = new OmpConfigDriver({ OMP_PROFILE: "build", PI_CODING_AGENT_DIR: "/ignored" }, root);
    const global = join(root, ".omp", "profiles", "build", "agent");
    const workspace = join(root, "workspace");
    await mkdir(global, { recursive: true });
    await mkdir(join(workspace, ".omp"), { recursive: true });
    const expected = join(global, "config.yaml");
    await writeFile(expected, "steeringMode: one-at-a-time\n");
    await writeFile(join(workspace, ".omp", "settings.json"), '{"steeringMode":"all"}');
    const scopes = await driver.resolveScopeFiles({ workspacePath: workspace });
    assert.equal(scopes[0]?.filePath, await realpath(expected));
    assert.deepEqual(scopes.map((file) => [file.scope, file.writable]), [["global", true], ["workspace_local", false], ["workspace", true]]);
    await symlink(expected, join(workspace, ".omp", "config.yml"));
    await assert.rejects(driver.resolveScopeFiles({ workspacePath: workspace }), /inside the selected workspace/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("applies OMP rule order, list clearing, and cleared project role inheritance", () => {
  const driver = new OmpConfigDriver({});
  const global = { bash: { patterns: ["global"] }, enabledExtensions: ["global"], modelRoles: { default: "global/model" } };
  const workspace = { bash: { patterns: ["project"] }, enabledExtensions: [], modelRoles: { default: null } };
  const { effectiveConfig, provenance } = mergeScopedLayers([
    { scope: "global", values: global }, { scope: "workspace", values: workspace },
  ], undefined, driver.getMergeRule());
  assert.deepEqual(effectiveConfig, {
    bash: { patterns: ["project", "global"] }, enabledExtensions: [], modelRoles: { default: "global/model" },
  });
  assert.equal(provenance["modelRoles/default"]?.sourceScope, "global");
});
