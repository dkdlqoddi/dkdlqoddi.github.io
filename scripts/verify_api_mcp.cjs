/* Exercise the learner-facing protocol flow and failures without paid services. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '..');
const base = process.env.SITE_URL || 'http://127.0.0.1:8000';
const artifacts = process.env.ARTIFACT_DIR || '/tmp/presentation-api-mcp-check';
const route = '/slides/llm-agent-basics/practice.html';
const apiURL = 'https://api.github.com/repos/microsoft/vscode';
const mcpURL = 'https://mcp.deepwiki.com/mcp';
fs.mkdirSync(artifacts, { recursive: true });
const tool = { name: 'read_wiki_structure', description: '문서 목차', inputSchema: { type: 'object', properties: { repoName: { type: 'string' } }, required: ['repoName'] } };

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
    page.on('pageerror', error => errors.push(error.message));
    let apiMode = 'ok', mcpMode = 'sse';
    const calls = [];
    await page.route(apiURL, async route => {
      calls.push({ type: 'api' });
      assert(!route.request().headers().authorization);
      if (apiMode === 'offline') return route.abort('internetdisconnected');
      if (apiMode === 'limit') return route.fulfill({ status: 429, contentType: 'application/json', body: '{"message":"rate limit"}' });
      if (apiMode === 'invalid') return route.fulfill({ contentType: 'application/json', body: 'not-json' });
      if (apiMode === 'large') return route.fulfill({ contentType: 'application/json', body: 'x'.repeat(512 * 1024 + 1) });
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ name: 'vscode', full_name: 'microsoft/vscode', private: false, description: '<img src=x onerror=alert(1)>', html_url: 'https://github.com/microsoft/vscode' }) });
    });
    await page.route(mcpURL, async route => {
      const request = route.request().postDataJSON();
      calls.push({ type: 'mcp', ...request });
      assert(!route.request().headers().authorization);
      if (request.method === 'notifications/initialized') return route.fulfill({ status: 202, body: '' });
      let result;
      if (request.method === 'initialize') {
        assert.equal(request.params.protocolVersion, '2025-03-26');
        result = { protocolVersion: mcpMode === 'version' ? 'unsupported' : '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'test-public', version: '1' } };
      } else if (request.method === 'tools/list') {
        assert.equal(route.request().headers()['mcp-protocol-version'], '2025-03-26');
        result = { tools: mcpMode === 'missing' ? [] : [tool] };
      } else if (request.method === 'tools/call') {
        assert.deepEqual(request.params, { name: 'read_wiki_structure', arguments: { repoName: 'microsoft/vscode' } });
        result = { content: [{ type: 'text', text: mcpMode === 'tool-error' ? '목차 조회 거부' : 'VS Code 문서 목차\n- 확장 시스템\n- 터미널' }], isError: mcpMode === 'tool-error' };
      } else { throw new Error('Unexpected method: ' + request.method); }
      let message = { jsonrpc: '2.0', id: mcpMode === 'wrong-id' ? -1 : request.id, result };
      if (mcpMode === 'rpc-error' && request.method === 'tools/list') message = { jsonrpc: '2.0', id: request.id, error: { code: -32602, message: '잘못된 입력' } };
      if (mcpMode === 'invalid' && request.method === 'tools/list') return route.fulfill({ contentType: 'text/event-stream', body: 'event: message\ndata: {broken}\n\n' });
      return route.fulfill({ contentType: mcpMode === 'json' ? 'application/json' : 'text/event-stream', body: mcpMode === 'json' ? JSON.stringify(message) : `: keepalive\n\nevent: message\ndata: ${JSON.stringify(message)}\n\n` });
    });
    const waitState = (id, state) => page.waitForFunction(({ id, state }) => document.getElementById(id).dataset.state === state, { id, state });
    const load = async () => {
      await page.goto(base + route);
      await page.waitForFunction(() => !document.getElementById('api-run').disabled);
    };
    await load();
    assert.equal(calls.length, 0, 'No external requests on page load');
    assert(await page.locator('#mcp-call').isDisabled(), 'Cannot call a tool before discovery');
    await page.selectOption('#cafe-item', 'latte');
    await page.fill('#cafe-quantity', '3');
    await page.locator('#cafe-quantity').press('Enter');
    assert.equal(JSON.parse(await page.locator('#cafe-response').textContent()).total, 15000);
    await page.fill('#cafe-quantity', '1.5');
    await page.locator('#cafe-form button').click();
    assert.equal(await page.locator('#cafe-quantity').evaluate(el => el.validity.stepMismatch), true);
    assert.equal(JSON.parse(await page.locator('#cafe-response').textContent()).total, 15000, 'Invalid quantity does not overwrite valid result');
    assert.equal(calls.length, 0, 'Cafe simulation stays offline');

    await page.locator('#api-run').click();
    await waitState('api-status', 'success');
    assert.equal(JSON.parse(await page.locator('#api-result').textContent()).full_name, 'microsoft/vscode');
    assert.equal(await page.locator('img[src="x"]').count(), 0, 'Remote response is text, never HTML');
    for (const [mode, expected] of [['limit', /HTTP 429/], ['invalid', /JSON/], ['offline', /네트워크/], ['large', /512 KiB/]]) {
      apiMode = mode;
      await page.locator('#api-run').click();
      await waitState('api-status', 'error');
      assert.match(await page.locator('#api-status').textContent(), expected);
      assert(!await page.locator('#api-result').textContent().then(text => text.includes('"private": false')), 'Errors never become example successes');
      assert(await page.locator('#api-run').isEnabled(), 'Retry remains available');
    }
    for (const format of ['sse', 'json']) {
      mcpMode = format;
      await load();
      const first = calls.length;
      await page.locator('#mcp-list').click();
      await waitState('mcp-status', 'success');
      assert(await page.locator('#mcp-call').isEnabled());
      await page.locator('#mcp-call').click();
      await page.waitForFunction(() => document.getElementById('mcp-result').textContent.includes('확장 시스템'));
      assert.deepEqual(calls.slice(first).map(call => call.method), ['initialize', 'notifications/initialized', 'tools/list', 'tools/call']);
    }
    for (const [mode, expected] of [['version', /프로토콜/], ['missing', /목차 도구/], ['rpc-error', /-32602/], ['invalid', /JSON 또는 SSE/], ['wrong-id', /일치하는 MCP/]]) {
      mcpMode = mode;
      await load();
      await page.locator('#mcp-list').click();
      await waitState('mcp-status', 'error');
      assert.match(await page.locator('#mcp-status').textContent(), expected);
      assert(await page.locator('#mcp-call').isDisabled());
    }
    mcpMode = 'sse';
    await load();
    await page.locator('#mcp-list').click();
    await waitState('mcp-status', 'success');
    mcpMode = 'tool-error';
    await page.locator('#mcp-call').click();
    await waitState('mcp-status', 'error');
    assert.match(await page.locator('#mcp-status').textContent(), /도구 실행 실패.*목차 조회 거부/);

    // A hung request must be bounded; the clock removes the real 15-second wait.
    const timeoutPage = await browser.newPage();
    await timeoutPage.clock.install();
    let attempted = false;
    await timeoutPage.route(apiURL, () => { attempted = true; });
    await timeoutPage.goto(base + route);
    await timeoutPage.locator('#api-run').click();
    await timeoutPage.waitForTimeout(20);
    assert(attempted);
    await timeoutPage.clock.fastForward(16000);
    await timeoutPage.waitForFunction(() => document.getElementById('api-status').dataset.state === 'error');
    assert.match(await timeoutPage.locator('#api-status').textContent(), /15초/);
    await timeoutPage.close();

    // Clipboard rejection and file:// must both offer selectable text.
    await load();
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => Promise.reject(new Error('denied')) } }));
    await page.locator('details:has(#api-command) summary').click();
    await page.locator('[data-copy="api-command"]').click();
    assert.equal(await page.locator('.copy-fallback').inputValue(), await page.locator('#api-command').textContent());
    assert(await page.locator('.copy-fallback').evaluate(el => el.selectionStart === 0 && el.selectionEnd === el.value.length));
    const oldOpen = await page.locator('details').evaluateAll(nodes => nodes.map(node => node.open));
    await page.evaluate(() => dispatchEvent(new Event('beforeprint')));
    assert(await page.locator('details').evaluateAll(nodes => nodes.every(node => node.open)));
    await page.evaluate(() => dispatchEvent(new Event('afterprint')));
    assert.deepEqual(await page.locator('details').evaluateAll(nodes => nodes.map(node => node.open)), oldOpen);

    for (const width of [320, 390, 768]) {
      await page.setViewportSize({ width, height: 900 });
      await load();
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `Practice overflow at ${width}`);
    }
    await page.screenshot({ path: path.join(artifacts, 'practice-mobile.png'), fullPage: true });
    await page.goto(pathToFileURL(path.join(root, 'slides/llm-agent-basics/practice.html')).href);
    await page.locator('details:has(#mcp-command) summary').click();
    await page.locator('[data-copy="mcp-command"]').click();
    assert(await page.locator('.copy-fallback').isVisible());

    // Copy just the HTML: external local styles are unavailable, inline fallback must work.
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cafe-single-file-'));
    const single = path.join(temp, 'cafe-demo.html');
    fs.copyFileSync(path.join(root, 'slides/llm-agent-basics/cafe-demo.html'), single);
    await page.goto(pathToFileURL(single).href);
    await page.fill('#americano', '2');
    await page.fill('#latte', '3');
    assert.equal(await page.locator('#total').textContent(), '합계 24,000원');
    await page.fill('#latte', '0');
    assert.match(await page.locator('#error').textContent(), /정수 1~9/);
    assert.equal(await page.locator('#total').textContent(), '합계 24,000원');
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    fs.rmSync(temp, { recursive: true });

    if (process.env.LIVE_PUBLIC === '1') {
      const live = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
      live.on('pageerror', error => errors.push(error.message));
      await live.goto(base + route);
      await live.locator('#api-run').click();
      await live.waitForFunction(() => ['success', 'error'].includes(document.getElementById('api-status').dataset.state));
      assert.equal(await live.locator('#api-status').getAttribute('data-state'), 'success', await live.locator('#api-status').textContent());
      await live.locator('#mcp-list').click();
      await live.waitForFunction(() => ['success', 'error'].includes(document.getElementById('mcp-status').dataset.state));
      assert.equal(await live.locator('#mcp-status').getAttribute('data-state'), 'success', await live.locator('#mcp-status').textContent());
      await live.locator('#mcp-call').click();
      await live.waitForFunction(() => ['success', 'error'].includes(document.getElementById('mcp-status').dataset.state));
      assert.equal(await live.locator('#mcp-status').getAttribute('data-state'), 'success', await live.locator('#mcp-status').textContent());
      assert.match(await live.locator('#mcp-result').textContent(), /VS Code|microsoft\/vscode/i);
      await live.locator('#mcp').screenshot({ path: path.join(artifacts, 'mcp-live.png') });
      console.log('PASS live public GitHub API + initialized DeepWiki MCP discovery and tool call');
      await live.close();
    }
    assert.deepEqual(errors, []);
    console.log('PASS API/MCP: no automatic remote calls; input validation; JSON/SSE lifecycle; HTTP, protocol, tool, format, network, size and timeout errors; text-safe output; clipboard fallback; print restore; mobile; file://; standalone cafe.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
