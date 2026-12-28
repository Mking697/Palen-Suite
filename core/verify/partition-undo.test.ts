/**
 * Undo/redo for partition edits — scoped to one room's own history (see
 * `snapshotPartitions`/`undoPartitions`/`redoPartitions` in `web/app.js`).
 *
 * Run:  node core/verify/partition-undo.test.ts
 *
 * `web/app.js` is a plain script with no imports, so it is run the way
 * `core/verify/web.test.ts` runs it — in a `node:vm` context over a stub
 * DOM — rather than re-deriving the same undo/redo logic here. This harness
 * is a trimmed copy of that one's, extended with the two things this file
 * needs that the shared one does not: `document.addEventListener` actually
 * captures listeners (so a simulated Ctrl+Z can be fired), and
 * `document.activeElement`/`tagName` are settable, so the "don't hijack an
 * input box" guard can be exercised both ways.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';

const ROOT = join(import.meta.dirname, '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

let passed = 0;
function t(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.log(`  ✗ ${name}`);
    console.log(`      ${(e as Error).message.split('\n')[0]}`);
    process.exitCode = 1;
  }
}

/* ---------- a minimal stub DOM, enough for app.js to boot and render ---------- */

type Kid = StubEl | { textContent: string };

class StubEl {
  tag: string;
  className = '';
  children: Kid[] = [];
  attrs: Record<string, unknown> = {};
  listeners = new Map<string, Array<(ev: unknown) => void>>();
  value: unknown = '';
  checked = false;
  disabled = false;
  ownText = '';
  html = '';
  style: Record<string, unknown> = {};
  dataset: Record<string, string> = {};
  parentNode: StubEl | null = null;
  scrollTop = 0;
  #selStart = 0;
  #selEnd = 0;
  get selectionStart() {
    return this.#selStart;
  }
  set selectionStart(v: number) {
    this.#selStart = v;
  }
  get selectionEnd() {
    return this.#selEnd;
  }
  set selectionEnd(v: number) {
    this.#selEnd = v;
  }
  get tagName() {
    return this.tag.toUpperCase();
  }
  classList = { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false };

  constructor(tag: string) {
    this.tag = tag;
  }
  append(...kids: unknown[]) {
    for (const k of kids) {
      if (k == null || k === false) continue;
      if (k instanceof StubEl) k.parentNode = this;
      this.children.push(k as Kid);
    }
  }
  appendChild(k: Kid) {
    this.append(k);
    return k;
  }
  replaceChildren(...kids: unknown[]) {
    this.children = [];
    this.append(...kids);
  }
  contains(node: unknown): boolean {
    for (const n of walk(this)) if (n === node) return true;
    return false;
  }
  setSelectionRange(start: number, end: number) {
    this.#selStart = start;
    this.#selEnd = end;
  }
  remove() {}
  scrollTo() {}
  scrollIntoView() {}
  focus() {
    activeElement = this;
  }
  click() {
    this.fire('click');
  }
  setAttribute(k: string, v: unknown) {
    this.attrs[k] = v;
    if (k === 'value') this.value = v;
    if (k === 'checked') this.checked = true;
    if (k === 'disabled') this.disabled = true;
  }
  getAttribute(k: string) {
    return this.attrs[k];
  }
  addEventListener(type: string, fn: (ev: unknown) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener() {}
  getBoundingClientRect() {
    return { x: 0, y: 0, left: 0, top: 0, right: 900, bottom: 640, width: 900, height: 640 };
  }
  querySelector() {
    return null;
  }
  querySelectorAll() {
    return [];
  }
  closest() {
    return null;
  }
  set textContent(v: string) {
    this.ownText = String(v);
  }
  get textContent(): string {
    return textOf(this);
  }
  set innerHTML(v: string) {
    this.html = String(v);
    this.children = [];
  }
  get innerHTML(): string {
    return this.html;
  }
  /** Fire a handler the way the browser would when the estimator acts. */
  fire(type: string, ev: Record<string, unknown> = {}) {
    for (const fn of this.listeners.get(type) ?? []) {
      fn({ target: this, preventDefault() {}, stopPropagation() {}, ...ev });
    }
  }
}

/** Which element has the cursor — settable directly, unlike the shared harness. */
let activeElement: StubEl | null = null;

const textOf = (n: unknown): string => {
  if (n == null) return '';
  if (typeof n === 'string') return n;
  const e = n as StubEl;
  return (e.ownText ?? '') + (e.children ?? []).map(textOf).join('');
};

function* walk(n: Kid): Generator<StubEl> {
  if (!(n instanceof StubEl)) return;
  yield n;
  for (const k of n.children) yield* walk(k);
}

const labelled = (root: StubEl, label: string) =>
  [...walk(root)].find((n) => n.tag === 'label' && textOf(n).trim().startsWith(label));

const inputOf = (label: StubEl | undefined) =>
  label && [...walk(label)].find((n) => n.tag === 'input');

const selectOf = (label: StubEl | undefined) =>
  label && [...walk(label)].find((n) => n.tag === 'select');

const buttonByText = (root: StubEl, text: string) =>
  [...walk(root)].find((n) => n.tag === 'button' && textOf(n).trim() === text);

const flush = async () => {
  for (let i = 0; i < 50; i++) await Promise.resolve();
  await new Promise((r) => setImmediate(r));
};
const settle = async () => {
  await new Promise((r) => setTimeout(r, 320));
  await flush();
};

/** The keydown listeners `web/app.js` registers on `document`, captured so the test can fire them. */
const docKeydownListeners: Array<(ev: unknown) => void> = [];

const document = {
  createElement: (tag: string) => new StubEl(tag),
  createTextNode: (text: string) => ({ textContent: String(text) }),
  createDocumentFragment: () => new StubEl('#fragment'),
  querySelector: (sel: string) => ids.get(sel) ?? null,
  querySelectorAll: (sel: string) => (sel.includes('data-file') ? fileButtons : []),
  getElementById: (id: string) => ids.get(`#${id}`) ?? null,
  addEventListener: (type: string, fn: (ev: unknown) => void) => {
    if (type === 'keydown') docKeydownListeners.push(fn);
  },
  body: new StubEl('body'),
  documentElement: new StubEl('html'),
  get activeElement() {
    return activeElement;
  },
};

/** Fire the keydown app.js registered on `document`, as the browser would. */
const fireKeydown = (ev: Record<string, unknown>) => {
  for (const fn of docKeydownListeners) fn({ preventDefault() {}, stopPropagation() {}, ...ev });
};

const ids = new Map<string, StubEl>();
const APP_IDS = [
  '#form',
  '#out',
  '#jobNo',
  '#density',
  '#printBtn',
  '#mailBtn',
  '#catalogBtn',
  '#catalog',
  '#catalogBody',
  '#catalogBack',
  '#jobSearch',
  '#jobList',
  '#jobSearchMsg',
  '#fileMenu',
  '#accountMenu',
  '#accountBtn',
  '#accountPanel',
  '#gate',
  '#gateForm',
  '#gateReason',
  '.form',
];
for (const id of APP_IDS) ids.set(id, new StubEl('div'));

const fileButtons = ['new', 'open', 'save', 'saveAs', 'delete'].map((what) => {
  const b = new StubEl('button');
  b.attrs['data-file'] = what;
  return b;
});

const posts: Array<{ url: string; body: unknown }> = [];
const errors: unknown[] = [];

const RENDER_REPLY = {
  jobNo: 'HI-',
  density: 40,
  rooms: ['Room 1'],
  blocks: [],
  grand: {
    panelQty: 0,
    ppgiQty: 0,
    plyQty: 0,
    chemWeight: 0,
    areaSqmt: 0,
    chemWeightText: '0.00',
    areaSqmtText: '0.00',
  },
  flashing: { rooms: [], totalRmtr: 0, totalRmtrText: '0.00' },
  problems: [],
  layout: { drawable: false, reason: 'stub' },
  sheet: { drawable: false, reason: 'stub' },
  drawings: [],
  model3d: { faces: [], skipped: [] },
};

const routes: Record<string, unknown> = {
  '/api/config': { accounts: false, accountsReason: 'no DB configured' },
  '/api/rules': {
    materials: { PPGI: [0.4] },
    defaultSkin: { material: 'PPGI', thickness: 0.4 },
    doorTypes: [{ key: 'flush', label: 'Flush Door', thickness: 0 }],
    doorCores: ['Puf'],
    doorHands: ['LHS', 'RHS'],
    lCutMinWallTh: 50,
    doorTopMinWallHeight: 3050,
    floorMaterials: ['PPGI', 'Ply', 'AL. CHQ'],
    floorLayers: [
      { material: 'PPGI', th: 0.4 },
      { material: 'Puf', th: 0 },
      { material: 'Ply', th: 12 },
      { material: 'AL. CHQ', th: 2 },
    ],
    flashingTypes: ['U Flashing', 'Gutter Flashing'],
  },
  '/api/jobs': [],
  '/api/render': RENDER_REPLY,
};

const fetchStub = (url: string, init?: { method?: string; body?: string }) => {
  const route = Object.keys(routes)
    .filter((k) => url.startsWith(k))
    .sort((a, b) => b.length - a.length)[0];
  if (init?.method && init.method !== 'GET') {
    posts.push({ url, body: init.body ? JSON.parse(init.body) : null });
  }
  if (route === undefined) return Promise.reject(new Error(`no stub route for ${url}`));
  const data = routes[route];
  return Promise.resolve({
    ok: true,
    status: 200,
    json: () => Promise.resolve(typeof data === 'string' ? JSON.parse(data) : data),
    text: () => Promise.resolve(typeof data === 'string' ? data : JSON.stringify(data)),
  });
};

const stored = new Map<string, string>();
const localStorage = {
  getItem: (k: string) => stored.get(k) ?? null,
  setItem: (k: string, v: string) => void stored.set(k, String(v)),
  removeItem: (k: string) => void stored.delete(k),
};

const win: Record<string, unknown> = {
  print: () => {},
  devicePixelRatio: 1,
  addEventListener: () => {},
  localStorage,
  prompt: () => null,
  confirm: () => true,
  requestAnimationFrame: (fn: () => void) => {
    fn();
    return 1;
  },
};

const ctx: Record<string, unknown> = {
  document,
  fetch: fetchStub,
  console: { log: () => {}, warn: () => {}, error: (...a: unknown[]) => errors.push(a) },
  location: { hash: '', href: 'http://127.0.0.1:5173/' },
  localStorage,
  window: win,
  requestAnimationFrame: (fn: () => void) => {
    fn();
    return 1;
  },
  setTimeout,
  clearTimeout,
  URL,
  Blob: class {},
  FileReader: class {
    result: unknown = null;
    onload: (() => void) | null = null;
  },
  Math,
  JSON,
  Date,
};
ctx.globalThis = ctx;
createContext(ctx);

// the page loads auth.js then app.js as two plain scripts sharing one global
// scope, same order the browser does
for (const src of [read('web/auth.js'), read('web/app.js')]) {
  runInContext(src, ctx, { filename: 'browser-script.js' });
}

await settle();

const form = () => ids.get('#form')!;

/* ---------- helpers that drive the real Partitions UI ---------- */

const state = () => runInContext('state', ctx) as any;
const activeRoom = () => state().rooms[state().active];
/** Pull a value out of the vm's own realm into plain JS objects/arrays, so
 *  `assert.deepEqual` never compares against the vm context's own Array
 *  prototype (which differs from this file's, and trips Node's realm check
 *  even when the values are identical). */
const snap = (x: unknown) => JSON.parse(JSON.stringify(x));

/** Give room 0 a single starting partition, directly — setup, not a test. */
function seedOnePartition() {
  runInContext(
    `(() => {
      const r = state.rooms[state.active];
      r.partitions = [{ points: [[500, 0], [2500, 0]], thickness: 100 }];
      r.partitionUndo = [];
      r.partitionRedo = [];
    })()`,
    ctx,
  );
  runInContext('renderForm(); refresh();', ctx);
}

/** The Partitions group's own container, re-found after every `renderForm()`. */
function partitionsGroup(): StubEl {
  const h3 = [...walk(form())].find((n) => n.tag === 'h3' && textOf(n).trim() === 'Partitions');
  return h3!.parentNode!;
}

console.log('\n  partition undo/redo\n');

await t('it boots app.js with no error', () => {
  assert.deepEqual(errors, [], 'the script logged an error while booting');
  assert.ok(form().children.length > 0, 'the form is empty');
});

await t('Ctrl+Z on a room with no partition history does nothing, and does not throw', () => {
  runInContext('renderForm();', ctx);
  assert.equal(activeRoom().partitions.length, 0);
  assert.doesNotThrow(() => fireKeydown({ key: 'z', ctrlKey: true }));
  assert.equal(activeRoom().partitions.length, 0, 'nothing should have changed');
  assert.deepEqual(errors, []);
});

await t('add-then-undo removes the partition that was just added', async () => {
  runInContext(
    `state.partitionDraft = { roomIndex: state.active, p1: [500, 0], p2: [2500, 0], length: 2000, thickness: 100 };`,
    ctx,
  );
  runInContext('renderForm();', ctx);
  const addBtn = buttonByText(partitionsGroup(), 'Add partition');
  assert.ok(addBtn, 'no "Add partition" button on the draft card');
  addBtn!.fire('click');
  await flush();

  const r = activeRoom();
  assert.equal(r.partitions.length, 1, 'the partition was not added');
  assert.equal(r.partitionUndo.length, 1, 'adding should have snapshotted undo history');

  runInContext('renderForm();', ctx);
  const undoBtn = buttonByText(partitionsGroup(), 'Undo');
  assert.ok(undoBtn, 'no Undo button');
  assert.ok(!undoBtn!.disabled, 'Undo should be enabled right after an add');
  undoBtn!.fire('click');
  await flush();

  assert.equal(activeRoom().partitions.length, 0, 'undo did not remove the added partition');
});

await t('undo-then-redo restores the partition', async () => {
  const r = activeRoom();
  assert.equal(r.partitions.length, 0, 'setup: nothing placed yet');
  assert.equal(r.partitionRedo.length, 1, 'the undo above should have left one redo step');

  runInContext('renderForm();', ctx);
  const redoBtn = buttonByText(partitionsGroup(), 'Redo');
  assert.ok(redoBtn, 'no Redo button');
  assert.ok(!redoBtn!.disabled, 'Redo should be enabled right after an undo');
  redoBtn!.fire('click');
  await flush();

  const after = activeRoom();
  assert.equal(after.partitions.length, 1, 'redo did not bring the partition back');
  assert.deepEqual(snap(after.partitions[0].points[0]), [500, 0]);
  assert.deepEqual(snap(after.partitions[0].points[1]), [2500, 0]);
  assert.equal(after.partitions[0].thickness, 100);
});

await t('a Length field edit is undoable, and flips p1/p2 back and forth', () => {
  seedOnePartition();
  const before = snap(activeRoom().partitions[0]);

  const lenLabel = labelled(partitionsGroup(), 'Length');
  const lenInput = inputOf(lenLabel);
  assert.ok(lenInput, 'no Length input for the seeded partition');
  lenInput!.value = '1000';
  lenInput!.fire('input');

  const edited = snap(activeRoom().partitions[0]);
  assert.notEqual(
    edited.points[1][0] - edited.points[0][0],
    before.points[1][0] - before.points[0][0],
    'the length did not change',
  );
  assert.equal(activeRoom().partitionUndo.length, 1, 'the field edit did not snapshot undo history');

  assert.ok(runInContext('undoPartitions(state.rooms[state.active])', ctx), 'undo reported nothing to do');
  const reverted = snap(activeRoom().partitions[0]);
  assert.deepEqual(reverted.points[0], before.points[0], 'p1 did not come back');
  assert.deepEqual(reverted.points[1], before.points[1], 'p2 did not come back');

  assert.ok(runInContext('redoPartitions(state.rooms[state.active])', ctx), 'redo reported nothing to do');
  const redone = snap(activeRoom().partitions[0]);
  assert.deepEqual(redone.points[0], edited.points[0]);
  assert.deepEqual(redone.points[1], edited.points[1]);
});

await t('a Thickness and a Direction edit are both undoable', () => {
  seedOnePartition();
  const r0 = () => activeRoom();

  const thLabel = labelled(partitionsGroup(), 'Thickness');
  const thInput = inputOf(thLabel);
  thInput!.value = '150';
  thInput!.fire('input');
  assert.equal(r0().partitions[0].thickness, '150');
  assert.ok(undoLast(), 'undo of the thickness edit did nothing');
  assert.equal(r0().partitions[0].thickness, 100, 'thickness did not come back');

  runInContext('renderForm();', ctx);
  const dirLabel = labelled(partitionsGroup(), 'Direction');
  const dirSelect = selectOf(dirLabel);
  assert.ok(dirSelect, 'no Direction select');
  const beforeDir = snap(r0().partitions[0]);
  dirSelect!.value = 'v';
  dirSelect!.fire('change');
  const afterDir = snap(r0().partitions[0]);
  assert.notDeepEqual(afterDir.points[0], beforeDir.points[0], 'direction toggle did not change the ends');
  assert.ok(undoLast(), 'undo of the direction edit did nothing');
  assert.deepEqual(snap(r0().partitions[0].points[0]), beforeDir.points[0], 'direction did not come back');
  assert.deepEqual(snap(r0().partitions[0].points[1]), beforeDir.points[1]);
});

function undoLast(): boolean {
  return runInContext('undoPartitions(state.rooms[state.active])', ctx) as boolean;
}

await t('"Center in room" is undoable', () => {
  seedOnePartition();
  // move it off-centre first, directly, so Center has something to do
  runInContext(
    `(() => { const p = state.rooms[state.active].partitions[0]; p.points = [[0, 0], [500, 0]]; })()`,
    ctx,
  );
  const before = snap(activeRoom().partitions[0]);
  runInContext('renderForm();', ctx);
  const centreBtn = buttonByText(partitionsGroup(), 'Center in room');
  assert.ok(centreBtn, 'no "Center in room" button');
  centreBtn!.fire('click');
  const centred = snap(activeRoom().partitions[0]);
  assert.notDeepEqual(centred.points[0], before.points[0], 'centring did not move it');
  assert.ok(undoLast(), 'undo of the centre edit did nothing');
  assert.deepEqual(snap(activeRoom().partitions[0].points[0]), before.points[0]);
  assert.deepEqual(snap(activeRoom().partitions[0].points[1]), before.points[1]);
});

await t('deleting a partition is undoable', () => {
  seedOnePartition();
  const before = snap(activeRoom().partitions[0]);
  runInContext('renderForm();', ctx);
  const delBtn = [...walk(partitionsGroup())].find((n) => n.tag === 'button' && n.className === 'chain-del');
  assert.ok(delBtn, 'no delete button');
  delBtn!.fire('click');
  assert.equal(activeRoom().partitions.length, 0, 'delete did not remove the partition');
  assert.ok(undoLast(), 'undo of the delete did nothing');
  assert.equal(activeRoom().partitions.length, 1, 'undo did not bring the deleted partition back');
  assert.deepEqual(snap(activeRoom().partitions[0]), before);
});

await t('redo history clears after a new edit following an undo', () => {
  seedOnePartition();
  runInContext('renderForm();', ctx);

  const lenInput = inputOf(labelled(partitionsGroup(), 'Length'));
  lenInput!.value = '1000';
  lenInput!.fire('input'); // edit #1 — undo stack now has one entry

  assert.ok(undoLast(), 'undo did nothing');
  assert.equal(activeRoom().partitionRedo.length, 1, 'undo should have left one redo step');

  runInContext('renderForm();', ctx);
  const thInput = inputOf(labelled(partitionsGroup(), 'Thickness'));
  thInput!.value = '80';
  thInput!.fire('input'); // a fresh edit after the undo

  assert.equal(activeRoom().partitionRedo.length, 0, 'a new edit after undo should clear redo history');
});

await t('a drag-style mutation (snapshot at mousedown, mutate, commit) is undoable too', () => {
  // `addPartitionHandles`'s own mousedown handler calls exactly this pair —
  // snapshot before the frame-by-frame mutation starts, then the drag just
  // writes points directly until mouseup. Exercised directly here because
  // simulating the Wall Panel Layout's own <svg> geometry is its own,
  // already-covered feature (see STATUS.md, "drag handles on the drawing").
  seedOnePartition();
  const before = snap(activeRoom().partitions[0]);
  runInContext(
    `(() => {
      const r = state.rooms[state.active];
      snapshotPartitions(r); // what startDrag's mousedown does, before any move
      const p = r.partitions[0];
      p.points = [[100, 50], [1900, 50]];
    })()`,
    ctx,
  );
  const dragged = snap(activeRoom().partitions[0]);
  assert.notDeepEqual(dragged.points[0], before.points[0]);
  assert.ok(undoLast(), 'undo of the drag-style edit did nothing');
  assert.deepEqual(snap(activeRoom().partitions[0].points[0]), before.points[0]);
  assert.deepEqual(snap(activeRoom().partitions[0].points[1]), before.points[1]);
});

await t('Ctrl+Z/Ctrl+Y are ignored while focused in a text input', () => {
  seedOnePartition();
  runInContext(
    `(() => {
      const r = state.rooms[state.active];
      snapshotPartitions(r);
      r.partitions[0].thickness = 999;
    })()`,
    ctx,
  );
  assert.equal(activeRoom().partitionUndo.length, 1);

  const fakeInput = new StubEl('input');
  fakeInput.attrs.type = 'text';
  activeElement = fakeInput;
  fireKeydown({ key: 'z', ctrlKey: true });
  assert.equal(activeRoom().partitions[0].thickness, 999, 'Ctrl+Z inside an input must not fire');

  activeElement = null;
  fireKeydown({ key: 'z', ctrlKey: true });
  assert.equal(activeRoom().partitions[0].thickness, 100, 'Ctrl+Z outside an input should undo');

  fireKeydown({ key: 'z', ctrlKey: true, shiftKey: true });
  assert.equal(activeRoom().partitions[0].thickness, 999, 'Ctrl+Shift+Z should redo');
});

console.log(`\n  ${passed} passed\n`);
process.exit(process.exitCode ?? 0);
