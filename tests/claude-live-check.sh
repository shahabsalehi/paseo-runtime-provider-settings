set -euo pipefail

root=$PWD
scratch=$(mktemp -d)
export HOME=$scratch/home XDG_CONFIG_HOME=$scratch/home/.config XDG_DATA_HOME=$scratch/home/.local/share XDG_CACHE_HOME=$scratch/home/.cache
export PASEO_HOME=$HOME/.paseo PASEO_LISTEN=127.0.0.1:6767 PASEO_RELAY_ENABLED=false PASEO_WEB_UI_ENABLED=true
export PATH=$scratch/bin:$scratch/tools/node_modules/.bin:$PATH
export CLAUDE_CONFIG_DIR=$HOME/.claude CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
export ANTHROPIC_BASE_URL=http://127.0.0.1:6781 ANTHROPIC_AUTH_TOKEN=synthetic-local-test-token
export DEMO_WORKSPACE=$scratch/workspace
mkdir -p "$PASEO_HOME" "$scratch/bin" "$scratch/tools" "$CLAUDE_CONFIG_DIR" "$DEMO_WORKSPACE"
pid=
trap 'if test -n "$pid"; then kill "$pid" 2>/dev/null || :; wait "$pid" 2>/dev/null || :; fi' EXIT

npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck
npm test
npm install --prefix "$scratch/tools" --no-save --ignore-scripts --no-audit --no-fund --fetch-retries=0 --fetch-timeout=60000 @getpaseo/cli@0.22.1 @anthropic-ai/claude-code-linux-x64@2.1.358
binary=$(find "$scratch/tools/node_modules/@anthropic-ai/claude-code-linux-x64" -type f -executable -name 'claude*' -print -quit)
test -n "$binary"
ln -s "$binary" "$scratch/bin/claude"
claude --version
printf '%s\n' '{"pluginsEnabled":true,"features":{"dictation":{"enabled":false},"voiceMode":{"enabled":false}},"agents":{"providers":{"claude":{"enabled":true,"command":["claude"]}}}}' > "$PASEO_HOME/config.json"
printf '{"spinnerTipsEnabled":true}\n' > "$CLAUDE_CONFIG_DIR/settings.json"
# A previous installation's files must not create an OpenCode editor.
mkdir -p "$XDG_CONFIG_HOME/opencode"
printf '{}\n' > "$XDG_CONFIG_HOME/opencode/opencode.jsonc"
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
paseo workspace create --isolation local --path "$DEMO_WORKSPACE" --title 'Synthetic Claude workspace' --json > "$scratch/workspace.json"
export DEMO_WORKSPACE_ID=$(node -p 'require(process.argv[1]).workspaceId' "$scratch/workspace.json")

cat > "$scratch/claude-browser.cjs" <<'JS'
const { chromium, devices } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const screenshotDir = process.env.SCREENSHOT_DIR;
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const base = 'http://127.0.0.1:6767';
const workspace = process.env.DEMO_WORKSPACE;
const global = `${process.env.CLAUDE_CONFIG_DIR}/settings.json`;
const project = `${workspace}/.claude/settings.json`;
const local = `${workspace}/.claude/settings.local.json`;
const read = async file => JSON.parse(await fs.readFile(file,'utf8'));
(async () => {
  const browser = await chromium.launch({...(process.env.CHROME_PATH ? {executablePath:process.env.CHROME_PATH} : {}),args:['--no-sandbox']});
  let failures = 0;
  try {
    for (const [label, opts] of [['desktop',{viewport:{width:1440,height:900},deviceScaleFactor:2}], ['mobile',{...devices['Pixel 7'],viewport:{width:390,height:844},deviceScaleFactor:3}]]) {
      await fs.writeFile(global,'{"spinnerTipsEnabled":true}\n');
      await fs.rm(project,{force:true});
      await fs.mkdir(`${workspace}/.claude`,{recursive:true});
      await fs.writeFile(local,JSON.stringify({availableModels:['private-demo']}));
      const context = await browser.newContext(opts);
      await context.route('**/*', route => route.request().url().startsWith(`${base}/`) ? route.continue() : route.abort());
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      const text = name => page.getByText(name,{exact:true}).filter({visible:true});
      const button = name => page.getByRole('button',{name,exact:typeof name==='string'}).filter({visible:true});
      const click = locator => locator.first().click();
      const visible = locator => locator.first().waitFor({state:'visible'});
      const search = page.getByRole('textbox',{name:'Search settings'});
      const toggle = page.getByRole('switch',{name:'Spinner Tips Enabled',exact:true});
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
        const globalRow = button('Configure global settings for Claude Code');
        await visible(globalRow);
        assert.equal(await button(/^Configure global settings for /).count(),1);
        if (screenshotDir) await page.screenshot({path:`${screenshotDir}/installed-${label}.png`,animations:'disabled'});
        console.log(`${label}: only Claude Code listed despite leftover OpenCode configuration`);
        await globalRow.focus();
        assert.ok(await globalRow.evaluate(el => el === document.activeElement));
        await globalRow.press('Enter');
        await visible(text('GLOBAL SCOPE'));
        await click(button('Settings options'));
        await visible(button('Raw JSON'));
        assert.equal(await button(/^Write to:/).count(),0,'Global options must not offer workspace write targets');
        if (label === 'desktop' && screenshotDir) await page.screenshot({path:`${screenshotDir}/desktop.png`});
        await click(button('Back to settings'));
        await search.fill('spinnerTipsEnabled');
        await click(toggle);
        await visible(text('Saved. Claude Code reads settings from disk; settings already in use may need a new session.'));
        const baseline = await fs.readFile(global,'utf8');
        assert.equal((await read(global)).spinnerTipsEnabled,false);
        await click(button('Settings options'));
        await click(button('Raw JSON'));
        const raw = page.getByRole('textbox',{name:'Raw JSON configuration'});
        await visible(raw);
        await raw.focus();
        assert.equal(await raw.evaluate(el=>document.activeElement===el),true);
        for (const invalid of ['{','   ']) {
          await raw.fill(invalid);
          await click(button('Validate and save raw JSON'));
          await visible(page.getByText(invalid === '{' ? /syntax error/i : /ValueExpected/i).filter({visible:true}));
          assert.equal(await raw.inputValue(),invalid);
          assert.equal(await fs.readFile(global,'utf8'),baseline);
        }
        const draft = '{"spinnerTipsEnabled": true}\n';
        await raw.fill(draft);
        await click(button('Back to Options'));
        await visible(page.getByRole('alert').filter({hasText:'Save your draft'}));
        assert.equal(await raw.inputValue(),draft);
        const external = '{"spinnerTipsEnabled":true,"verbose":true}\n';
        await fs.writeFile(global,external);
        await click(button('Validate and save raw JSON'));
        await visible(page.getByText(/changed on disk/i).filter({visible:true}));
        assert.equal(await raw.inputValue(),draft);
        assert.equal(await fs.readFile(global,'utf8'),external);
        await click(button('Discard raw changes'));
        await raw.waitFor({state:'visible'});
        await page.waitForFunction(({value})=>document.querySelector('[aria-label="Raw JSON configuration"]')?.value===value,{value:external});
        await raw.fill(baseline);
        await click(button('Validate and save raw JSON'));
        await visible(text('Saved. Claude Code reads settings from disk; settings already in use may need a new session.'));
        for (let attempt=0; await fs.readFile(global,'utf8') !== baseline && attempt<120; attempt++) {
          await new Promise(resolve=>setTimeout(resolve,100));
        }
        assert.equal(await fs.readFile(global,'utf8'),baseline);
        console.log(`${label}: Global edits persisted; invalid JSON, dirty navigation and stale raw saves preserved the draft and file`);
        await page.goto(`${base}/h/${host}/workspace/${process.env.DEMO_WORKSPACE_ID}`);
        if (label === 'mobile') {
          await click(button('Workspace actions'));
          await text('Workspace runtime settings').last().click();
          await visible(button('Configure workspace settings for Claude Code'));
          assert.equal(await button(/^Configure workspace settings for /).count(),1);
          await click(button('Configure workspace settings for Claude Code'));
        } else {
          if (!(await page.getByTestId('combined-model-selector').isVisible())) await click(button('Agent'));
          await click(page.getByTestId('combined-model-selector').filter({visible:true}));
          const provider = page.getByTestId('model-provider-claude').filter({visible:true});
          const detail = page.getByTestId('agent-controls-model').filter({visible:true});
          const model = page.locator('[data-testid^="model-row-claude-"]').filter({visible:true});
          await visible(provider.or(detail).or(model));
          if (!(await model.first().isVisible())) {
            if (!(await provider.first().isVisible())) await click(detail);
            await visible(provider.or(model));
            if (!(await model.first().isVisible())) await click(provider);
          }
          await click(model);
          await click(button('Claude Code Settings').or(page.locator('[title="Claude Code Settings"]')));
          await click(page.getByRole('button').filter({has:text(workspace)}));
        }
        await visible(text(/^WORKSPACE SCOPE.*Local \(private\)/));
        await search.fill('spinnerTipsEnabled');
        await visible(text('Inherited from Global'));
        assert.equal(await toggle.isChecked(),false,'private form shows the inherited global false');
        await click(toggle);
        await visible(text('Workspace Override'));
        assert.equal((await read(local)).spinnerTipsEnabled,true);
        await assert.rejects(fs.stat(project),{code:'ENOENT'});
        await click(button(/^Settings options$/));
        await click(button(/^Write to: Local \(private\)$/));
        await text('Project (shared)').last().click();
        await click(button('Back to settings'));
        await search.fill('availableModels');
        const entry = page.getByPlaceholder('Add entry...');
        await entry.fill('shared-demo');
        await entry.press('Enter');
        await visible(button('Remove shared-demo'));
        assert.deepEqual((await read(project)).availableModels,['shared-demo']);
        assert.deepEqual((await read(local)).availableModels,['private-demo']);
        await visible(text(/^WORKSPACE SCOPE.*Project \(shared\)/));
        await search.fill('spinnerTipsEnabled');
        await visible(text('Inherited from Global'));
        assert.equal(await toggle.isChecked(),false,'shared form must ignore the private override');
        assert.equal((await read(project)).spinnerTipsEnabled,undefined);
        await click(toggle);
        await visible(text('Workspace Override'));
        for (let attempt=0; (await read(project)).spinnerTipsEnabled !== true && attempt<120; attempt++) {
          await new Promise(resolve=>setTimeout(resolve,100));
        }
        assert.equal((await read(project)).spinnerTipsEnabled,true);
        await click(toggle);
        for (let attempt=0; (await read(project)).spinnerTipsEnabled !== false && attempt<120; attempt++) {
          await new Promise(resolve=>setTimeout(resolve,100));
        }
        assert.equal((await read(project)).spinnerTipsEnabled,false);
        assert.equal((await read(local)).spinnerTipsEnabled,true);
        await click(button('Settings options'));
        await click(button(/^Write to: Project \(shared\)$/));
        await text('Local (private)').last().click();
        await click(button('Back to settings'));
        if (label === 'mobile' && screenshotDir) await page.screenshot({path:`${screenshotDir}/phone.png`});
        await click(button(/^Reset to inherited for .*spinner/i));
        await visible(text('Inherited from workspace settings'));
        assert.equal((await read(local)).spinnerTipsEnabled,undefined);
        assert.equal((await read(project)).spinnerTipsEnabled,false);
        assert.equal(await fs.readFile(global,'utf8'),baseline);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
        console.log(`${label}: local settings were private by default, project settings were separate, and local reset inherited shared`);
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
node "$scratch/claude-browser.cjs"
