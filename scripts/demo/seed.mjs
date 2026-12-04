#!/usr/bin/env node
/*
 * Seeds the scratch OpenCode db (started via serve.sh) with a synthetic
 * demo session: 8 user turns with markdown replies, no model needed.
 *
 * Shapes are copied from real v2.2.6 rows (session_message.data).
 *   node scripts/demo/seed.mjs <sessionId>
 */
import { DatabaseSync } from 'node:sqlite';
import process from 'node:process';

const DB_PATH = process.env.OC_DB ?? '/tmp/opencode/oc-data/opencode/opencode.db';
const sessionId = process.argv[2];
if (!sessionId) { console.error('usage: seed.mjs <sessionId>'); process.exit(1); }

const MODEL_U = { modelID: 'glm-5.3-flash', providerID: 'opencode-go', variant: 'max' };
const MODEL_A = { id: 'glm-5.3-flash', providerID: 'opencode-go', variant: 'max' };

const b62 = (n) => Array.from({ length: n }, () => '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'[Math.floor(Math.random() * 62)]).join('');
const hex = (n) => Math.floor(Math.random() * 16 ** n).toString(16).padStart(n, '0');

/* turn index → msg id with a lexically increasing hex prefix */
const msgId = (i, off) => `msg_${(0x23f214d0 + i * 0x210 + off).toString(16).padStart(8, '0')}${hex(4)}${b62(14)}`;

const turns = [
  ['When should I reach for a Set instead of an array?',
    `**Short version:** use a \`Set\` when you care about **uniqueness** or need fast **membership checks**. Use an array when you care about **order with duplicates**, **indexing**, or heavy transformation pipelines.

| Need | Reach for |
| --- | --- |
| Unique values, no duplicates | \`Set\` |
| Frequent "does this exist?" checks | \`Set\` — \`has()\` is O(1) |
| Positional access, duplicates | Array |
| Map / filter / reduce chains | Array |

\`\`\`js
// Deduplication
const unique = [...new Set([1, 2, 2, 3])]; // [1, 2, 3]

// Fast membership across many checks
const allowed = new Set(["admin", "editor"]);
if (allowed.has(user.role)) { /* ... */ }
\`\`\``],
  ['How do I profile a slow React render?',
    `- Wrap the subtree in \`<Profiler>\` and read \`actualDuration\` per commit.
- Record the interaction in DevTools → Profiler, then sort commits by duration.
- Suspicious signs: commits over 16 ms, or a wide re-render triggered by a leaf state change.

\`\`\`jsx
<Profiler id="search" onRender={track}>
  <Results query={query} />
</Profiler>
\`\`\``],
  ['Explain git rebase vs merge for stale branches',
    `**Merge** keeps history as it happened — a stale branch lands with a single merge commit. **Rebase** replays your commits on top of the target, so the branch reads as if it was written today.

Rule of thumb: rebase unpushed local work, merge shared branches.

\`\`\`sh
git fetch origin && git rebase origin/main
\`\`\``],
  ['Write a debounce hook for a search input',
    `Here's a \`useDebouncedValue\` hook. It keeps the last committed value and updates it after the input goes quiet for \`delay\` ms — the field stays snappy, the fetch fires once.

\`\`\`ts
function useDebouncedValue<T>(value: T, delay = 300): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(t);
  }, [value, delay]);

  return debounced;
}

// usage
const query = useDebouncedValue(input, 300);
useEffect(() => { search(query); }, [query]);
\`\`\``],
  ['Why is my docker build cache missing?',
    `- \`COPY . .\` invalidates every layer below it on any edit — copy only what changes.
- Put rarely-changing steps (system deps, lockfiles) first.
- Use \`--mount=type=cache\` for package managers (requires BuildKit).`],
  ['Summarize our API error-handling conventions',
    `- Every handler returns \`ok: false\` with a stable, namespaced \`code\`.
- 4xx carries a human-readable message; 5xx logs details server-side only.
- Retries belong to the client with backoff — never inside handlers.`],
  ['Convert this callback chain to async/await',
    `\`\`\`js
const data  = await fetchUser(id);
const perms = await fetchPerms(data.role);
render({ data, perms });
\`\`\``],
  ['Draft release notes for v2.4.4',
    `- Live revert tracking over the server event stream — staged, cancelled and committed.
- Fork isolation: child sessions build their own tick history, no bookmark inheritance.
- Safer hash jumps with visibility verification before the highlight appears.`],
];

const db = new DatabaseSync(DB_PATH);
const sess = db.prepare('select id, directory from session_v2 where id = ?').get(sessionId);
if (!sess) { console.error('session not found: ' + sessionId); process.exit(1); }

const insMsg = db.prepare(
  'insert into session_message (id, session_id, type, seq, time_created, time_updated, data) values (?, ?, ?, ?, ?, ?, ?)');

const now = Date.now();
const existing = db.prepare('select count(*) c from session_message where session_id = ?').get(sessionId).c;
if (existing > 0) { console.error('session already has messages; refusing to double-seed'); process.exit(1); }

const put = () => {
  db.exec('begin');
  try {
    turns.forEach(([prompt, reply], i) => {
    const tUser = now + i * 45000;
    const tAsst = tUser + 2400;
    const user = {
      metadata: { displayText: prompt, comments: [], attachments: [], agent: 'build', model: MODEL_U },
      time: { created: tUser },
      text: prompt,
      files: [],
      agents: [],
    };
    const assistant = {
      time: { created: tAsst, streamed: tAsst + 100, completed: tAsst + 2600 },
      agent: 'build',
      model: MODEL_A,
      content: [{ type: 'text', text: reply }],
    };
    insMsg.run(msgId(i, 0), sessionId, 'user', 4 + i * 10, tUser, tUser, JSON.stringify(user));
    insMsg.run(msgId(i, 1), sessionId, 'assistant', 5 + i * 10, tAsst, tAsst + 2600, JSON.stringify(assistant));
    });
    db.exec('commit');
  } catch (e) {
    db.exec('rollback');
    throw e;
  }
};
put();

/* tokens for the header badge, like "11k · $0.00" */
db.prepare(`update session_v2 set tokens_input = 11500, tokens_output = 2400,
  tokens_reasoning = 600, tokens_cache_read = 0, tokens_cache_write = 0,
  cost = 0, time_updated = ? where id = ?`).run(now + turns.length * 45000, sessionId);

console.log('seeded', turns.length, 'turns into', sessionId);
db.close();
