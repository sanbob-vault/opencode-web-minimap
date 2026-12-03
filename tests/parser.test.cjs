'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  parseApiItem,
  getApiList,
  extractPartsText,
  extractContentText,
  cleanText,
  isLikelyOpenCodeRoute,
  getRouteSessionId,
  isBaseForCurrentServer,
  pruneForeignDomTurns
} = require('../opencode-web-minimap.user.js');

test('parseApiItem: v2 user', () => {
  const parsed = parseApiItem({
    info: {
      id: 'msg_user',
      sessionID: 'ses_test',
      type: 'user',
      text: '  Hello world  ',
      time: { created: 100 }
    },
    parts: []
  });

  assert.deepEqual(parsed, {
    kind: 'user',
    id: 'msg_user',
    parentID: null,
    sessionID: 'ses_test',
    text: 'Hello world',
    created: 100,
    completed: null
  });
});

test('parseApiItem: v2 assistant ignores reasoning, tool and synthetic text', () => {
  const parsed = parseApiItem({
    info: {
      id: 'msg_assistant',
      sessionID: 'ses_test',
      parentID: 'msg_user',
      type: 'assistant',
      content: [
        { type: 'reasoning', text: 'hidden' },
        { type: 'tool', tool: 'read' },
        { type: 'text', text: ' visible answer ' },
        { type: 'text', text: 'synthetic', synthetic: true },
        { type: 'text', text: 'ignored', ignored: true }
      ],
      time: { created: 101, completed: 102 }
    },
    parts: []
  });

  assert.deepEqual(parsed, {
    kind: 'assistant',
    id: 'msg_assistant',
    parentID: 'msg_user',
    sessionID: 'ses_test',
    text: 'visible answer',
    created: 101,
    completed: 102
  });
});

test('parseApiItem: v1 user and assistant through parts', () => {
  const user = parseApiItem({
    info: { id: 'msg_v1_user', role: 'user', time: { created: 1 } },
    parts: [{ type: 'text', text: 'v1 prompt' }]
  });
  assert.equal(user.kind, 'user');
  assert.equal(user.text, 'v1 prompt');
  assert.equal(user.parentID, null);

  const assistant = parseApiItem({
    info: {
      id: 'msg_v1_assistant',
      role: 'assistant',
      parentID: 'msg_v1_user',
      time: { created: 2, completed: 3 }
    },
    parts: [
      { type: 'text', text: 'v1 answer' },
      { type: 'text', text: 'skip me', synthetic: true }
    ]
  });
  assert.equal(assistant.kind, 'assistant');
  assert.equal(assistant.text, 'v1 answer');
  assert.equal(assistant.parentID, 'msg_v1_user');
  assert.equal(assistant.completed, 3);
});

test('parseApiItem: non-turn message types return null', () => {
  for (const type of [
    'synthetic',
    'idle',
    'model-switched',
    'agent-switched',
    'compaction'
  ]) {
    assert.equal(parseApiItem({ info: { id: `msg_${type}`, type } }), null, type);
  }
});

test('parseApiItem: invalid items return null', () => {
  assert.equal(parseApiItem(null), null);
  assert.equal(parseApiItem({}), null);
  assert.equal(parseApiItem({ info: { type: 'user' } }), null);
  assert.equal(parseApiItem({ info: { id: 42, type: 'user' } }), null);
});

test('getApiList: supported payload shapes', () => {
  assert.deepEqual(getApiList([{ id: 1 }]), [{ id: 1 }]);
  assert.deepEqual(getApiList({ data: [{ id: 2 }] }), [{ id: 2 }]);
  assert.deepEqual(getApiList({ messages: [{ id: 3 }] }), [{ id: 3 }]);
  assert.deepEqual(getApiList({ data: { id: 4 } }), [{ id: 4 }]);
  assert.deepEqual(getApiList({ data: {} }), [{}]);
  assert.equal(getApiList('nonsense'), null);
  assert.equal(getApiList(null), null);
});

test('extractPartsText / extractContentText ignore synthetic and ignored parts', () => {
  const parts = [
    { type: 'text', text: 'one' },
    { type: 'text', text: 'two', synthetic: true },
    { type: 'text', text: 'three', ignored: true },
    { type: 'text', text: 'four' },
    { type: 'tool', text: 'five' }
  ];
  assert.equal(extractPartsText(parts), 'one four');
  assert.equal(extractContentText(parts), 'one four');
  assert.equal(extractPartsText(null), '');
  assert.equal(extractContentText(undefined), '');
});

test('cleanText: whitespace, limit and empty values', () => {
  assert.equal(cleanText('  a   b  '), 'a b');
  assert.equal(cleanText('abcdef', 3), 'abc…');
  assert.equal(cleanText('abc   '), 'abc');
  assert.equal(cleanText('', 10), '');
  assert.equal(cleanText(null), '');
});

test('isLikelyOpenCodeRoute: session routes only', () => {
  for (const path of [
    '/session/ses_x',
    '/server/serverKey/session/ses_x',
    '/prefix/server/serverKey/session/ses_x',
    '/session/ses_x/',
    '/session/ses_x?foo=1',
    '/session/ses_x#hash',
    '/prefix/server/serverKey/session/ses_x?foo=1#hash'
  ]) {
    assert.equal(isLikelyOpenCodeRoute(path), true, path);
  }

  for (const path of [
    '/session/foo',
    '/session/ses_x/extra',
    '/prefix/session/ses_x',
    '/server/serverKey/session/ses_x/extra',
    '/foreign/session/ses_x',
    '/',
    ''
  ]) {
    assert.equal(isLikelyOpenCodeRoute(path), false, path);
  }
});

test('getRouteSessionId: returns only valid ses_ ids', () => {
  assert.equal(getRouteSessionId('/session/ses_x'), 'ses_x');
  assert.equal(getRouteSessionId('/server/serverKey/session/ses_x'), 'ses_x');
  assert.equal(getRouteSessionId('/prefix/server/serverKey/session/ses_x?x=1#h'), 'ses_x');
  assert.equal(getRouteSessionId('/session/foo'), null);
  assert.equal(getRouteSessionId('/session/ses_x/extra'), null);
});

test('isBaseForCurrentServer: origin and segment boundaries', () => {
  assert.equal(isBaseForCurrentServer('https://a/api', 'https://a', 'https://a'), true);
  assert.equal(
    isBaseForCurrentServer('https://a/opencode/api', 'https://a/opencode', 'https://a'),
    true
  );
  assert.equal(
    isBaseForCurrentServer('https://ui.local/api', 'https://a', 'https://ui.local'),
    true
  );
  assert.equal(isBaseForCurrentServer('https://a.evil/api', 'https://a', 'https://a'), false);
  assert.equal(isBaseForCurrentServer('https://b/api', 'https://a', 'https://a'), false);
  assert.equal(
    isBaseForCurrentServer('https://a/opencodeX/api', 'https://a/opencode', 'https://ui.local'),
    false
  );
  assert.equal(
    isBaseForCurrentServer('https://a/api?foo=1', 'https://a', 'https://a'),
    true
  );
});

test('pruneForeignDomTurns: drops DOM-only turn confirmed for another session', () => {
  const all = {
    ses_owner: {
      updatedAt: 1,
      items: [{ id: 'msg_x', seq: 10, fromApi: true, userText: 'owner' }]
    },
    ses_leak: {
      updatedAt: 2,
      items: [{ id: 'msg_x', seq: null, fromApi: false, userText: 'leak' }]
    }
  };

  const result = pruneForeignDomTurns(all);

  assert.equal(result.changed, true);
  assert.deepEqual(all.ses_owner.items.map((item) => item.id), ['msg_x']);
  assert.deepEqual(all.ses_leak.items, []);
  assert.equal(result.owners.get('msg_x'), 'ses_owner');
});

test('pruneForeignDomTurns: keeps DOM-only turn without authoritative owner', () => {
  const all = {
    ses_local: {
      updatedAt: 1,
      items: [
        { id: 'msg_local', seq: null, fromApi: false, userText: 'local' },
        { id: 'msg_known', seq: null, fromApi: false, userText: 'still local' }
      ]
    }
  };

  const result = pruneForeignDomTurns(all);

  assert.equal(result.changed, false);
  assert.deepEqual(all.ses_local.items.map((item) => item.id), ['msg_local', 'msg_known']);
  assert.equal(result.owners.size, 0);
});

test('pruneForeignDomTurns: accepts seeded owners from in-memory API data', () => {
  const all = {
    ses_owner: {
      updatedAt: 1,
      items: []
    },
    ses_leak: {
      updatedAt: 2,
      items: [{ id: 'msg_x', seq: null, fromApi: false, userText: 'dom' }]
    }
  };

  const result = pruneForeignDomTurns(all, new Map([['msg_x', 'ses_owner']]));

  assert.equal(result.changed, true);
  assert.deepEqual(all.ses_owner.items, []);
  assert.deepEqual(all.ses_leak.items, []);
  assert.equal(result.owners.get('msg_x'), 'ses_owner');
});

test('pruneForeignDomTurns: keeps authoritative turns alongside DOM-only owner', () => {
  const all = {
    ses_a: {
      updatedAt: 1,
      items: [{ id: 'msg_x', seq: null, fromApi: false, userText: 'dom' }]
    },
    ses_b: {
      updatedAt: 2,
      items: [{ id: 'msg_x', seq: 99, fromApi: true, userText: 'api' }]
    }
  };

  const result = pruneForeignDomTurns(all, new Map([['msg_x', 'ses_a']]));

  assert.equal(result.changed, false);
  assert.deepEqual(all.ses_a.items.map((item) => item.id), ['msg_x']);
  assert.deepEqual(all.ses_b.items.map((item) => item.id), ['msg_x']);
  assert.equal(result.owners.get('msg_x'), 'ses_a');
});
