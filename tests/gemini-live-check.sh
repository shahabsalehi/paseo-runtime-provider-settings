set -euo pipefail

root=$PWD
scratch=$(mktemp -d)
export HOME=$scratch/home XDG_CONFIG_HOME=$scratch/home/.config XDG_DATA_HOME=$scratch/home/.local/share XDG_CACHE_HOME=$scratch/home/.cache
export PASEO_HOME=$HOME/.paseo PASEO_LISTEN=127.0.0.1:6767 PASEO_RELAY_ENABLED=false PASEO_WEB_UI_ENABLED=true
export PATH=$scratch/tools/node_modules/.bin:$PATH
export GEMINI_API_KEY=synthetic-local-test-token GOOGLE_GEMINI_BASE_URL=http://127.0.0.1:6781
export DEMO_WORKSPACE=$scratch/workspace
mkdir -p "$PASEO_HOME" "$scratch/tools" "$HOME/.gemini" "$DEMO_WORKSPACE"
pid=
trap 'if test -n "$pid"; then kill "$pid" 2>/dev/null || :; wait "$pid" 2>/dev/null || :; fi' EXIT

npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck
npm test
npm install --prefix "$scratch/tools" --no-save --ignore-scripts --no-audit --no-fund --fetch-retries=0 --fetch-timeout=90000 @getpaseo/cli@0.22.1 @google/gemini-cli@0.74.1
gemini --version
node --input-type=module > "$PASEO_HOME/config.json" <<'JS'
const gemini = {extends:'acp',label:'Gemini CLI',command:['gemini','--acp'],models:[{id:'gemini-2.5-pro',label:'Gemini 2.5 Pro',isDefault:true}]};
console.log(JSON.stringify({
  pluginsEnabled:true,
  features:{dictation:{enabled:false},voiceMode:{enabled:false}},
  agents:{providers:{gemini,'gemini-cli':{...gemini,label:'Gemini restricted',paseoTools:{enabled:false}}}},
}));
JS
git -C "$DEMO_WORKSPACE" init -q
# Resolve the relative include directories from the same scratch root as the browser and ACP probe.
cd "$scratch"
export GEMINI_CLI_SYSTEM_SETTINGS_PATH=$scratch/system-settings.json
printf '{"telemetry":{"enabled":false}}\n' > "$GEMINI_CLI_SYSTEM_SETTINGS_PATH"
paseo daemon run > "$scratch/paseo.log" 2>&1 &
pid=$!
for attempt in $(seq 1 32); do
  if curl -fs -o "$scratch/web.html" http://127.0.0.1:6767/; then break; fi
  if ! kill -0 "$pid" 2>/dev/null; then tail -10 "$scratch/paseo.log"; exit 1; fi
  sleep 0.25
done
test -s "$scratch/web.html" || { tail -10 "$scratch/paseo.log"; exit 1; }
paseo plugin install "$root" --json
paseo workspace create --isolation local --path "$DEMO_WORKSPACE" --title 'Synthetic Gemini workspace' --json > "$scratch/workspace.json"
export DEMO_WORKSPACE_ID=$(node -p 'require(process.argv[1]).workspaceId' "$scratch/workspace.json")

cat > "$scratch/gemini-browser.cjs" <<'JS'
const { chromium, devices } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const screenshotDir = process.env.SCREENSHOT_DIR;
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const {spawn} = require('node:child_process');
const {createInterface} = require('node:readline');
const base = 'http://127.0.0.1:6767';
const workspace = process.env.DEMO_WORKSPACE;
const global = `${process.env.HOME}/.gemini/settings.json`;
const project = `${workspace}/.gemini/settings.json`;
const fixture = '{\n  // synthetic fixture\n  "ui": {\n    "showLineNumbers": false\n  },\n  "context": {"includeDirectories":["global-demo"]},\n  "mcpServers": {"review":{"url":"http://127.0.0.1:6781/sse"}}\n}\n';
async function probeNative() {
  const child = spawn('gemini',['--acp'],{cwd:workspace,stdio:['pipe','pipe','ignore']});
  const lines = createInterface({input:child.stdout});
  try {
    await new Promise((resolve,reject) => {
      const timer = setTimeout(()=>reject(new Error('Gemini ACP initialization timed out')),15000);
      const finish = (error) => { clearTimeout(timer); if (error) reject(error); else resolve(); };
      child.once('error',finish);
      child.once('exit',code=>finish(new Error(`Gemini ACP exited ${code}`)));
      lines.on('line',line=>{
        const reply = JSON.parse(line);
        if (reply.id !== 1) return;
        if (reply.result?.protocolVersion !== 1) return finish(new Error('Gemini did not acknowledge ACP initialization'));
        finish();
      });
      child.stdin.write(`${JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:1,clientCapabilities:{},clientInfo:{name:'paseo_test',version:'1.0.0'}}})}\n`);
    });
  } finally { lines.close(); child.stdin.end(); child.kill(); }
}
(async () => {
  for (const root of [process.cwd(),workspace,process.env.HOME]) {
    for (const name of ['global-demo','project-demo']) await fs.mkdir(`${root}/${name}`,{recursive:true});
  }
  await fs.writeFile(global,fixture);
  await probeNative();
  console.log('Gemini CLI completed native ACP initialization with the synthetic settings file');
  const browser = await chromium.launch({...(process.env.CHROME_PATH ? {executablePath:process.env.CHROME_PATH} : {}),args:['--no-sandbox']});
  let failures = 0;
  try {
    for (const [label, opts] of [['desktop',{viewport:{width:1440,height:900},deviceScaleFactor:2}], ['mobile',{...devices['Pixel 7'],viewport:{width:390,height:844},deviceScaleFactor:3}]]) {
      await fs.writeFile(global,fixture);
      await fs.rm(project,{force:true});
      const context = await browser.newContext(opts);
      await context.route('**/*', route => route.request().url().startsWith(`${base}/`) ? route.continue() : route.abort());
      const page = await context.newPage();
      page.setDefaultTimeout(13500);
      const text = name => page.getByText(name,{exact:true}).filter({visible:true});
      const button = name => page.getByRole('button',{name,exact:typeof name==='string'}).filter({visible:true});
      const click = locator => locator.first().click();
      const keyboardClick = async locator => { await locator.first().focus(); await page.keyboard.press('Enter'); };
      const visible = locator => locator.first().waitFor({state:'visible'});
      const search = page.getByRole('textbox',{name:'Search settings'});
      const toggle = page.getByRole('switch',{name:'Show Line Numbers',exact:true});
      const showLineNumbers = checked => visible(page.getByRole('switch',{name:'Show Line Numbers',exact:true,checked}));
      const showSetting = async () => {
        await search.fill('showLineNumbers');
        assert.equal(await page.getByRole('switch',{name:'Show Memory Usage',exact:true}).count(),0);
        await visible(toggle);
      };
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
        await click(button('Configure global settings for Gemini CLI'));
        await visible(text('GLOBAL SCOPE'));
        await click(button('Paseo tools, skills & MCP'));
        await visible(text('Paseo adds enabled tools automatically at launch. Nothing to copy.'));
        await click(button('Paseo provider: gemini'));
        await text('gemini-cli').last().click();
        await visible(text('Paseo tools are turned off for this provider. A native setting won’t turn them on.'));
        await keyboardClick(button('Back to settings'));
        await showSetting();
        await click(toggle);
        await visible(text('Saved. Start a new Gemini CLI session to apply these settings.'));
        const baseline = await fs.readFile(global,'utf8');
        assert.equal(baseline,fixture.replace('false','true'));
        await showLineNumbers(true);
        if (label === 'desktop' && screenshotDir) await page.screenshot({path:`${screenshotDir}/desktop.png`,animations:'disabled'});
        await click(button('Settings options'));
        await click(button('System Overrides'));
        const policy = page.getByRole('textbox',{name:'Raw JSONC configuration'});
        await visible(policy);
        assert.equal(await policy.isEditable(),false);
        assert.equal(await policy.inputValue(),await fs.readFile(process.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH,'utf8'));
        assert.equal(await button('Validate and save raw JSONC').count(),0);
        console.log(`${label}: managed file opened read-only with no Save action`);
        console.log(`${label}: saved Gemini Global settings and preserved the existing comment`);
        await page.goto(`${base}/h/${host}/workspace/${process.env.DEMO_WORKSPACE_ID}`);
        if (label === 'mobile') {
          await click(button('Workspace actions'));
          await text('Workspace runtime settings').last().click();
          await click(button('Configure workspace settings for Gemini CLI'));
        } else {
          if (!(await page.getByTestId('combined-model-selector').isVisible())) await click(button('Agent'));
          await click(page.getByTestId('combined-model-selector').filter({visible:true}));
          const provider = page.getByTestId('model-provider-gemini-cli').filter({visible:true});
          const detail = page.getByTestId('agent-controls-model').filter({visible:true});
          const model = page.locator('[data-testid^="model-row-gemini-cli-"]').filter({visible:true});
          await visible(provider.or(detail).or(model));
          if (!(await model.first().isVisible())) {
            if (!(await provider.first().isVisible())) await click(detail);
            await visible(provider.or(model));
            if (!(await model.first().isVisible())) await click(provider);
          }
          await click(model);
          await click(button('Gemini CLI Settings').or(page.locator('[title="Gemini CLI Settings"]')));
          await click(page.getByRole('button').filter({has:text(workspace)}));
        }
        await visible(text('WORKSPACE SCOPE'));
        await click(button('Paseo tools, skills & MCP'));
        if (label === 'mobile') {
          await click(button('Paseo provider: gemini'));
          await text('gemini-cli').last().click();
        } else {
          await visible(text('gemini-cli'));
          assert.equal(await button(/^Paseo provider:/).count(),0,'Composer policy is tied to its exact launch ID');
        }
        await visible(text('Paseo tools are turned off for this provider. A native setting won’t turn them on.'));
        if (screenshotDir) await page.screenshot({path:`${screenshotDir}/paseo-alias-${label}.png`,animations:'disabled'});
        console.log(`${label}: Gemini and gemini-cli keep distinct Paseo launch policies`);
        await keyboardClick(button('Back to settings'));
        await search.fill('includeDirectories');
        await visible(text('Inherited from Global'));
        const entry = page.getByPlaceholder('Add entry...');
        await entry.fill('project-demo');
        await entry.press('Enter');
        await visible(button('Remove project-demo'));
        await visible(text('Workspace entries'));
        assert.equal(await button('Remove global-demo').count(),0);
        assert.deepEqual(JSON.parse(await fs.readFile(project,'utf8')).context.includeDirectories,['project-demo']);
        assert.equal(await fs.readFile(global,'utf8'),baseline);
        await keyboardClick(button('Settings options'));
        await keyboardClick(button('Effective settings'));
        await search.fill('includeDirectories');
        await visible(text('Merged list'));
        await visible(text('Global entries included: [1 item]'));
        await visible(text('global-demo'));
        assert.equal(await text('global-demo').count(),1);
        await visible(text('project-demo'));
        if (screenshotDir) await page.screenshot({path:`${screenshotDir}/effective-${label}.png`,animations:'disabled'});
        await keyboardClick(button('Back to Options'));
        await keyboardClick(button('Back to settings'));
        await search.fill('mcpServers');
        await visible(text('review'));
        const timeout = page.getByText('Timeout',{exact:true}).first().locator('xpath=ancestor::div[.//input[@placeholder="0"]][1]//input[@placeholder="0"]').first();
        await timeout.fill('5000');
        await timeout.press('Enter');
        await visible(page.getByRole('alert').filter({hasText:/complete MCP server/i}));
        assert.equal(JSON.parse(await fs.readFile(project,'utf8')).mcpServers?.review,undefined);
        assert.equal(await fs.readFile(global,'utf8'),baseline);
        console.log(`${label}: merged directories appeared once; a timeout-only MCP replacement was rejected`);
        await showSetting();
        await visible(text('Inherited from Global'));
        await click(toggle);
        await visible(text('Workspace Override'));
        assert.equal(JSON.parse(await fs.readFile(project,'utf8')).ui.showLineNumbers,false);
        assert.equal(await fs.readFile(global,'utf8'),baseline);
        await showLineNumbers(false);
        if (label === 'mobile' && screenshotDir) await page.screenshot({path:`${screenshotDir}/phone.png`,animations:'disabled'});
        await click(button(/^Reset to Global for .*line numbers/i));
        await visible(text('Inherited from Global'));
        await showLineNumbers(true);
        assert.equal(JSON.parse(await fs.readFile(project,'utf8')).ui?.showLineNumbers,undefined);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
        console.log(`${label}: Gemini ACP composer saved a workspace-only override and reset to Global`);
      } catch(error) {
        failures++;
        console.log(`${label}: ${error.stack || error.message}`);
        console.log((await page.locator('body').innerText()).slice(-1800));
        console.log('controls:', (await page.getByRole('button').evaluateAll(nodes=>nodes.map(n=>[n.getAttribute('aria-label'),n.getAttribute('data-testid'),n.textContent]).filter(xs=>xs.some(Boolean)))).slice(-22));
      } finally { await context.close(); }
    }
  } finally { await browser.close(); }
  if (failures) process.exitCode = 1;
})().catch(error=>{console.error(error); process.exitCode=1;});
JS
node "$scratch/gemini-browser.cjs"
