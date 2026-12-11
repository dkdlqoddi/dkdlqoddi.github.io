/* Public read-only examples. No remote request is sent before a learner clicks. */
(() => {
  'use strict';
  const API_URL = 'https://api.github.com/repos/microsoft/vscode';
  const MCP_URL = 'https://mcp.deepwiki.com/mcp';
  const VERSION = '2025-03-26';
  const LIMIT = 512 * 1024;
  const byId = id => document.getElementById(id);
  const json = value => JSON.stringify(value, null, 2);
  const prices = { americano: 4500, latte: 5000 };
  let nextId = 1;
  let sessionId = null;
  let ready = false;
  let listing = false;
  let hasLog = false;

  function status(id, text, state = '') {
    const node = byId(id);
    node.textContent = text;
    node.dataset.state = state;
  }

  function display(id, text) {
    byId(id).textContent = text.length > 30000
      ? text.slice(0, 30000) + '\n\n[긴 응답의 앞부분 30,000자만 표시합니다.]'
      : text;
  }

  async function responseText(response) {
    if (!response.body) {
      const text = await response.text();
      if (new TextEncoder().encode(text).length > LIMIT) throw new Error('응답이 실습의 표시 한도(512 KiB)를 넘었습니다.');
      return text;
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = '', bytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > LIMIT) {
          await reader.cancel();
          throw new Error('응답이 실습의 표시 한도(512 KiB)를 넘었습니다.');
        }
        text += decoder.decode(value, { stream: true });
      }
      return text + decoder.decode();
    } finally { reader.releaseLock(); }
  }

  async function request(url, init, controller) {
    const response = await fetch(url, { ...init, credentials: 'omit', cache: 'no-store', signal: controller.signal });
    const text = await responseText(response);
    if (!response.ok) {
      const error = new Error(`HTTP ${response.status}: 원격 서비스가 요청을 처리하지 못했습니다.`);
      error.responseText = text.slice(0, 4000);
      throw error;
    }
    return { response, text };
  }

  function parseRpc(text, contentType, expectedId) {
    let messages;
    try {
      if (contentType.includes('text/event-stream')) {
        messages = text.split(/\r?\n\r?\n/).map(block => block.split(/\r?\n/)
          .filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n'))
          .filter(Boolean).filter(data => data !== '[DONE]').map(data => JSON.parse(data));
      } else {
        const parsed = JSON.parse(text);
        messages = Array.isArray(parsed) ? parsed : [parsed];
      }
    } catch { throw new Error('MCP 응답을 JSON 또는 SSE 형식으로 읽을 수 없습니다.'); }
    const message = messages.find(value => value && value.jsonrpc === '2.0' && value.id === expectedId);
    if (!message) throw new Error('보낸 요청과 일치하는 MCP 응답이 없습니다.');
    if (message.error) {
      throw new Error(`MCP 오류 ${message.error.code ?? ''}: ${String(message.error.message || '요청 처리 실패')}`);
    }
    if (!message.result || typeof message.result !== 'object') throw new Error('MCP 응답에 결과가 없습니다.');
    return message.result;
  }

  function logRequest(method, id, detail) {
    const list = byId('mcp-log');
    if (!hasLog) { list.replaceChildren(); hasLog = true; }
    const item = document.createElement('li');
    item.textContent = `${method}${id === undefined ? ' · 알림' : ` · id ${id}`}${detail ? ` · ${detail}` : ''}`;
    list.append(item);
  }

  async function rpc(method, params, controller, notification = false) {
    const payload = { jsonrpc: '2.0', ...(notification ? {} : { id: nextId++ }), method, params };
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
    if (method !== 'initialize') headers['MCP-Protocol-Version'] = VERSION;
    if (sessionId) headers['Mcp-Session-Id'] = sessionId;
    logRequest(method, payload.id, method === 'tools/call' ? `${params.name}(${JSON.stringify(params.arguments)})` : '');
    const { response, text } = await request(MCP_URL, { method: 'POST', headers, body: JSON.stringify(payload) }, controller);
    if (method === 'initialize') sessionId = response.headers.get('Mcp-Session-Id');
    if (notification) return;
    return parseRpc(text, response.headers.get('Content-Type') || '', payload.id);
  }

  function failure(error, controller, statusId, resultId) {
    const message = controller.signal.aborted
      ? '15초 안에 응답을 받지 못했습니다. 잠시 후 다시 시도하세요.'
      : error instanceof TypeError
        ? '네트워크 또는 브라우저의 연결 제한으로 요청하지 못했습니다.'
        : error.message;
    status(statusId, `실제 호출 실패 · ${message} 아래 예제 응답을 열어 비교할 수 있습니다.`, 'error');
    display(resultId, error.responseText ? `원격 서비스의 오류 응답:\n${error.responseText}` : '성공한 실제 응답이 없습니다. 예제 응답으로 자동 대체하지 않습니다.');
  }

  async function withDeadline(action, statusId, resultId) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try { await action(controller); }
    catch (error) { failure(error, controller, statusId, resultId); }
    finally { clearTimeout(timer); }
  }

  byId('cafe-form').addEventListener('submit', event => {
    event.preventDefault();
    const item = byId('cafe-item').value;
    const quantity = Number(byId('cafe-quantity').value);
    if (!Object.hasOwn(prices, item) || !Number.isInteger(quantity) || quantity < 1 || quantity > 9) {
      status('cafe-status', '수량은 정수 1~9로 입력해 주세요.', 'error');
      return;
    }
    const total = prices[item] * quantity;
    byId('cafe-request').textContent = `POST /orders\n${json({ item, quantity })}`;
    byId('cafe-response').textContent = json({ item, quantity, total, currency: 'KRW' });
    status('cafe-status', `모의 계산 완료 · ${quantity}잔 · 합계 ${total.toLocaleString('ko-KR')}원. 실제 주문은 전송하지 않았습니다.`, 'success');
  });

  byId('api-run').addEventListener('click', async () => {
    const button = byId('api-run');
    button.disabled = true;
    status('api-status', 'GitHub에 실제 요청을 보내고 있습니다…', 'loading');
    display('api-result', 'GET ' + API_URL);
    await withDeadline(async controller => {
      const { response, text } = await request(API_URL, { headers: { Accept: 'application/vnd.github+json' } }, controller);
      let value;
      try { value = JSON.parse(text); } catch { throw new Error('GitHub 응답이 올바른 JSON이 아닙니다.'); }
      if (!value || value.full_name !== 'microsoft/vscode' || typeof value.private !== 'boolean' || typeof value.name !== 'string') {
        throw new Error('예상한 공개 저장소 응답 형식이 아닙니다.');
      }
      display('api-result', json({ name: value.name, full_name: value.full_name, private: value.private, description: value.description, html_url: value.html_url }));
      status('api-status', `실제 응답 · HTTP ${response.status} · ${new Date().toLocaleTimeString('ko-KR')} · 응답의 일부 필드입니다.`, 'success');
    }, 'api-status', 'api-result');
    button.disabled = false;
  });

  byId('mcp-list').addEventListener('click', async () => {
    if (listing) return;
    listing = true;
    ready = false;
    sessionId = null;
    hasLog = false;
    byId('mcp-list').disabled = true;
    byId('mcp-call').disabled = true;
    status('mcp-status', 'DeepWiki 연결을 초기화하고 도구 목록을 조회합니다…', 'loading');
    display('mcp-result', 'POST ' + MCP_URL);
    await withDeadline(async controller => {
      const initialized = await rpc('initialize', { protocolVersion: VERSION, capabilities: {}, clientInfo: { name: 'api-mcp-cafe-lesson', version: '1.0.0' } }, controller);
      if (initialized.protocolVersion !== VERSION || !initialized.capabilities?.tools) {
        throw new Error('서버의 프로토콜 버전 또는 도구 기능이 이 실습과 맞지 않습니다.');
      }
      await rpc('notifications/initialized', {}, controller, true);
      const result = await rpc('tools/list', {}, controller);
      if (!Array.isArray(result.tools) || !result.tools.every(tool => tool && typeof tool.name === 'string' && tool.inputSchema?.type === 'object')) {
        throw new Error('도구 목록의 형식이 올바르지 않습니다.');
      }
      const tool = result.tools.find(tool => tool.name === 'read_wiki_structure');
      if (!tool || tool.inputSchema.properties?.repoName?.type !== 'string') {
        throw new Error('문서 목차 도구가 없거나 입력 형식이 변경되었습니다.');
      }
      display('mcp-result', json(result.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))));
      ready = true;
      status('mcp-status', `실제 도구 목록 · ${result.tools.length}개 확인 · 이제 문서 목차를 조회할 수 있습니다.`, 'success');
    }, 'mcp-status', 'mcp-result');
    listing = false;
    byId('mcp-list').disabled = false;
    byId('mcp-call').disabled = !ready;
  });

  byId('mcp-call').addEventListener('click', async () => {
    if (!ready || listing) return;
    byId('mcp-call').disabled = true;
    byId('mcp-list').disabled = true;
    status('mcp-status', 'read_wiki_structure 도구로 VS Code 문서 목차를 요청합니다…', 'loading');
    display('mcp-result', 'tools/call · read_wiki_structure · microsoft/vscode');
    await withDeadline(async controller => {
      const result = await rpc('tools/call', { name: 'read_wiki_structure', arguments: { repoName: 'microsoft/vscode' } }, controller);
      const text = Array.isArray(result.content)
        ? result.content.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n')
        : '';
      if (result.isError) throw new Error(`도구 실행 실패: ${text.slice(0, 500) || '서버가 오류를 반환했습니다.'}`);
      if (!text.trim()) throw new Error('도구 응답에 읽을 수 있는 문서 목차가 없습니다.');
      display('mcp-result', text);
      status('mcp-status', `실제 도구 응답 · microsoft/vscode 문서 목차 · ${new Date().toLocaleTimeString('ko-KR')}`, 'success');
    }, 'mcp-status', 'mcp-result');
    byId('mcp-list').disabled = false;
    byId('mcp-call').disabled = false;
  });

  document.querySelectorAll('[data-copy]').forEach(button => {
    button.addEventListener('click', async () => {
      const text = byId(button.dataset.copy).textContent;
      const row = button.closest('.copy-row');
      const message = row.querySelector('.copy-message');
      let timer;
      try {
        if (location.protocol === 'file:' || !window.isSecureContext || !navigator.clipboard?.writeText) throw new Error('select');
        await Promise.race([
          navigator.clipboard.writeText(text),
          new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('select')), 800); })
        ]);
        message.textContent = '복사했습니다.';
        row.nextElementSibling?.matches('.copy-fallback') && row.nextElementSibling.remove();
      } catch {
        let field = row.nextElementSibling;
        if (!field?.matches('.copy-fallback')) {
          field = document.createElement('textarea');
          field.className = 'copy-fallback';
          field.readOnly = true;
          field.setAttribute('aria-label', '직접 복사할 텍스트');
          row.after(field);
        }
        field.value = text;
        field.focus();
        field.select();
        message.textContent = '텍스트를 선택했습니다. Ctrl+C 또는 ⌘C로 복사하세요.';
      } finally { clearTimeout(timer); }
    });
  });

  let printDetails;
  window.addEventListener('beforeprint', () => {
    if (printDetails) return;
    printDetails = [...document.querySelectorAll('details')].map(node => ({ node, open: node.open }));
    printDetails.forEach(({ node }) => { node.open = true; });
  });
  window.addEventListener('afterprint', () => {
    printDetails?.forEach(({ node, open }) => { node.open = open; });
    printDetails = null;
  });
  document.querySelectorAll('[data-requires-js]').forEach(button => { button.disabled = false; });
})();
