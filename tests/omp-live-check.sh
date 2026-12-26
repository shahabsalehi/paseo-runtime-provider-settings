set -euo pipefail

root=$PWD
scratch=$(mktemp -d)
export HOME=$scratch/home XDG_CONFIG_HOME=$scratch/home/.config XDG_DATA_HOME=$scratch/home/.local/share XDG_CACHE_HOME=$scratch/home/.cache
export PASEO_HOME=$HOME/.paseo PASEO_LISTEN=127.0.0.1:6767 PASEO_RELAY_ENABLED=false PASEO_WEB_UI_ENABLED=true
export PATH=$scratch/bin:$scratch/tools/node_modules/.bin:$PATH
export DEMO_WORKSPACE=$scratch/workspace
mkdir -p "$PASEO_HOME" "$scratch/bin" "$scratch/tools" "$HOME/.omp/agent" "$DEMO_WORKSPACE"
pid=
trap 'if test -n "$pid"; then kill "$pid" 2>/dev/null || :; wait "$pid" 2>/dev/null || :; fi' EXIT

npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck
npm test
npm install --prefix "$scratch/tools" --no-save --ignore-scripts --no-audit --no-fund --fetch-retries=0 --fetch-timeout=60000 @getpaseo/cli@0.22.1
curl -fsSL --max-time 90 https://github.com/can1357/oh-my-pi/releases/download/v19.8.14/omp-linux-x64 -o "$scratch/bin/omp"
printf '%s  %s\n' 91383cac9bee60ff5c4c8434a4121766828c4b1e2639c5ef4e0a85637c6a725a "$scratch/bin/omp" | sha256sum -c -
chmod +x "$scratch/bin/omp"
omp --version
printf '%s\n' '{"pluginsEnabled":true,"features":{"dictation":{"enabled":false},"voiceMode":{"enabled":false}},"agents":{"providers":{"omp":{"enabled":true,"command":["omp"]}}}}' > "$PASEO_HOME/config.json"
printf '# synthetic profile\nsteeringMode: one-at-a-time # preserve this note\nmodelRoles:\n  default: local-smoke/test-model\n' > "$HOME/.omp/agent/config.yml"
cat > "$HOME/.omp/agent/models.yml" <<'YAML'
providers:
  local-smoke:
    baseUrl: http://127.0.0.1:6781/v1
    auth: none
    api: openai-completions
    models:
      - id: test-model
        name: Synthetic Local Model
YAML
git -C "$DEMO_WORKSPACE" init -q
paseo daemon run > "$scratch/paseo.log" 2>&1 &
pid=$!
for attempt in $(seq 1 32); do
  if curl -fs -o "$scratch/web.html" http://127.0.0.1:6767/; then break; fi
  if ! kill -0 "$pid" 2>/dev/null; then tail -10 "$scratch/paseo.log"; exit 1; fi
  sleep 0.25
done
test -s "$scratch/web.html" || { tail -10 "$scratch/paseo.log"; exit 1; }
paseo plugin install "$root" --json
paseo workspace create --isolation local --path "$DEMO_WORKSPACE" --title 'Synthetic OMP workspace' --json > "$scratch/workspace.json"
export DEMO_WORKSPACE_ID=$(node -p 'require(process.argv[1]).workspaceId' "$scratch/workspace.json")

cat > "$scratch/omp-browser.cjs" <<'JS'
const { chromium, devices } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const screenshotDir = process.env.SCREENSHOT_DIR;
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const {execFileSync} = require('node:child_process');
const base = 'http://127.0.0.1:6767';
const workspace = process.env.DEMO_WORKSPACE;
const global = `${process.env.HOME}/.omp/agent/config.yml`;
const local = `${workspace}/.omp/config.yml`;
function nativeValue() {
  return JSON.parse(execFileSync('omp',['config','get','steeringMode','--json'],{encoding:'utf8',cwd:workspace,timeout:10000})).value;
}
function nativeRules() {
  return JSON.parse(execFileSync('omp',['config','get','toolInterceptor.rules','--json'],{encoding:'utf8',cwd:workspace,timeout:10000})).value;
}
const defaults = JSON.parse(execFileSync('omp',['config','list','--json'],{encoding:'utf8',cwd:workspace,timeout:10000}))['toolInterceptor.rules'].value;
assert.ok(Array.isArray(defaults) && defaults.length > 0 && typeof defaults[0] === 'object');
const rules = [defaults[0],defaults[1] ?? defaults[0]];
const fixture = `# synthetic profile\nsteeringMode: one-at-a-time # preserve this note\nmodelRoles:\n  default: local-smoke/test-model\ntoolInterceptor:\n  rules: ${JSON.stringify(rules)}\n`;
(async () => {
  const browser = await chromium.launch({...(process.env.CHROME_PATH ? {executablePath:process.env.CHROME_PATH} : {}),args:['--no-sandbox']});
  let failures = 0;
  try {
    for (const [label, opts] of [['desktop',{viewport:{width:1440,height:900},deviceScaleFactor:2}], ['mobile',{...devices['Pixel 7'],viewport:{width:390,height:844},deviceScaleFactor:3}]]) {
      await fs.writeFile(global,fixture);
      await fs.rm(local,{force:true});
      const context = await browser.newContext(opts);
      await context.route('**/*', route => route.request().url().startsWith(`${base}/`) ? route.continue() : route.abort());
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      const text = name => page.getByText(name,{exact:true}).filter({visible:true});
      const button = name => page.getByRole('button',{name,exact:typeof name==='string'}).filter({visible:true});
      const click = locator => locator.first().click();
      const visible = locator => locator.first().waitFor({state:'visible'});
      const search = page.getByRole('textbox',{name:'Search settings'});
      try {
        await page.goto(base);
        const prompt = page.getByTestId('plugin-execution-approval');
        if (await prompt.waitFor({state:'visible', timeout:7000}).then(()=>true,()=>false)) {
          assert.match(await page.getByTestId('plugin-execution-approval-plugin').innerText(),/provider-settings|Runtime Provider Settings/);
          await click(button('Allow'));
          await prompt.waitFor({state:'hidden'});
        }
        if (label === 'mobile' && !(await button('Settings').isVisible())) await click(button('Open menu'));
        await click(button('Settings').or(text('Settings')));
        await click(text('Plugins'));
        await click(page.getByTestId('plugin-row-provider-settings').getByText('Runtime Provider Settings',{exact:true}));
        const host = new URL(page.url()).pathname.match(/\/hosts\/([^/]+)/)?.[1];
        assert.ok(host, 'Expected a host-specific Settings page');
        await click(button('Configure global settings for OMP (Oh My Pi)'));
        await visible(text('GLOBAL SCOPE'));
        await search.fill('toolInterceptor');
        const rulesEditor = page.getByRole('textbox',{name:'Rules JSON'});
        await visible(rulesEditor);
        assert.equal(await page.getByText('[object Object]',{exact:true}).count(),0);
        assert.deepEqual(JSON.parse(await rulesEditor.inputValue()),rules);
        await rulesEditor.fill('["invalid-rule"]');
        await click(button('Save JSON'));
        await visible(page.getByRole('alert').filter({hasText:/must be object/i}));
        assert.equal(await fs.readFile(global,'utf8'),fixture);
        await rulesEditor.fill(JSON.stringify([rules[1]],null,2));
        await click(button('Save JSON'));
        await visible(text('Saved. OMP reads these settings when it starts or reloads configuration.'));
        assert.deepEqual(nativeRules(),[rules[1]]);
        if (screenshotDir) await page.screenshot({path:`${screenshotDir}/rules-${label}.png`,animations:'disabled'});
        console.log(`${label}: structured rules remained objects, invalid strings rejected, native OMP readback passed`);
        await search.fill('steering mode');
        await click(button(/^Steering Mode:/i));
        await text('all').last().click();
        await visible(text('Saved. OMP reads these settings when it starts or reloads configuration.'));
        assert.equal(nativeValue(),'all');
        assert.match(await fs.readFile(global,'utf8'), /all # preserve this note/);
        await click(button(/^Steering Mode:/i));
        await text('one-at-a-time').last().click();
        await visible(text('Saved. OMP reads these settings when it starts or reloads configuration.'));
        const baseline = await fs.readFile(global,'utf8');
        assert.match(baseline, /steeringMode: one-at-a-time/);
        await click(button('Settings options'));
        await click(button('Raw YAML'));
        await visible(button('Validate and save raw YAML'));
        await visible(page.getByRole('textbox',{name:'Raw YAML configuration'}));
        if (label === 'desktop' && screenshotDir) await page.screenshot({path:`${screenshotDir}/desktop.png`});
        console.log(`${label}: OMP accepted global form edits; YAML comment and Raw YAML view verified`);
        await page.goto(`${base}/h/${host}/workspace/${process.env.DEMO_WORKSPACE_ID}`);
        if (label === 'mobile') {
          await click(button('Workspace actions'));
          await text('Workspace runtime settings').last().click();
          await click(button('Configure workspace settings for OMP (Oh My Pi)'));
        } else {
          if (!(await page.getByTestId('combined-model-selector').isVisible())) await click(button('Agent'));
          await click(page.getByTestId('combined-model-selector').filter({visible:true}));
          const provider = page.getByTestId('model-provider-omp').filter({visible:true});
          const detail = page.getByTestId('agent-controls-model').filter({visible:true});
          const model = page.locator('[data-testid^="model-row-omp-"]').filter({visible:true});
          await visible(provider.or(detail).or(model));
          if (!(await model.first().isVisible())) {
            if (!(await provider.first().isVisible())) await click(detail);
            await visible(provider.or(model));
            if (!(await model.first().isVisible())) await click(provider);
          }
          await click(model);
          await click(button('OMP Settings').or(page.locator('[title="OMP Settings"]')));
          await click(page.getByRole('button').filter({has:text(workspace)}));
        }
        await visible(text('WORKSPACE SCOPE'));
        await search.fill('steering mode');
        await visible(text('Inherited from Global'));
        await click(button(/^Steering Mode:/i));
        await text('all').last().click();
        await visible(text('Workspace Override'));
        assert.equal(nativeValue(),'all');
        assert.match(await fs.readFile(local,'utf8'), /steeringMode: all/);
        assert.equal(await fs.readFile(global,'utf8'),baseline);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
        if (label === 'mobile' && screenshotDir) await page.screenshot({path:`${screenshotDir}/phone.png`});
        await click(button(/^Reset to Global for .*steering/i));
        await visible(text('Inherited from Global'));
        assert.equal(nativeValue(),'one-at-a-time');
        console.log(`${label}: OMP consumed workspace-only override and inherited Global again on reset`);
      } catch(error) {
        failures++;
        console.log(`${label}: ${error.message}`);
        console.log((await page.locator('body').innerText()).slice(-1800));
        console.log('controls:', (await page.getByRole('button').evaluateAll(nodes=>nodes.map(n=>[n.getAttribute('aria-label'),n.getAttribute('data-testid'),n.textContent]).filter(xs=>xs.some(Boolean)))).slice(-22));
      } finally { await context.close(); }
    }
  } finally { await browser.close(); }
  if (failures) process.exitCode = 1;
})().catch(error=>{console.error(error); process.exitCode=1;});
JS
node "$scratch/omp-browser.cjs"
