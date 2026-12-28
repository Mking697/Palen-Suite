/**
 * Domain types for the panel BOQ engine.
 *
 * All linear dimensions are millimetres unless the name says otherwise.
 * Every rule encoded here was reverse-engineered from the production
 * BOQ sheets HI-15191, HI-15223, HI-15252 and HI-15279.
 */

export type Mm = number;

/** A point on the job plan, in millimetres. */
export type Pt = [Mm, Mm];

/** A wall end is either this room's own wall, or a neighbouring room's wall. */
export type EndKind = 'own' | 'shared';

/**
 * Per-edge input that geometry cannot carry: what the drawing calls this wall,
 * where its door sits, and the two draftsman escapes.
 */
export interface EdgeOverride {
  /** wall id printed on the drawing, e.g. 'N'. Defaults to E0, E1, … */
  id?: string;
  /**
   * This side of the room is the neighbouring room's wall, so this room does
   * not own it: no panels, and no corner panel at either of its ends. This is
   * why HI-15191's ante room has 2 corner panels and not 4.
   */
  shared?: boolean;
  door?: DoorSpec;
  /** skins on this wall's panels; each side falls back to the room's */
  skin?: Partial<SkinPair>;
  /** the whole wall is a butt joint panel — wider outer blank, narrower inner */
  buttJoint?: boolean;
  /** draftsman override: split the run into this many equal pieces */
  equalPieces?: number;
  /** draftsman override: the exact widths read off the drawing */
  panels?: Mm[];
}

/**
 * At a re-entrant (concave) corner one wall runs through and the other butts
 * into its face, losing a wall thickness. Which one runs through is a
 * draftsman decision that the geometry cannot tell us, so it is stated.
 */
export interface VertexOverride {
  /** which of the two walls meeting here is continuous */
  through?: 'prev' | 'next';
  /**
   * No corner panel here. The drawings show corner panels at every square
   * outside corner because that is what the four source sheets do, but the
   * shop does not always fit one — so a corner can be turned off per junction.
   * The two walls then meet directly, one running through and the other losing
   * a wall thickness into it, exactly as at a re-entrant corner.
   */
  corner?: false;
  /**
   * How far this corner panel reaches down each of the two walls meeting
   * here, when it is not the room's `cornerLeg`. One value, not two: a corner
   * panel is one piece, so the leg is the same on both sides of it and the
   * panel is `2 * leg` wide — which is what `cornerLeg` already means at the
   * room level. Stated here it applies to this junction only, and the room's
   * figure goes on covering every junction that does not state one.
   *
   * The shop asked for this on 21 August 2026: a room's corners are not all
   * the same size, and one figure for the room could only ever be right for
   * the commonest of them.
   */
  leg?: Mm;
  /**
   * This vertex is not 90 degrees and is accepted as cut at an angle, rather
   * than being the engine's error. **Neither wall gets a corner panel or a
   * butt allowance here** — there is no shop rule for either on an angled
   * junction, so the wall simply runs its own edge length and stops; the leg
   * is whatever the drawing shows, carried in the panel figures themselves.
   *
   * Both owned walls meeting this vertex must state their own panel widths
   * (`panels` or `equalPieces`) — the automatic split assumes a wall meeting
   * a square end, and the panel nearest an angled vertex is very likely a
   * trapezoid the shop has not confirmed how to blank (see README "Open
   * items": trapezoid blanking). This flag only lets the geometry and the
   * drawing exist; it invents no panel of its own.
   */
  cut?: boolean;
}

/**
 * A room's external envelope as a closed polygon, clockwise, in job
 * coordinates. Edge i runs from points[i] to points[i+1]; vertex i is where
 * edge i-1 meets edge i.
 *
 * This is transcribed from the WALL PANEL LAYOUT drawing, exactly like every
 * other input — see CLAUDE.md. It is not adjusted to make a BOQ line up.
 */
export interface RoomOutline {
  points: Pt[];
  edges?: Record<number, EdgeOverride>;
  vertices?: Record<number, VertexOverride>;
}

/** One sheet material at one thickness — the skin on a face of a panel. */
export interface SkinSpec {
  material: string;
  thickness: number;
}

/** A panel has two skins, and they need not be the same material. */
export interface SkinPair {
  outer: SkinSpec;
  inner: SkinSpec;
}

export interface DoorSpec {
  /** BOQ label, e.g. "Flush Door (LHS) PP" */
  label: string;
  /** sliding / hinges / flush — see DOOR_TYPES */
  type?: string;
  /** leaf core: Puf, Rockwool or Honeycomb */
  core?: string;
  /**
   * Which hand the door is hung on — LHS or RHS, the abbreviations the sheets
   * already use inside the label. Stated, it drives the label's own token and
   * the swing on the plan; omitted, the label is printed exactly as
   * transcribed, which is how the verified jobs stay untouched. See
   * `doorLabel` in core/rules.ts.
   */
  hand?: string;
  /**
   * Which way the leaf opens — 'out' of the room or 'in' to it. Drawing only,
   * the BOQ never reads it, and it matters only once a hand is stated.
   * Unstated means 'out': the shop's own default, 6 October 2026 (a cold
   * room door opens outward). It is an instruction, not read off a sheet.
   */
  swing?: 'in' | 'out';
  /** skins on the door leaf; defaults to the room's */
  skin?: Partial<SkinPair>;
  /** clear opening */
  clearW: Mm;
  clearH: Mm;
  /** panel module the door assembly occupies in the wall run */
  moduleW: Mm;
  /**
   * Where the door sits along the wall's clear run, as the legacy calculator
   * takes it: from one end or the other. Neither given means centred.
   *
   * The BOQ does not use these — the door module comes off the run wherever it
   * sits — but the drawing has to put the door somewhere, so stating it on the
   * job stops the drawing from having to assume.
   */
  fromLeft?: Mm;
  fromRight?: Mm;
  /**
   * Frame leg either side of the leaf, inside the door module:
   * `frame + clearW + frame = moduleW`. HI-15191 draws 160 | 860 | 160 in a
   * 1180 module. Drawing only — the BOQ blanks the door off `clearW`.
   */
  frame?: Mm;
  /** AL. chequered sheet up the leaf from its bottom edge, e.g. 600 */
  chqHeight?: Mm;
  /**
   * Door lift. The two figures are kept apart because the drawing states them
   * apart — the slab is not necessarily the whole difference, so deriving one
   * from the other would be a guess.
   */
  liftAboveFloor?: Mm;
  liftAboveGround?: Mm;
}

/**
 * A freestanding wall placed inside the room by hand — not part of the
 * outline, so it opens no corner panel at either end and does not split the
 * floor or ceiling. The estimator places it by clicking a point on the Wall
 * Panel Layout and typing its length and thickness; the point becomes the
 * wall's centre and its direction follows whichever outline edge the click
 * landed closest to.
 *
 * This is deliberately not the same thing as `EdgeOverride.shared` (two
 * rooms sharing a wall, which turns corners at an L/U join) — the shop,
 * 28 December 2026: a partition here is one straight wall inside one room.
 *
 * `points` is a chain of two or more vertices — two for a straight wall, more
 * for one that bends. A bend is deliberately a plain butt join with no
 * corner/mitre piece of its own, the same as two separate straight
 * partitions that happen to touch (the shop, 28 December 2026: "simple
 * butt-join... jaisa 2 alag seedhi partitions already touch kar sakti hain"
 * — no shop decision exists for a mitred corner, so none is built). Every
 * consumer — `boq.ts`, `core/draw/roomplan.ts`, `core/draw/model3d.ts` — walks
 * `partitionSegments(p)` and prices/draws each straight run exactly as it
 * would a standalone two-point partition; only `flashing.ts` treats the whole
 * chain as one partition, since its two true free ends are the first and
 * last point, not every segment's.
 */
export interface Partition {
  id?: string;
  /** two or more vertices, in the room's own local coordinates — same axes as `outline.points` */
  points: Pt[];
  thickness: Mm;
  /** skins on its two faces; each falls back to the room's own */
  skin?: Partial<SkinPair>;
}

/**
 * Explode a partition's vertex chain into its straight runs — `points.length
 * - 1` of them for a chain of `points.length` vertices, each carrying the
 * partition's own thickness and skin. A plain two-point partition explodes
 * to exactly the one segment it already was.
 */
export function partitionSegments(
  p: Partition,
): Array<{ p1: Pt; p2: Pt; thickness: Mm; skin?: Partial<SkinPair> }> {
  const segs: Array<{ p1: Pt; p2: Pt; thickness: Mm; skin?: Partial<SkinPair> }> = [];
  for (let i = 0; i < p.points.length - 1; i++) {
    segs.push({ p1: p.points[i], p2: p.points[i + 1], thickness: p.thickness, skin: p.skin });
  }
  return segs;
}

export interface WallSpec {
  id: string;
  /** external run of this wall, corner legs included */
  length: Mm;
  /** corner panel present at the start / end of this wall */
  cornerStart: boolean;
  cornerEnd: boolean;
  /**
   * What that corner panel takes off this wall, when it is not the room's
   * `cornerLeg`. `compileWalls` stamps these from the vertex the end sits on,
   * so the two walls meeting at one corner are handed the same figure and can
   * never disagree about the size of a panel they share.
   */
  cornerStartLeg?: Mm;
  cornerEndLeg?: Mm;
  /**
   * This end butts into the face of another wall rather than meeting it at a
   * corner panel, so one wall thickness comes off the run. Used by the
   * re-entrant corners of an L-shaped room.
   */
  buttStart?: boolean;
  buttEnd?: boolean;
  /**
   * The whole wall is a butt joint panel — printed as its own BOQ line with a
   * wider outer blank and a narrower inner skin.
   */
  buttJoint?: boolean;
  /** at most one door per wall for now */
  door?: DoorSpec;
  /** skins on this wall's panels; each side falls back to the room's */
  skin?: Partial<SkinPair>;
  /**
   * Draftsman override: split the whole panel run into this many equal pieces
   * instead of filling with modules. HI-15279 does this on the freezer door
   * wall so the two panels either side of the door match (810 | door | 810).
   */
  equalPieces?: number;
  /**
   * Draftsman override: the exact panel widths, read off the drawing, for a
   * wall the automatic rule cannot reproduce. Must add up to the run — a
   * mismatch throws rather than being quietly absorbed.
   */
  panels?: Mm[];
}

/**
 * Row labels vary between sheets ("Wall Panel" vs "Wall Panels"). They carry no
 * meaning, but matching them keeps the generated block drop-in comparable.
 */
export interface RoomLabels {
  wallOuter: string;
  wallInner: string;
  buttOuter: string;
  buttInner: string;
  cornerOuter: string;
  cornerInner: string;
  roof: string;
  doorTopOuter: string;
  doorTopInner: string;
  partitionOuter: string;
  partitionInner: string;
}

/** One layer of a panelised floor panel. */
export interface FloorLayer {
  /** 'PPGI', 'SS', 'Ply', 'AL. CHQ' … — the core layer is always 'Puf' */
  material: string;
  th: Mm;
}

/** One flashing the estimator added by hand. */
export interface ExtraFlashing {
  /** one of FLASHING_TYPES */
  type: string;
  material: string;
  thickness: number;
  /** flat width of the strip */
  width: Mm;
  /** how much of it, which is what the running metre counts */
  length: Mm;
}

export interface FloorSpec {
  /**
   * Whether a floor is built at all. A customer sometimes takes the room
   * without one — the shop, 21 August 2026 — and then nothing about the floor
   * is bought, priced or drawn. Omitted means fitted, so every job written
   * before this existed is unchanged and so are the verified sheets.
   *
   * It removes only the floor: walls, corners and flashing are counted off the
   * wall perimeter and do not know a floor is there.
   */
  fitted?: boolean;
  /** pufSlab = one slab item at external size; panelised = split into modules */
  kind: 'pufSlab' | 'panelised';
  th: Mm;
  desc: string;
  /** panelised only, e.g. 1220 */
  module?: Mm;
  /**
   * Which axis the floor panels are split along; the other axis is the panel
   * length, exactly as `CeilingSpec.splitAxis` works. Defaults to 'w', which is
   * what every verified sheet prints — HI-15279 is the only panelised floor and
   * its panels run along the width.
   */
  splitAxis?: 'w' | 'l';
  /**
   * The build-up of a panelised floor panel, bottom up: the bottom sheet, the
   * puf core, the sheet above it and the top sheet. Every verified sheet prints
   * `Bottom PPGI + Puf + 12 mm Ply + 2mm AL. CHQ`, but the ply is not fixed —
   * the shop also builds inner Ply + chequered sheet, or outer Ply + SS.
   *
   * `th` is the whole panel and drives the chemical weight. The core's own
   * thickness is never authored — it is whatever is left after the sheets, so
   * adding a 12mm ply to a 100mm floor thins the core and leaves the panel at
   * 100. See `floorCoreTh`. Omitted, `desc` is printed as transcribed, which is
   * how the verified jobs stay untouched.
   */
  layers?: FloorLayer[];
}

export interface CeilingSpec {
  /**
   * Whether a ceiling is built at all — the same as `FloorSpec.fitted`, and
   * asked for at the same time. Omitted means fitted.
   *
   * The L cut is unaffected: it also shortens a wall's inner skin and narrows
   * a corner panel's inner skin, and those are still cut whether or not a
   * ceiling drops into the rebate.
   */
  fitted?: boolean;
  /** which axis the ceiling panels are split along; the other axis is panel length */
  splitAxis: 'w' | 'l';
  /** what sits at each end of the w axis / l axis */
  wEnds: [EndKind, EndKind];
  lEnds: [EndKind, EndKind];
}

export interface RoomSpec {
  name: string;
  /** external envelope */
  ext: { w: Mm; l: Mm; h: Mm };
  wallTh: Mm;
  ceilTh: Mm;
  /**
   * The L cut — the rebate that shortens a wall's inner skin, lets the ceiling
   * notch into the wall and narrows a corner panel's inner skin. Omitted, it
   * follows `lCutDefault(wallTh)`: fitted above 50mm. Stated, the job wins,
   * because some customers do not want the cut at any thickness.
   */
  lCut?: boolean;
  /**
   * The sheet the flashing is folded from. Omitted, it follows `DEFAULT_SKIN`,
   * which is what every verified sheet uses throughout. Flashing is bought by
   * the running metre and never joins the panel counts — see core/flashing.ts.
   */
  flashingSkin?: SkinSpec;
  /**
   * Flashing the estimator types in on top of the three the engine works out —
   * a gutter, a hanging flashing, a second U somewhere. Off the drawing, never
   * derived, and printed as typed. The same escape legacy gave for all seven
   * types.
   */
  extraFlashing?: ExtraFlashing[];
  floor: FloorSpec;
  ceiling: CeilingSpec;
  /**
   * Draw this room's wall elevations (Wall N/E/S/W) on the sheet. Omitted or
   * false means off — the shop, 5 October 2026: a wall elevation per wall
   * cluttered every sheet by default, and it is wanted only when asked for.
   * The door elevation, the Wall Panel Layout, the ceiling plan and the floor
   * plan are unaffected; the door is drawn whenever the room has one, exactly
   * as before.
   */
  showElevations?: boolean;
  walls: WallSpec[];
  /**
   * Freestanding walls placed inside the room by hand — see `Partition`.
   * Never affects the outline, the floor or the ceiling.
   */
  partitions?: Partition[];
  /**
   * The room's plan geometry. `walls` is compiled from this by
   * `compileWalls` in core/plan.ts, and the drawings read the same outline, so
   * a drawing can never disagree with the BOQ about where a wall is.
   */
  outline?: RoomOutline;
  /**
   * Where this room sits on the job plan, in millimetres. Rooms that share a
   * wall are placed touching, so one layout drawing shows the whole job the
   * way the WALL PANEL LAYOUT does. It has no effect on the BOQ — moving a
   * room changes nothing about what it is built from.
   */
  at?: Pt;
  /** panel module for wall + ceiling, e.g. 1180 or 1030 */
  module: Mm;
  cornerLeg: Mm;
  minPanelWidth: Mm;
  /** upper bound when the engine decides how many pieces a balance needs */
  maxSplitPieces: number;
  /** draftsman override: force every balance into exactly this many pieces */
  balancePieces?: number;
  /** override any of the printed row labels for this room */
  labels?: Partial<RoomLabels>;
  /** default skins for every panel in the room; a wall may override its own */
  skin?: Partial<SkinPair>;
  /**
   * Rooms that share a boqGroup are printed as one SHEET FABRICATION block.
   * In the source sheets this happens when attached rooms share a thickness.
   *
   * **Not implemented.** `buildJob` maps rooms one to one and never reads this;
   * merging is Phase 3 in DESIGN.md, and it is what HI-15279's Ambient + Milk
   * block is waiting for. The field is kept because job files may carry it and
   * because Phase 3 will use it — but nothing acts on it today, which is why
   * the calculator no longer offers it.
   */
  boqGroup?: string;
}

export interface JobSpec {
  jobNo: string;
  /** PUF chemical density, kg/m3. Source sheets are all computed at 40. */
  density: number;
  rooms: RoomSpec[];
}

/** One printed line of the SHEET FABRICATION table. */
export interface BoqRow {
  desc: string;
  panelW?: Mm;
  panelL?: Mm;
  blankW?: Mm;
  blankL?: Mm;
  /** "Sheet Panel" column — blank on (Inner) and frame rows */
  panelQty?: number;
  /** "PPGI 0.4MM" column */
  ppgiQty?: number;
  /** "PLY 12MM" column */
  plyQty?: number;
  thk: Mm;
  /** kg — only carried on the row that owns the foam */
  chemWeight: number;
  areaSqmt: number;
  /**
   * The sheet this row's skin is cut from, e.g. "PPGI 0.4". Every verified
   * sheet is PPGI 0.4 throughout, so this is display only and the diff does
   * not compare it.
   */
  skin?: string;
}

export interface BoqBlock {
  /** e.g. "120mm (Freezer Room)" */
  title: string;
  /** e.g. "SPECIFICATION: 3050 X 4575 X 2590 MM (EXT.)" */
  spec: string;
  rows: BoqRow[];
  totals: {
    panelQty: number;
    ppgiQty: number;
    plyQty: number;
    chemWeight: number;
    areaSqmt: number;
  };
}
