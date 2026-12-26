set -euo pipefail
root=$PWD
scratch=$(mktemp -d)
export HOME=$scratch/home XDG_CONFIG_HOME=$scratch/home/.config XDG_DATA_HOME=$scratch/home/.local/share XDG_CACHE_HOME=$scratch/home/.cache
export PASEO_HOME=$HOME/.paseo PASEO_LISTEN=127.0.0.1:6767 PASEO_RELAY_ENABLED=false PASEO_WEB_UI_ENABLED=true
export PATH=$scratch/bin:$scratch/tools/node_modules/.bin:$PATH
mkdir -p "$PASEO_HOME" "$scratch/bin" "$scratch/tools" "$XDG_CONFIG_HOME/opencode" "$scratch/workspace" "$scratch/example"
printf '%s\n' '{"pluginsEnabled":true,"agents":{"providers":{"opencode":{"enabled":true,"command":["opencode"]}}},"features":{"dictation":{"enabled":false},"voiceMode":{"enabled":false}}}' > "$PASEO_HOME/config.json"
pid=
trap 'if test -n "$pid"; then kill "$pid" 2>/dev/null || :; wait "$pid" 2>/dev/null || :; fi; timeout 5 opencode service stop >/dev/null 2>&1 || :' EXIT
npm ci --ignore-scripts --no-audit --no-fund --fetch-retries=0 --fetch-timeout=30000
npm run typecheck
npm test
npm install --prefix "$scratch/tools" --no-save --ignore-scripts --no-audit --no-fund --fetch-retries=0 --fetch-timeout=60000 @getpaseo/cli@0.22.1 @opencode/cli-linux-x64-baseline@2.6.7
binary=$(find "$scratch/tools/node_modules/@opencode/cli-linux-x64-baseline" -type f -name 'opencode*' -print -quit)
ln -s "$binary" "$scratch/bin/opencode"
# A previous installation's files must not create a Claude editor.
mkdir -p "$HOME/.claude"
printf '{}\n' > "$HOME/.claude/settings.json"
opencode --version
paseo --version
curl -fsSL --max-time 20 https://raw.githubusercontent.com/anomalyco/opencode/e78283a2217c8c7501c5b45a4687ab1781f8e8c2/services/site/src/docs/content/build/plugins/server.mdx -o "$scratch/example.md"
awk '/^```ts title=.*example\/index.ts/{active=1; next} active && /^```/{exit} active{print}' "$scratch/example.md" > "$scratch/example/index.ts"
diff -u "$scratch/example/index.ts" - <<'EXPECTED'
import { Plugin } from "@opencode/plugin"

export default Plugin.define({
  id: "example",
  async setup(ctx) {
    await ctx.storage.set("loaded", true)
  },
})
EXPECTED
export DEMO_PLUGIN=$scratch/example DEMO_WORKSPACE=$scratch/workspace DEMO_ROOT=$root
printf '{\n  // retain this fixture comment\n  "plugins": [],\n  "snapshots": true,\n  "update": "disable",\n  "providers": {"fixture": {"models": {"demo": {}}}},\n}\n' > "$XDG_CONFIG_HOME/opencode/opencode.jsonc"
git -C "$scratch/workspace" init -q
mkdir -p "$scratch/workspace/.opencode" "$scratch/layers/web" "$scratch/layers/.opencode"
printf '{}\n' > "$scratch/workspace/opencode.jsonc"
printf '{"share":"disabled"}\n' > "$scratch/workspace/.opencode/opencode.json"
printf '{"model":"fixture/parent","snapshots":true}\n' > "$scratch/layers/opencode.json"
printf '{"model":"fixture/child","update":"disable"}\n' > "$scratch/layers/web/opencode.jsonc"
printf '{"model":"fixture/hidden","share":"manual"}\n' > "$scratch/layers/.opencode/opencode.json"
(cd "$scratch/layers/web" && opencode api GET "/api/config?location%5Bdirectory%5D=$PWD" --standalone) > "$scratch/native.json"
node --import ./tests/register-ts.mjs --input-type=module - "$scratch" <<'JS'
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { OpenCodeConfigDriver } from './server/drivers/opencode.ts';
import { ProviderCatalogService } from './server/drivers/catalog.ts';
import { ProviderSettingsEngine } from './server/engine.ts';
import { SchemaCacheService } from './server/schema-cache.ts';
import { WorkspaceGuard } from './server/workspace-guard.ts';
const scratch = process.argv[2], root = `${scratch}/layers`;
const documents = JSON.parse(await readFile(`${scratch}/native.json`, 'utf8'))
  .filter(entry => entry.type === 'document' && entry.path?.startsWith(`${root}/`));
const engine = new ProviderSettingsEngine({
  catalog: new ProviderCatalogService([new OpenCodeConfigDriver()]),
  workspaceGuard: new WorkspaceGuard({staticAllowedRoots:[root]}),
  schemaCache: new SchemaCacheService({cacheDir:`${scratch}/schema`,enableNetworkFetch:false}),
});
const state = await engine.getConfigState({providerId:'opencode',targetId:'runtime',workspacePath:`${root}/web`});
assert.deepEqual(documents.map(entry=>entry.path), state.scopes.filter(f=>f.scope==='project'||f.scope==='workspace').map(f=>f.filePath));
const native = Object.assign({}, ...documents.map(d=>d.info));
assert.equal(native.model.model,'hidden');
assert.equal(state.effectiveConfig.model,`${native.model.providerID}/${native.model.model}`);
for(const key of ['share','update','snapshots']) assert.equal(state.effectiveConfig[key],native[key]);
console.log('OpenCode /api/config and plugin agree on all three documents and four settings');
JS
paseo daemon run > "$scratch/paseo.log" 2>&1 &
pid=$!
for attempt in $(seq 1 32); do
  if curl -fs -o "$scratch/web.html" http://127.0.0.1:6767/; then break; fi
  if ! kill -0 "$pid" 2>/dev/null; then tail -10 "$scratch/paseo.log"; exit 1; fi
  sleep 0.25
done
test -s "$scratch/web.html" || { tail -10 "$scratch/paseo.log"; exit 1; }
paseo plugin install "$root" --json
paseo plugin ls provider-settings --json > "$scratch/status.json"
node -e 'const p=require(process.argv[1])[0]; console.log(`Paseo plugin ${p.status}`); process.exitCode = p.status === "running" ? 0 : 1' "$scratch/status.json" || { paseo plugin logs provider-settings --json; exit 1; }
paseo workspace create --isolation local --path "$scratch/workspace" --title 'Synthetic settings workspace' --json > "$scratch/workspace.json"
export DEMO_WORKSPACE_ID=$(node -p 'require(process.argv[1]).workspaceId' "$scratch/workspace.json")
export DEMO_OTHER=$scratch/other-workspace
mkdir -p "$DEMO_OTHER"
git -C "$DEMO_OTHER" init -q
paseo workspace create --isolation local --path "$DEMO_OTHER" --title 'Unchanged settings workspace' --json > "$scratch/other.json"
mv "$DEMO_PLUGIN/index.ts" "$DEMO_PLUGIN/index.js"
printf '{"name":"local-open-example","type":"module","exports":{".":"./index.js"}}\n' > "$DEMO_PLUGIN/package.json"
cat > "$scratch/journey.cjs" <<'JS'
const { chromium, devices } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const screenshotDir = process.env.SCREENSHOT_DIR;
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const {execFileSync} = require('node:child_process');
const {DatabaseSync} = require('node:sqlite');
const jsonc = require(require.resolve('jsonc-parser', { paths: [process.env.DEMO_ROOT] }));
const file = `${process.env.XDG_CONFIG_HOME}/opencode/opencode.jsonc`;
const workspace = process.env.DEMO_WORKSPACE;
const local = `${workspace}/opencode.jsonc`;
const other = `${process.env.DEMO_OTHER}/opencode.jsonc`;
const base = 'http://127.0.0.1:6767';
const directive = process.env.DEMO_PLUGIN;
const click = async locator => locator.first().click();
const visible = async locator => locator.first().waitFor({state:'visible'});
const config = async () => jsonc.parse(await fs.readFile(file,'utf8'));
async function waitConfig(predicate) {
  for (let i=0; i<90; i++) {
    const value = await config();
    if (predicate(value)) return value;
    await new Promise(resolve => setTimeout(resolve,100));
  }
  throw new Error('Timed out waiting for the configuration update');
}
async function changeConfig(path, value) {
  const source = await fs.readFile(file,'utf8');
  await fs.writeFile(file,jsonc.applyEdits(source,jsonc.modify(source,path,value,{})));
}
async function verifyPluginActivation() {
  const options = {cwd:workspace,encoding:'utf8',timeout:20000,env:{...process.env,OPENCODE_LOG_LEVEL:'DEBUG'}};
  const key = 'plugin:' + [...'example'].map(c=>c.charCodeAt(0).toString(16).padStart(4,'0')).join('') + ':loaded';
  const dbPath = `${process.env.XDG_DATA_HOME}/opencode/opencode.db`;
  execFileSync('opencode', ['api','GET','/api/plugin'], options);
  for (let i=0; i<24; i++) {
    try {
      const db = new DatabaseSync(dbPath,{readOnly:true});
      try {
        const row = db.prepare('select value from kv where key=?').get(key);
        if (row && JSON.parse(row.value) === true) {
          console.log('OpenCode executed the GitHub example setup hook; its SQLite marker is true');
          return;
        }
      } finally { db.close(); }
    } catch (error) {
      if (!/cannot open|no such table|database is locked/i.test(error.message)) throw error;
    }
    await new Promise(resolve=>setTimeout(resolve,250));
  }
  console.log('OpenCode inventory:', (execFileSync('opencode',['plugin','list'],options)).trim());
  const log = `${process.env.XDG_DATA_HOME}/opencode/log`;
  for (const name of (await fs.readdir(log)).filter(f=>f.endsWith('.log')).slice(-3)) {
    for (const line of (await fs.readFile(`${log}/${name}`,'utf8')).split('\n').filter(l=>/example|failed to load plugin|error.*plugin/.test(l)).slice(-8)) console.log(line.slice(0,320));
  }
  throw new Error('OpenCode example setup did not persist its marker');
}
(async () => {
  const browser = await chromium.launch({...(process.env.CHROME_PATH ? {executablePath:process.env.CHROME_PATH} : {}),args:['--no-sandbox']});
  let failures = 0;
  try {
    for (const [label, opts] of [['desktop',{viewport:{width:1440,height:900},deviceScaleFactor:2}], ['mobile',{...devices['Pixel 7'],viewport:{width:390,height:844},deviceScaleFactor:3}]]) {
      const context = await browser.newContext(opts);
      await context.route('**/*', route => route.request().url().startsWith(`${base}/`) ? route.continue() : route.abort());
      const page = await context.newPage();
      page.setDefaultTimeout(9000);
      const text = name => page.getByText(name,{exact:true}).filter({visible:true});
      const button = name => page.getByRole('button',{name,exact:typeof name==='string'}).filter({visible:true});
      const action = button('OpenCode Settings').or(page.locator('[title="OpenCode Settings"]'));
      const search = page.getByRole('textbox',{name:'Search settings'});
      const pick = async (control, choice, keyboard = false) => {
        const trigger = button(control).first();
        if (keyboard) {
          await trigger.focus();
          assert.ok(await trigger.evaluate((element) => element === document.activeElement));
          await trigger.press('Enter');
        } else await trigger.click();
        await text(choice).last().click();
      };
      let stage = 'Open Paseo';
      async function pickOpenCode() {
        await click(page.getByTestId('combined-model-selector').filter({visible:true}));
        const provider = page.getByTestId('model-provider-opencode').filter({visible:true});
        const detail = page.getByTestId('agent-controls-model').filter({visible:true});
        const model = page.locator('[data-testid^="model-row-opencode-"]').filter({visible:true});
        await visible(provider.or(detail).or(model));
        if (!(await model.first().isVisible())) {
          if (!(await provider.first().isVisible())) await click(detail);
          await visible(provider.or(model));
          if (!(await model.first().isVisible())) await click(provider);
        }
        await click(model);
        await visible(action);
      }
      page.on('console', message => { if (message.type() === 'error' && /plugin|provider|composer/i.test(message.text())) console.log(`${label}: ${message.text().slice(0,320)}`); });
      try {
        await page.goto(base);
        const prompt = page.getByTestId('plugin-execution-approval');
        if (await prompt.waitFor({state:'visible', timeout:7000}).then(()=>true,()=>false)) {
          assert.match(await page.getByTestId('plugin-execution-approval-plugin').innerText(),/provider-settings|Runtime Provider Settings/);
          await click(button('Allow'));
          await prompt.waitFor({state:'hidden'});
        }
        stage = 'Global settings';
        if (label === 'mobile' && !(await button('Settings').isVisible())) await click(button('Open menu'));
        await click(button('Settings').or(text('Settings')));
        await click(text('Plugins'));
        await click(page.getByTestId('plugin-row-provider-settings').getByText('Runtime Provider Settings',{exact:true}));
        const host = new URL(page.url()).pathname.match(/\/hosts\/([^/]+)/)?.[1];
        assert.ok(host, 'Expected a host-specific Settings page');
        const globalRow = button('Configure global settings for OpenCode');
        await visible(globalRow);
        assert.equal(await button(/^Configure global settings for /).count(),1);
        if (screenshotDir) await page.screenshot({path:`${screenshotDir}/installed-${label}.png`,animations:'disabled'});
        console.log(`${label}: only OpenCode listed despite leftover Claude configuration`);
        await globalRow.focus();
        assert.ok(await globalRow.evaluate(el => el === document.activeElement));
        await globalRow.press('Enter');
        await visible(text('GLOBAL SCOPE'));
        await visible(text('Customize OpenCode'));
        await click(button('Paseo tools, skills & MCP'));
        await visible(text('PASEO HOST'));
        await click(button('Back to settings'));
        await visible(text('GLOBAL SCOPE'));
        const scopeBar = page.getByTestId('settings-scope');
        assert.equal(await scopeBar.getByRole('button').count(),2);
        assert.equal(await scopeBar.getByRole('textbox').count(),0);
        await click(button('Settings options'));
        await pick(/^Configuration: Runtime/i,'Terminal TUI Only (cli.json)');
        await click(button('Back to settings'));
        await visible(text('OpenCode Terminal TUI'));
        await visible(text('Standalone terminal settings. These do not change Paseo agents.'));
        assert.equal(await button('Paseo tools, skills & MCP').count(),0);
        await click(button('Settings options'));
        await pick(/^Configuration: Terminal TUI/i,'Runtime (opencode.jsonc)');
        await click(button('Back to settings'));
        await visible(text('Customize OpenCode'));
        await search.fill('plugins');
        await page.getByPlaceholder('Package, path, or directive').fill(directive);
        await click(button('Add directive'));
        const remove = button(`Remove directive 1: ${directive}`);
        await visible(remove);
        const saved = await fs.readFile(file,'utf8');
        assert.ok(saved.includes(directive));
        assert.ok(saved.includes('// retain this fixture comment'));
        if (label === 'desktop') {
          try { await verifyPluginActivation(); }
          catch(error) { failures++; console.log(`OpenCode activation: ${error.message}`); }
        }
        await click(remove);
        await remove.waitFor({state:'detached'});
        assert.ok(!(await fs.readFile(file,'utf8')).includes(directive));
        console.log(`${label}: Global plugin add/remove persisted and preserved comments`);
        stage = 'Paseo option menus';
        await click(button('Clear search'));
        const category = button('Models & Execution');
        if (label === 'desktop') {
          await category.focus();
          assert.ok(await category.evaluate((element) => element === document.activeElement));
          await category.press('Enter');
        } else await click(category);
        await visible(scopeBar.getByRole('heading',{name:'Models & Execution'}));
        assert.equal(await button('Agents').count(),0);
        assert.equal(await page.getByPlaceholder('Package, path, or directive').count(),0);
        await pick(/^Automations: Runtime default$/i, 'Off');
        const automations = page.getByRole('switch',{name:'Automations',exact:true});
        await visible(automations);
        assert.equal(await automations.isChecked(),false);
        assert.match(await fs.readFile(file,'utf8'), /"automations":\s*false/);
        await click(button(/^Reset to default for Automations$/i));
        await visible(button(/^Automations: Runtime default$/i));
        await search.fill('default_agent');
        const agent = label === 'desktop' ? 'plan' : 'build';
        await pick(/^Default Agent: /i, agent, label === 'desktop');
        await visible(button(new RegExp(`^Default Agent: ${agent}$`, 'i')));
        assert.ok((await fs.readFile(file,'utf8')).includes(`"default_agent": "${agent}"`));
        await search.fill('default model to use');
        await pick(/^Configured model: /i, 'fixture/demo');
        await visible(button(/^Configured model: fixture\/demo$/i));
        assert.match(await fs.readFile(file,'utf8'), /"model":\s*"fixture\/demo"/);
        await pick(/^Model source: Configured models$/i, 'Custom model ID');
        await visible(page.getByPlaceholder('anthropic/claude-sonnet-4-5'));
        await click(button(/^Reset to default for Model$/i));
        await visible(button(/^Configured model: Choose/i));
        await search.fill('ordered tool permission rules');
        await pick(/^Action: bash$/i, 'read');
        await pick(/^Decision: Ask$/i, 'Deny');
        assert.equal(await page.getByPlaceholder('Pattern, e.g. git *').count(),0);
        await click(button('Add rule'));
        await visible(button(/^Rule 1 decision: Deny$/i));
        const rulesText = await fs.readFile(file,'utf8');
        assert.match(rulesText, /"action":\s*"read"/);
        assert.match(rulesText, /"resource":\s*"\*"/);
        assert.match(rulesText, /"effect":\s*"deny"/);
        await click(button('Delete rule'));
        await button('Delete rule').waitFor({state:'detached'});
        await search.fill('mcp');
        await pick(/^Connection: Local/i, 'Remote (HTTP / SSE)');
        await visible(page.getByPlaceholder('https://mcp.example.com/sse'));
        if (label === 'desktop') {
          await click(button('Clear search'));
          await visible(button(/^Default Agent: plan$/i));
          if (screenshotDir) await page.screenshot({path:`${screenshotDir}/desktop.png`,animations:'disabled'});
        }
        stage = 'OpenCode form regressions';
        await search.fill('providers');
        await click(text(/^(fixture|Desktop Demo \(fixture\))$/));
        const providerName = page.getByPlaceholder('OpenRouter / Custom Gateway').filter({visible:true});
        const initialName = (await config()).providers.fixture.name;
        await providerName.fill('Enter Demo');
        assert.equal((await config()).providers.fixture.name,initialName);
        await providerName.press('Enter');
        await waitConfig(c => c.providers.fixture.name === 'Enter Demo');
        await providerName.fill('Desktop Demo');
        assert.equal((await config()).providers.fixture.name,'Enter Demo');
        await click(providerName.locator('..').getByRole('button',{name:'Save',exact:true}));
        await waitConfig(c => c.providers.fixture.name === 'Desktop Demo');

        await search.fill('max_lines');
        const maxLines = page.getByPlaceholder('0').filter({visible:true}).first();
        await maxLines.fill('1.5');
        await maxLines.press('Enter');
        await visible(text('Enter a whole number.'));
        assert.equal((await config()).tool_output?.max_lines,undefined);
        await maxLines.fill('1e3');
        await maxLines.press('Enter');
        await visible(button(/^Reset to default for Max Lines$/i));
        assert.equal((await config()).tool_output.max_lines,1000);
        await click(button(/^Reset to default for Max Lines$/i));
        await waitConfig(c => c.tool_output?.max_lines === undefined);

        await search.fill('mcp');
        if (await button(/^Connection: Remote/i).count()) await pick(/^Connection: Remote/i, 'Local (stdio)');
        const serverId = page.getByPlaceholder('Server ID (e.g. context7)');
        const commandInput = page.getByPlaceholder('["npx", "-y", "@upstash/context7-mcp"]');
        const argv = ['C:\\Program Files\\tool.exe','a b','','a"b','C:\\temp\\file'];
        await serverId.fill('argv-test');
        await commandInput.fill('["invalid", 1]');
        assert.equal(await button('Add Server').isDisabled(),true);
        await commandInput.fill(JSON.stringify(argv));
        // Simulate an entry created by another editor after this form loaded.
        await changeConfig(['mcp','servers','argv-test'],{type:'local',command:['other']});
        await click(button('Add Server'));
        await visible(page.getByRole('alert').filter({hasText:'already exists'}));
        assert.equal(await serverId.inputValue(),'argv-test');
        assert.equal(await commandInput.inputValue(),JSON.stringify(argv));
        await changeConfig(['mcp','servers','argv-test'],undefined);
        await click(button('Add Server'));
        await waitConfig(c => JSON.stringify(c.mcp?.servers?.['argv-test']?.command) === JSON.stringify(argv));
        await visible(button('Remove MCP server argv-test'));
        await visible(text('Command & Args (JSON array of strings)'));
        const existing = page.locator('input').filter({visible:true});
        let commandBox;
        for (const input of await existing.all()) {
          if (await input.inputValue() === JSON.stringify(argv)) { commandBox = input; break; }
        }
        assert.ok(commandBox, 'Expected the expanded JSON argv editor');
        const editedArgv = [...argv,'last argument'];
        await commandBox.fill(JSON.stringify(editedArgv));
        await commandBox.press('Enter');
        await waitConfig(c => JSON.stringify(c.mcp?.servers?.['argv-test']?.command) === JSON.stringify(editedArgv));
        await click(button('Remove MCP server argv-test'));
        await waitConfig(c => !c.mcp?.servers?.['argv-test']);

        await search.fill('agents');
        const agentName = page.getByPlaceholder('Agent name (e.g. reviewer or build)');
        await agentName.fill('steps-test');
        await click(button('Add Agent'));
        await waitConfig(c => c.agents?.['steps-test']);
        const steps = page.getByPlaceholder('e.g. 25');
        await visible(steps);
        for (const invalid of ['1.5','12abc','9007199254740992','Infinity','1e309']) {
          await steps.fill(invalid);
          await steps.press('Enter');
          await visible(page.getByRole('alert').filter({hasText:'Enter a positive whole number'}));
          assert.equal((await config()).agents['steps-test'].steps,undefined);
        }
        await steps.fill('1e3');
        await steps.press('Enter');
        await waitConfig(c => c.agents?.['steps-test']?.steps === 1000);
        await click(button('Remove agent steps-test'));
        await waitConfig(c => !c.agents?.['steps-test']);
        console.log(`${label}: provider commits, integer entry, duplicate Add recovery and exact MCP arguments passed`);

        const global = await fs.readFile(file,'utf8');
        console.log(`${label}: chose a section, a default agent, and a configured model; custom model entry stayed available`);
        if (label === 'desktop') {
          stage = 'New Workspace composer';
          await page.goto(`${base}/new?serverId=${host}`);
          await pickOpenCode();
          await click(action);
          await visible(text('Select a Workspace to Configure Overrides'));
          await visible(text('Unchanged settings workspace'));
          console.log('desktop: New Workspace composer requests an explicit target without crashing');
        }
        if (label === 'mobile') {
          stage = 'New Workspace setup shortcut';
          await page.goto(`${base}/new?serverId=${host}`);
          await click(button('Runtime settings'));
          await click(button('Configure workspace settings for OpenCode'));
          await visible(text('Select a Workspace to Configure Overrides'));
        }
        stage = 'Workspace settings';
        await page.goto(`${base}/h/${host}/workspace/${process.env.DEMO_WORKSPACE_ID}`);
        if (label === 'mobile') {
          await click(button('Workspace actions'));
          await text('Workspace runtime settings').last().click();
          await visible(button('Configure workspace settings for OpenCode'));
          assert.equal(await button(/^Configure workspace settings for /).count(),1);
          await click(button('Configure workspace settings for OpenCode'));
          assert.match(new URL(page.url()).pathname,/provider-global-settings|\/plugin/);
          assert.equal(await text('Agent settings').count(),0,'editor must not sit inside the composer sheet');
        } else {
          if (!(await page.getByTestId('combined-model-selector').isVisible())) await click(button('Agent'));
          await pickOpenCode();
          await click(action);
          await visible(text('Select a Workspace to Configure Overrides'));
          await visible(text(process.env.DEMO_OTHER));
          await click(page.getByRole('button').filter({has:text(workspace)}));
        }
        await assert.rejects(fs.stat(other),{code:'ENOENT'});
        await visible(text('WORKSPACE SCOPE'));
        await visible(scopeBar.getByRole('heading',{name:'Synthetic settings workspace'}));
        assert.ok(await scopeBar.getByRole('button').count() <= 2);
        const bounds = await scopeBar.boundingBox();
        assert.ok(bounds && bounds.height <= 68 && bounds.x + bounds.width <= page.viewportSize().width + 1);
        await click(button('Settings options'));
        await pick(/^Workspace: Synthetic settings workspace$/i,'Unchanged settings workspace');
        await visible(button(/^Workspace: Unchanged settings workspace$/i));
        await pick(/^Workspace: Unchanged settings workspace$/i,'Synthetic settings workspace');
        await click(button('Effective settings'));
        await visible(text('Read-only preview of native files. Does not include settings that Paseo applies at launch.'));
        await click(button('Back to Options'));
        await click(button('Raw JSONC'));
        await visible(button('Validate and save raw JSONC'));
        await visible(page.getByRole('textbox',{name:'Raw JSONC configuration'}));
        await click(button('Back to Options'));
        await click(button('Open Global Defaults'));
        await visible(text('GLOBAL SCOPE'));
        await click(button('Back to workspace settings'));
        await visible(scopeBar.getByRole('heading',{name:'Synthetic settings workspace'}));
        stage = 'Select one of two local config files';
        const hidden = `${workspace}/.opencode/opencode.json`;
        const untouched = await fs.readFile(hidden,'utf8');
        await pick(/^Save changes to: \.opencode\/opencode\.json$/i,'opencode.jsonc',label==='desktop');
        await click(button('Settings options'));
        await visible(text('File order · later settings win'));
        await visible(text('2. opencode.jsonc'));
        await visible(text('3. .opencode/opencode.json'));
        if (screenshotDir) await page.screenshot({path:`${screenshotDir}/layers-${label}.png`,animations:'disabled'});
        await click(button('Back to settings'));
        await search.fill('snapshot');
        await visible(text('Inherited from Global'));
        const toggle = page.getByRole('switch',{name:'Snapshots',exact:true});
        assert.ok(await toggle.isChecked());
        await click(toggle);
        await visible(text('Workspace Override'));
        assert.equal(JSON.parse(await fs.readFile(local,'utf8')).snapshots,false);
        await visible(text('Effective source: opencode.jsonc'));
        assert.equal(await fs.readFile(hidden,'utf8'),untouched);
        assert.equal(await fs.readFile(file,'utf8'),global);
        await assert.rejects(fs.stat(other),{code:'ENOENT'});
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
        const reset = button(/^Reset to Global for .*snapshot/i);
        if (label === 'desktop') {
          await reset.focus();
          assert.ok(await reset.evaluate(element => element === document.activeElement));
          await reset.press('Enter');
        } else {
          await click(reset);
        }
        await visible(text('Inherited from Global'));
        assert.equal(JSON.parse(await fs.readFile(local,'utf8')).snapshots,undefined);
        assert.ok(await toggle.isChecked());
        await search.fill('install updates automatically');
        await pick(/^Update: disable$/i, 'notify');
        await visible(button(/^Update: notify$/i));
        assert.equal(JSON.parse(await fs.readFile(local,'utf8')).update,'notify');
        assert.equal(await fs.readFile(file,'utf8'),global);
        await click(button(/^Reset to Global for Update$/i));
        await visible(button(/^Update: disable$/i));
        assert.equal(JSON.parse(await fs.readFile(local,'utf8')).update,undefined);
        await click(button('Back to categories'));
        await visible(button('Agents'));
        assert.equal(await button('Raw JSONC').count(),0);
        assert.equal(await button('Refresh schema').count(),0);
        if (label === 'mobile' && screenshotDir) await page.screenshot({path:`${screenshotDir}/phone.png`,animations:'disabled'});
        console.log(`${label}: category navigation, compact scope bar, Options, and workspace-only edits and reset passed`);
        stage = 'Paseo host boundary';
        const beforeHost = await fs.readFile(local,'utf8');
        const boundary = button('Paseo tools, skills & MCP');
        if (label === 'desktop') {
          await boundary.focus();
          assert.ok(await boundary.evaluate(element => element === document.activeElement));
          await boundary.press('Enter');
        } else await click(boundary);
        await visible(text('PASEO HOST'));
        const toolsHint = label === 'desktop' ? 'Paseo adds enabled tools automatically at launch. Nothing to copy.'
          : 'Paseo tools are turned off on this host. A native setting won’t turn them on.';
        await visible(text(toolsHint));
        await visible(text('Paseo skills'));
        await visible(text('Session MCP'));
        await page.getByText(/^Saved\. New or reloaded OpenCode sessions/).first().waitFor({state:'hidden'});
        if (screenshotDir) await page.screenshot({path:`${screenshotDir}/paseo-${label}.png`,animations:'disabled'});
        await click(button('Back to settings'));
        await visible(text('WORKSPACE SCOPE'));
        await click(boundary);
        await visible(text(toolsHint));
        await click(button('Open Paseo Settings'));
        await page.waitForURL(url => url.pathname.startsWith('/settings'));
        await click(page.getByTestId('settings-host-section-tools').filter({visible:true}));
        await page.waitForURL(url => url.pathname.includes(`/hosts/${host}/tools`));
        await visible(page.getByTestId('host-agent-skills-card'));
        const tools = page.getByTestId('host-page-tools-master-switch');
        assert.equal(await tools.getAttribute('aria-checked'),label === 'desktop' ? 'true' : 'false');
        await click(tools);
        await page.waitForFunction(enabled =>
          document.querySelector('[data-testid="host-page-tools-master-switch"]')?.getAttribute('aria-checked') === enabled,
          label === 'desktop' ? 'false' : 'true');
        assert.equal(await fs.readFile(local,'utf8'),beforeHost);
        assert.equal(await fs.readFile(file,'utf8'),global);
        console.log(`${label}: Paseo policy and host controls are separate from native files`);
      } catch(error) {
        failures++;
        console.log(`${label} (${stage}): ${error.message}`);
        console.log((await page.locator('body').innerText()).slice(-1800));
        console.log('controls:', (await page.getByRole('button').evaluateAll(nodes=>nodes.map(n=>[n.getAttribute('aria-label'),n.getAttribute('data-testid'),n.textContent]).filter(xs=>xs.some(Boolean)))).slice(-24));
      } finally { await context.close(); }
    }
  } finally { await browser.close(); }
  if (failures) process.exitCode = 1;
})().catch(error=>{console.error(error); process.exitCode=1;});
JS
node "$scratch/journey.cjs"
