set -euo pipefail

root=$PWD
scratch=$(mktemp -d)
export HOME=$scratch/home XDG_CONFIG_HOME=$scratch/home/.config XDG_DATA_HOME=$scratch/home/.local/share XDG_CACHE_HOME=$scratch/home/.cache
export PASEO_HOME=$HOME/.paseo PASEO_LISTEN=127.0.0.1:6767 PASEO_RELAY_ENABLED=false PASEO_WEB_UI_ENABLED=true
export PATH=$scratch/tools/node_modules/.bin:$PATH
export CODEX_HOME=$HOME/.codex OPENAI_BASE_URL=http://127.0.0.1:6781/v1 OPENAI_API_KEY=synthetic-local-test-token
export DEMO_WORKSPACE=$scratch/workspace
mkdir -p "$PASEO_HOME" "$scratch/tools" "$CODEX_HOME" "$DEMO_WORKSPACE"
pid=
trap 'if test -n "$pid"; then kill "$pid" 2>/dev/null || :; wait "$pid" 2>/dev/null || :; fi' EXIT

npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck
npm test
npm install --prefix "$scratch/tools" --no-save --ignore-scripts --no-audit --no-fund --fetch-retries=0 --fetch-timeout=90000 @getpaseo/cli@0.22.1 @openai/codex@0.180.0
codex --version
printf '%s\n' '{"pluginsEnabled":true,"features":{"dictation":{"enabled":false},"voiceMode":{"enabled":false}},"agents":{"providers":{"codex":{"enabled":true,"command":["codex"]}}}}' > "$PASEO_HOME/config.json"
git -C "$DEMO_WORKSPACE" init -q
git -C "$HOME" init -q
paseo daemon run > "$scratch/paseo.log" 2>&1 &
pid=$!
for attempt in $(seq 1 32); do
  if curl -fs -o "$scratch/web.html" http://127.0.0.1:6767/; then break; fi
  if ! kill -0 "$pid" 2>/dev/null; then tail -10 "$scratch/paseo.log"; exit 1; fi
  sleep 0.25
done
test -s "$scratch/web.html" || { tail -10 "$scratch/paseo.log"; exit 1; }
paseo plugin install "$root" --json
paseo workspace create --isolation local --path "$DEMO_WORKSPACE" --title 'Synthetic Codex workspace' --json > "$scratch/workspace.json"
paseo workspace create --isolation local --path "$HOME" --title 'Synthetic home workspace' --json > "$scratch/home.json"
export DEMO_WORKSPACE_ID=$(node -p 'require(process.argv[1]).workspaceId' "$scratch/workspace.json")
mkdir -p "$DEMO_WORKSPACE/nested"
paseo workspace create --isolation local --path "$DEMO_WORKSPACE/nested" --title 'Synthetic nested Codex workspace' --json > "$scratch/nested.json"

cat > "$scratch/codex-browser.cjs" <<'JS'
const { chromium, devices } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const screenshotDir = process.env.SCREENSHOT_DIR;
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const {spawn,execFileSync} = require('node:child_process');
const {createInterface} = require('node:readline');
const base = 'http://127.0.0.1:6767';
const workspace = process.env.DEMO_WORKSPACE;
const global = `${process.env.CODEX_HOME}/config.toml`;
const project = `${workspace}/.codex/config.toml`;
const fixture = `# synthetic Codex settings\nhide_agent_reasoning = false  # keep formatting\n\n[projects."${workspace}"]\ntrust_level = "trusted"\n`;
async function nativeValue(cwd = workspace) {
  const child = spawn('codex',['app-server'],{cwd,stdio:['pipe','pipe','ignore']});
  const lines = createInterface({input:child.stdout});
  const send = msg => child.stdin.write(`${JSON.stringify(msg)}\n`);
  try {
    return await new Promise((resolve,reject) => {
      const timer = setTimeout(()=>reject(new Error('Codex config/read timed out')),10000);
      const finish = (error,value) => { clearTimeout(timer); if (error) reject(error); else resolve(value); };
      child.once('error',finish);
      child.once('exit',code=>finish(new Error(`Codex app-server exited ${code}`)));
      lines.on('line',line=>{
        const reply = JSON.parse(line);
        if (reply.error) return finish(new Error(reply.error.message));
        if (reply.id === 0) {
          send({method:'initialized'});
          send({id:1,method:'config/read',params:{cwd,includeLayers:true}});
        } else if (reply.id === 1) finish(null,reply.result.config.hide_agent_reasoning);
      });
      send({id:0,method:'initialize',params:{clientInfo:{name:'paseo_test',version:'1.0.0'}}});
    });
  } finally { lines.close(); child.stdin.end(); child.kill(); }
}
(async () => {
  const browser = await chromium.launch({...(process.env.CHROME_PATH ? {executablePath:process.env.CHROME_PATH} : {}),args:['--no-sandbox']});
  let failures = 0;
  try {
    for (const [label, opts] of [['desktop',{viewport:{width:1440,height:900},deviceScaleFactor:2}], ['mobile',{...devices['Pixel 7'],viewport:{width:390,height:844},deviceScaleFactor:3}]]) {
      await fs.writeFile(global,fixture);
      const review = `${process.env.CODEX_HOME}/review.config.toml`;
      const quick = `${process.env.CODEX_HOME}/quick.config.toml`;
      const reviewText = '# profile\nmodel = "gpt-5.1"\nmodel_reasoning_effort = "high"\n\n[mcp_servers.readback]\ncommand = "synthetic-not-run"\nenabled = false\n';
      const quickText = 'model = "gpt-5"\nmodel_reasoning_effort = "low"\nhide_agent_reasoning = true\n';
      await fs.writeFile(review, reviewText);
      await fs.writeFile(quick, quickText);
      await fs.rm(project,{force:true});
      await fs.rm(`${workspace}/nested/.codex/config.toml`,{force:true});
      const context = await browser.newContext(opts);
      await context.route('**/*', route => route.request().url().startsWith(`${base}/`) ? route.continue() : route.abort());
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      const text = name => page.getByText(name,{exact:true}).filter({visible:true});
      const button = name => page.getByRole('button',{name,exact:typeof name==='string'}).filter({visible:true});
      const click = locator => locator.first().click();
      const visible = locator => locator.first().waitFor({state:'visible'});
      const search = page.getByRole('textbox',{name:'Search settings'});
      const toggle = page.getByRole('switch',{name:'Hide Agent Reasoning',exact:true});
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
        await click(button('Configure global settings for Codex'));
        await visible(text('GLOBAL SCOPE'));
        const selectProfile = async name => {
          const picker = button(/^Profile preview:/).first();
          await picker.focus();
          assert.ok(await picker.evaluate(el=>document.activeElement===el));
          if (label === 'desktop') await picker.press('Enter'); else await picker.tap();
          await text(name).last().click();
        };
        await selectProfile('quick');
        await search.fill('hide_agent_reasoning');
        await visible(text('Effective source: quick.config.toml'));
        assert.ok(await toggle.isChecked());
        await selectProfile('review');
        await visible(text('Inherited from Global'));
        assert.equal(await toggle.isChecked(),false);
        await click(toggle);
        await visible(text('Effective source: review.config.toml'));
        assert.match(await fs.readFile(review,'utf8'),/hide_agent_reasoning = true/);
        const servers = JSON.parse(execFileSync('codex',['--profile','review','mcp','list','--json'],{encoding:'utf8',cwd:workspace,timeout:15000}));
        assert.ok(servers.some(item=>item.name==='readback' && !item.enabled));
        await click(button(/^Reset to base for .*reasoning/i));
        await visible(text('Inherited from Global'));
        assert.doesNotMatch(await fs.readFile(review,'utf8'),/hide_agent_reasoning/);
        assert.match(await fs.readFile(review,'utf8'),/# profile/);
        assert.equal(await fs.readFile(quick,'utf8'),quickText);
        assert.equal(await fs.readFile(global,'utf8'),fixture);
        if (screenshotDir) await page.screenshot({path:`${screenshotDir}/profile-${label}.png`});
        await selectProfile('Base settings');
        await visible(button('Profile preview: Base settings'));
        await search.fill('hide_agent_reasoning');
        await click(toggle);
        await visible(text('Saved. Start a new Codex session to apply these settings.'));
        const baseline = await fs.readFile(global,'utf8');
        assert.equal(baseline,fixture.replace('reasoning = false','reasoning = true'));
        assert.equal(await nativeValue(),true);
        if (label === 'desktop' && screenshotDir) await page.screenshot({path:`${screenshotDir}/desktop.png`});
        await click(button('Settings options'));
        await click(button('Raw TOML'));
        await visible(button('Validate and save raw TOML'));
        await visible(page.getByRole('textbox',{name:'Raw TOML configuration'}));
        console.log(`${label}: Codex read the Global value saved from Paseo; comments and spacing survived`);
        await page.goto(`${base}/h/${host}/workspace/${process.env.DEMO_WORKSPACE_ID}`);
        if (label === 'mobile') {
          await click(button('Workspace actions'));
          await text('Workspace runtime settings').last().click();
          await click(button('Configure workspace settings for Codex'));
        } else {
          if (!(await page.getByTestId('combined-model-selector').isVisible())) await click(button('Agent'));
          await click(page.getByTestId('combined-model-selector').filter({visible:true}));
          const provider = page.getByTestId('model-provider-codex').filter({visible:true});
          const detail = page.getByTestId('agent-controls-model').filter({visible:true});
          const model = page.locator('[data-testid^="model-row-codex-"]').filter({visible:true});
          await visible(provider.or(detail).or(model));
          if (!(await model.first().isVisible())) {
            if (!(await provider.first().isVisible())) await click(detail);
            await visible(provider.or(model));
            if (!(await model.first().isVisible())) await click(provider);
          }
          await click(model);
          await click(button('Codex Settings').or(page.locator('[title="Codex Settings"]')));
          await click(page.getByRole('button').filter({has:text(workspace)}));
        }
        await visible(text('WORKSPACE SCOPE'));
        await search.fill('hide_agent_reasoning');
        await visible(text('Inherited from Global'));
        await click(toggle);
        await visible(text('Workspace Override'));
        assert.match(await fs.readFile(project,'utf8'), /hide_agent_reasoning = false/);
        assert.equal(await fs.readFile(global,'utf8'),baseline);
        assert.equal(await nativeValue(),false);
        await click(button(/^Reset to Global for .*reasoning/i));
        await visible(text('Inherited from Global'));
        assert.equal(await nativeValue(),true);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
        console.log(`${label}: Codex read the workspace-only override and inherited Global again on reset`);
        await fs.mkdir(`${workspace}/.codex`,{recursive:true});
        await fs.writeFile(project,'hide_agent_reasoning = false\n');
        await click(button('Settings options'));
        await click(button(/^Workspace: Synthetic Codex workspace$/));
        await text('Synthetic nested Codex workspace').last().click();
        await click(button('Back to settings'));
        await search.fill('hide_agent_reasoning');
        await visible(text('Inherited from project'));
        assert.equal(await nativeValue(`${workspace}/nested`),false);
        await click(toggle);
        await visible(text('Workspace Override'));
        assert.match(await fs.readFile(`${workspace}/nested/.codex/config.toml`,'utf8'), /hide_agent_reasoning = true/);
        assert.equal(await nativeValue(`${workspace}/nested`),true);
        await click(button(/^Reset to inherited/i));
        await visible(text('Inherited from project'));
        assert.equal(await nativeValue(`${workspace}/nested`),false);
        assert.equal(await fs.readFile(project,'utf8'),'hide_agent_reasoning = false\n');
        console.log(`${label}: Codex nested workspace inherited the registered project value after reset`);
        await click(button('Settings options'));
        await click(button(/^Workspace: Synthetic nested Codex workspace$/));
        await text('Synthetic home workspace').last().click();
        await click(button('Back to settings'));
        await visible(text('This workspace scope is read-only.'));
        await visible(text('Shared configuration file'));
        await search.fill('hide_agent_reasoning');
        await visible(toggle);
        assert.ok(await toggle.isDisabled());
        if (label === 'mobile' && screenshotDir) await page.screenshot({path:`${screenshotDir}/phone.png`});
        await click(button('Settings options'));
        assert.equal(await button('Raw TOML').count(),0);
        assert.equal(await fs.readFile(global,'utf8'),baseline);
        console.log(`${label}: home workspace could not edit, reset, or open Raw for its shared Global file`);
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
node "$scratch/codex-browser.cjs"
