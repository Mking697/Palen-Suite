/**
 * Flashing — the folded strips that close a room's joints. A separate purchase
 * from the panels, bought by the running metre, so it is totalled on its own
 * and never joins the panel counts.
 *
 * Every rule here came from the shop, not off a sheet. 14 August 2026:
 *
 *   running metre = both widths + both lengths = 2 x (extW + extL)
 *   width         = wall thickness + 2
 *   three types are fitted on every job: inner, outer and U
 *   a butt joint adds one wall height of inner and one of outer, at that joint
 *
 * 17 August 2026 — an **open** wall end, where a room hands its wall to the
 * room next door, is closed the same way, vertically, one room height per end:
 *
 *   a plain rectangular room  -> inner only
 *   a shaped room (L, U, stepped, anything past four walls) -> inner and outer
 *
 * The shape is read off the outline rather than off the form, because the mode
 * a room was typed in is a fact about the screen and not about the job — the
 * same room entered two ways must not produce two different sheets.
 *
 * **Not yet verified against a printed sheet.** `README.md` records an earlier
 * finding that perimeter-based estimates land both above and below HI-15191's
 * printed figures. Those rows are coming; until they are transcribed this is
 * the shop's rule, held as stated, and the disagreement stays on the record.
 */

import type { JobSpec, Mm, RoomSpec, SkinSpec } from './types.ts';
export type { ExtraFlashing } from './types.ts';
import { compileWalls } from './plan.ts';
import { fmt2 } from './format.ts';
import { DEFAULT_SKIN, FLASHING_PROFILES, uFlashingProfile } from './rules.ts';

export type FlashingKind = 'inner' | 'outer' | 'u' | 'extra';

export interface FlashingRow {
  kind: FlashingKind;
  /**
   * Where the row came from. A rule row is worked out from the room; a typed
   * one the estimator entered. They print in one table but are never confused
   * for each other, the same way a draftsman's panel override is marked.
   */
  source: 'rule' | 'typed';
  label: string;
  /** the folded section, as the drawing office writes it */
  profile: string;
  /** flat width of the strip, mm */
  width: Mm;
  material: string;
  thickness: number;
  /**
   * Running metres, unrounded. Rounding lives at the print, the same way
   * `areaSqmt` does — round every row first and a total loses a hundredth.
   */
  rmtr: number;
  /**
   * The same figure rounded half-up and ready to print. The browser must never
   * format a figure of its own — `toFixed` rounds the binary value and would
   * disagree with the sheet, which is why `core/format.ts` exists.
   */
  rmtrText: string;
  /** how that length was arrived at, printed under the row */
  note: string;
}

export interface RoomFlashing {
  room: string;
  rows: FlashingRow[];
  totalRmtr: number;
  totalRmtrText: string;
}

/** Only the three the engine works out; a typed row carries its own name. */
const LABELS: Record<'inner' | 'outer' | 'u', string> = {
  inner: 'Inner Flashing',
  outer: 'Outer Flashing',
  u: 'U Flashing',
};

/**
 * The two kinds of wall end that need closing with a strip rather than a panel.
 *
 * **butts** — two walls meet with no corner panel, so one runs through and the
 * other butts into its face.
 *
 * **opens** — a wall simply stops: no corner panel and no butt joint. This is
 * the junction where a room meets the room next door. `compileWalls` reaches it
 * only at the ends of an edge the room has handed to a neighbour, because every
 * junction between two walls the room owns takes either the corner branch or
 * the butt one — the shop's rule that the two never share an end, held by
 * `core/verify/plan.test.ts`. So one partition always gives exactly two open
 * ends, one at each of its corners.
 *
 * An open end is counted off the outline rather than off the compiled walls,
 * because a wall carries no flag for one: at a butt junction the wall that runs
 * *through* has neither a corner nor a butt at that end either, and it is not
 * open — the joint is closed by the wall butting into it.
 */
export function junctions(room: RoomSpec): { butts: number; opens: number } {
  const outline = room.outline;
  if (!outline) return { butts: 0, opens: 0 };

  const butts = compileWalls(outline).reduce(
    (n, w) => n + (w.buttStart ? 1 : 0) + (w.buttEnd ? 1 : 0),
    0,
  );

  const n = outline.points.length;
  const owned = (i: number) => !outline.edges?.[(i + n) % n]?.shared;

  let opens = 0;
  for (let v = 0; v < n; v++) {
    // the edge ending at this vertex, and the one starting from it
    const before = owned((v - 1 + n) % n);
    const after = owned(v);
    // one of them is this room's wall and the other is the neighbour's, so
    // this room's wall stops here against a wall it does not own
    if (before !== after) opens++;
  }

  return { butts, opens };
}

/**
 * Partitions in `RoomSpec.partitions` that have actually been given a real
 * length and thickness — the same filter `boq.ts` applies, so a row still
 * being typed neither prices nor flashes. A bend does not add free ends:
 * the two that matter are the chain's own first and last point, so the
 * length checked is the whole path's, not any one segment's.
 */
function validPartitions(room: RoomSpec) {
  return (room.partitions ?? []).filter((p) => {
    if ((p.points?.length ?? 0) < 2 || p.thickness <= 0) return false;
    let len = 0;
    for (let i = 0; i < p.points.length - 1; i++) {
      len += Math.hypot(p.points[i + 1][0] - p.points[i][0], p.points[i + 1][1] - p.points[i][1]);
    }
    return len >= 1;
  });
}

export function roomFlashing(room: RoomSpec): RoomFlashing {
  const skin: SkinSpec = room.flashingSkin ?? DEFAULT_SKIN;
  const perimeter = 2 * (room.ext.w + room.ext.l);
  const { butts, opens } = junctions(room);
  // a butt joint is closed top to bottom, inside and out
  const extra = butts * room.ext.h;
  // and so is an open end, but only a shaped room is closed on both faces
  const shaped = (room.outline?.points.length ?? 4) > 4;
  const vertical = opens * room.ext.h;
  const width = room.wallTh + 2;
  /*
   * A freestanding internal partition (28 December 2026, not off a sheet —
   * see the module comment) has two free ends standing in open air, with
   * both faces exposed the way a butt joint's two faces are, so each end is
   * closed the same way a butt joint is: one room height of inner and one of
   * outer, regardless of whether the room itself is shaped.
   */
  const partitionEnds = validPartitions(room).length * 2;
  const partitionVertical = partitionEnds * room.ext.h;

  const m = (mm: Mm) => mm / 1000;
  const perimeterNote = `2 x (${room.ext.w} + ${room.ext.l}) mm`;
  const buttNote = butts
    ? ` + ${butts} butt joint${butts > 1 ? 's' : ''} x ${room.ext.h} mm`
    : '';
  const openNote = opens
    ? ` + ${opens} open end${opens > 1 ? 's' : ''} x ${room.ext.h} mm`
    : '';
  const partitionNote = partitionEnds
    ? ` + ${partitionEnds} partition end${partitionEnds > 1 ? 's' : ''} x ${room.ext.h} mm`
    : '';

  const row = (
    kind: 'inner' | 'outer' | 'u',
    profile: string,
    lengthMm: Mm,
    note: string,
  ): FlashingRow => ({
    kind,
    source: 'rule',
    label: LABELS[kind],
    profile,
    width,
    material: skin.material,
    thickness: skin.thickness,
    rmtr: m(lengthMm),
    rmtrText: fmt2(m(lengthMm)),
    note,
  });

  const rows: FlashingRow[] = [
    row(
      'inner',
      FLASHING_PROFILES.inner,
      perimeter + extra + vertical + partitionVertical,
      perimeterNote + buttNote + openNote + partitionNote,
    ),
    row(
      'outer',
      FLASHING_PROFILES.outer,
      perimeter + extra + (shaped ? vertical : 0) + partitionVertical,
      perimeterNote + buttNote + (shaped ? openNote : '') + partitionNote,
    ),
    // the only profile that carries the panel thickness in its own section
    row('u', uFlashingProfile(room.wallTh), perimeter, perimeterNote),
  ];

  // then whatever the estimator added by hand, printed exactly as typed
  for (const x of room.extraFlashing ?? []) {
    const len = Number(x.length) || 0;
    if (len <= 0) continue;
    rows.push({
      kind: 'extra',
      source: 'typed',
      label: x.type,
      profile: '—',
      width: Number(x.width) || 0,
      material: x.material,
      thickness: x.thickness,
      rmtr: m(len),
      rmtrText: fmt2(m(len)),
      note: 'added by hand',
    });
  }

  const totalRmtr = rows.reduce((n, r) => n + r.rmtr, 0);
  return { room: room.name, rows, totalRmtr, totalRmtrText: fmt2(totalRmtr) };
}

export function jobFlashing(job: JobSpec) {
  const rooms = job.rooms.map(roomFlashing);
  const totalRmtr = rooms.reduce((n, r) => n + r.totalRmtr, 0);
  return { rooms, totalRmtr, totalRmtrText: fmt2(totalRmtr) };
}
