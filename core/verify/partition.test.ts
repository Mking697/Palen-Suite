/**
 * Internal partition tests — a freestanding wall placed inside one room by
 * hand (see `Partition` in types.ts), added 28 December 2026.
 *
 * Run:  node core/verify/partition.test.ts
 */

import assert from 'node:assert/strict';
import { buildRoomBlock } from '../boq.ts';
import { roomPlan } from '../draw/roomplan.ts';
import { model3d } from '../draw/model3d.ts';
import { roomFlashing } from '../flashing.ts';
import { rect } from '../plan.ts';
import type { JobSpec, RoomSpec } from '../types.ts';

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

const baseRoom = (): RoomSpec => ({
  name: 'Room 1',
  ext: { w: 3050, l: 4575, h: 2590 },
  wallTh: 100,
  ceilTh: 100,
  floor: { kind: 'pufSlab', th: 100, desc: 'Puf Slab' },
  ceiling: { splitAxis: 'l', wEnds: ['own', 'own'], lEnds: ['own', 'own'] },
  module: 1180,
  cornerLeg: 300,
  minPanelWidth: 150,
  maxSplitPieces: 2,
  walls: [],
  outline: rect(3050, 4575),
});

t('a straight horizontal partition prints Outer and Inner rows, blank +40', () => {
  const room: RoomSpec = {
    ...baseRoom(),
    partitions: [{ points: [[500, 2000], [2500, 2000]], thickness: 100 }],
  };
  const block = buildRoomBlock(room, 40);
  const outer = block.rows.find((r) => r.desc === 'Partition Wall (Outer)');
  const inner = block.rows.find((r) => r.desc === 'Partition Wall (Inner)');
  assert.ok(outer, 'no Partition Wall (Outer) row');
  assert.ok(inner, 'no Partition Wall (Inner) row');
  assert.equal(outer!.panelW, 2000); // |2500 - 500|
  assert.equal(outer!.panelL, room.ext.h);
  assert.equal(outer!.blankW, 2040); // +40, the sheet's own blank allowance
  assert.equal(outer!.panelQty, 1);
  assert.equal(outer!.thk, 100);
  // the L cut sets the inner skin back by the ceiling thickness, same as any
  // other wall panel — every verified sheet has wallTh === ceilTh
  assert.equal(inner!.panelL, room.ext.h - room.ceilTh);
});

t('the inner skin runs the full height when the L cut is off', () => {
  const room: RoomSpec = {
    ...baseRoom(),
    lCut: false,
    partitions: [{ points: [[0, 1000], [1000, 1000]], thickness: 60 }],
  };
  const block = buildRoomBlock(room, 40);
  const inner = block.rows.find((r) => r.desc === 'Partition Wall (Inner)');
  assert.equal(inner!.panelL, room.ext.h);
});

t('two partitions of the same length and thickness tally into one row, qty 2', () => {
  const room: RoomSpec = {
    ...baseRoom(),
    partitions: [
      { points: [[0, 500], [1500, 500]], thickness: 100 },
      { points: [[0, 3000], [1500, 3000]], thickness: 100 },
    ],
  };
  const block = buildRoomBlock(room, 40);
  const outers = block.rows.filter((r) => r.desc === 'Partition Wall (Outer)');
  assert.equal(outers.length, 1, 'two identical partitions should print one row');
  assert.equal(outers[0].panelQty, 2);
});

t('a partition still being typed — zero length or zero thickness — is not priced', () => {
  const room: RoomSpec = {
    ...baseRoom(),
    partitions: [
      { points: [[500, 500], [500, 500]], thickness: 100 }, // no length yet
      { points: [[0, 0], [1000, 0]], thickness: 0 }, // no thickness yet
    ],
  };
  const block = buildRoomBlock(room, 40);
  assert.ok(!block.rows.some((r) => r.desc.startsWith('Partition Wall')));
});

t('a partition never opens a corner panel or moves the floor/ceiling', () => {
  const withPartition: RoomSpec = {
    ...baseRoom(),
    partitions: [{ points: [[500, 500], [2500, 500]], thickness: 100 }],
  };
  const without: RoomSpec = baseRoom();
  const a = buildRoomBlock(withPartition, 40);
  const b = buildRoomBlock(without, 40);
  const strip = (block: typeof a) =>
    block.rows.filter((r) => !r.desc.startsWith('Partition Wall'));
  assert.deepEqual(strip(a), strip(b));
});

t('the plan draws a partition as a thickness-wide pair of lines, not through the outline', () => {
  const room: RoomSpec = {
    ...baseRoom(),
    partitions: [{ points: [[500, 2000], [2500, 2000]], thickness: 100 }],
  };
  const withPart = roomPlan(room);
  const without = roomPlan(baseRoom());
  assert.equal(withPart.lines.length, without.lines.length + 2);
  assert.ok(withPart.notes.some((n) => n.text === '2000 x 100 PARTITION'));
});

t('the 3D model stands a partition up as one face, full room height', () => {
  const room: RoomSpec = {
    ...baseRoom(),
    partitions: [{ points: [[500, 2000], [2500, 2000]], thickness: 100 }],
  };
  const job: JobSpec = { jobNo: 'TEST', density: 40, rooms: [room] };
  const m = model3d(job);
  const face = m.faces.find((f) => f.kind === 'partition');
  assert.ok(face, 'no partition face in the 3D model');
  assert.equal(face!.pts.length, 4);
  assert.ok(face!.pts.every((p) => p[2] === 0 || p[2] === room.ext.h));
});

t('each partition adds one room height of inner AND outer flashing per end', () => {
  const plain = roomFlashing(baseRoom());
  const withOne = roomFlashing({
    ...baseRoom(),
    partitions: [{ points: [[500, 2000], [2500, 2000]], thickness: 100 }],
  });
  const h = baseRoom().ext.h;
  const innerPlain = plain.rows.find((r) => r.kind === 'inner')!.rmtr;
  const innerWith = withOne.rows.find((r) => r.kind === 'inner')!.rmtr;
  const outerPlain = plain.rows.find((r) => r.kind === 'outer')!.rmtr;
  const outerWith = withOne.rows.find((r) => r.kind === 'outer')!.rmtr;
  // one partition = two free ends, both faces exposed on each
  assert.ok(Math.abs(innerWith - innerPlain - (2 * h) / 1000) < 1e-9);
  assert.ok(Math.abs(outerWith - outerPlain - (2 * h) / 1000) < 1e-9);
});

t('a partition still being typed adds no flashing either', () => {
  const plain = roomFlashing(baseRoom());
  const withDraft = roomFlashing({
    ...baseRoom(),
    partitions: [{ points: [[500, 500], [500, 500]], thickness: 100 }], // zero length
  });
  assert.equal(withDraft.totalRmtr, plain.totalRmtr);
});

/*
 * A bent (L-shaped) partition — a chain of 3+ points, one per straight run.
 * The shop, 28 December 2026: a bend is a plain butt join, exactly like two
 * separate straight partitions that happen to touch — no mitred corner panel
 * of its own. So each run prices and draws exactly as a standalone partition
 * would (see `partitionSegments` in types.ts), and only flashing treats the
 * whole chain as one partition, since its two true free ends are the
 * chain's own first and last point, not every segment's.
 */

t('a bent partition prices each straight run as its own Outer/Inner pair', () => {
  const room: RoomSpec = {
    ...baseRoom(),
    // an L: 1500mm right, then 1000mm down
    partitions: [{ points: [[500, 1000], [2000, 1000], [2000, 2000]], thickness: 100 }],
  };
  const block = buildRoomBlock(room, 40);
  const outers = block.rows.filter((r) => r.desc === 'Partition Wall (Outer)');
  assert.equal(outers.length, 2, 'two different-length runs should print two rows');
  const widths = outers.map((r) => r.panelW ?? 0).sort((a, b) => a - b);
  assert.deepEqual(widths, [1000, 1500]);
  assert.ok(outers.every((r) => r.panelQty === 1));
});

t('a bend does not open its own corner panel, same as a straight partition', () => {
  const withBend: RoomSpec = {
    ...baseRoom(),
    partitions: [{ points: [[500, 1000], [2000, 1000], [2000, 2000]], thickness: 100 }],
  };
  const without: RoomSpec = baseRoom();
  const a = buildRoomBlock(withBend, 40);
  const b = buildRoomBlock(without, 40);
  const strip = (block: typeof a) =>
    block.rows.filter((r) => !r.desc.startsWith('Partition Wall'));
  assert.deepEqual(strip(a), strip(b));
});

t('a bend still only counts two free ends of flashing, not one per run', () => {
  const plain = roomFlashing(baseRoom());
  const straight = roomFlashing({
    ...baseRoom(),
    partitions: [{ points: [[500, 1000], [2500, 1000]], thickness: 100 }],
  });
  const bent = roomFlashing({
    ...baseRoom(),
    // same two actual free ends as the straight one above, just bent midway
    partitions: [{ points: [[500, 1000], [2000, 1000], [2500, 2000]], thickness: 100 }],
  });
  const innerStraight = straight.rows.find((r) => r.kind === 'inner')!.rmtr;
  const innerBent = bent.rows.find((r) => r.kind === 'inner')!.rmtr;
  const innerPlain = plain.rows.find((r) => r.kind === 'inner')!.rmtr;
  assert.ok(Math.abs(innerBent - innerPlain - (innerStraight - innerPlain)) < 1e-9);
});

t('the plan draws a bent partition as one pair of lines per run', () => {
  const room: RoomSpec = {
    ...baseRoom(),
    partitions: [{ points: [[500, 1000], [2000, 1000], [2000, 2000]], thickness: 100 }],
  };
  const withBend = roomPlan(room);
  const without = roomPlan(baseRoom());
  // two runs x two lines each (the thickness-wide pair)
  assert.equal(withBend.lines.length, without.lines.length + 4);
  assert.ok(withBend.notes.some((n) => n.text === '1500 x 100 PARTITION'));
  assert.ok(withBend.notes.some((n) => n.text === '1000 x 100 PARTITION'));
});

t('the 3D model stands a bent partition up as one face per run', () => {
  const room: RoomSpec = {
    ...baseRoom(),
    partitions: [{ points: [[500, 1000], [2000, 1000], [2000, 2000]], thickness: 100 }],
  };
  const job: JobSpec = { jobNo: 'TEST', density: 40, rooms: [room] };
  const m = model3d(job);
  const faces = m.faces.filter((f) => f.kind === 'partition');
  assert.equal(faces.length, 2, 'one face per straight run');
});

console.log(`\n  ${passed} passed`);
