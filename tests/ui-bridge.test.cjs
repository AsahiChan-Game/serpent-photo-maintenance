'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function createUi() {
  const handlers = new Map(), elements = new Map(), pendingMessages = [], timers = new Map();
  let sequence = 0;
  function element(id) {
    if (elements.has(id)) return elements.get(id);
    const result = {
      textContent: '', value: '', disabled: true, children: [], className: '',
      classList: {toggle() {}},
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
      addEventListener(event, handler) { handlers.set(id + ':' + event, handler); },
    };
    elements.set(id, result); return result;
  }
  const parent = {postMessage: message => pendingMessages.push(message)};
  const window = {parent, addEventListener: (name, handler) => handlers.set(name, handler)};
  const document = {body: element('body'), getElementById: element,
    querySelectorAll: () => [element('check'), element('refresh')], createElement: name => element(name + '-' + ++sequence)};
  for (const id of ['originalsPath', 'libraryPath']) element(id);
  const fixture = {
    window, document, URLSearchParams,
    location: {search: '?contributionId=local.photography.storage-inspector.workspace', pathname: '/instance-test/entry/ui/index.html'},
    crypto: {randomUUID: () => 'request-' + ++sequence},
    setTimeout: callback => { const id = ++sequence; timers.set(id, callback); return id; },
    clearTimeout: id => timers.delete(id),
  };
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../entry/ui/ui.js'), 'utf8'), fixture, {filename: 'storage-ui.js'});
  const receive = (message, source = parent) => handlers.get('message')({source, data: message});
  const mount = () => receive({type: 'plugin-ui.view-mounted', contributionId: 'local.photography.storage-inspector.workspace', instanceId: 'instance-test', scope: 'library', libraryId: 'fixture-library'});
  const respond = async (request, value) => {
    await receive({type: request.type === 'plugin-ui.invoke-command' ? 'plugin-ui.command-result' : 'plugin-ui.storage.result', requestId: request.requestId, ok: true, value});
    await Promise.resolve();
  };
  return {elements, pendingMessages, timers, handlers, receive, mount, respond};
}

test('view waits for a matching library mount and does not run checks automatically', async () => {
  const ui = createUi();
  assert.equal(ui.pendingMessages.length, 1);
  assert.equal(ui.pendingMessages[0].type, 'plugin-ui.ready');
  assert.equal(ui.pendingMessages[0].scope, 'library');
  await ui.receive({type: 'plugin-ui.view-mounted', contributionId: 'wrong', instanceId: 'instance-test', scope: 'library', libraryId: 'fixture-library'});
  assert.equal(ui.pendingMessages.length, 1);
  const mounted = ui.mount();
  assert.equal(ui.pendingMessages.at(-1).key, 'storage-config');
  await ui.respond(ui.pendingMessages.at(-1), {originalsPath: 'D:\\Photos', libraryPath: 'C:\\Catalog'});
  assert.equal(ui.pendingMessages.at(-1).key, 'storage-report');
  await ui.respond(ui.pendingMessages.at(-1), null);
  await mounted;
  assert.equal(ui.elements.get('originalsPath').value, 'D:\\Photos');
  assert.equal(ui.elements.get('check').disabled, false);
  assert.equal(ui.pendingMessages.some(item => item.type === 'plugin-ui.invoke-command'), false);
  assert.equal(ui.timers.size, 0);
});

test('explicit check saves only this plugin config then invokes local command id, and reads bare response value', async () => {
  const ui = createUi(); const mounted = ui.mount();
  await ui.respond(ui.pendingMessages.at(-1), null);
  await ui.respond(ui.pendingMessages.at(-1), null);
  await mounted;
  ui.elements.get('originalsPath').value = 'D:\\Photos';
  ui.elements.get('libraryPath').value = 'C:\\Catalog';
  const submitted = ui.handlers.get('config:submit')({preventDefault() {}});
  const save = ui.pendingMessages.at(-1);
  assert.equal(save.type, 'plugin-ui.storage.set');
  assert.equal(save.key, 'storage-config');
  assert.equal(save.value.originalsPath, 'D:\\Photos');
  assert.equal('scope' in save, false); // UI host already binds the library scope.
  await ui.respond(save);
  const command = ui.pendingMessages.at(-1);
  assert.equal(command.type, 'plugin-ui.invoke-command');
  assert.equal(command.commandId, 'check');
  await ui.respond(command);
  assert.equal(ui.pendingMessages.at(-1).key, 'storage-report');
  await ui.respond(ui.pendingMessages.at(-1), {checkedAt: '2026-01-01T00:00:00Z', libraryName: 'Fixture', items: [{label: '原片目录', ok: false, message: '目录不存在。'}], notes: ['只读测试']});
  await submitted;
  assert.equal(ui.elements.get('results').children.length, 1);
  assert.equal(ui.elements.get('notes').children.length, 1);
  assert.match(ui.elements.get('message').textContent, /Fixture/);
  assert.equal(ui.timers.size, 0);
});

test('messages from a different window are ignored and unmount disables actions', async () => {
  const ui = createUi();
  await ui.receive({type: 'plugin-ui.view-mounted', contributionId: 'local.photography.storage-inspector.workspace', instanceId: 'instance-test', scope: 'library', libraryId: 'fixture-library'}, {});
  assert.equal(ui.pendingMessages.length, 1);
  const mounted = ui.mount();
  await ui.respond(ui.pendingMessages.at(-1), null);
  await ui.respond(ui.pendingMessages.at(-1), null);
  await mounted;
  await ui.receive({type: 'plugin-ui.view-unmounted', contributionId: 'local.photography.storage-inspector.workspace', instanceId: 'instance-test'});
  assert.equal(ui.elements.get('check').disabled, true);
  assert.equal(ui.elements.get('refresh').disabled, true);
});
