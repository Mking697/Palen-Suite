/* Panel Calculator.
   One screen: the form on the left, the drawings and the BOQ on the right.
   Every figure comes back from the engine — nothing is computed here, and no
   BOQ number is ever formatted here, because the half-up rounding rule lives
   in core/format.ts. */

const $ = (s) => document.querySelector(s);

/**
 * Accounts, from auth.js, which the page loads before this file. Taken off
 * `window` rather than used as a bare global, because a bare global only
 * exists in a browser and this file is also run headless by
 * `core/verify/web.test.ts`. Undefined when auth.js is not there, and every
 * use is guarded — the calculator works signed out.
 */
const Auth = window.Auth;

const el = (tag, attrs = {}, kids = []) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k === 'html') n.innerHTML = v;
    else if (v !== false && v != null) n.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of [].concat(kids)) if (kid) n.append(kid);
  return n;
};

/* ---------- state ---------- */

const WALL_IDS = ['N', 'E', 'S', 'W']; // rect edges: top, right, bottom, left
/**
 * The side a wall is met by across a partition: a wall facing north is met by
 * the south wall of the room above it. Keyed by side rather than by edge index,
 * because on a shape with more than four walls an index says nothing about
 * which way the wall faces.
 */
const OPPOSITE = { N: 'S', E: 'W', S: 'N', W: 'E' };

/** Pick lists from core/rules.ts, filled at boot. */
let RULES = {
  materials: { PPGI: [0.4] },
  defaultSkin: { material: 'PPGI', thickness: 0.4 },
  doorTypes: [],
  doorCores: ['Puf'],
  doorHands: ['LHS', 'RHS'],
  // mirror L_CUT_MIN_WALL_TH and DOOR_TOP_MIN_WALL_HEIGHT in core/rules.ts, and
  // are replaced by the real values at boot — these fallbacks only matter if
  // /api/rules cannot be reached
  lCutMinWallTh: 50,
  doorTopMinWallHeight: 3050,
  floorMaterials: ['PPGI', 'Ply', 'AL. CHQ'],
  flashingTypes: ['U Flashing', 'L Inner Flashing', 'L Outer Flashing'],
  floorLayers: [
    { material: 'PPGI', th: 0.4 },
    { material: 'Puf', th: 0 },
    { material: 'Ply', th: 12 },
    { material: 'AL. CHQ', th: 2 },
  ],
};

/** The L cut a room gets while the estimator has not decided for itself. */
const lCutOf = (r) => r.lCut ?? (+r.wallTh > RULES.lCutMinWallTh);

/**
 * The puf core's thickness — the panel less its sheets. The form's copy of
 * `floorCoreTh` in core/rules.ts, kept here for the same reason the outline
 * geometry is: it has to be on screen as the estimator types, before any round
 * trip to the server. The engine holds the authoritative one; if these two ever
 * disagree, core/rules.ts is right.
 */
/**
 * The layers actually built. The top sheet can be turned off, and a layer
 * nobody fits must not print on the sheet or take thickness off the core.
 */
const activeFloorLayers = (r) =>
  r.topSheetOn === false ? r.floorLayers.slice(0, 3) : r.floorLayers;

const floorCoreTh = (layers, panelTh) => {
  const sheets = layers
    .filter((l) => l.material !== 'Puf')
    .reduce((n, l) => n + (Number(l.th) || 0), 0);
  return Math.round((panelTh - sheets + Number.EPSILON) * 100) / 100;
};

const defaultSkin = () => ({ ...RULES.defaultSkin });

const newDoor = () => ({
  label: 'Flush Door (LHS) PP',
  type: 'flush',
  core: 'Puf',
  clearW: 860,
  clearH: 1980,
  moduleW: 1180,
  /** frame + leaf + frame = module, so the two are always kept in step */
  frame: 160,
  fromLeft: '',
  fromRight: '',
  /** off until the estimator says which way it is hung — see doorLabel */
  handOn: false,
  hand: 'LHS',
  /** which way the leaf opens; outward is the shop's default */
  swing: 'out',
  chqOn: true,
  chqHeight: 600,
  liftOn: true,
  liftAboveFloor: 150,
  liftAboveGround: '',
  skinOuter: defaultSkin(),
  skinInner: defaultSkin(),
});

const newEdge = (id) => ({
  id,
  /**
   * Ticked: this wall is the partition with the room on this side, and *this*
   * room builds it. The neighbour then does not build that wall at all.
   */
  partition: false,
  /**
   * The room on the other side builds this wall, so this room does not. Set on
   * the neighbour automatically — never something the estimator ticks, which
   * is why its checkbox is disabled.
   */
  shared: false,
  /** index of the room on the other side, when there is one */
  with: null,
  door: null,
  /**
   * The whole wall is a butt joint panel: wider outer blank (+100 not +40) and
   * an inner skin 50 narrower. HI-15223's 990 wall is one.
   */
  buttJoint: false,
  /**
   * How this wall's run is broken into panels. 'auto' is the shop rule in
   * core/split.ts; the other two are the draftsman escapes, and they exist
   * because the drawings use them — never to make a total line up.
   */
  split: 'auto',
  /** split 'equal': how many equal pieces the whole run becomes */
  equalPieces: 2,
  /** split 'exact': the widths read off the drawing, as typed */
  panelsText: '',
  /**
   * What on this wall came off an uploaded drawing rather than the shop rule or
   * the estimator's own hand: `open` — drawn dashed with no panel chain, set as
   * the neighbour's — and `exact` — the printed panel widths, applied as Exact
   * widths. Only ever a mark: nothing is computed from it. Editing the widths
   * or the split clears `exact`, because they are then the estimator's.
   */
  fromDrawing: { open: false, exact: false },
  skinOuter: defaultSkin(),
  skinInner: defaultSkin(),
});

const newRoom = (n = 1) => ({
  name: `Room ${n}`,
  /** position on the job plan, so connected rooms are drawn touching */
  x: 0,
  y: 0,
  w: 3050,
  l: 4575,
  h: 2590,
  wallTh: 100,
  ceilTh: 100,
  /** null = follow the thickness rule; true/false = the estimator has decided */
  lCut: null,
  module: 1180,
  cornerLeg: 300,
  minPanelWidth: 150,
  splitAxis: 'l',
  /**
   * Whether a ceiling and a floor are built at all. A customer sometimes takes
   * the room without one, or without either — the shop, 21 August 2026. Both
   * default on, because that is what nearly every job is.
   */
  ceilingOn: true,
  floorOn: true,
  /**
   * Wall elevations (Wall N/E/S/W) are off by default — the shop, 5 October
   * 2026: they cluttered every sheet and are wanted only when asked for. The
   * door elevation is unaffected; it is still drawn whenever the room has one.
   */
  showElevations: false,
  floorKind: 'pufSlab',
  floorTh: 100,
  floorModule: 1220,
  /** which way the floor panels run, exactly like the ceiling's splitAxis */
  floorSplitAxis: 'w',
  /** bottom sheet, puf core, the sheet above it, top sheet */
  floorLayers: RULES.floorLayers.map((l) => ({ ...l })),
  /** the top sheet is not always fitted; off, it neither prints nor thins the core */
  topSheetOn: true,
  /** the sheet the flashing is folded from */
  flashingSkin: defaultSkin(),
  /**
   * The sheets on the roof panels and the corner panels (the walls have their
   * own, per wall). Both default to PPGI 0.4, which is what every verified job
   * is, so sending them changes nothing there; an upload sets them from the
   * wall sheets the drawing marks.
   */
  skin: { outer: defaultSkin(), inner: defaultSkin() },
  /** flashing typed in on top of the three the engine works out */
  extraFlashingOn: false,
  extraFlashing: [],
  /**
   * Freestanding walls placed by hand, inside this room's own outline — see
   * `Partition` in core/types.ts. Each is `{ p1, p2, thickness }` in the
   * room's own local coordinates, the same axes `geom(r).points` uses.
   */
  partitions: [],
  /**
   * Undo/redo for partition edits, scoped to this one room — plain arrays of
   * `JSON.stringify(partitions)` snapshots, never read by `roomSpec` (see
   * there) so nothing here can reach the posted job or the BOQ.
   */
  partitionUndo: [],
  partitionRedo: [],
  edges: WALL_IDS.map(newEdge),
  /**
   * A corner panel at each of the four outside corners. Vertex v sits between
   * wall v-1 and wall v, so a corner is shared by two walls and is ticked on
   * both of their cards. The shop does not always fit one, so each can be
   * turned off; the two walls then meet directly, the first running through.
   */
  corners: [true, true, true, true],
  /**
   * At a junction with no corner panel — and at every re-entrant corner —
   * one wall runs through and the other butts into its face. 'prev' is the
   * wall arriving at the junction, 'next' the one leaving it. Per vertex,
   * same indexing as `corners`.
   */
  through: ['prev', 'prev', 'prev', 'prev'],
  /**
   * A corner that is not the room's `cornerLeg`, per vertex, same indexing as
   * `corners`. Blank means the room's figure, so a room whose corners are all
   * one size stays one number typed once. The shop asked for this on 21 August
   * 2026: a room's corners are not all the same size.
   */
  cornerLegs: ['', '', '', ''],
  /** 'rect' | 'notch' | 'chain' — see "room outline" below */
  shape: 'rect',
  /** a rectangular bite out of one corner, used when shape is 'notch' */
  notch: null,
  /** the wall chain itself, used when shape is 'chain' */
  chain: null,
});

/* ---------- room outline ---------- */

/**
 * Every room shape is a **wall chain** underneath: a length per wall and the
 * turn taken at its end, which is exactly how a WALL PANEL LAYOUT dimensions
 * one. Any number of walls, any right-angled shape — a rectangle, an L, a U, a
 * room with three steps down one side.
 *
 * `rect` and `notch` are not different kinds of room, only quicker ways in:
 * they fill the chain and the estimator can switch to editing it wall by wall
 * at any point without losing anything.
 *
 * `core/plan.ts` holds the definitions — `chain`, `toChain`, `chainGap`,
 * `rect`, `notched` — and `core/verify/plan.test.ts` holds the geometry. This
 * is the form's copy, because the wall cards have to be laid out before a
 * round trip to the server.
 */

/** Headings in the order a right turn advances them: E, S, W, N (y is down). */
const HEADINGS = [[1, 0], [0, 1], [-1, 0], [0, -1]];

const NOTCH_CORNERS = [
  ['NE', 'Top right'],
  ['SE', 'Bottom right'],
  ['SW', 'Bottom left'],
  ['NW', 'Top left'],
];

const newNotch = () => ({ corner: 'SE', w: 1600, d: 300 });

/** Bounding-box rectangle with a bite out of one corner. */
function notchPoints(w, l, corner, nw, nd) {
  switch (corner) {
    case 'NE': return [[0, 0], [w - nw, 0], [w - nw, nd], [w, nd], [w, l], [0, l]];
    case 'SW': return [[0, 0], [w, 0], [w, l], [nw, l], [nw, l - nd], [0, l - nd]];
    case 'NW': return [[nw, 0], [w, 0], [w, l], [0, l], [0, nd], [nw, nd]];
    default: return [[0, 0], [w, 0], [w, l - nd], [w - nw, l - nd], [w - nw, l], [0, l]];
  }
}

/**
 * Walk a chain into points, shifted so the bounding box starts at the origin.
 * A room's place on the job plan is `at` and nothing else.
 *
 * `gap` is how far the walk misses its own start — [0,0] when the room closes.
 * It is returned, never corrected: HI-15223's printed chain misses by exactly
 * one wall thickness and that is a finding, not something to absorb.
 */
function walkChain(chain) {
  const walked = [];
  let x = 0;
  let y = 0;
  let h = 0;
  for (const wall of chain) {
    walked.push([x, y]);
    const n = Number(wall.length) || 0;
    x += HEADINGS[h][0] * n;
    y += HEADINGS[h][1] * n;
    h = (h + (wall.turn === 'L' ? 3 : 1)) % 4;
  }
  const ox = Math.min(...walked.map((p) => p[0]));
  const oy = Math.min(...walked.map((p) => p[1]));
  return {
    points: walked.map((p) => [p[0] - ox, p[1] - oy]),
    gap: [Math.round(x), Math.round(y)],
  };
}

/** The chain that walks a point list — the way back from rect or notch. */
function chainFrom(points) {
  const n = points.length;
  return points.map((a, i) => {
    const b = points[(i + 1) % n];
    const c = points[(i + 2) % n];
    const u = [b[0] - a[0], b[1] - a[1]];
    const v = [c[0] - b[0], c[1] - b[1]];
    return {
      length: Math.round(Math.hypot(u[0], u[1])),
      turn: u[0] * v[1] - u[1] * v[0] > 0 ? 'R' : 'L',
    };
  });
}

/** The chain a room's current mode implies. */
function chainOf(r) {
  if (r.shape === 'chain') return r.chain;
  const w = +r.w;
  const l = +r.l;
  if (r.shape === 'notch' && r.notch) {
    return chainFrom(notchPoints(w, l, r.notch.corner, +r.notch.w, +r.notch.d));
  }
  return chainFrom([[0, 0], [w, 0], [w, l], [0, l]]);
}

const SIDE_OF = { N: 'Top', E: 'Right', S: 'Bottom', W: 'Left' };

/** Twice the enclosed area; its sign is the direction the outline is walked. */
function signedArea(points) {
  let s = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    s += a[0] * b[1] - a[1] * b[0];
  }
  return s;
}

/**
 * Which way each wall faces. The outward normal of the edge a -> b is
 * (dy, -dx) when the outline is walked clockwise, and the other way round when
 * it is not — so the direction is taken from the enclosed area rather than
 * assumed, and a chain the estimator happens to walk anticlockwise still names
 * its walls the way the drawing does.
 */
function edgeSides(points) {
  const spin = signedArea(points) >= 0 ? 1 : -1;
  return points.map((a, i) => {
    const b = points[(i + 1) % points.length];
    const nx = (b[1] - a[1]) * spin;
    const ny = (a[0] - b[0]) * spin;
    if (Math.abs(nx) > Math.abs(ny)) return nx > 0 ? 'E' : 'W';
    return ny > 0 ? 'S' : 'N';
  });
}

/**
 * Wall ids: N, E, S, W on a rectangle, exactly as before. A shape with more
 * walls has several facing the same way and they get numbered — the ids have
 * to stay unique, because the plan drawing looks a wall's panels up by id.
 */
function edgeIds(sides) {
  const seen = {};
  return sides.map((s) => {
    seen[s] = (seen[s] ?? 0) + 1;
    return seen[s] === 1 ? s : `${s}${seen[s]}`;
  });
}

/**
 * Vertices the outline turns *into* the room at — 270 degrees. Never a corner
 * panel: one of the two walls runs through and the other butts into its face.
 */
function reentrantAt(points) {
  const n = points.length;
  const spin = signedArea(points) >= 0 ? 1 : -1;
  const set = new Set();
  for (let v = 0; v < n; v++) {
    const a = points[(v - 1 + n) % n];
    const b = points[v];
    const c = points[(v + 1) % n];
    const u = [b[0] - a[0], b[1] - a[1]];
    const w = [c[0] - b[0], c[1] - b[1]];
    if ((u[0] * w[1] - u[1] * w[0]) * spin < 0) set.add(v);
  }
  return set;
}

/** Everything the form needs to know about a room's shape, in one place. */
function geom(r) {
  const chain = chainOf(r);
  const { points, gap } = walkChain(chain);
  const sides = edgeSides(points);
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return {
    chain,
    points,
    gap,
    closed: gap[0] === 0 && gap[1] === 0,
    sides,
    ids: edgeIds(sides),
    lengths: points.map((a, i) => {
      const b = points[(i + 1) % points.length];
      return Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]));
    }),
    reentrant: reentrantAt(points),
    // the ceiling and the floor are built to the bounding box, straight over
    // any notch or step — HI-15223's sheet prints one full 2530 x 3800 ceiling
    box: { w: Math.max(...xs), l: Math.max(...ys) },
  };
}

/* ---------- partitions ---------- */

/** Unit direction of whichever outline edge `pt` lands closest to. */
function nearestWallDir(points, pt) {
  let best = null;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const ux = b[0] - a[0];
    const uy = b[1] - a[1];
    const len = Math.hypot(ux, uy) || 1;
    const dx = ux / len;
    const dy = uy / len;
    const px = pt[0] - a[0];
    const py = pt[1] - a[1];
    const along = Math.max(0, Math.min(len, px * dx + py * dy));
    const fx = a[0] + dx * along;
    const fy = a[1] + dy * along;
    const dist = Math.hypot(pt[0] - fx, pt[1] - fy);
    if (!best || dist < best.dist) best = { dir: [dx, dy], dist };
  }
  return best ? best.dir : [1, 0];
}

/**
 * The two ends of a partition centred on `pt`, running `len` along `dir`.
 *
 * Found from a real placement: clamping each END independently (the old
 * version) silently shortened the wall whenever `pt` sat off-centre and
 * `len` was long enough to overshoot one side — the typed Length then
 * disagreed with what was actually drawn, and the whole wall looked shoved
 * toward one wall instead of sitting where it was clicked. Clamping the
 * CENTRE along the wall's own axis instead keeps the full typed length
 * (sliding it just enough to stay inside the room) and only ever shortens it
 * when the room itself is smaller than the length asked for.
 */
function partitionEnds(pt, dir, len, box) {
  const vertical = Math.abs(dir[1]) > Math.abs(dir[0]);
  const extent = vertical ? box.l : box.w; // the room's own span along the wall
  const cross = vertical ? box.w : box.l; // the span across it
  const axis = vertical ? 1 : 0;
  const perp = vertical ? 0 : 1;
  const half = Math.min(len, extent) / 2; // only shortened if the room itself is too small
  const centre = Math.max(half, Math.min(extent - half, pt[axis]));
  const across = Math.max(0, Math.min(cross, pt[perp]));
  const p1 = [];
  const p2 = [];
  p1[axis] = centre - half;
  p2[axis] = centre + half;
  p1[perp] = across;
  p2[perp] = across;
  return [p1, p2];
}

/** The room's own bounding-box centre, in its local coordinates. */
const roomCentre = (box) => [box.w / 2, box.l / 2];

/** Where a click on an opened drawing's own SVG landed, in its own mm space. */
function svgPointAt(holder, ev) {
  const svg = holder.querySelector('svg');
  if (!svg) return null;
  const box = svg.getBoundingClientRect();
  if (!box.width || !box.height) return null;
  const vb = svg.viewBox.baseVal;
  return [
    vb.x + ((ev.clientX - box.left) / box.width) * vb.width,
    vb.y + ((ev.clientY - box.top) / box.height) * vb.height,
  ];
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * AutoCAD-style crosshair and (while placing a partition) a dashed preview of
 * the wall the next click would make — both drawn straight into the SVG, so
 * they move with the cursor at no cost of a server round trip. Nothing here
 * is sent anywhere or saved; it is undone the instant the drawing is next
 * rebuilt (every `render()` replaces the SVG markup wholesale).
 */
function addCadOverlay(holder) {
  const svg = holder.querySelector('svg');
  if (!svg) return null;
  const vb = svg.viewBox.baseVal;
  const thin = Math.max(1, vb.width * 0.0006);

  const crossLine = () => {
    const l = document.createElementNS(SVG_NS, 'line');
    l.setAttribute('stroke', '#2f6fd1');
    l.setAttribute('stroke-width', String(thin));
    l.setAttribute('stroke-dasharray', `${vb.width * 0.012},${vb.width * 0.008}`);
    l.setAttribute('opacity', '0.6');
    l.style.display = 'none';
    svg.appendChild(l);
    return l;
  };
  const vLine = crossLine();
  const hLine = crossLine();

  const preview = document.createElementNS(SVG_NS, 'polyline');
  preview.setAttribute('fill', 'none');
  preview.setAttribute('stroke', '#6a3fa0');
  preview.setAttribute('stroke-width', String(thin * 4));
  preview.setAttribute('stroke-dasharray', `${vb.width * 0.02},${vb.width * 0.01}`);
  preview.setAttribute('opacity', '0.85');
  preview.style.display = 'none';
  svg.appendChild(preview);

  const centreDot = document.createElementNS(SVG_NS, 'circle');
  centreDot.setAttribute('r', String(thin * 6));
  centreDot.setAttribute('fill', '#6a3fa0');
  centreDot.style.display = 'none';
  svg.appendChild(centreDot);

  return {
    /** move the crosshair to this SVG-space point */
    cross(pt) {
      vLine.setAttribute('x1', pt[0]);
      vLine.setAttribute('y1', vb.y);
      vLine.setAttribute('x2', pt[0]);
      vLine.setAttribute('y2', vb.y + vb.height);
      hLine.setAttribute('x1', vb.x);
      hLine.setAttribute('y1', pt[1]);
      hLine.setAttribute('x2', vb.x + vb.width);
      hLine.setAttribute('y2', pt[1]);
      vLine.style.display = '';
      hLine.style.display = '';
    },
    /** draw the would-be partition — every vertex of its chain, and its centre */
    showPreview(points, centre) {
      preview.setAttribute('points', points.map((p) => `${p[0]},${p[1]}`).join(' '));
      preview.style.display = '';
      centreDot.setAttribute('cx', centre[0]);
      centreDot.setAttribute('cy', centre[1]);
      centreDot.style.display = '';
    },
    hidePreview() {
      preview.style.display = 'none';
      centreDot.style.display = 'none';
    },
    hide() {
      vLine.style.display = 'none';
      hLine.style.display = 'none';
      preview.style.display = 'none';
      centreDot.style.display = 'none';
    },
  };
}

/** The valid range a translation can move both v0 and v1 and keep both in [0, extent]. */
function clampShift(v0, v1, delta, extent) {
  const lo = -Math.min(v0, v1);
  const hi = extent - Math.max(v0, v1);
  return Math.max(lo, Math.min(hi, delta));
}

/** Minimum a partition is ever let shrink to while dragging an end — never zero. */
const MIN_PARTITION_LEN = 100;

/** Within this many mm of a "nice" value while dragging, lock onto it — AutoCAD-style OSNAP. */
const SNAP_MM = 60;
/** Always round a dragged mm value to the nearest 10 — sub-millimetre dragging noise helps nobody. */
const snapRound = (v) => Math.round(v / 10) * 10;
/** `v`, pulled onto `target` when within `SNAP_MM`, else just rounded to the nearest 10mm. */
const snapTo = (v, target) => (Math.abs(v - target) <= SNAP_MM ? target : snapRound(v));

/**
 * Drag handles on every partition already on the Wall Panel Layout — one at
 * each true free end (`points[0]`/the last point: stretch that end, only its
 * own run's length changes) and one at the centre (slide the whole chain,
 * every run's own length and direction unchanged). A bend's own internal
 * vertices are not draggable — only typed, from each run's own Length/
 * Direction fields (`partitionCardNodes`) — stretching or rotating one run
 * there already moves every point after it, which is enough to reshape a
 * bent wall without a second, harder-to-get-right drag interaction.
 *
 * Both kinds of drag snap: a move locks the whole chain's own bounding-box
 * centre onto the room's exact centre when the drag passes near it, the same
 * target the "Center in room" button sets exactly; a stretch locks the run's
 * own new length onto the nearest multiple of the room's panel module when
 * close, since the factory already cuts to that grid. Either way the result
 * is always rounded to the nearest 10mm, so a mouse's own pixel noise can
 * never leave a sub-millimetre figure in the field.
 *
 * Dragging is pure client-side geometry against `cad`'s dashed preview line
 * and `coordReadout`'s text, the same two the placement click already uses —
 * nothing is posted to the server mid-drag. On mouseup the final `points`
 * are written into `state.rooms[i].partitions[j]` and one `renderForm()` +
 * `refresh()` picks it up everywhere (sidebar fields, BOQ, the real
 * server-drawn lines).
 */
function addPartitionHandles(holder, cad, coordReadout) {
  const svg = holder.querySelector('svg');
  if (!svg) return;
  const vb = svg.viewBox.baseVal;
  const hr = Math.max(8, vb.width * 0.0035);

  const makeHandle = (fill, cursor, radius) => {
    const c = document.createElementNS(SVG_NS, 'circle');
    c.setAttribute('r', String(radius));
    c.setAttribute('fill', fill);
    c.setAttribute('stroke', '#fff');
    c.setAttribute('stroke-width', String(radius * 0.3));
    c.style.cursor = cursor;
    svg.appendChild(c);
    return c;
  };

  // swallows the one `click` a mouseup always fires right after a drag, so
  // letting go of a handle can never also be read as "place a new partition
  // here" by the holder's own click handler
  let swallow = null;
  const armSwallow = () => {
    swallow = (ev) => {
      ev.stopPropagation();
      ev.preventDefault();
      window.removeEventListener('click', swallow, true);
      swallow = null;
    };
    window.addEventListener('click', swallow, true);
  };

  state.rooms.forEach((room, roomIndex) => {
    const box = geom(room).box;
    const module = Number(room.module) || 1180;
    (room.partitions ?? []).forEach((p, partIndex) => {
      const totalLen = partitionSegs(p).reduce(
        (s, seg) => s + Math.hypot(seg.p2[0] - seg.p1[0], seg.p2[1] - seg.p1[1]),
        0,
      );
      if ((p.points?.length ?? 0) < 2 || totalLen < 1 || p.thickness <= 0) return;

      const h1 = makeHandle('#6a3fa0', 'pointer', hr); // points[0]
      const h2 = makeHandle('#6a3fa0', 'pointer', hr); // points[last]
      const hMid = makeHandle('#2f6fd1', 'move', hr * 1.25); // whole chain

      const toJob = (pt) => [pt[0] + room.x, pt[1] + room.y];
      const place = () => {
        const jFirst = toJob(p.points[0]);
        const jLast = toJob(p.points[p.points.length - 1]);
        h1.setAttribute('cx', jFirst[0]);
        h1.setAttribute('cy', jFirst[1]);
        h2.setAttribute('cx', jLast[0]);
        h2.setAttribute('cy', jLast[1]);
        const jc = toJob(partitionCentre(p));
        hMid.setAttribute('cx', jc[0]);
        hMid.setAttribute('cy', jc[1]);
      };
      place();

      const startDrag = (kind) => (down) => {
        down.preventDefault();
        down.stopPropagation();
        const anchor = svgPointAt(holder, down);
        if (!anchor) return;
        // the drag's own mutations happen frame-by-frame in onMove, below —
        // so the undo snapshot is taken here, before the first one, not on
        // mouseup when the commit is already done
        snapshotPartitions(room);
        // a plain click (mousedown, then mouseup with barely any movement)
        // opens the floating inline editor instead of counting as a drag
        const downX = down.clientX;
        const downY = down.clientY;
        const startPts = p.points.map((pt) => [...pt]);
        const movingIndex = kind === 'p1' ? 0 : startPts.length - 1;
        const fixedIndex = kind === 'p1' ? 1 : startPts.length - 2;
        const a = startPts[fixedIndex];
        const b = startPts[movingIndex];
        const vertical = kind === 'move' ? false : Math.abs(b[1] - a[1]) >= Math.abs(b[0] - a[0]);
        const axis = vertical ? 1 : 0;

        const onMove = (mv) => {
          const pt = svgPointAt(holder, mv);
          if (!pt) return;
          const local = [pt[0] - room.x, pt[1] - room.y];

          if (kind === 'move') {
            const xs = startPts.map((pp) => pp[0]);
            const ys = startPts.map((pp) => pp[1]);
            let dx = clampShift(Math.min(...xs), Math.max(...xs), local[0] - (anchor[0] - room.x), box.w);
            let dy = clampShift(Math.min(...ys), Math.max(...ys), local[1] - (anchor[1] - room.y), box.l);
            // snap the whole chain's own bounding-box centre onto the room's
            // exact centre — the same target "Center in room" sets exactly
            const cx0 = (Math.min(...xs) + Math.max(...xs)) / 2 + dx;
            const cy0 = (Math.min(...ys) + Math.max(...ys)) / 2 + dy;
            dx += snapTo(cx0, box.w / 2) - cx0;
            dy += snapTo(cy0, box.l / 2) - cy0;
            p.points = startPts.map((pp) => [snapRound(pp[0] + dx), snapRound(pp[1] + dy)]);
          } else {
            // stretching one free end: only its along-axis coordinate moves,
            // held to its own run's other end so the run stays a straight
            // axis-aligned line, and to a minimum length so it can never be
            // dragged through or past that end. The resulting length snaps
            // onto the nearest panel-module multiple when close, else just
            // the nearest 10mm, since a fabricator cuts to one or the other.
            const extent = axis === 1 ? box.l : box.w;
            let along = Math.max(0, Math.min(extent, local[axis]));
            if (a[axis] >= along) along = Math.min(along, a[axis] - MIN_PARTITION_LEN);
            else along = Math.max(along, a[axis] + MIN_PARTITION_LEN);
            const sign = along >= a[axis] ? 1 : -1;
            let len = Math.max(MIN_PARTITION_LEN, Math.abs(along - a[axis]));
            const nearestModule = Math.round(len / module) * module;
            len = Math.abs(nearestModule - len) <= SNAP_MM ? nearestModule : snapRound(len);
            const moved = [...a];
            moved[axis] = a[axis] + sign * len;
            const newPts = startPts.map((pp) => [...pp]);
            newPts[movingIndex] = moved;
            p.points = newPts;
          }

          place();
          cad?.showPreview(
            p.points.map(toJob),
            toJob(partitionCentre(p)),
          );
          if (coordReadout) {
            const runLens = partitionSegs(p).map((seg) =>
              Math.round(Math.hypot(seg.p2[0] - seg.p1[0], seg.p2[1] - seg.p1[1])),
            );
            const lenText = runLens.length > 1 ? runLens.join(' + ') + ' mm' : `${runLens[0]} mm`;
            coordReadout.textContent =
              `${room.name} \u00b7 partition ${partIndex + 1}: ${lenText} \u00d7 ${p.thickness} mm`;
          }
        };

        const onUp = (up) => {
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
          cad?.hidePreview();
          // moved less than a few px between mousedown and mouseup: a plain
          // click/select, not a drag — open this partition's floating
          // on-canvas editor instead (addPartitionHandles never drops the
          // move event entirely, so a true drag always clears well past this)
          const moved = Math.hypot((up?.clientX ?? downX) - downX, (up?.clientY ?? downY) - downY);
          if (moved < 5) state.selectedPartition = { roomIndex, partIndex };
          // the drag (or click) is over; the sidebar's own Length/Thickness/
          // Direction fields and the BOQ both pick up the new points from here
          renderForm();
          refresh();
        };

        armSwallow();
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
      };

      h1.addEventListener('mousedown', startDrag('p1'));
      h2.addEventListener('mousedown', startDrag('p2'));
      hMid.addEventListener('mousedown', startDrag('move'));
    });
  });
}

/**
 * Undo/redo for partition edits, scoped to one room — kept on the room
 * object itself (`r.partitionUndo`/`r.partitionRedo`, see `newRoom`), never
 * read by `roomSpec`, so none of this can reach the posted job or the BOQ.
 * `snapshotPartitions` is called right before every committing mutation
 * (add, delete, a field's change, Center, the start of a drag) with the
 * state as it stood just before that change; a redo stack is cleared the
 * moment a fresh edit happens after an undo, the usual rule. Deduping
 * against the top of the stack keeps a click that changed nothing from
 * padding the history with an identical entry.
 */
function snapshotPartitions(r) {
  const snap = JSON.stringify(r.partitions);
  r.partitionUndo = r.partitionUndo ?? [];
  if (r.partitionUndo[r.partitionUndo.length - 1] !== snap) r.partitionUndo.push(snap);
  r.partitionRedo = [];
}

/** Step one partition edit back. `false`, and nothing touched, if there is none. */
function undoPartitions(r) {
  if (!r?.partitionUndo?.length) return false;
  r.partitionRedo = r.partitionRedo ?? [];
  r.partitionRedo.push(JSON.stringify(r.partitions));
  r.partitions = JSON.parse(r.partitionUndo.pop());
  return true;
}

/** Step one undone partition edit forward again. `false` if there is none. */
function redoPartitions(r) {
  if (!r?.partitionRedo?.length) return false;
  r.partitionUndo = r.partitionUndo ?? [];
  r.partitionUndo.push(JSON.stringify(r.partitions));
  r.partitions = JSON.parse(r.partitionRedo.pop());
  return true;
}

/**
 * A plain click anywhere else on the open Wall Panel Layout — not on a
 * partition's own handle (those are swallowed before they ever reach here,
 * see `armSwallow` in `addPartitionHandles`) — closes the floating editor.
 * A no-op when nothing is selected, so it is safe to call unconditionally.
 */
function deselectPartitionOnOutsideClick(holder) {
  if (!holder) return;
  holder.addEventListener('click', () => {
    if (!state.selectedPartition) return;
    state.selectedPartition = null;
    refresh();
  });
}

/**
 * The floating inline editor for whichever partition a plain click on one of
 * `addPartitionHandles`' own handles just selected (`state.selectedPartition`)
 * — the same Length/Thickness/Direction/Center fields `partitionsList` already
 * builds from `partitionEditorFields`, just reachable without scrolling to the
 * sidebar. An HTML overlay `<div>` appended straight into `holder` (`.draw-svg`)
 * — never into the `<svg>` itself — positioned over the partition's own centre
 * point; every `render()` tears the whole drawing down and calls this again,
 * so it is rebuilt (or dropped) in step with the drawing rather than drifting
 * from it after a drag, a room edit or a job switch.
 */
function renderPartitionEditorOverlay(holder, focusSave) {
  activePartitionPanel = null;
  const sel = state.selectedPartition;
  if (!sel || !holder) return;
  const room = state.rooms[sel.roomIndex];
  const p = room?.partitions?.[sel.partIndex];
  if (!room || !p) {
    // the selection outlived the partition (deleted, room removed, new job)
    state.selectedPartition = null;
    return;
  }
  const svg = holder.querySelector('svg');
  if (!svg) return; // no drawing open, or the 3D view is showing instead
  const vb = svg.viewBox?.baseVal;
  if (!vb || !vb.width || !vb.height) return;
  const box = geom(room).box;

  const del = el('button', {
    class: 'chain-del',
    type: 'button',
    text: '×',
    title: 'remove this partition',
  });
  del.addEventListener('click', () => {
    room.partitions.splice(sel.partIndex, 1);
    state.selectedPartition = null;
    renderForm();
    refresh();
  });

  const { nodes } = partitionCardNodes(p, box, room, {
    onEdit: refresh,
    onMove: () => {
      renderForm();
      refresh();
    },
  });

  const panel = el('div', { class: 'partition-editor' }, [
    el('div', { class: 'extra-flash-head' }, [
      el('b', { text: `Partition ${sel.partIndex + 1}` }),
      del,
    ]),
    ...nodes,
  ]);
  // a click or drag inside the panel must never fall through to the
  // drawing's own click handler (which would read it as "deselect" or, while
  // placing a new partition elsewhere, as a placement click)
  panel.addEventListener('mousedown', (e) => e.stopPropagation());
  panel.addEventListener('click', (e) => e.stopPropagation());
  holder.appendChild(panel);
  activePartitionPanel = panel;

  if (focusSave) {
    const toFocus = panel.querySelector(`[data-field="${focusSave.which}"]`);
    if (toFocus) {
      toFocus.focus();
      if (focusSave.start != null) {
        try {
          toFocus.setSelectionRange(focusSave.start, focusSave.end);
        } catch {
          /* not every input type supports a caret (see field()/CLAUDE.md) */
        }
      }
    }
  }

  // the partition's own bounding-box centre, in job-space mm — the inverse of
  // svgPointAt: project it through the SVG's viewBox back to a CSS pixel
  // position inside `holder`, which is where `position: absolute` resolves
  // against (see `.partition-editor` / `.draw-svg` in styles.css)
  const svgRect = svg.getBoundingClientRect();
  const holderRect = holder.getBoundingClientRect();
  if (!svgRect.width || !svgRect.height) return; // not laid out yet
  const mid = partitionCentre(p);
  const jobX = mid[0] + room.x;
  const jobY = mid[1] + room.y;
  const left =
    svgRect.left - holderRect.left + holder.scrollLeft + (jobX - vb.x) * (svgRect.width / vb.width);
  const top =
    svgRect.top - holderRect.top + holder.scrollTop + (jobY - vb.y) * (svgRect.height / vb.height);
  panel.style.left = `${left}px`;
  panel.style.top = `${top}px`;
}

/**
 * The partitions placed on this room — a freestanding wall per entry, typed
 * length and thickness, positioned by a click on the drawing. Nothing here
 * is derived off the outline the way a real wall is; each prints on the BOQ
 * marked apart (`Partition Wall`), exactly like extra flashing is marked
 * apart from the flashing the engine works out.
 */
const midOf = (p) => [(p.p1[0] + p.p2[0]) / 2, (p.p1[1] + p.p2[1]) / 2];
const dirOf = (p) => {
  const dx = p.p2[0] - p.p1[0];
  const dy = p.p2[1] - p.p1[1];
  const len = Math.hypot(dx, dy) || 1;
  return [dx / len, dy / len];
};
/** 'h' (running left-right) or 'v' (running top-bottom) — read off the ends. */
const orientationOf = (p) => (Math.abs(dirOf(p)[0]) >= Math.abs(dirOf(p)[1]) ? 'h' : 'v');
/** Turn a partition (or the draft) Horizontal/Vertical, centre and length kept. */
function setOrientation(p, v, box) {
  const dir = v === 'v' ? [0, 1] : [1, 0];
  const len = Math.hypot(p.p2[0] - p.p1[0], p.p2[1] - p.p1[1]);
  const [p1, p2] = partitionEnds(midOf(p), dir, len, box);
  p.p1 = p1;
  p.p2 = p2;
}

/**
 * The segments of a committed partition as {p1,p2} pairs — one per straight
 * run, same shape `dirOf`/length math already expects. A plain two-point
 * partition has exactly the one it always had.
 */
const partitionSegs = (p) => {
  const segs = [];
  for (let i = 0; i < p.points.length - 1; i++) segs.push({ p1: p.points[i], p2: p.points[i + 1] });
  return segs;
};

/** `true` once a partition has at least one real straight run (a draft or a zero-length chain does not). */
function partitionHasLength(p) {
  if (!p.points || p.points.length < 2) return false;
  return partitionSegs(p).some(
    (seg) => Math.hypot(seg.p2[0] - seg.p1[0], seg.p2[1] - seg.p1[1]) >= 1,
  );
}

/** The whole chain's own bounding-box centre, in the room's local coordinates. */
const partitionCentre = (p) => {
  const xs = p.points.map((pt) => pt[0]);
  const ys = p.points.map((pt) => pt[1]);
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
};

/**
 * Append a new straight run to a partition, continuing from its last point —
 * "+ Add bend". A bend is a plain butt join with no corner piece of its own
 * (the shop, 28 December 2026 — see `Partition` in core/types.ts: "simple
 * butt-join... jaisa 2 alag seedhi partitions already touch kar sakti hain"),
 * so this is nothing more than appending a vertex. Defaults to perpendicular
 * off the previous run (a natural L turn) and that run's own length,
 * clamped into the room; both are just a starting point, retyped afterwards
 * from the new run's own Length/Direction fields.
 */
function addBend(p, box) {
  const last = p.points[p.points.length - 1];
  const prev = p.points[p.points.length - 2];
  const prevDir = dirOf({ p1: prev, p2: last });
  const perpDir = [-prevDir[1], prevDir[0]];
  const prevLen = Math.hypot(last[0] - prev[0], last[1] - prev[1]);
  const len = Math.max(MIN_PARTITION_LEN, Math.min(prevLen || 1000, Math.max(box.w, box.l)));
  const raw = [last[0] + perpDir[0] * len, last[1] + perpDir[1] * len];
  const next = [Math.max(0, Math.min(box.w, raw[0])), Math.max(0, Math.min(box.l, raw[1]))];
  p.points = [...p.points, next];
}

/** Drop the most recently added bend — a partition always keeps at least 2 points. */
function removeBend(p) {
  if (p.points.length > 2) p.points = p.points.slice(0, -1);
}

/**
 * Change one straight run's own length. Run 0 of a plain two-point partition
 * keeps exactly the behaviour it always had — extend symmetrically from its
 * own centre (`partitionEnds`), the same "Length" field every partition has
 * shown since the click-to-place feature shipped. A later run (or run 0 of a
 * bent chain) instead keeps its own start vertex (`points[i]`, shared with
 * the previous run) fixed and moves its own end vertex — and rigidly carries
 * every point after it along by the same shift, so nothing downstream
 * changes shape, only position — the ordinary way to stretch one piece of a
 * polyline without tearing it apart at the bend.
 */
function setSegmentLength(p, i, newLen, box) {
  const pts = p.points;
  if (pts.length === 2 && i === 0) {
    const dir = dirOf({ p1: pts[0], p2: pts[1] });
    const [np1, np2] = partitionEnds(midOf({ p1: pts[0], p2: pts[1] }), dir, newLen, box);
    p.points = [np1, np2];
    return;
  }
  const a = pts[i];
  const b = pts[i + 1];
  const dir = dirOf({ p1: a, p2: b });
  const len = Math.max(MIN_PARTITION_LEN, newLen);
  const newB = [a[0] + dir[0] * len, a[1] + dir[1] * len];
  const delta = [newB[0] - b[0], newB[1] - b[1]];
  p.points = pts.map((pt, idx) => (idx <= i ? pt : [pt[0] + delta[0], pt[1] + delta[1]]));
}

/** Turn one straight run Horizontal/Vertical — the same fixed-start, carry-the-rest rule as `setSegmentLength`. */
function setSegmentOrientation(p, i, v, box) {
  const pts = p.points;
  const a = pts[i];
  const b = pts[i + 1];
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const dir = v === 'v' ? [0, 1] : [1, 0];
  if (pts.length === 2 && i === 0) {
    const [np1, np2] = partitionEnds(midOf({ p1: a, p2: b }), dir, len, box);
    p.points = [np1, np2];
    return;
  }
  const newB = [a[0] + dir[0] * len, a[1] + dir[1] * len];
  const delta = [newB[0] - b[0], newB[1] - b[1]];
  p.points = pts.map((pt, idx) => (idx <= i ? pt : [pt[0] + delta[0], pt[1] + delta[1]]));
}

/** Slide the whole chain so its bounding-box centre sits on the room's own. */
function centerPartitionInRoom(p, box) {
  const [cx, cy] = partitionCentre(p);
  const dx = box.w / 2 - cx;
  const dy = box.l / 2 - cy;
  p.points = p.points.map((pt) => [pt[0] + dx, pt[1] + dy]);
}

/**
 * Length/Direction per straight run, one shared Thickness, Add/Remove bend
 * and Center-in-room for one partition — the same mutation code
 * `partitionsList`'s own sidebar row and the floating on-canvas editor
 * (`renderPartitionEditorOverlay`) both build from, so the two can never
 * drift apart. Length/Direction only ever call `onEdit()` (never
 * `renderForm()`), exactly like every other typed dimension — losing that
 * would reintroduce the caret-loss bug `CLAUDE.md` documents; Direction, Add
 * bend, Remove bend and Center can all change the number of points or the
 * whole shape, so they call `onMove()` instead, which the caller may also
 * use to re-run `renderForm()`. Each input carries a stable
 * `dataset.field` (`length-0`, `length-1`, ..., `thickness`) so a caller that
 * itself gets rebuilt (the floating panel, wiped by every `render()`) can
 * find the one that had focus again with a plain `querySelector` rather than
 * this function having to hand back explicit references.
 */
function partitionCardNodes(p, box, r, { onEdit, onMove }) {
  const segRows = partitionSegs(p).map((seg, i) => {
    const len = Math.round(Math.hypot(seg.p2[0] - seg.p1[0], seg.p2[1] - seg.p1[1]));
    const bent = p.points.length > 2;
    const lengthField = field(
      bent ? `Run ${i + 1} length` : 'Length',
      len,
      (v) => {
        snapshotPartitions(r);
        setSegmentLength(p, i, Number(v) || 0, box);
        onEdit();
      },
      { unit: 'mm' },
    );
    const lengthInput = lengthField.children[lengthField.children.length - 1];
    if (lengthInput) lengthInput.dataset.field = `length-${i}`;

    const direction = select(
      bent ? `Run ${i + 1} direction` : 'Direction',
      orientationOf(seg),
      [
        ['h', 'Horizontal'],
        ['v', 'Vertical'],
      ],
      (v) => {
        snapshotPartitions(r);
        setSegmentOrientation(p, i, v, box);
        onMove();
      },
    );
    return el('div', { class: 'row2' }, [lengthField, direction]);
  });

  const thicknessField = field(
    'Thickness',
    p.thickness,
    (v) => {
      snapshotPartitions(r);
      p.thickness = v;
      onEdit();
    },
    { unit: 'mm' },
  );
  const thicknessInput = thicknessField.children[thicknessField.children.length - 1];
  if (thicknessInput) thicknessInput.dataset.field = 'thickness';

  const bendBtn = el('button', { class: 'btn ghost', type: 'button', text: '+ Add bend' });
  bendBtn.addEventListener('click', () => {
    snapshotPartitions(r);
    addBend(p, box);
    onMove();
  });
  const unbendBtn = el('button', {
    class: 'btn ghost',
    type: 'button',
    text: 'Remove last bend',
    disabled: p.points.length <= 2,
  });
  unbendBtn.addEventListener('click', () => {
    snapshotPartitions(r);
    removeBend(p);
    onMove();
  });

  const centre = el('button', { class: 'btn ghost', type: 'button', text: 'Center in room' });
  centre.addEventListener('click', () => {
    snapshotPartitions(r);
    centerPartitionInRoom(p, box);
    onMove();
  });

  return {
    nodes: [
      ...segRows,
      thicknessField,
      el('div', { class: 'row2' }, [bendBtn, unbendBtn]),
      centre,
    ],
  };
}

function partitionsList(r) {
  const box = geom(r).box;
  const rows = r.partitions.map((p, i) => {
    const del = el('button', {
      class: 'chain-del',
      type: 'button',
      text: '×',
      title: 'remove this partition',
    });
    del.addEventListener('click', () => {
      snapshotPartitions(r);
      r.partitions.splice(i, 1);
      renderForm();
      refresh();
    });

    const { nodes } = partitionCardNodes(p, box, r, {
      onEdit: refresh,
      onMove: () => {
        renderForm();
        refresh();
      },
    });

    return el('div', { class: 'extra-flash' }, [
      el('div', { class: 'extra-flash-head' }, [el('b', { text: `Partition ${i + 1}` }), del]),
      ...nodes,
    ]);
  });

  const placing = state.placingPartition === state.active;
  const add = el('button', {
    class: 'add-room',
    type: 'button',
    text: placing ? 'Click the drawing below — or Cancel' : '+ Partition',
  });
  add.addEventListener('click', () => {
    if (placing) {
      state.placingPartition = null;
      state.partitionMiss = null;
    } else {
      state.placingPartition = state.active;
      state.partitionDraft = null;
      state.partitionMiss = null;
      // Wall Panel Layout is one job-wide view — core/draw/jobplan.ts —
      // titled off the job number, not the room, even for a single room job
      state.openView = `${state.jobNo || 'JOB'} — Wall Panel Layout`;
    }
    renderForm();
    refresh();
  });

  // visible Undo/Redo for anyone without a keyboard (Ctrl+Z/Ctrl+Y do the
  // same, scoped to this room — see the document-level keydown listener
  // near the bottom of this file); disabled the moment there is nothing to
  // step to, same as a browser's own menu items
  const undoBtn = el('button', {
    class: 'btn ghost',
    type: 'button',
    text: 'Undo',
    title: 'Undo the last partition edit',
    disabled: !r.partitionUndo?.length,
  });
  undoBtn.addEventListener('click', () => {
    if (undoPartitions(r)) {
      renderForm();
      refresh();
    }
  });
  const redoBtn = el('button', {
    class: 'btn ghost',
    type: 'button',
    text: 'Redo',
    title: 'Redo the last undone partition edit',
    disabled: !r.partitionRedo?.length,
  });
  redoBtn.addEventListener('click', () => {
    if (redoPartitions(r)) {
      renderForm();
      refresh();
    }
  });
  const addRow = el('div', { class: 'row3' }, [add, undoBtn, redoBtn]);

  // the one just clicked, not yet added — Length and Thickness only call
  // `refresh()` (not `renderForm()`), exactly like every other typed box, so
  // the caret is never lost mid-keystroke
  const draft = state.partitionDraft?.roomIndex === state.active ? state.partitionDraft : null;
  let draftBlock = null;
  if (draft) {
    const ok = el('button', { class: 'btn', type: 'button', text: 'Add partition' });
    ok.addEventListener('click', () => {
      const len = Number(draft.length) || 0;
      const th = Number(draft.thickness) || 0;
      if (len > 0 && th > 0) {
        snapshotPartitions(r);
        const [p1, p2] = partitionEnds(midOf(draft), dirOf(draft), len, box);
        r.partitions.push({ points: [p1, p2], thickness: th });
      }
      state.partitionDraft = null;
      renderForm();
      refresh();
    });
    const cancel = el('button', { class: 'btn ghost', type: 'button', text: 'Cancel' });
    cancel.addEventListener('click', () => {
      state.partitionDraft = null;
      renderForm();
      refresh();
    });
    draftBlock = el('div', { class: 'extra-flash' }, [
      el('div', { class: 'extra-flash-head' }, [
        el('b', { text: 'New partition \u2014 from your click' }),
      ]),
      el('div', { class: 'row2' }, [
        field('Length', draft.length, (v) => { draft.length = v; refresh(); }, { unit: 'mm' }),
        field('Thickness', draft.thickness, (v) => { draft.thickness = v; refresh(); }, {
          unit: 'mm',
        }),
      ]),
      select(
        'Direction',
        orientationOf(draft),
        [
          ['h', 'Horizontal'],
          ['v', 'Vertical'],
        ],
        (v) => {
          setOrientation(draft, v, box);
          renderForm();
        },
      ),
      (() => {
        const centre = el('button', {
          class: 'btn ghost',
          type: 'button',
          text: 'Center in room',
        });
        centre.addEventListener('click', () => {
          const len = Number(draft.length) || Math.hypot(
            draft.p2[0] - draft.p1[0],
            draft.p2[1] - draft.p1[1],
          );
          const [p1, p2] = partitionEnds(roomCentre(box), dirOf(draft), len, box);
          draft.p1 = p1;
          draft.p2 = p2;
          renderForm();
        });
        return centre;
      })(),
      el('div', { class: 'row2' }, [ok, cancel]),
    ]);
  }

  return el('div', { class: 'build-up' }, [
    el('p', {
      class: 'hint',
      text:
        'A straight wall standing inside this room, not part of its outline — click ' +
        '"+ Partition", then click a point in the Wall Panel Layout below. That point ' +
        'becomes the wall\u2019s centre, running parallel to whichever wall the click lands ' +
        'nearest by default — pick Direction to force it Horizontal or Vertical instead ' +
        '— and you type its length and thickness.',
    }),
    placing && state.partitionMiss
      ? el('p', {
          class: 'hint is-bad',
          text: `That click landed outside ${state.partitionMiss} — click inside this room's own outline.`,
        })
      : null,
    ...rows,
    draftBlock,
    addRow,
  ]);
}

/**
 * Keep the wall, corner and through lists the same length as the outline when
 * the shape changes. A wall's door and sheets follow its id, so the top wall
 * stays the top wall through the change.
 */
function syncShape(r) {
  const g = geom(r);
  const had = r.edges;
  r.edges = g.ids.map((id) => had.find((e) => e.id === id) ?? newEdge(id));
  r.corners = g.points.map((_, v) => r.corners[v] ?? true);
  r.through = g.points.map((_, v) => r.through?.[v] ?? 'prev');
  r.cornerLegs = g.points.map((_, v) => r.cornerLegs?.[v] ?? '');
}

/** A room joined to another one — its shape cannot be edited freely yet. */
const isJoined = (r) => r.edges.some((e) => e.partition || e.shared || e.with != null);

/**
 * Add a room against one of this room's walls. The wall between them becomes
 * the partition, and it can carry a door.
 *
 * Exactly one of the two rooms prints that wall — otherwise it is either
 * counted twice or lost. Which one follows what the estimator already said:
 * if this wall is ticked as the neighbour's, the new room owns it, otherwise
 * this room keeps it. Either way the pair ends up like HI-15191, where the
 * freezer owns the 3050 partition and carries the door in it while the ante
 * room simply does not own that side.
 */
function createRoomOn(edgeIndex) {
  const parent = state.rooms[state.active];
  const g = geom(parent);
  const side = g.sides[edgeIndex];
  // the new room is a rectangle, so its walls are N, E, S, W in that order and
  // the one facing back can be taken by name
  const facing = WALL_IDS.indexOf(OPPOSITE[side]);

  // a wall can only have one room against it — go to the one already there
  const existing = partnerEdge(state.active, edgeIndex);
  if (existing) return goToRoom(parent.edges[edgeIndex].with);

  const r = newRoom(state.rooms.length + 1);
  const a = g.points[edgeIndex];
  const b = g.points[(edgeIndex + 1) % g.points.length];
  const along = g.lengths[edgeIndex];
  const horizontal = side === 'N' || side === 'S';

  // the new room matches the wall it is built against, and stands 2000 deep
  // until the estimator says otherwise
  r.w = horizontal ? along : 2000;
  r.l = horizontal ? 2000 : along;
  r.h = parent.h;
  r.wallTh = parent.wallTh;
  r.ceilTh = parent.ceilTh;
  r.lCut = parent.lCut;
  r.module = parent.module;
  r.cornerLeg = parent.cornerLeg;
  // the room's figure carries over; the parent's per-corner statements do not,
  // because they are about that room's junctions and not this one's
  r.cornerLegs = [];
  r.minPanelWidth = parent.minPanelWidth;
  r.splitAxis = parent.splitAxis;
  r.ceilingOn = parent.ceilingOn !== false;
  r.floorOn = parent.floorOn !== false;
  r.showElevations = parent.showElevations === true;
  r.floorKind = parent.floorKind;
  r.floorTh = parent.floorTh;
  r.floorModule = parent.floorModule;
  r.floorSplitAxis = parent.floorSplitAxis;
  r.floorLayers = parent.floorLayers.map((l) => ({ ...l }));
  r.topSheetOn = parent.topSheetOn;
  r.flashingSkin = { ...parent.flashingSkin };
  r.skin = { outer: { ...parent.skin.outer }, inner: { ...parent.skin.inner } };
  // extra flashing is per room and typed off the drawing, so it is not inherited

  // Sit the new room hard against that wall, so the job plan draws them
  // touching along the partition rather than as two unrelated pictures. The
  // wall's own end points are used, not the room's width and length, because
  // on a stepped room the two are not the same thing.
  const x0 = parent.x + Math.min(a[0], b[0]);
  const y0 = parent.y + Math.min(a[1], b[1]);
  if (side === 'N') { r.x = x0; r.y = y0 - r.l; }
  else if (side === 'S') { r.x = x0; r.y = y0; }
  else if (side === 'W') { r.x = x0 - r.w; r.y = y0; }
  else { r.x = x0; r.y = y0; }

  // the wall stays with the room it was drawn on; the new room does not build
  // it, and its facing wall is dropped rather than being counted twice
  parent.edges[edgeIndex].partition = true;
  parent.edges[edgeIndex].shared = false;
  r.edges[facing].shared = true;

  // record the pairing so each wall card can name its neighbour
  parent.edges[edgeIndex].with = state.rooms.length;
  r.edges[facing].with = state.active;

  state.rooms.push(r);
  state.active = state.rooms.length - 1;
  renderForm();
  refresh();
}

/** The wall on the other side of a partition, when the pair is intact. */
function partnerEdge(roomIndex, edgeIndex) {
  const room = state.rooms[roomIndex];
  const e = room?.edges[edgeIndex];
  const other = state.rooms[e?.with];
  if (!other) return null;
  // The neighbour's wall is found by which way it faces and which room it
  // names, never by its position in the list: the room across a partition can
  // be any shape, and its facing wall need not be the second or the fourth.
  const back = OPPOSITE[geom(room).sides[edgeIndex]];
  const og = geom(other);
  const oe = other.edges.find((x, i) => og.sides[i] === back && x.with === roomIndex);
  return oe ? { room: other, edge: oe } : null;
}

/**
 * Mark a wall as the partition with the room on that side.
 *
 * The room the tick is made on is the room that builds it, so the neighbour's
 * facing wall is dropped. A partition has to be built by exactly one room —
 * built twice it is bought twice, built by neither it is missing — so the two
 * sides are always set together.
 */
function setPartition(roomIndex, edgeIndex, on) {
  const e = state.rooms[roomIndex].edges[edgeIndex];
  e.partition = on;
  e.shared = false; // the room that ticks it is the room that builds it

  const p = partnerEdge(roomIndex, edgeIndex);
  if (p) {
    p.edge.shared = on;
    p.edge.partition = false;
    if (on) p.edge.door = null; // a door needs a wall that room builds
  }
}

/** Jump to the room that owns a partition, with that wall in view. */
function goToRoom(index) {
  state.active = index;
  renderForm();
  $('.form').scrollTo({ top: 0 });
}

const state = {
  jobNo: 'HI-',
  density: 40,
  rooms: [newRoom()],
  active: 0,
  lastPayload: null,
  /**
   * What an uploaded drawing printed, per room, to hold the BOQ against — see
   * drawingCheckPanel. `{ rooms: [{ name, expected, warnings, panels }], notes }`,
   * rooms in the same order as `state.rooms`.
   */
  drawingCheck: null,
  /**
   * The drawing as it was uploaded, shown unchanged above the generated sheet:
   * `{ url, name, pdf }`, `url` an object URL for the file in this browser. Never
   * saved with a job and never sent anywhere — see clearUploadedDrawing.
   */
  uploadedDrawing: null,
  /** the title of the one view opened off the sheet, or null for the sheet */
  openView: null,
  /**
   * Partition placement. `placingPartition` is the room index waiting for a
   * click on its own Wall Panel Layout; `partitionDraft` is the one just
   * clicked, not yet added — `{ roomIndex, p1, p2, length, thickness }`, kept
   * as typed strings for `length`/`thickness` the same way every other
   * dimension box works. Neither is sent to the server until "Add partition".
   */
  placingPartition: null,
  partitionDraft: null,
  /** the room name a placement click just missed, shown once until retried */
  partitionMiss: null,
  /**
   * The partition whose floating on-canvas editor is open — `{ roomIndex,
   * partIndex } | null`. Set by a plain click (not a drag) on one of its own
   * handles (`addPartitionHandles`); cleared by Escape or a click elsewhere
   * on the drawing (`render`). Only one at a time.
   */
  selectedPartition: null,
};

/**
 * Let go of an uploaded drawing and what was read off it. Called wherever the
 * job on screen stops being the one that drawing produced — New, Open — so a
 * drawing is never left above a BOQ it has nothing to do with.
 */
function clearUploadedDrawing() {
  const u = state.uploadedDrawing;
  if (u?.url) {
    try {
      URL.revokeObjectURL(u.url);
    } catch {
      /* an object URL that cannot be revoked is only a small leak */
    }
  }
  state.uploadedDrawing = null;
  state.drawingCheck = null;
}

/**
 * Stand a new room clear of the rooms already placed, so a room that shares no
 * wall with them is not drawn on top of them. Used by "+ Room" and by an upload
 * that read several rooms, so both place rooms the same way.
 */
function placeClear(room, among) {
  room.x = Math.max(0, ...among.map((o) => o.x + o.w)) + 2000;
}

/* ---------- form state -> JobSpec ---------- */

const numOrUndef = (v) => (v === '' || v == null ? undefined : Number(v));

function roomSpec(r) {
  const edges = {};
  r.edges.forEach((e, i) => {
    if (e.shared) {
      edges[i] = { shared: true };
      return;
    }
    const o = { id: e.id, skin: { outer: e.skinOuter, inner: e.skinInner } };
    if (e.door) {
      o.door = {
        label: e.door.label,
        type: e.door.type,
        core: e.door.core,
        hand: e.door.handOn ? e.door.hand : undefined,
        swing: e.door.handOn ? e.door.swing : undefined,
        clearW: Number(e.door.clearW),
        clearH: Number(e.door.clearH),
        moduleW: Number(e.door.moduleW),
        frame: Number(e.door.frame),
        fromLeft: numOrUndef(e.door.fromLeft),
        fromRight: numOrUndef(e.door.fromRight),
        chqHeight: e.door.chqOn ? numOrUndef(e.door.chqHeight) : undefined,
        liftAboveFloor: e.door.liftOn ? numOrUndef(e.door.liftAboveFloor) : undefined,
        liftAboveGround: e.door.liftOn ? numOrUndef(e.door.liftAboveGround) : undefined,
        skin: { outer: e.door.skinOuter, inner: e.door.skinInner },
      };
    }
    if (e.buttJoint) o.buttJoint = true;
    // the two draftsman escapes, off the drawing — never to make a total fit
    if (e.split === 'equal' && +e.equalPieces > 0) o.equalPieces = +e.equalPieces;
    if (e.split === 'exact') {
      const list = parsePanels(e.panelsText);
      if (list.length) o.panels = list;
    }
    edges[i] = o;
  });

  const g = geom(r);

  /**
   * The ceiling is built to the bounding box, so its ends are the four sides
   * of that box. A side counts as the neighbour's only when every wall facing
   * that way is — an L-shaped room has two walls facing the same side, and
   * one of them being a partition is a case no sheet has shown yet.
   */
  const sideEnd = (side) => {
    const facing = r.edges.filter((_, i) => g.sides[i] === side);
    return facing.length && facing.every((e) => e.shared) ? 'shared' : 'own';
  };

  /**
   * Junctions. A re-entrant corner never has a corner panel and always needs a
   * through-wall; a square corner has one unless it is turned off, and then it
   * needs a through-wall too. Both are stated, neither is guessed — the engine
   * throws if either is missing.
   */
  const vertices = {};
  g.points.forEach((_, v) => {
    const through = r.through?.[v] ?? 'prev';
    if (g.reentrant.has(v)) vertices[v] = { through };
    else if (!r.corners[v]) vertices[v] = { corner: false, through };

    /*
     * A corner of its own size. Only sent where there is a corner panel to
     * size and a figure has actually been typed — a blank box means the room's
     * `cornerLeg`, and sending it as 0 would print a corner panel of nothing.
     */
    const leg = legAtVertex(r, v);
    if (leg != null && r.corners[v] && !g.reentrant.has(v)) {
      vertices[v] = { ...(vertices[v] ?? {}), leg };
    }
  });

  return {
    name: r.name,
    // in chain mode the outline is the truth and the envelope follows it
    ext: { w: g.box.w, l: g.box.l, h: +r.h },
    wallTh: +r.wallTh,
    ceilTh: +r.ceilTh,
    // the effective value, not the tick — what the form shows and what the
    // engine builds are then the same thing by construction
    lCut: lCutOf(r),
    flashingSkin: { ...r.flashingSkin },
    skin: { outer: { ...r.skin.outer }, inner: { ...r.skin.inner } },
    // a length of nothing is a row still being typed, so it is not sent
    ...(r.extraFlashingOn && r.extraFlashing.some((x) => +x.length > 0)
      ? {
          extraFlashing: r.extraFlashing
            .filter((x) => +x.length > 0)
            .map((x) => ({
              type: x.type,
              material: x.material,
              thickness: +x.thickness,
              width: +x.width,
              length: +x.length,
            })),
        }
      : {}),
    module: +r.module,
    cornerLeg: +r.cornerLeg,
    minPanelWidth: +r.minPanelWidth,
    maxSplitPieces: 2,
    /*
     * `fitted` is only ever sent when it is false. Absent means fitted, so a
     * job saved before this existed opens as the room it always was, and the
     * three verified jobs are untouched.
     */
    floor:
      r.floorKind === 'panelised'
        ? {
            ...(r.floorOn === false ? { fitted: false } : {}),
            kind: 'panelised',
            th: +r.floorTh,
            module: +r.floorModule,
            splitAxis: r.floorSplitAxis,
            // the engine prints the build-up; desc is the fallback for a job
            // that states one instead, which is how the verified jobs are held
            layers: activeFloorLayers(r).map((l) => ({
              material: l.material,
              // the core is derived from the others, never typed in
              th: l.material === 'Puf' ? floorCoreTh(activeFloorLayers(r), +r.floorTh) : +l.th,
            })),
            desc: 'Bottom PPGI + Puf + 12 mm Ply + 2mm AL. CHQ',
          }
        : {
            ...(r.floorOn === false ? { fitted: false } : {}),
            kind: 'pufSlab',
            th: +r.floorTh,
            desc: 'Puf Slab With Single Layer Tarfelt.',
          },
    // the ceiling notch and the floor's clear span both follow from which
    // walls this room owns, so marking a wall shared is all the user does
    ceiling: {
      ...(r.ceilingOn === false ? { fitted: false } : {}),
      splitAxis: r.splitAxis,
      wEnds: [sideEnd('W'), sideEnd('E')],
      lEnds: [sideEnd('N'), sideEnd('S')],
    },
    // wall elevations are off unless the estimator asks for them
    ...(r.showElevations ? { showElevations: true } : {}),
    at: [+r.x, +r.y],
    outline: {
      points: g.points,
      edges,
      ...(Object.keys(vertices).length ? { vertices } : {}),
    },
    walls: [],
    ...(r.labels ? { labels: r.labels } : {}),
    ...(r.boqGroup ? { boqGroup: r.boqGroup } : {}),
    // a partition still being typed (no length yet) is not sent
    ...(r.partitions?.some((p) => +p.thickness > 0 && partitionHasLength(p))
      ? {
          partitions: r.partitions
            .filter((p) => +p.thickness > 0 && partitionHasLength(p))
            .map((p) => ({ points: p.points, thickness: +p.thickness })),
        }
      : {}),
  };
}

/** "1180, 240 200" -> [1180, 240, 200]. Anything unreadable is dropped. */
function parsePanels(text) {
  return String(text ?? '')
    .split(/[^0-9.]+/)
    .map(Number)
    .filter((n) => n > 0);
}

/**
 * What a vertex's corner panel measures down each wall, when it is not the
 * room's own `cornerLeg`. Null for a blank box — blank is not zero, it is "the
 * room's figure", and the two must never be confused: a 0 here would print a
 * corner panel with no width at all.
 */
const legAtVertex = (r, v) => {
  const typed = String(r.cornerLegs?.[v] ?? '').trim();
  if (!typed) return null;
  const n = Number(typed);
  return Number.isFinite(n) && n > 0 ? n : null;
};

const jobSpec = () => ({
  jobNo: state.jobNo || 'JOB',
  density: +state.density,
  rooms: state.rooms.map(roomSpec),
});

/* ---------- form ---------- */

/**
 * A labelled box. `opts.type` names the kind; unstated means a dimension.
 *
 * **A dimension is not `type="number"`, and that is deliberate.** Chrome
 * refuses `selectionStart` and `setSelectionRange` on a number input, so
 * `renderForm` could neither read the caret before a redraw nor put it back
 * after one: it focused the rebuilt field and the caret sat at 0, so every
 * keystroke landed in front of the one before it. A width typed 10476 arrived
 * as 67401. It only showed on Width and Length because they are the two
 * dimensions that redraw the form, and it was live on panelsuite.online.
 *
 * `inputmode` gives a phone the same numeric keypad without that refusal. Two
 * other things go with it: a scroll wheel over the field can no longer change
 * a dimension, and the browser can no longer hand back an empty string for
 * something it did not like the look of — what was typed is what is read.
 */
function field(label, value, onInput, opts = {}) {
  const kind = opts.type ?? 'number';
  const dimension = kind === 'number';
  const input = el('input', {
    type: dimension ? 'text' : kind,
    ...(dimension ? { inputmode: 'decimal' } : {}),
    value: value ?? '',
    ...(opts.placeholder ? { placeholder: opts.placeholder } : {}),
  });
  input.addEventListener('input', () => onInput(input.value));
  return el('label', { class: 'f' }, [
    el('span', { text: label }),
    opts.unit ? el('i', { class: 'unit-tag', text: opts.unit }) : null,
    input,
  ]);
}

function select(label, value, options, onChange) {
  const sel = el('select', {});
  for (const [v, t] of options) {
    sel.append(el('option', { value: v, text: t, ...(v === value ? { selected: true } : {}) }));
  }
  sel.addEventListener('change', () => onChange(sel.value));
  return el('label', { class: 'f' }, [el('span', { text: label }), sel]);
}

/**
 * Material + thickness pair. Changing the material re-picks the thickness from
 * that material's own list, because 0.4 does not exist for HPCL.
 */
function skinPicker(label, skin, onChange) {
  const mats = Object.keys(RULES.materials);
  const mat = el('select', {});
  for (const m of mats) {
    mat.append(el('option', { value: m, text: m, ...(m === skin.material ? { selected: true } : {}) }));
  }
  const th = el('select', {});
  const fillTh = () => {
    th.replaceChildren();
    for (const t of RULES.materials[skin.material] ?? [0.4]) {
      th.append(
        el('option', { value: t, text: `${t}mm`, ...(t === skin.thickness ? { selected: true } : {}) }),
      );
    }
  };
  fillTh();

  mat.addEventListener('change', () => {
    skin.material = mat.value;
    const list = RULES.materials[skin.material] ?? [0.4];
    if (!list.includes(skin.thickness)) skin.thickness = list[0];
    fillTh();
    onChange();
  });
  th.addEventListener('change', () => {
    skin.thickness = Number(th.value);
    onChange();
  });

  return el('div', { class: 'skin' }, [
    el('span', { text: label }),
    el('div', { class: 'skin-pair' }, [mat, th]),
  ]);
}

function toggle(label, checked, onChange, cls = '', disabled = false) {
  const box = el('input', {
    type: 'checkbox',
    ...(checked ? { checked: true } : {}),
    ...(disabled ? { disabled: true } : {}),
  });
  box.addEventListener('change', () => onChange(box.checked));
  return el('label', { class: `chk ${cls}${disabled ? ' is-locked' : ''}` }, [
    box,
    el('span', { text: label }),
  ]);
}

/**
 * A flashing the estimator adds by hand. It starts on the room's own flashing
 * sheet and width, because that is the common case; both can be changed on the
 * row, since an extra flashing is often a different gauge.
 */
const newExtraFlashing = (r) => ({
  type: RULES.flashingTypes[0],
  material: r.flashingSkin.material,
  thickness: r.flashingSkin.thickness,
  width: +r.wallTh + 2,
  length: '',
});

/**
 * The typed flashing rows. Any number of them, added and removed one at a time.
 * Nothing here is derived — every figure goes to the sheet as entered, and the
 * flashing table marks these apart from the three the engine works out.
 */
function extraFlashingList(r) {
  const rows = r.extraFlashing.map((x, i) => {
    const del = el('button', {
      class: 'chain-del',
      type: 'button',
      text: '×',
      title: 'remove this flashing',
    });
    del.addEventListener('click', () => {
      r.extraFlashing.splice(i, 1);
      renderForm();
      refresh();
    });

    return el('div', { class: 'extra-flash' }, [
      el('div', { class: 'extra-flash-head' }, [
        select(
          '',
          x.type,
          RULES.flashingTypes.map((t) => [t, t]),
          (v) => {
            x.type = v;
            refresh();
          },
        ),
        del,
      ]),
      skinPicker('Sheet', x, refresh),
      el('div', { class: 'row2' }, [
        field('Width', x.width, (v) => {
          x.width = v;
          refresh();
        }, { unit: 'mm' }),
        field('Length', x.length, (v) => {
          x.length = v;
          refresh();
        }, { unit: 'mm' }),
      ]),
    ]);
  });

  const add = el('button', { class: 'add-room', type: 'button', text: '+ Flashing' });
  add.addEventListener('click', () => {
    r.extraFlashing.push(newExtraFlashing(r));
    renderForm();
    refresh();
  });

  return el('div', { class: 'build-up' }, [
    el('p', {
      class: 'hint',
      text: 'Length is what the running metre counts. Add as many as the job needs.',
    }),
    ...rows,
    add,
  ]);
}

/** Bottom up, the way the sheet prints it. */
const FLOOR_LAYER_LABELS = ['Bottom sheet', 'Core', 'Above the core', 'Top sheet'];

/**
 * The four layers of a panelised floor panel. The ply is not fixed — the shop
 * also builds inner ply + chequered sheet, or outer ply + SS — so every layer
 * picks its own material and thickness. The core is shown but not editable:
 * its thickness is the floor thickness above, and stating it twice is how a
 * sheet ends up disagreeing with itself.
 */
function floorBuildUp(r) {
  const core = floorCoreTh(activeFloorLayers(r), +r.floorTh);
  const sheets = Math.round((+r.floorTh - core + Number.EPSILON) * 100) / 100;
  const rows = r.floorLayers.map((layer, i) => {
    if (i === 1) {
      return el('label', { class: 'f' }, [
        el('span', { text: FLOOR_LAYER_LABELS[i] }),
        el('div', {
          class: `derived${core > 0 ? '' : ' is-bad'}`,
          text: `${layer.material} · ${core} mm`,
        }),
      ]);
    }
    /*
     * The top sheet is not always fitted — HI-15279 has an AL. chequered plate
     * on top, plenty of floors have nothing. Ticked off it stops printing on
     * the sheet and stops taking thickness off the core, which is the part that
     * matters: a layer nobody fits must not thin the foam.
     */
    if (i === 3) {
      const on = r.topSheetOn !== false;
      return el('div', {}, [
        toggle('Top sheet', on, (v) => {
          r.topSheetOn = v;
          renderForm();
          refresh();
        }, 'chq'),
        on
          ? el('div', { class: 'row2' }, [
              select(
                FLOOR_LAYER_LABELS[i],
                layer.material,
                RULES.floorMaterials.map((m) => [m, m]),
                (v) => {
                  layer.material = v;
                  refresh();
                },
              ),
              field('Thickness', layer.th, (v) => {
                layer.th = v;
                refresh();
              }, { unit: 'mm' }),
            ])
          : el('p', { class: 'hint', text: 'No top sheet — the core keeps that thickness.' }),
      ]);
    }
    return el('div', { class: 'row2' }, [
      select(
        FLOOR_LAYER_LABELS[i],
        layer.material,
        RULES.floorMaterials.map((m) => [m, m]),
        (v) => {
          layer.material = v;
          refresh();
        },
      ),
      field(
        'Thickness',
        layer.th,
        (v) => {
          layer.th = v;
          refresh();
        },
        { unit: 'mm' },
      ),
    ]);
  });

  return el('div', { class: 'build-up' }, [
    el('h4', { text: 'Floor build-up' }),
    el('p', {
      class: 'hint',
      text:
        'Every layer of the floor panel, bottom up, with its own thickness. All of them ' +
        'print on the sheet. The panel stays the floor thickness — a thicker sheet thins ' +
        'the core, it does not make the panel deeper.',
    }),
    ...rows,
    core > 0
      ? null
      : el('p', {
          class: 'bad-note',
          text:
            `The sheets come to ${sheets} mm, more than the ${r.floorTh} mm panel, so ` +
            `there is no core left. Thin a sheet, or make the floor thicker.`,
        }),
  ]);
}

/**
 * Where a node sits under `root`, as a list of child indexes.
 *
 * Used to put the cursor back after the form is rebuilt. Rebuilding is how this
 * form stays honest — every control is drawn from the state, so nothing on
 * screen can drift from what will be sent — but it also threw away the caret
 * and scrolled to the top on every keystroke that redraws. The state is the
 * same, so the shape is the same, so the same path finds the same field.
 */
const pathTo = (root, node) => {
  const path = [];
  let n = node;
  while (n && n !== root && n.parentNode) {
    path.unshift([...n.parentNode.children].indexOf(n));
    n = n.parentNode;
  }
  return n === root ? path : null;
};

const nodeAt = (root, path) => path.reduce((n, i) => (n ? n.children[i] : null), root);

function renderForm() {
  const f = $('#form');
  const r = state.rooms[state.active];

  // remember where the estimator was, to put them back at the end
  const active = document.activeElement;
  const keep =
    active && f.contains && f.contains(active) ? { path: pathTo(f, active) } : null;
  if (keep) {
    try {
      keep.start = active.selectionStart;
      keep.end = active.selectionEnd;
    } catch {
      /*
       * A checkbox or a select has no caret to read, and being focused is the
       * whole of what has to come back for those. This must never again be
       * the case for a box somebody types a dimension into: Chrome throws
       * here for `type="number"`, the caret was then restored to 0, and every
       * width typed came out backwards. `field` builds those as text for that
       * reason — see the note there before changing it back.
       */
    }
  }
  const wasScrolled = f.scrollTop;

  /* room tabs */
  const tabs = el('div', { class: 'room-tabs' });
  state.rooms.forEach((room, i) => {
    const b = el('button', {
      class: `room-tab${i === state.active ? ' is-active' : ''}`,
      type: 'button',
      text: room.name || `Room ${i + 1}`,
    });
    b.addEventListener('click', () => {
      state.active = i;
      renderForm();
    });
    tabs.append(b);
  });
  const addBtn = el('button', { class: 'room-tab add', type: 'button', text: '+ Room' });
  addBtn.addEventListener('click', () => {
    // a room added here shares no wall, so it stands clear of the others on
    // the layout instead of being drawn on top of them
    const room = newRoom(state.rooms.length + 1);
    placeClear(room, state.rooms);
    state.rooms.push(room);
    state.active = state.rooms.length - 1;
    renderForm();
    refresh();
  });
  tabs.append(addBtn);

  const set = (k) => (v) => {
    r[k] = v;
    refresh();
  };
  const setRedraw = (k) => (v) => {
    r[k] = v;
    renderForm();
    refresh();
  };

  const parts = [tabs];

  /* room identity + size */
  const shape = geom(r);
  const head = el('div', { class: 'group' }, [
    el('h3', { text: 'Room' }),
    field('Room name', r.name, setRedraw('name'), { type: 'text' }),
    r.shape === 'chain'
      ? el('div', { class: 'row3' }, [
          // the chain is the truth here, so the envelope is read off it
          el('label', { class: 'f' }, [
            el('span', { text: 'Width' }),
            el('div', { class: 'derived', text: `${shape.box.w} mm` }),
          ]),
          el('label', { class: 'f' }, [
            el('span', { text: 'Length' }),
            el('div', { class: 'derived', text: `${shape.box.l} mm` }),
          ]),
          field('Height', r.h, set('h'), { unit: 'mm' }),
        ])
      : el('div', { class: 'row3' }, [
          field('Width', r.w, setRedraw('w'), { unit: 'mm' }),
          field('Length', r.l, setRedraw('l'), { unit: 'mm' }),
          field('Height', r.h, set('h'), { unit: 'mm' }),
        ]),
    el('p', {
      class: 'hint',
      text:
        r.shape === 'chain'
          ? 'External envelope, read off the wall chain below. The ceiling and floor are built to it.'
          : 'External envelope. Walls are worked out from this.',
    }),
    /*
     * There was a "BOQ group" field here. It is gone because it did nothing:
     * `RoomSpec.boqGroup` is declared and the form sent it, but `buildJob` in
     * core/boq.ts maps rooms one to one and never reads it. Merging two rooms
     * into one printed block is Phase 3 work — see DESIGN.md — and a control
     * that quietly does nothing is worse than no control. A job file that
     * carries the field still round trips through the form untouched.
     */
  ]);
  if (state.rooms.length > 1) {
    const del = el('button', { class: 'link-del', type: 'button', text: 'Remove this room' });
    del.addEventListener('click', () => {
      const gone = state.active;
      state.rooms.splice(gone, 1);
      // the drawing check holds block i of the BOQ against room i of the
      // drawing, so it loses the same entry or it would be held against the
      // wrong room
      if (state.drawingCheck?.rooms) state.drawingCheck.rooms.splice(gone, 1);
      // partitions point at rooms by index, so drop the ones that pointed at
      // this room and shift the rest down. A wall it used to own comes back to
      // whoever is left on the other side.
      for (const room of state.rooms) {
        for (const edge of room.edges) {
          if (edge.with === gone) {
            edge.with = null;
            edge.shared = false;
          } else if (edge.with > gone) {
            edge.with -= 1;
          }
        }
      }
      state.active = Math.max(0, gone - 1);
      renderForm();
      refresh();
    });
    head.append(del);
  }
  parts.push(head);

  /* shape — rectangle, notch, or the wall chain itself */
  const joined = isJoined(r);
  const shapeGroup = el('div', { class: 'group' }, [
    el('h3', { text: 'Shape' }),
    select(
      'Room shape',
      r.shape,
      [
        ['rect', 'Rectangle'],
        ['notch', 'Rectangle with a notch (L)'],
        ['chain', 'Custom — wall by wall'],
      ],
      (v) => {
        // switching never loses the shape: the chain is seeded from whatever
        // was on screen, so Custom starts exactly where Rectangle left off
        if (v === 'chain') r.chain = geom(r).chain;
        if (v === 'notch' && !r.notch) r.notch = newNotch();
        r.shape = v;
        syncShape(r);
        renderForm();
        refresh();
      },
    ),
  ]);

  if (r.shape === 'notch') {
    const setN = (k) => (v) => {
      r.notch[k] = v;
      syncShape(r);
      renderForm();
      refresh();
    };
    shapeGroup.append(
      select('Corner cut away', r.notch.corner, NOTCH_CORNERS, setN('corner')),
      el('div', { class: 'row2' }, [
        field('Notch width', r.notch.w, setN('w'), { unit: 'mm' }),
        field('Notch depth', r.notch.d, setN('d'), { unit: 'mm' }),
      ]),
      el('p', {
        class: 'hint',
        text: 'Width and length above stay the whole rectangle — the ceiling and floor are built to it, straight over the notch.',
      }),
    );
  }

  if (r.shape === 'chain') {
    const chainBox = el('div', { class: 'chain' });
    const redraw = () => {
      syncShape(r);
      renderForm();
      refresh();
    };

    r.chain.forEach((wall, i) => {
      const row = el('div', { class: 'chain-row' }, [
        el('b', { class: 'chain-id', text: shape.ids[i] ?? `W${i + 1}` }),
        field('', wall.length, (v) => {
          wall.length = v;
          syncShape(r);
          renderForm();
          refresh();
        }, { unit: 'mm' }),
        select('', wall.turn, [['R', 'then turn right'], ['L', 'then turn left']], (v) => {
          wall.turn = v;
          redraw();
        }),
      ]);
      // a chain of three walls cannot enclose anything
      if (r.chain.length > 3) {
        const del = el('button', { class: 'chain-del', type: 'button', text: '×', title: 'remove this wall' });
        del.addEventListener('click', () => {
          r.chain.splice(i, 1);
          redraw();
        });
        row.append(del);
      }
      chainBox.append(row);
    });

    const add = el('button', { class: 'add-room', type: 'button', text: '+ Wall' });
    add.addEventListener('click', () => {
      r.chain.push({ length: 1000, turn: 'R' });
      redraw();
    });

    shapeGroup.append(
      el('p', {
        class: 'hint',
        text: 'Walk the outline the way the drawing dimensions it: a length, then which way it turns. Any number of walls, any right-angled shape.',
      }),
      chainBox,
      add,
      shape.closed
        ? el('p', { class: 'chain-ok', text: `Closes exactly · ${shape.box.w} × ${shape.box.l} mm` })
        : el('p', {
            class: 'chain-gap',
            text:
              `Does not close — the walk ends ${Math.abs(shape.gap[0])} mm ` +
              `${shape.gap[0] > 0 ? 'right' : 'left'} and ${Math.abs(shape.gap[1])} mm ` +
              `${shape.gap[1] > 0 ? 'down' : 'up'} of where it started. ` +
              `Check the lengths against the drawing — nothing is adjusted to make it fit.`,
          }),
    );
  }
  parts.push(shapeGroup);

  if (joined && r.shape !== 'rect') {
    shapeGroup.append(
      el('p', {
        class: 'hint',
        text: 'This room shares a wall with another one. Changing its shape moves that wall — check the partition afterwards.',
      }),
    );
  }

  /* build-up */
  parts.push(
    el('div', { class: 'group' }, [
      el('h3', { text: 'Build-up' }),
      el('div', { class: 'row2' }, [
        field('Wall thickness', r.wallTh, set('wallTh'), { unit: 'mm' }),
        field('Ceiling thickness', r.ceilTh, set('ceilTh'), { unit: 'mm' }),
      ]),
      el('div', { class: 'row3' }, [
        field('Panel module', r.module, set('module'), { unit: 'mm' }),
        field('Corner leg', r.cornerLeg, set('cornerLeg'), { unit: 'mm' }),
        field('Min panel', r.minPanelWidth, set('minPanelWidth'), { unit: 'mm' }),
      ]),
      toggle('L cut', lCutOf(r), (v) => {
        r.lCut = v;
        renderForm();
        refresh();
      }),
      el('p', {
        class: 'hint',
        text:
          `Fitted by default above ${RULES.lCutMinWallTh}mm. Untick it and the ` +
          `inner skins run the full height, the corner inner matches its outer, ` +
          `and the ceiling runs the full external size.`,
      }),
      toggle('Add elevation', r.showElevations === true, (v) => {
        r.showElevations = v;
        renderForm();
        refresh();
      }),
      el('p', {
        class: 'hint',
        text:
          'Off by default: a Wall N/E/S/W elevation per wall is not on the ' +
          'sheet unless ticked. The Wall Panel Layout, ceiling, floor and ' +
          'any door elevation are unaffected.',
      }),
    ]),
  );

  /* ceiling */
  parts.push(
    el('div', { class: 'group' }, [
      el('h3', { text: 'Ceiling' }),
      toggle('Ceiling required', r.ceilingOn !== false, (v) => {
        r.ceilingOn = v;
        renderForm();
        refresh();
      }),
      /*
       * Untick it and no roof panel is bought, priced or drawn. The thickness
       * box stays either way, and that is not an oversight: it is also the
       * depth of the L cut, so it goes on shortening the walls' inner skins
       * whether or not anything drops into the rebate. Unticking the ceiling
       * never quietly unticks the L cut — the estimator decides that.
       */
      r.ceilingOn === false
        ? el('p', {
            class: 'hint',
            text:
              'No ceiling: no roof panel on the sheet and none on the drawing. ' +
              'Ceiling thickness in Build-up above is still read, because it is ' +
              'also the depth of the L cut — the walls’ inner skins go on being ' +
              'shortened by it. Untick L cut if that is not wanted either.',
          })
        : null,
      // The thickness itself stays up in Build-up beside the wall's, because it
      // is not only the ceiling's: it is the depth of the L cut. Only the split
      // direction goes, and only because there is nothing left to split.
      r.ceilingOn === false
        ? null
        : select(
            'Ceiling panels run along',
            r.splitAxis,
            [['w', 'Width'], ['l', 'Length']],
            set('splitAxis'),
          ),
    ]),
  );

  /* floor */
  parts.push(
    el('div', { class: 'group' }, [
      el('h3', { text: 'Floor' }),
      toggle('Floor required', r.floorOn !== false, (v) => {
        r.floorOn = v;
        renderForm();
        refresh();
      }),
      r.floorOn === false
        ? el('p', {
            class: 'hint',
            text:
              'No floor: nothing on the sheet and nothing on the drawing. The walls ' +
              'do not stand on the floor, so none of their panels move.',
          })
        : null,
      r.floorOn === false
        ? null
        : select(
        'Type',
        r.floorKind,
        [['pufSlab', 'Puf slab (one piece)'], ['panelised', 'Panelised + ply']],
        setRedraw('floorKind'),
      ),
      r.floorOn === false
        ? null
        : el('div', { class: 'row2' }, [
            field('Floor thickness', r.floorTh, set('floorTh'), { unit: 'mm' }),
            r.floorKind === 'panelised'
              ? field('Floor module', r.floorModule, set('floorModule'), { unit: 'mm' })
              : null,
          ]),
      // a one-piece slab is not split, so it has no direction to run in
      r.floorOn !== false && r.floorKind === 'panelised'
        ? select(
            'Floor panels run along',
            r.floorSplitAxis,
            [['w', 'Width'], ['l', 'Length']],
            set('floorSplitAxis'),
          )
        : null,
      r.floorOn !== false && r.floorKind === 'panelised' ? floorBuildUp(r) : null,
    ]),
  );

  /* roof and corner sheets */
  parts.push(
    el('div', { class: 'group' }, [
      el('h3', { text: 'Roof and corner sheets' }),
      el('p', {
        class: 'hint',
        text:
          'The sheets on the roof panels and the corner panels. Each wall has its own ' +
          'outer and inner sheet on its card below.',
      }),
      el('div', { class: 'skins' }, [
        skinPicker('Outer sheet', r.skin.outer, refresh),
        skinPicker('Inner sheet', r.skin.inner, refresh),
      ]),
    ]),
  );

  /* flashing */
  parts.push(
    el('div', { class: 'group' }, [
      el('h3', { text: 'Flashing' }),
      el('p', {
        class: 'hint',
        text:
          `Inner, outer and U on every job. Running metre is both widths plus both ` +
          `lengths; a butt joint adds one wall height of inner and one of outer. ` +
          `Width is the wall thickness plus 2 — ${+r.wallTh + 2} mm here.`,
      }),
      skinPicker('Flashing sheet', r.flashingSkin, refresh),
      toggle('Add extra flashing', r.extraFlashingOn, (v) => {
        r.extraFlashingOn = v;
        // one empty row to start on, so the tick has something to fill in
        if (v && !r.extraFlashing.length) r.extraFlashing.push(newExtraFlashing(r));
        renderForm();
        refresh();
      }),
      r.extraFlashingOn ? extraFlashingList(r) : null,
    ]),
  );

  /* partitions */
  parts.push(
    el('div', { class: 'group' }, [el('h3', { text: 'Partitions' }), partitionsList(r)]),
  );

  /* walls */
  const wallsGroup = el('div', { class: 'group' }, [
    el('h3', { text: 'Walls' }),
    el('p', {
      class: 'hint',
      text: 'Tick "neighbour’s wall" where another room owns that side — it removes the wall and the corner panels at both its ends.',
    }),
  ]);

  const n = r.edges.length;

  r.edges.forEach((e, i) => {
    const addRoom = el('button', { class: 'add-room', type: 'button', text: '+ Room on this side' });
    addRoom.addEventListener('click', () => createRoomOn(i));

    const card = el('div', { class: `wall${e.shared ? ' is-shared' : ''}` }, [
      el('div', { class: 'wall-head' }, [
        el('b', { text: `${e.id} · ${SIDE_OF[shape.sides[i]]}` }),
        // which walls came off an uploaded drawing, visible without opening each card
        ...(e.fromDrawing?.open || e.fromDrawing?.exact
          ? [el('span', { class: 'from-tag', text: e.fromDrawing.open ? 'open - from drawing' : 'widths - from drawing' })]
          : []),
        el('span', { class: 'wall-len', text: `${shape.lengths[i]} mm` }),
      ]),
      el('div', { class: 'wall-toggles' }, [
        // on the neighbour's side this is decided already, so it is shown
        // ticked and locked rather than hidden
        toggle(
          'Shared with neighbour',
          e.partition || e.shared,
          (v) => {
            // an edge the drawing showed open is the estimator's to take back
            if (e.fromDrawing) e.fromDrawing.open = false;
            setPartition(state.active, i, v);
            renderForm();
            refresh();
          },
          '',
          // locked when a neighbour decided it; a wall the drawing showed open
          // has no neighbour in the form, so it stays the estimator's to change
          e.shared && !e.fromDrawing?.open,
        ),
        toggle(
          'Door',
          !!e.door,
          (v) => {
            e.door = v ? newDoor() : null;
            renderForm();
            refresh();
          },
          'door',
          e.shared,
        ),
      ]),
      // a room can only be added on a side the form can still square up
      e.shared || r.shape === 'chain' ? null : addRoom,
    ]);

    /**
     * What happens at each end of this wall. A square corner gets a corner
     * panel unless it is turned off; a re-entrant one never does. Either way,
     * once there is no corner panel the two walls meet directly and one has to
     * run through — so the same control appears, and nothing is assumed.
     *
     * A junction belongs to two walls, so it shows on both of their cards.
     */
    if (!e.shared) {
      const ends = [
        [i, 'start'],
        [(i + 1) % n, 'end'],
      ];
      const junctions = el('div', { class: 'corners' });

      /** what this end costs this wall, stated rather than left to be worked out */
      const endNote = (text) => el('p', { class: 'hint end-note', text });

      for (const [v, where] of ends) {
        const square = !shape.reentrant.has(v);
        const leg = legAtVertex(r, v) ?? +r.cornerLeg;

        /*
         * One column per end. `.corners` is a two-column grid, so each end's
         * controls have to arrive as one child or the tick, the leg and the
         * note interleave with the other end's across the rows.
         */
        const end = el('div', { class: 'corner-end' });
        junctions.append(end);

        if (square) {
          end.append(
            toggle(`Corner at ${where} · ${leg}`, r.corners[v], (on) => {
              r.corners[v] = on;
              renderForm();
              refresh();
            }, 'corner'),
          );
        }
        if (square && r.corners[v]) {
          /*
           * This corner's own leg. It is keyed on the vertex, not the wall, so
           * the box on the other wall's card is the same corner and shows the
           * same figure — one panel cannot be two sizes. Typing here redraws
           * the form for that reason: the other card has to move with it, and
           * a number on screen that is not what will be sent is the thing the
           * redraw exists to prevent.
           */
          end.append(
            field(
              `Leg at ${where}`,
              r.cornerLegs?.[v] ?? '',
              (val) => {
                if (!Array.isArray(r.cornerLegs)) r.cornerLegs = [];
                r.cornerLegs[v] = val;
                renderForm();
                refresh();
              },
              { unit: 'mm', placeholder: String(r.cornerLeg) },
            ),
          );
          end.append(
            endNote(
              legAtVertex(r, v) == null
                ? `Corner panel at the ${where} — ${e.id} gives up ${leg} mm here, the room's figure. Type one to give this corner its own.`
                : `Corner panel at the ${where} — ${e.id} gives up ${leg} mm here, this corner's own. The panel is ${leg * 2} mm wide.`,
            ),
          );
          continue;
        }

        // no corner panel here: name the wall that runs through
        const prevWall = shape.ids[(v - 1 + n) % n];
        const nextWall = shape.ids[v];
        end.append(
          select(
            square
              ? `No corner at ${where} — the wall running through is`
              : `Re-entrant at ${where} — the wall running through is`,
            r.through?.[v] ?? 'prev',
            [
              ['prev', `${prevWall} — ${nextWall} butts into its face`],
              ['next', `${nextWall} — ${prevWall} butts into its face`],
            ],
            (val) => {
              r.through[v] = val;
              renderForm();
              refresh();
            },
          ),
        );

        // where a butt joint lands there is no corner panel — the two never
        // share an end, so the card says which one this is
        const through = r.through?.[v] ?? 'prev';
        const butts = where === 'start' ? through === 'prev' : through === 'next';
        end.append(
          endNote(
            butts
              ? `Butt joint at the ${where}, no corner panel — ${e.id} gives up ${r.wallTh} mm here.`
              : `No corner panel at the ${where} — ${e.id} runs straight through and gives up nothing.`,
          ),
        );
      }
      card.append(junctions);
    }

    // name the room on the other side, say who prints the wall, and offer a
    // way over there
    const mate = state.rooms[e.with];
    if (mate && mate !== r) {
      const note = el('p', { class: 'partition' }, [
        el('span', {
          text: e.shared
            ? `Partition — ${mate.name} builds it`
            : `Partition with ${mate.name} — this room builds it`,
        }),
      ]);
      const jump = el('button', {
        class: 'link-go',
        type: 'button',
        text: `open ${mate.name} →`,
      });
      jump.addEventListener('click', () => goToRoom(e.with));
      note.append(jump);
      card.append(note);
    }

    if (e.shared) {
      card.append(
        el('p', {
          class: 'hint shared-note',
          text: e.fromDrawing?.open
            ? 'Taken from the uploaded drawing: this wall is drawn dashed with one overall dimension and no panel chain, so it is read as not built by this room. No panels are made for it here, and the ceiling and floor stop at it. Untick "Shared with neighbour" if this room does build it.'
            : mate
            ? `${mate.name} builds this wall, so it is not built again here. Untick it over there to move it to this room.`
            : 'The room on the other side builds this wall, so it is not built again here.',
        }),
      );
    } else {
      // nothing is hidden — every wall this room builds keeps all its controls
      card.append(
        el('div', { class: 'skins' }, [
          skinPicker('Outer sheet', e.skinOuter, refresh),
          skinPicker('Inner sheet', e.skinInner, refresh),
        ]),
        toggle('Butt joint panel', e.buttJoint, (v) => {
          e.buttJoint = v;
          renderForm();
          refresh();
        }, 'butt'),
        select(
          'Panel split',
          e.split,
          [
            ['auto', 'Auto — the shop rule'],
            ['equal', 'Equal pieces'],
            ['exact', 'Exact widths off the drawing'],
          ],
          (v) => {
            e.split = v;
            if (e.fromDrawing) e.fromDrawing.exact = false;
            renderForm();
            refresh();
          },
        ),
      );

      if (e.split === 'equal') {
        card.append(
          field('Pieces', e.equalPieces, (v) => {
            e.equalPieces = v;
            refresh();
          }),
        );
      }
      if (e.split === 'exact') {
        const list = parsePanels(e.panelsText);
        const sum = list.reduce((a, b) => a + b, 0);
        card.append(
          field('Widths', e.panelsText, (v) => {
            e.panelsText = v;
            if (e.fromDrawing) e.fromDrawing.exact = false;
            renderForm();
            refresh();
          }, { type: 'text', placeholder: '1180, 240, 200' }),
          el('p', {
            class: 'hint',
            text: list.length
              ? `${list.join(' + ')} = ${sum} mm. It must add up to the wall's run or the build stops.`
              : 'Type the widths the drawing prints, separated by commas.',
          }),
        );
      }
      if (e.split === 'exact' && e.fromDrawing?.exact) {
        // a typed figure is never dressed up as a derived one
        card.append(
          el('p', {
            class: 'override from-drawing',
            text: 'Taken from the uploaded drawing: these are the widths the drawing prints for this wall (the door is not in the list). They are applied as printed, not worked out by the shop rule — confirm them with the shop.',
          }),
        );
      } else if (e.split !== 'auto') {
        card.append(
          el('p', {
            class: 'override',
            text: 'Use this only when the drawing shows it. Reaching for it to make a total line up is the one thing that makes this engine worthless.',
          }),
        );
      }
    }

    if (e.door) {
      const d = e.door;
      const setD = (k) => (v) => {
        d[k] = v;
        refresh();
      };
      /** For the three that are checked against each other as they are typed. */
      const setDShown = (k) => (v) => {
        d[k] = v;
        renderForm();
        refresh();
      };
      card.append(
        el('div', { class: 'door-box' }, [
          field('Door label', d.label, setD('label'), { type: 'text' }),
          el('div', { class: 'row2' }, [
            select(
              'Door type',
              d.type,
              RULES.doorTypes.map((t) => [t.key, t.thickness ? `${t.label} (${t.thickness}mm)` : t.label]),
              setD('type'),
            ),
            select('Core', d.core, RULES.doorCores.map((c) => [c, c]), setD('core')),
          ]),
          el('div', { class: 'skins' }, [
            skinPicker('Door outer', d.skinOuter, refresh),
            skinPicker('Door inner', d.skinInner, refresh),
          ]),
          /*
           * All three are typed, none is worked out from the others. The shop
           * asked for that, and it is the right way round — these come off a
           * drawing, and a tool that quietly moves the number beside the one
           * you edited is a tool you stop trusting.
           *
           * What the drawing office cares about is that they add up. So the
           * sum is shown, and when it does not come out the difference is
           * said, in millimetres. Reported, not corrected — the same rule the
           * wall chain follows when it does not close.
           */
          el('div', { class: 'row3' }, [
            field('Module taken', d.moduleW, setDShown('moduleW'), { unit: 'mm' }),
            field('Frame each side', d.frame, setDShown('frame'), { unit: 'mm' }),
            field('Leaf / clear width', d.clearW, setDShown('clearW'), { unit: 'mm' }),
          ]),
          (() => {
            const sum = Number(d.frame) * 2 + Number(d.clearW);
            const off = sum - Number(d.moduleW);
            return el('p', {
              class: off ? 'warn' : 'hint',
              text: off
                ? `${d.frame} + ${d.clearW} + ${d.frame} = ${sum}, which is ${Math.abs(off)} mm ` +
                  `${off > 0 ? 'more' : 'less'} than the ${d.moduleW} module. ` +
                  `The BOQ blanks the door off the leaf either way.`
                : `${d.frame} + ${d.clearW} + ${d.frame} = ${sum} of ${d.moduleW}. ` +
                  `The BOQ blanks the door off the leaf.`,
            });
          })(),
          field('Clear height', d.clearH, setD('clearH'), { unit: 'mm' }),
          // the piece over the door is a panel of its own only on a tall wall
          +r.h > RULES.doorTopMinWallHeight
            ? el('p', {
                class: 'hint',
                text:
                  `Wall is over ${RULES.doorTopMinWallHeight}mm, so a Door Top Panel of ` +
                  `${d.moduleW} x ${Math.max(0, +r.h - +d.clearH)} mm is made over the door ` +
                  `and priced on its own row.`,
              })
            : el('p', {
                class: 'hint',
                text:
                  `Up to ${RULES.doorTopMinWallHeight}mm of wall the door assembly is the ` +
                  `full height and there is no separate top panel.`,
              }),

          el('div', { class: 'row2' }, [
            field('From left', d.fromLeft, setD('fromLeft'), { unit: 'mm', placeholder: 'auto' }),
            field('From right', d.fromRight, setD('fromRight'), { unit: 'mm', placeholder: 'auto' }),
          ]),
          el('p', {
            class: 'hint',
            text: 'Leave both blank and the drawing centres the door. The BOQ is the same either way.',
          }),

          // which hand the door is hung on. Off, the label is printed exactly
          // as typed and the plan draws no swing — a swing nobody stated would
          // be the drawing inventing a fact about the building.
          toggle('Door opens from', d.handOn, (v) => {
            d.handOn = v;
            renderForm();
            refresh();
          }, 'chq'),
          d.handOn
            ? select(
                'Hand',
                d.hand,
                RULES.doorHands.map((h) => [
                  h,
                  h === 'LHS' ? 'LHS — Left hand side' : 'RHS — Right hand side',
                ]),
                setD('hand'),
              )
            : null,
          d.handOn
            ? select(
                'Door opens',
                d.swing,
                [
                  ['out', 'Outward — out of the room'],
                  ['in', 'Inward — into the room'],
                ],
                setD('swing'),
              )
            : null,
          d.handOn
            ? el('p', {
                class: 'hint',
                text: 'The label\'s own (LHS)/(RHS) follows the hand, and the plan draws the leaf from that end, swinging the way you pick — outward by default. The BOQ is the same either way.',
              })
            : null,

          // chequered sheet up the leaf
          toggle('AL. CHQ. sheet', d.chqOn, (v) => {
            d.chqOn = v;
            renderForm();
            refresh();
          }, 'chq'),
          d.chqOn
            ? field('Up from the bottom', d.chqHeight, setD('chqHeight'), { unit: 'mm' })
            : null,

          // door lift
          toggle('Door lift', d.liftOn, (v) => {
            d.liftOn = v;
            renderForm();
            refresh();
          }, 'chq'),
          d.liftOn
            ? el('div', { class: 'row2' }, [
                field('Above puf slab', d.liftAboveFloor, setD('liftAboveFloor'), { unit: 'mm' }),
                field('Above ground', d.liftAboveGround, setD('liftAboveGround'), {
                  unit: 'mm',
                  placeholder: 'optional',
                }),
              ])
            : null,
          d.liftOn
            ? el('p', {
                class: 'hint',
                text: 'Two separate figures, as the drawing states them — the slab is not assumed to be the whole difference.',
              })
            : null,
        ]),
      );
    }

    wallsGroup.append(card);
  });

  parts.push(wallsGroup);
  f.replaceChildren(...parts);

  f.scrollTop = wasScrolled;
  if (keep && keep.path) {
    const again = nodeAt(f, keep.path);
    if (again && again.focus) {
      again.focus();
      try {
        if (keep.start != null) again.setSelectionRange(keep.start, keep.end);
      } catch {
        /* nothing was read above, so there is nothing to put back */
      }
    }
  }
}

/* ---------- output ---------- */

let timer = null;
function refresh() {
  clearTimeout(timer);
  timer = setTimeout(render, 220);
}

/**
 * An uploaded drawing's own figures, held against the BOQ the engine just built
 * from them, room by room (block i of the BOQ is room i of the drawing).
 *
 * Most of what was printed was never fed to the engine — only the room, its
 * door, its corners and its open walls were — so agreement is a real check: the
 * engine's shop rule arrived at the same panels the drafter drew. A difference
 * is stated, never adjusted away.
 *
 * The exception is a wall whose printed widths were applied as Exact widths
 * because the shop rule would have split it differently. Those agree by
 * construction, so they are not counted as a pass: they are listed as taken
 * from the drawing, and the rule-built walls are checked on their own.
 */
const EDGE_NAMES = ['top', 'right', 'bottom', 'left'];

function drawingCheckPanel(data) {
  const chk = state.drawingCheck;
  if (!chk || !chk.rooms?.length) return null;
  const asc = (a) => [...a].sort((x, y) => x - y);
  const same = (a, b) => a.length === b.length && asc(a).every((v, i) => v === asc(b)[i]);
  /** a without b, as lists of widths: what is left, and what b held that a did not */
  const minus = (a, b) => {
    const rest = [...a];
    const missing = [];
    for (const v of b) {
      const k = rest.indexOf(v);
      if (k < 0) missing.push(v);
      else rest.splice(k, 1);
    }
    return { rest, missing };
  };

  const many = chk.rooms.length > 1;
  let anyProblem = false;
  const sections = chk.rooms.map((room, i) => {
    const block = data.blocks[i];
    const rows = block ? block.rows : [];
    const expand = (prefix) =>
      rows.filter((r) => r.desc.startsWith(prefix)).flatMap((r) => Array(r.panelQty || 0).fill(r.panelW));
    // `released`: exact widths taken off a wall because the estimator changed
    // something they depend on — see releaseStaleExact
    const problems = [...(room.warnings || []), ...(room.released || [])];
    const ok = [];
    const taken = [];
    const exp = room.expected;
    if (!block) {
      problems.push('There is no BOQ block for this room, so nothing could be checked.');
    }
    if (exp && block) {
      const test = (label, want, got, always = false) => {
        if (!want.length && !always) return;
        if (same(want, got)) ok.push(label);
        else problems.push(`${label}: the drawing prints ${asc(want).join(', ') || 'none'} but the BOQ has ${asc(got).join(', ') || 'none'}.`);
      };

      // Walls whose printed widths were applied as Exact widths: they cannot
      // disagree with the drawing, so they are taken out of the comparison and
      // said — but the BOQ still has to hold every one of those panels.
      let want = exp.wallPanels;
      let got = expand('Wall Panel (Outer)');
      (room.panels || []).forEach((list, edge) => {
        // only a wall that still carries the drawing's mark: once the estimator
        // has changed its widths or split they are theirs, and the wall is
        // compared like any other so the difference reads as their change
        if (!list || !list.length || !state.rooms[i]?.edges[edge]?.fromDrawing?.exact) return;
        taken.push(`wall ${EDGE_NAMES[edge]} ${list.join(' + ')}`);
        const w = minus(want, list);
        const g = minus(got, list);
        want = w.rest;
        if (g.missing.length) {
          problems.push(
            `Wall ${EDGE_NAMES[edge]}: the drawing prints ${list.join(' + ')} and that was applied as Exact widths, but the BOQ has no ${g.missing.join(', ')} panel to match.`,
          );
        } else {
          got = g.rest;
        }
      });
      test(taken.length ? 'Wall panels (walls the shop rule built)' : 'Wall panels', want, got, exp.wallPanels.length > 0);
      test('Corner panels', exp.cornerPanels, expand('Corner Panel (Outer)'));

      if (exp.roof) {
        // a ceiling is several panels side by side, never one, so the printed
        // overall size is held against the total span they cover and their length
        const roofRows = rows.filter((r) => r.desc.startsWith('Roof Panel'));
        const span = roofRows.reduce((t, r) => t + (r.panelW || 0) * (r.panelQty || 0), 0);
        const len = roofRows.length ? Math.max(...roofRows.map((r) => r.panelL || 0)) : 0;
        const covered = roofRows.length ? [span, len] : [];
        if (roofRows.length && same(exp.roof, covered)) ok.push('Ceiling');
        else {
          problems.push(
            `Ceiling: the drawing prints ${asc(exp.roof).join(' x ')} but the BOQ's roof panels cover ${asc(covered).join(' x ') || 'nothing'}.`,
          );
        }
      }
    }
    if (problems.length) anyProblem = true;

    const kids = [];
    if (many) kids.push(el('h4', { text: room.name || `Room ${i + 1}` }));
    if (ok.length) kids.push(el('p', { class: 'hint', text: `✓ Same as the drawing: ${ok.join(', ')}.` }));
    if (taken.length) {
      kids.push(
        el('p', {
          class: 'hint',
          text: `Taken from the drawing, not worked out by the shop rule: ${taken.join('; ')}. The door is not in these lists.`,
        }),
      );
    }
    if (problems.length) kids.push(el('ul', {}, problems.map((p) => el('li', { text: p }))));
    return kids;
  });

  const children = [
    el('h3', { text: anyProblem ? 'Checked against the uploaded drawing — please look' : 'Checked against the uploaded drawing' }),
    ...sections.flat(),
  ];
  // everything on the sheet the reading did not transcribe (a hatched block, a
  // column) is listed here, in a readable block rather than as grey hint text
  if (chk.notes) {
    children.push(el('div', { class: 'upload-notes', text: `Not modelled / not sure - the reading tool noted:\n${chk.notes}` }));
  }
  return el('section', { class: anyProblem ? 'problems' : 'drawing-check' }, children);
}

/**
 * The uploaded drawing, as received. An image or the PDF itself — nothing is
 * redrawn, cropped or re-encoded, so what the factory sees on screen is the
 * file the estimator was given. Built once per upload and kept (see
 * `outTargets`), because a PDF viewer reloads whenever its node is rebuilt and
 * `render()` runs on every edit.
 */
function uploadedDrawingPanel(u) {
  const view = u.pdf
    ? el('embed', { class: 'uploaded-view', src: u.url, type: 'application/pdf' })
    : el('img', { class: 'uploaded-view', src: u.url, alt: `Uploaded drawing ${u.name}` });
  return el('details', { class: 'uploaded-drawing', open: true }, [
    el('summary', { text: 'Uploaded drawing - as received' }),
    el('p', { class: 'hint', text: `${u.name} — exactly as uploaded, not redrawn. It is not saved with the job.` }),
    el('div', { class: 'uploaded-box' }, [view]),
    el('a', { class: 'link-go', href: u.url, target: '_blank', rel: 'noopener', text: 'Open in a new tab' }),
    // some phone browsers draw nothing for an embedded PDF, or only its first page
    ...(u.pdf ? [el('p', { class: 'hint', text: 'If the PDF does not show here (some phones show only page 1), open it in a new tab.' })] : []),
  ]);
}

/**
 * The output column is two parts: a slot for the uploaded drawing, which
 * survives every render, and a body that is rebuilt each time.
 */
let outSlot = null;
let outBody = null;
let shownDrawing = null;
/** the floating partition editor built by the last `render()`, if any */
let activePartitionPanel = null;

/**
 * What to put back into the floating partition editor's own field after
 * `render()` rebuilds it out from under the estimator's cursor — same
 * problem `renderForm` already solves for the left-hand form, scoped to the
 * one field this panel can have focused. Read before the old drawing is torn
 * down; restored once the new one (and its editor, if still selected) exists.
 */
function capturePartitionEditorFocus() {
  if (!activePartitionPanel) return null;
  const active = document.activeElement;
  if (!active || !activePartitionPanel.contains(active)) return null;
  const which = active.dataset?.field;
  if (!which) return null;
  let start = null;
  let end = null;
  try {
    start = active.selectionStart;
    end = active.selectionEnd;
  } catch {
    /* not every input type supports a caret (see field()/CLAUDE.md) */
  }
  return { which, start, end };
}

function outTargets() {
  const root = $('#out');
  if (!outBody || outBody.parentNode !== root) {
    outSlot = el('div', { class: 'out-slot' });
    outBody = el('div', { class: 'out-body' });
    shownDrawing = null;
    root.replaceChildren(outSlot, outBody);
  }
  // only rebuilt when the drawing itself changes: its node survives every edit
  if (shownDrawing !== state.uploadedDrawing) {
    shownDrawing = state.uploadedDrawing;
    outSlot.replaceChildren(...(shownDrawing ? [uploadedDrawingPanel(shownDrawing)] : []));
  }
  return outBody;
}

/**
 * Everything that sets the length of a wall's run: the room's size and outline,
 * the wall thickness, the corner legs and ticks, which walls are the neighbour's
 * and butt joints, and each door's module. Exact widths off an uploaded drawing
 * fill one particular run exactly, so when this changes they no longer fit.
 */
function runKey(r) {
  try {
    const sp = roomSpec(r);
    return JSON.stringify([
      sp.ext,
      sp.wallTh,
      sp.cornerLeg,
      sp.minPanelWidth,
      sp.module,
      sp.outline.points,
      sp.outline.vertices ?? null,
      Object.entries(sp.outline.edges).map(([i, e]) => [i, !!e.shared, !!e.buttJoint, e.door ? e.door.moduleW : null]),
    ]);
  } catch {
    return null;
  }
}

/**
 * Exact widths that came off the uploaded drawing are right for the room as it
 * was read. Change the room's width, the wall thickness, a corner or a door
 * module and the run they were cut to no longer exists, the engine refuses
 * them, and the BOQ is replaced by an error on every keystroke. A job that
 * refuses to build is a job nobody can edit, so the marked walls go back to
 * the shop rule at that moment — and the check beside the BOQ says so. Widths
 * the estimator typed themselves (no drawing mark) are never touched.
 */
function releaseStaleExact() {
  let changed = false;
  state.rooms.forEach((r, i) => {
    if (!r.exactKey) return;
    const key = runKey(r);
    if (key === null || key === r.exactKey) return;
    r.edges.forEach((e, idx) => {
      if (!e.fromDrawing?.exact) return;
      e.split = 'auto';
      e.panelsText = '';
      e.fromDrawing.exact = false;
      changed = true;
      const entry = state.drawingCheck?.rooms?.[i];
      if (entry) {
        (entry.released ??= []).push(
          `Wall ${EDGE_NAMES[idx]}: the exact widths taken from the drawing no longer fit after the room was changed, so this wall is back on the shop rule.`,
        );
      }
    });
    r.exactKey = key;
  });
  if (changed) renderForm();
}

async function render() {
  const partitionFocus = capturePartitionEditorFocus();
  releaseStaleExact();
  const spec = jobSpec();
  const res = await fetch('/api/render', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(spec),
  });
  const data = await res.json();

  const out = outTargets();
  if (!res.ok) {
    out.replaceChildren(
      el('p', { class: 'error', text: data.error }),
      el('p', { class: 'hint', text: 'Fix the input above — nothing is guessed to make it work.' }),
    );
    return;
  }
  state.lastPayload = { spec, data };

  const g = data.grand;
  const card = (label, value, unit) =>
    el('div', { class: 'card' }, [
      el('small', { text: label }),
      el('b', {}, unit ? [document.createTextNode(value), el('em', { text: unit })] : [value]),
    ]);

  const parts = [
    el('div', { class: 'summary' }, [
      card('Panels', String(g.panelQty)),
      card('PPGI skins', String(g.ppgiQty)),
      ...(g.plyQty ? [card('PLY 12mm', String(g.plyQty))] : []),
      card('Chemical', g.chemWeightText, 'kg'),
      card('Area', g.areaSqmtText, 'm²'),
    ]),
  ];

  // walls handed to a neighbour that is not there to take them. The totals
  // above are short by exactly those panels, so this sits directly under them
  // rather than at the bottom of the page.
  if (data.problems?.length) {
    parts.push(
      el('section', { class: 'problems' }, [
        el('h3', {
          text:
            data.problems.length === 1
              ? '1 wall is in nobody’s BOQ'
              : `${data.problems.length} walls are in nobody’s BOQ`,
        }),
        el(
          'ul',
          {},
          data.problems.map((p) => el('li', { text: p.message })),
        ),
        el('p', {
          class: 'hint',
          text: 'The figures above are short by those panels. Nothing is guessed to fill the gap.',
        }),
      ]),
    );
  }

  const check = drawingCheckPanel(data);
  if (check) parts.push(check);

  // Every view of the job on one canvas, the way a drawing office issues a
  // sheet. The individual pictures are still exportable one by one underneath —
  // the drawing office asks for a single view's DXF often enough to keep it.
  // Declared out here (rather than `const` inside the `if` below) so the
  // floating partition editor's own render call always has it, even as
  // `null` when there is nothing to draw yet.
  let holder = null;
  if (data.sheet?.drawable) {
    const dxf = el('button', { class: 'btn', type: 'button', text: 'DXF — whole sheet' });
    dxf.addEventListener('click', () => downloadSheetDxf(data.jobNo));

    // The DXF is the 1:1 artefact the machine cuts from; the PDF is the one
    // that goes to a customer, fitted to a sheet with its scale printed on it.
    const pdf = el('button', { class: 'btn', type: 'button', text: 'PDF — whole sheet' });
    pdf.addEventListener('click', () => downloadExport('pdf'));

    // 2D is the default and stays the drawing of record; 3D is for reading the
    // job, not for issuing it, so nothing exports from there
    const seg = el('div', { class: 'seg' });
    for (const [mode, label] of [[false, '2D'], [true, '3D']]) {
      const b = el('button', {
        class: `seg-btn${view3d.on === mode ? ' is-on' : ''}`,
        type: 'button',
        text: label,
      });
      b.addEventListener('click', () => {
        if (view3d.on === mode) return;
        view3d.on = mode;
        render();
      });
      seg.append(b);
    }

    const open = openView(data);
    holder = el('div', { class: 'draw-svg' });
    let coordReadout = null;
    // Wall Panel Layout is one job-wide view (every room's plan on one sheet
    // — see core/draw/jobplan.ts), titled off the job number, never a room.
    const layoutTitle = data.layout?.drawable ? data.layout.title : null;
    // the room waiting for a click, matched against that one shared view.
    const placingRoom =
      state.placingPartition != null ? state.rooms[state.placingPartition] : null;
    const placingTitle = placingRoom ? layoutTitle : null;
    if (!view3d.on) {
      // server-built markup, and none of it came from the form
      holder.innerHTML = open ? open.svg : data.sheet.svg;

      // AutoCAD-style cursor readout — where the pointer sits, in the
      // drawing's own millimetres, read back through the SVG's own viewBox
      // the same way a click already is (see cellAt/svgPointAt). Placing a
      // partition also shows the room-local point and which way it would run.
      // Lives in the (non-scrolling) head row, not the drawing's own scroll
      // box, so it stays visible on a sheet metres wide rather than sitting
      // off-screen at the very bottom of the scrolled content.
      coordReadout = el('span', { class: 'coord-readout', text: 'Move the pointer over the drawing for its X/Y' });
      const cad = addCadOverlay(holder);
      if (open && open.title === layoutTitle) addPartitionHandles(holder, cad, coordReadout);
      holder.addEventListener('mousemove', (e) => {
        const pt = svgPointAt(holder, e);
        if (!pt) return;
        cad?.cross(pt);
        let text = `X ${Math.round(pt[0])}  Y ${Math.round(pt[1])} mm`;
        let showedPreview = false;
        if (placingRoom && open && open.title === placingTitle) {
          const g = geom(placingRoom);
          const local = [pt[0] - placingRoom.x, pt[1] - placingRoom.y];
          const margin = 50;
          const inside =
            local[0] >= -margin &&
            local[1] >= -margin &&
            local[0] <= g.box.w + margin &&
            local[1] <= g.box.l + margin;
          if (inside) {
            const dir = nearestWallDir(g.points, local);
            const orient = Math.abs(dir[0]) >= Math.abs(dir[1]) ? 'Horizontal' : 'Vertical';
            const defLen = Math.max(200, Math.min(2000, g.box.w, g.box.l));
            const [lp1, lp2] = partitionEnds(local, dir, defLen, g.box);
            text +=
              `  \u00b7  ${placingRoom.name}: ${Math.round(local[0])}, ${Math.round(local[1])} \u2014 ` +
              `${orient}, ${Math.round(defLen)} mm`;
            cad?.showPreview(
              [
                [lp1[0] + placingRoom.x, lp1[1] + placingRoom.y],
                [lp2[0] + placingRoom.x, lp2[1] + placingRoom.y],
              ],
              pt,
            );
            showedPreview = true;
          }
        }
        if (!showedPreview) cad?.hidePreview();
        coordReadout.textContent = text;
      });
      holder.addEventListener('mouseleave', () => {
        coordReadout.textContent = '';
        cad?.hide();
      });

      if (!open) {
        holder.classList.add('is-clickable');
        holder.addEventListener('click', (e) => {
          const hit = cellAt(holder, data.sheet.cells, e);
          if (!hit) return;
          state.openView = hit.title;
          render();
        });
      } else if (open.title === placingTitle) {
        holder.classList.add('is-clickable');
        holder.addEventListener('click', (e) => {
          const svgPt = svgPointAt(holder, e);
          if (!svgPt) return;
          const roomIndex = state.placingPartition;
          const room = state.rooms[roomIndex];
          const g = geom(room);
          // the drawing is job coordinates (room.at added on); the outline
          // and the partition both live in the room's own local axes
          const local = [svgPt[0] - room.x, svgPt[1] - room.y];
          const margin = 50; // mm of slack so a click right on the wall still counts
          if (
            local[0] < -margin ||
            local[1] < -margin ||
            local[0] > g.box.w + margin ||
            local[1] > g.box.l + margin
          ) {
            // landed on a different room on the same sheet — stay in placing
            // mode and say so, rather than a click silently doing nothing
            state.partitionMiss = room.name;
            renderForm();
            return;
          }
          state.partitionMiss = null;
          const dir = nearestWallDir(g.points, local);
          const defLen = Math.max(200, Math.min(2000, g.box.w, g.box.l));
          const [p1, p2] = partitionEnds(local, dir, defLen, g.box);
          state.placingPartition = null;
          state.partitionDraft = {
            roomIndex,
            p1,
            p2,
            length: String(Math.round(defLen)),
            thickness: String(room.wallTh),
          };
          renderForm();
          refresh();
        });
      } else if (open.title === layoutTitle) {
        deselectPartitionOnOutsideClick(holder);
      }
    }

    const back = el('button', { class: 'btn ghost', type: 'button', text: '← All views' });
    back.addEventListener('click', () => {
      state.openView = null;
      render();
    });

    const head = view3d.on
      ? { title: `${data.jobNo} — 3D LAYOUT`, sub: 'The same panels the sheet prices, stood up' }
      : open
        ? { title: open.title, sub: open.subtitle || 'One view, full size' }
        : { title: data.sheet.title, sub: data.sheet.subtitle };

    parts.push(
      el('section', { class: 'block draw sheet' }, [
        el('div', { class: 'draw-head' }, [
          el('div', {}, [
            el('h3', { text: head.title }),
            el('p', { text: head.sub }),
            view3d.on ? null : coordReadout,
          ]),
          el('div', { class: 'draw-tools' }, [
            !view3d.on && open ? back : null,
            seg,
            view3d.on ? null : dxf,
            view3d.on ? null : pdf,
          ]),
        ]),
        view3d.on ? viewer3d(data) : holder,
        view3d.on || open ? null : drawingDownloads(data),
      ]),
    );
  } else if (data.sheet) {
    parts.push(el('p', { class: 'error', text: data.sheet.reason }));
  }

  // a room the engine cannot draw is left off the sheet, so it says why here
  data.blocks.forEach((block, i) => {
    const room = data.drawings[i];
    if (room && !room.drawable) {
      parts.push(
        el('p', { class: 'error', text: `${room.name ?? block.title}: ${room.reason}` }),
      );
    }
  });
  if (data.layout && !data.layout.drawable) {
    parts.push(el('p', { class: 'error', text: data.layout.reason }));
  }

  // then every room's BOQ together, the way the production sheet prints it
  const xlsx = el('button', { class: 'btn', type: 'button', text: 'Excel — whole BOQ' });
  xlsx.addEventListener('click', () => downloadExport('xlsx'));
  parts.push(
    el('div', { class: 'boq-head-row' }, [
      el('h2', { class: 'room-head boq-head', text: 'SHEET FABRICATION' }),
      data.blocks.length ? xlsx : null,
    ]),
  );
  data.blocks.forEach((block, i) => {
    parts.push(boqBlock(block, data.drawings[i]?.name));
  });
  // one room has no job total, and a null pushed here prints as the word "null"
  const total = grandTotal(data);
  if (total) parts.push(total);

  // bought by the running metre, so it is its own table and its own total
  if (data.flashing?.rooms?.length) parts.push(flashingBlock(data.flashing));

  out.replaceChildren(...parts);
  renderPartitionEditorOverlay(holder, partitionFocus);
}

const COLS = [
  ['desc', 'Description'],
  ['panel', 'Panel Size'],
  ['blank', 'Blank Size'],
  ['panelQty', 'Sheet Panel'],
  ['skin', 'Sheet'],
  ['ppgiQty', 'Sheet Qty'],
  ['plyQty', 'PLY 12mm'],
  ['thk', 'Thk'],
  ['chem', 'Chemical Wt (kg)'],
  ['area', 'Area Sqmt'],
];

const size = (a, b) => (a && b ? `${a} x ${b}` : '');
const num = (v) => (v ? String(v) : '');

function boqBlock(block, roomName) {
  const thead = el('thead', {}, [
    el('tr', {}, COLS.map(([k, label]) => el('th', { class: k === 'desc' ? 'desc' : '', text: label }))),
  ]);

  const tbody = el(
    'tbody',
    {},
    block.rows.map((r) =>
      el('tr', {}, [
        el('td', { class: 'desc', text: r.desc }),
        el('td', { class: 'num', text: size(r.panelW, r.panelL) }),
        el('td', { class: 'num', text: size(r.blankW, r.blankL) }),
        el('td', { class: 'num', text: num(r.panelQty) }),
        el('td', { class: 'num skin-cell', text: r.ppgiQty ? (r.skin ?? '') : '' }),
        el('td', { class: 'num', text: num(r.ppgiQty) }),
        el('td', { class: 'num', text: num(r.plyQty) }),
        el('td', { class: 'num', text: num(r.thk) }),
        el('td', { class: 'num', text: r.chemWeightText }),
        el('td', { class: 'num', text: r.areaSqmtText }),
      ]),
    ),
  );

  const t = block.totals;
  const tfoot = el('tfoot', {}, [
    el('tr', { class: 'total' }, [
      el('td', { class: 'desc', text: 'Total' }),
      el('td', {}),
      el('td', {}),
      el('td', { class: 'num', text: String(t.panelQty) }),
      el('td', {}),
      el('td', { class: 'num', text: String(t.ppgiQty) }),
      el('td', { class: 'num', text: num(t.plyQty) }),
      el('td', {}),
      el('td', { class: 'num', text: t.chemWeightText }),
      el('td', { class: 'num', text: t.areaSqmtText }),
    ]),
  ]);

  return el('section', { class: 'block' }, [
    el('div', { class: 'block-head' }, [
      el('h3', { text: roomName ? `${roomName} — ${block.title}` : block.title }),
      el('p', { text: block.spec }),
    ]),
    el('div', { class: 'scroller' }, [el('table', {}, [thead, tbody, tfoot])]),
  ]);
}

/** The job's roll-up, under the per-room sheets. Only worth showing for two+. */
function grandTotal(data) {
  if (data.blocks.length < 2) return null;
  const g = data.grand;
  const row = (label, value) =>
    el('tr', {}, [
      el('td', { class: 'desc', text: label }),
      el('td', { class: 'num', text: value }),
    ]);

  return el('section', { class: 'block grand' }, [
    el('div', { class: 'block-head' }, [
      el('h3', { text: `Job total — ${data.blocks.length} rooms` }),
      el('p', { text: data.rooms.join(' · ') }),
    ]),
    el('div', { class: 'scroller' }, [
      el('table', {}, [
        el('tbody', {}, [
          row('Panels', String(g.panelQty)),
          row('Sheet skins', String(g.ppgiQty)),
          ...(g.plyQty ? [row('PLY 12mm', String(g.plyQty))] : []),
          row('Chemical weight (kg)', g.chemWeightText),
          row('Area (m²)', g.areaSqmtText),
        ]),
      ]),
    ]),
  ]);
}

/**
 * The flashing table. A separate purchase from the panels — bought by the
 * running metre — so it carries its own total and stays out of the panel
 * counts. Every figure is printed as the engine sent it.
 */
function flashingBlock(flashing) {
  const body = [];

  for (const room of flashing.rooms) {
    body.push(
      el('tr', { class: 'fl-room' }, [
        el('td', { colspan: 4, text: room.room }),
        el('td', { class: 'num', text: room.totalRmtrText }),
      ]),
    );
    for (const r of room.rows) {
      const typed = r.source === 'typed';
      body.push(
        el('tr', { class: typed ? 'fl-typed' : '' }, [
          el('td', {}, [
            el('span', { text: r.label }),
            typed ? el('em', { class: 'fl-tag', text: 'typed in' }) : null,
            el('i', { class: 'fl-note', text: r.note }),
          ]),
          el('td', { class: 'mono', text: r.profile }),
          el('td', { class: 'num', text: String(r.width) }),
          el('td', { text: `${r.material} ${r.thickness}mm` }),
          el('td', { class: 'num', text: r.rmtrText }),
        ]),
      );
    }
  }

  return el('section', { class: 'block flash-block' }, [
    el('h3', { text: 'FLASHING' }),
    el('p', {
      class: 'hint',
      text:
        'Three types on every job. Running metre is both widths plus both lengths; ' +
        'a butt joint adds one wall height of inner and one of outer. Width is the ' +
        'wall thickness plus 2. Not yet checked against a printed sheet.',
    }),
    el('table', { class: 'flash' }, [
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: 'Flashing' }),
          el('th', { text: 'Profile' }),
          el('th', { text: 'Width mm' }),
          el('th', { text: 'Sheet' }),
          el('th', { text: 'RMTR' }),
        ]),
      ]),
      el('tbody', {}, body),
      el('tfoot', {}, [
        el('tr', {}, [
          el('td', { colspan: 4, text: 'Total running metre' }),
          el('td', { class: 'num', text: flashing.totalRmtrText }),
        ]),
      ]),
    ]),
  ]);
}

async function saveDxf(body, name) {
  const res = await fetch('/api/dxf', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) return;
  const blob = await res.blob();
  const a = el('a', {
    href: URL.createObjectURL(blob),
    download: name.replace(/[^a-z0-9]+/gi, '-') + '.dxf',
  });
  a.click();
  URL.revokeObjectURL(a.href);
}

/**
 * The BOQ workbook or the drawing sheet PDF, built by the server from the job
 * on screen.
 *
 * The file is named by the server rather than here. That name is the one the
 * job is filed under in Drive and attached to an email as — three places
 * choosing their own name is three names for one document.
 */
async function downloadExport(kind) {
  const spec = jobSpec();
  const msg = $('#jobSearchMsg');
  let res;
  try {
    res = await fetch('/api/export', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ job: spec, kind }),
    });
  } catch {
    if (msg) msg.textContent = 'Could not reach the server';
    return;
  }
  if (!res.ok) {
    // say what went wrong rather than producing a file that is an error message
    const why = await res.json().catch(() => ({}));
    if (msg) msg.textContent = why.error || `Could not build the ${kind}`;
    return;
  }
  const blob = await res.blob();
  const said = res.headers?.get('content-disposition') || '';
  const name = (said.match(/filename="([^"]+)"/) || [])[1] || `${spec.jobNo || 'JOB'}.${kind}`;
  const a = el('a', { href: URL.createObjectURL(blob), download: name });
  a.click();
  URL.revokeObjectURL(a.href);
}

const downloadDxf = (roomIndex, drawingIndex, title) => {
  const spec = jobSpec();
  return saveDxf(
    { room: spec.rooms[roomIndex], index: drawingIndex },
    `${spec.jobNo}-${title}`,
  );
};

const downloadLayoutDxf = (title) => saveDxf({ job: jobSpec() }, title);

const downloadSheetDxf = (jobNo) =>
  saveDxf({ job: jobSpec(), sheet: true }, `${jobNo || 'JOB'}-drawing-sheet`);

/* ---------- the 3D view ---------- */

/**
 * Camera and picked face. Kept outside the render so that typing in the form —
 * which rebuilds the whole output — does not throw the view back to its
 * starting angle mid-edit.
 */
const view3d = {
  on: false,
  yaw: 0.55,
  pitch: 0.5,
  zoom: 1,
  panX: 0,
  panY: 0,
  ceiling: false,
  picked: null,
  /** the standard view in force, cleared the moment the camera is dragged */
  preset: 'iso',
};

/**
 * Repaints the standard-view highlight. Assigned when the viewer is built and
 * a no-op until then, because dragging clears the preset and the drag handler
 * must not care whether the buttons exist yet.
 */
let syncPresets = () => {};

/**
 * Standard views, the way a CAD viewer offers them. A compass letter is the
 * elevation you are looking *at*: N shows the north face, so the camera stands
 * north of the job and looks south. Pitch 0 is a true elevation, 90 a plan.
 */
const VIEWS_3D = [
  ['iso', 'Iso', 0.55, 0.5],
  ['n', 'N', 0, 0],
  ['e', 'E', -Math.PI / 2, 0],
  ['s', 'S', Math.PI, 0],
  ['w', 'W', Math.PI / 2, 0],
  ['top', 'Top', 0, Math.PI / 2],
];

const FACE_COLOURS = {
  wall: { fill: [223, 229, 236], line: '#4a545f' },
  corner: { fill: [240, 217, 194], line: '#b4651a' },
  door: { fill: [248, 215, 227], line: '#c2185b' },
  ceiling: { fill: [223, 240, 230], line: '#1f7a4d' },
  floor: { fill: [232, 236, 241], line: '#7c8794' },
  partition: { fill: [233, 224, 246], line: '#6a3fa0' },
};

/**
 * World -> screen. An orthographic camera: yaw turns the plan under it, pitch
 * tilts from an elevation (0) to a plan (90 degrees). Orthographic because the
 * job is a set of right-angled boxes and parallel edges staying parallel is
 * what makes a panel layout readable.
 */
function project(p, yaw, pitch) {
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const x1 = p[0] * cy - p[1] * sy;
  const y1 = p[0] * sy + p[1] * cy;
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  return {
    x: x1,
    y: y1 * sp - p[2] * cp,
    depth: y1 * cp - p[2] * sp,
  };
}

/** Unit normal of a face, for shading. */
function faceNormal(pts) {
  const [a, b, c] = pts;
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const n = [
    u[1] * v[2] - u[2] * v[1],
    u[2] * v[0] - u[0] * v[2],
    u[0] * v[1] - u[1] * v[0],
  ];
  const len = Math.hypot(n[0], n[1], n[2]) || 1;
  return [n[0] / len, n[1] / len, n[2] / len];
}

const LIGHT = (() => {
  const v = [0.4, -0.5, 0.75];
  const len = Math.hypot(v[0], v[1], v[2]);
  return v.map((n) => n / len);
})();

const shade = (rgb, k) =>
  `rgb(${rgb.map((c) => Math.round(Math.min(255, c * k))).join(',')})`;

/** Is a point inside a projected polygon? Ray casting, for picking. */
function inside(poly, px, py) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

/**
 * Everything needed to paint one frame: the faces this camera can see, farthest
 * first, already in canvas pixels. Picking reads the same list backwards, so
 * what you click is always what is on top.
 */
function frame3d(model, w, h) {
  const shown = model.faces.filter((f) => view3d.ceiling || f.kind !== 'ceiling');
  if (!shown.length) return { ordered: [], scale: 1 };

  const projected = shown.map((face) => {
    const pts = face.pts.map((p) => project(p, view3d.yaw, view3d.pitch));
    return {
      face,
      pts,
      // sort on the farthest corner so a big floor cannot jump in front of the
      // wall standing on it
      depth: Math.max(...pts.map((p) => p.depth)),
    };
  });

  const xs = projected.flatMap((f) => f.pts.map((p) => p.x));
  const ys = projected.flatMap((f) => f.pts.map((p) => p.y));
  const spanX = Math.max(...xs) - Math.min(...xs) || 1;
  const spanY = Math.max(...ys) - Math.min(...ys) || 1;
  const pad = 28;
  const scale = Math.min((w - pad * 2) / spanX, (h - pad * 2) / spanY) * view3d.zoom;
  const cx = (Math.max(...xs) + Math.min(...xs)) / 2;
  const cy = (Math.max(...ys) + Math.min(...ys)) / 2;

  const ordered = projected
    .sort((a, b) => b.depth - a.depth)
    .map((f) => ({
      face: f.face,
      poly: f.pts.map((p) => [
        w / 2 + (p.x - cx) * scale + view3d.panX,
        h / 2 + (p.y - cy) * scale + view3d.panY,
      ]),
    }));

  return { ordered, scale };
}

function paint3d(canvas, model) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || 900;
  const h = canvas.clientHeight || 560;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const { ordered } = frame3d(model, w, h);
  canvas._frame = ordered;

  for (const { face, poly } of ordered) {
    const col = FACE_COLOURS[face.kind] ?? FACE_COLOURS.wall;
    const n = faceNormal(face.pts);
    const lit = Math.abs(n[0] * LIGHT[0] + n[1] * LIGHT[1] + n[2] * LIGHT[2]);

    ctx.beginPath();
    ctx.moveTo(poly[0][0], poly[0][1]);
    for (const p of poly.slice(1)) ctx.lineTo(p[0], p[1]);
    ctx.closePath();

    ctx.fillStyle = shade(col.fill, 0.68 + 0.32 * lit);
    ctx.fill();

    const picked = face === view3d.picked;
    ctx.strokeStyle = picked ? '#0f6dd3' : face.std ? col.line : '#b7791f';
    ctx.lineWidth = picked ? 2.4 : 0.8;
    ctx.stroke();
  }
}

/** The panel the pointer is over — nearest first, so the top face wins. */
function pick3d(canvas, ev) {
  const rect = canvas.getBoundingClientRect();
  const x = ev.clientX - rect.left;
  const y = ev.clientY - rect.top;
  const frame = canvas._frame ?? [];
  for (let i = frame.length - 1; i >= 0; i--) {
    if (inside(frame[i].poly, x, y)) return frame[i].face;
  }
  return null;
}

function viewer3d(data) {
  const model = data.model3d;
  const canvas = el('canvas', { class: 'view3d' });
  const readout = el('div', { class: 'pick3d' });

  const showPick = () => {
    const f = view3d.picked;
    readout.replaceChildren(
      ...(f
        ? [
            el('b', { text: f.label }),
            ...f.detail.map((line) => el('span', { text: line })),
          ]
        : [el('span', { class: 'muted', text: 'Click any panel to read its size.' })]),
    );
  };

  const redraw = () => paint3d(canvas, model);

  let dragging = false;
  let moved = 0;
  let last = null;

  canvas.addEventListener('pointerdown', (e) => {
    dragging = true;
    moved = 0;
    last = [e.clientX, e.clientY];
    canvas.setPointerCapture(e.pointerId);
  });

  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - last[0];
    const dy = e.clientY - last[1];
    last = [e.clientX, e.clientY];
    moved += Math.abs(dx) + Math.abs(dy);
    if (e.shiftKey) {
      view3d.panX += dx;
      view3d.panY += dy;
    } else {
      view3d.yaw += dx * 0.008;
      // an elevation and a plan are the two ends, and neither is passed
      view3d.pitch = Math.max(0, Math.min(Math.PI / 2, view3d.pitch + dy * 0.006));
      view3d.preset = null;
      syncPresets();
    }
    redraw();
  });

  const release = (e) => {
    if (!dragging) return;
    dragging = false;
    // a press that did not travel is a click, not the end of an orbit
    if (moved < 4) {
      view3d.picked = pick3d(canvas, e);
      showPick();
      redraw();
    }
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', () => {
    dragging = false;
  });

  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      view3d.zoom = Math.max(0.35, Math.min(8, view3d.zoom * (e.deltaY > 0 ? 0.9 : 1.1)));
      redraw();
    },
    { passive: false },
  );

  const ceiling = toggle('Show ceiling', view3d.ceiling, (v) => {
    view3d.ceiling = v;
    // the picked face may have just been hidden
    if (!v && view3d.picked?.kind === 'ceiling') {
      view3d.picked = null;
      showPick();
    }
    redraw();
  });

  // the standard views, and the highlight that says which one is in force
  const presets = el('div', { class: 'seg views3d' });
  const buttons = new Map();
  for (const [key, label, yaw, pitch] of VIEWS_3D) {
    const b = el('button', { class: 'seg-btn', type: 'button', text: label });
    b.addEventListener('click', () => {
      Object.assign(view3d, { yaw, pitch, panX: 0, panY: 0, preset: key });
      syncPresets();
      redraw();
    });
    buttons.set(key, b);
    presets.append(b);
  }
  syncPresets = () => {
    for (const [key, b] of buttons) b.className = `seg-btn${view3d.preset === key ? ' is-on' : ''}`;
  };
  syncPresets();

  const reset = el('button', { class: 'btn ghost', type: 'button', text: 'Fit' });
  reset.addEventListener('click', () => {
    Object.assign(view3d, { zoom: 1, panX: 0, panY: 0 });
    redraw();
  });

  showPick();
  // the canvas has no size until it is in the document
  requestAnimationFrame(redraw);

  const problems = (model.skipped ?? []).map((s) =>
    el('p', { class: 'error', text: `${s.room}: ${s.reason}` }),
  );

  return el('div', { class: 'wrap3d' }, [
    canvas,
    el('div', { class: 'tools3d' }, [
      presets,
      reset,
      ceiling,
      el('span', { class: 'hint3d', text: 'Drag to turn · shift-drag to move · scroll to zoom' }),
    ]),
    readout,
    ...problems,
  ]);
}

/* ---------- opening one view off the sheet ---------- */

/**
 * Every view the sheet carries, in the order it composed them: the job layout
 * first, then each drawable room's own drawings. `sheetViews` on the server
 * builds the same list from the same two sources, so the titles line up.
 */
function allViews(data) {
  const out = [];
  if (data.layout?.drawable) out.push(data.layout);
  for (const room of data.drawings ?? []) {
    if (room?.drawable) out.push(...room.drawings);
  }
  return out;
}

/** The view the estimator has opened, if any — matched by title, not index. */
const openView = (data) =>
  state.openView ? allViews(data).find((v) => v.title === state.openView) : null;

/**
 * Which cell a click landed in. The sheet is drawn in millimetres and shown at
 * whatever width fits, so the click is put back into millimetres through the
 * SVG's own viewBox rather than by guessing a scale.
 */
function cellAt(holder, cells, ev) {
  const svg = holder.querySelector('svg');
  if (!svg || !cells?.length) return null;
  const box = svg.getBoundingClientRect();
  if (!box.width || !box.height) return null;
  const vb = svg.viewBox.baseVal;
  const x = vb.x + ((ev.clientX - box.left) / box.width) * vb.width;
  const y = vb.y + ((ev.clientY - box.top) / box.height) * vb.height;
  return cells.find((c) => x >= c.x0 && x <= c.x1 && y >= c.y0 && y <= c.y1) ?? null;
}

/**
 * One DXF per view, under the sheet. The sheet is what you look at; a single
 * view is still what gets sent to the machine, so both stay reachable.
 */
function drawingDownloads(data) {
  const items = [];

  if (data.layout?.drawable) {
    const b = el('button', { class: 'chip-dl', type: 'button', text: data.layout.title });
    b.addEventListener('click', () => downloadLayoutDxf(data.layout.title));
    items.push(b);
  }

  data.drawings?.forEach((room, i) => {
    if (!room?.drawable) return;
    room.drawings.forEach((d, di) => {
      const b = el('button', { class: 'chip-dl', type: 'button', text: d.title });
      b.addEventListener('click', () => downloadDxf(i, di, d.title));
      items.push(b);
    });
  });

  if (!items.length) return null;
  return el('div', { class: 'dl-row' }, [
    el('span', { class: 'dl-label', text: 'DXF of one view:' }),
    ...items,
  ]);
}

/* ---------- examples ---------- */

/** Pull a verified job back into the form so its dimensions can be inspected. */
function loadExample(job) {
  clearUploadedDrawing();
  state.jobNo = job.jobNo;
  state.density = job.density;
  state.rooms = job.rooms.map((room) => {
    const r = newRoom();
    r.name = room.name;
    r.x = room.at?.[0] ?? 0;
    r.y = room.at?.[1] ?? 0;
    r.w = room.ext.w;
    r.l = room.ext.l;
    r.h = room.ext.h;
    r.wallTh = room.wallTh;
    r.ceilTh = room.ceilTh;
    // a job that does not state one keeps following the thickness rule
    r.lCut = room.lCut ?? null;
    r.module = room.module;
    r.cornerLeg = room.cornerLeg;
    r.minPanelWidth = room.minPanelWidth;
    r.splitAxis = room.ceiling.splitAxis;
    // absent means fitted, which is what every job written before this says
    r.ceilingOn = room.ceiling.fitted !== false;
    r.floorOn = room.floor.fitted !== false;
    r.showElevations = room.showElevations === true;
    r.floorKind = room.floor.kind;
    r.floorTh = room.floor.th;
    r.floorModule = room.floor.module ?? 1220;
    r.floorSplitAxis = room.floor.splitAxis ?? 'w';
    const saved = room.floor.layers ?? RULES.floorLayers;
    // a job saved with three layers had its top sheet turned off
    r.topSheetOn = saved.length > 3;
    r.floorLayers = (saved.length > 3 ? saved : [...saved, RULES.floorLayers[3]]).map((l) => ({
      ...l,
    }));
    r.flashingSkin = { ...(room.flashingSkin ?? RULES.defaultSkin) };
    r.skin = {
      outer: { ...(room.skin?.outer ?? RULES.defaultSkin) },
      inner: { ...(room.skin?.inner ?? RULES.defaultSkin) },
    };
    r.extraFlashing = (room.extraFlashing ?? []).map((x) => ({ ...x }));
    r.extraFlashingOn = r.extraFlashing.length > 0;
    r.partitions = (room.partitions ?? []).map((p) => ({
      p1: [...p.p1],
      p2: [...p.p2],
      thickness: p.thickness,
    }));
    if (room.labels) r.labels = room.labels;

    if (room.boqGroup) r.boqGroup = room.boqGroup;

    /**
     * A job file carries a point list, not a rectangle, so the form comes back
     * as a chain — which is the one representation that can hold any of them.
     * A four-wall room stays on the Rectangle control, because that is what
     * the estimator expects to see for a plain room.
     */
    const points = room.outline?.points ?? [
      [0, 0],
      [room.ext.w, 0],
      [room.ext.w, room.ext.l],
      [0, room.ext.l],
    ];
    r.chain = chainFrom(points);
    r.shape = points.length === 4 ? 'rect' : 'chain';

    const verts = room.outline?.vertices ?? {};
    r.corners = points.map((_, v) => verts[v]?.corner !== false);
    r.through = points.map((_, v) => verts[v]?.through ?? 'prev');
    r.cornerLegs = points.map((_, v) => (verts[v]?.leg == null ? '' : String(verts[v].leg)));

    const edges = room.outline?.edges ?? {};
    const sides = edgeSides(points);
    r.edges = edgeIds(sides).map((id, i) => {
      const e = edges[i] ?? {};
      return {
        ...newEdge(e.id ?? id),
        // a job file only records who builds a wall, which is the half that
        // matters — the pairing is rebuilt when rooms are joined in the form
        shared: !!e.shared,
        buttJoint: !!e.buttJoint,
        split: e.panels ? 'exact' : e.equalPieces ? 'equal' : 'auto',
        equalPieces: e.equalPieces ?? 2,
        panelsText: e.panels ? e.panels.join(', ') : '',
        skinOuter: e.skin?.outer ?? defaultSkin(),
        skinInner: e.skin?.inner ?? defaultSkin(),
        door: e.door
          ? {
              ...newDoor(),
              ...e.door,
              frame: e.door.frame ?? Math.round((e.door.moduleW - e.door.clearW) / 2),
              fromLeft: e.door.fromLeft ?? '',
              fromRight: e.door.fromRight ?? '',
              handOn: e.door.hand != null,
              hand: e.door.hand ?? 'LHS',
              swing: e.door.swing ?? 'out',
              chqOn: e.door.chqHeight != null,
              chqHeight: e.door.chqHeight ?? 600,
              liftOn: e.door.liftAboveFloor != null || e.door.liftAboveGround != null,
              liftAboveFloor: e.door.liftAboveFloor ?? 150,
              liftAboveGround: e.door.liftAboveGround ?? '',
              skinOuter: e.door.skin?.outer ?? defaultSkin(),
              skinInner: e.door.skin?.inner ?? defaultSkin(),
            }
          : null,
      };
    });
    return r;
  });
  state.active = 0;
  $('#jobNo').value = state.jobNo;
  $('#density').value = state.density;
  renderForm();
  refresh();
}

/**
 * Open a job by its number.
 *
 * The list comes from `/api/jobs`, which today is the three verified jobs the
 * engine was proved against. It is deliberately a search box and not a picker:
 * an estimator knows the job number off the drawing, and a list stops being a
 * way to find anything once there are more than a screenful.
 */
/**
 * Fill the datalist with the estimator's own saved jobs.
 *
 * The three verified jobs used to be listed here too. They are proof the
 * engine is right, not somebody's work, and on an estimator's screen they were
 * three jobs they never made sitting among the ones they did. They are still
 * reachable while developing, through `/api/jobs` and `npm run dev`.
 */
async function refreshJobList() {
  const list = $('#jobList');
  list.replaceChildren();
  if (!(window.Auth && Auth.user)) return;
  try {
    for (const row of await Auth.listJobs()) {
      list.append(
        el('option', { value: row.job_no, label: `saved ${row.updated_at.slice(0, 10)}` }),
      );
    }
  } catch {
    /* the list is a convenience; the box still opens a job by name */
  }
}

/** Open one of the estimator's own saved jobs by its number. */
async function openJobNo(wanted) {
  const msg = $('#jobSearchMsg');
  const name = String(wanted ?? '').trim();
  if (!name) return false;
  if (!(window.Auth && Auth.user)) {
    msg.textContent = 'Sign in to open a job';
    return false;
  }

  try {
    const spec = await Auth.loadJob(name);
    if (!spec) {
      msg.textContent = `No job ${name}`;
      return false;
    }
    loadExample(spec);
    // remember what is open, so Save knows whether the number has been changed
    savedAs = name;
    msg.textContent = `opened ${name}`;
    return true;
  } catch (err) {
    msg.textContent = err.message;
    return false;
  }
}

async function initJobSearch() {
  const box = $('#jobSearch');
  await refreshJobList();

  const open = async () => {
    if (await openJobNo(box.value)) box.value = '';
  };

  box.addEventListener('change', open); //  picking from the list fires this
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') open();
  });
  box.addEventListener('input', () => {
    msg.textContent = '';
  });
}

/* ---------- accounts, and the File menu ---------- */

/** Set by Save, so Save can save again without asking for the number. */
let savedAs = '';

const closeMenus = () => {
  for (const id of ['#fileMenu', '#accountMenu']) {
    const menu = $(id);
    if (menu) menu.open = false;
  }
};

function renderAccount() {
  const panel = $('#accountPanel');
  const button = $('#accountBtn');
  if (!panel || !button) return;
  panel.replaceChildren();

  if (window.Auth && Auth.user) {
    button.textContent = Auth.email;
    const out = el('button', { class: 'btn', type: 'button', text: 'Sign out' });
    out.addEventListener('click', async () => {
      await Auth.signOut();
      savedAs = '';
      renderAccount();
      renderGate();
      refreshJobList();
      closeMenus();
    });

    const until = Auth.accessUntil;
    panel.append(
      el('p', { class: 'hint', text: `Signed in as ${Auth.email}. Your jobs are yours alone.` }),
      el('p', {
        class: 'hint',
        text: Auth.isAdmin
          ? 'Administrator.'
          : until
            ? `Access until ${String(until).slice(0, 10)}.`
            : 'No access granted.',
      }),
    );

    const settings = el('button', { class: 'btn', type: 'button', text: 'My settings' });
    settings.addEventListener('click', () => {
      closeMenus();
      openSettings();
    });
    panel.append(settings);

    if (Auth.isAdmin) {
      const admin = el('button', { class: 'btn', type: 'button', text: 'Manage users' });
      admin.addEventListener('click', () => {
        closeMenus();
        openAdmin();
      });
      panel.append(admin);
    }
    panel.append(out);
    return;
  }

  button.textContent = 'Sign in';
}

/* ---------- the estimator's own settings ---------- */

/**
 * Where this estimator's paperwork goes.
 *
 * Three of these are Google links and none of them is interchangeable, which is
 * the whole reason each carries a shape and a hint. A folder link cannot be
 * written to — anyone with it can *read* the folder, and nobody can put a file
 * in it without an authenticated call — so the Apps Script Web App is the only
 * one of the three that does any work. Pasting the folder link into the script
 * box is the mistake this screen exists to make obvious.
 *
 * `looksLike` is checked and **said**, never enforced: what is typed is what is
 * saved, exactly as the wall chain that does not close is reported rather than
 * nudged shut. A link this file has never seen may still be right.
 */
const SETTINGS_FIELDS = [
  {
    key: 'displayName',
    label: 'Your name',
    placeholder: 'as it should sign the email',
    hint: 'Optional. It signs the email that goes out. Nothing on the BOQ uses it.',
  },
  {
    key: 'driveFolderUrl',
    label: 'Google Drive folder link',
    placeholder: 'https://drive.google.com/drive/folders/…',
    hint:
      'The drawing PDF and the BOQ workbook are filed here, in a sub-folder named after the ' +
      'job number. Open the folder in Drive and copy what is in the address bar. Change it ' +
      'whenever you like — the script does not need redeploying for a new folder.',
    looksLike: /drive\.google\.com\/drive\/folders\//i,
    shape: 'a Drive folder link (…/drive/folders/…)',
  },
  {
    key: 'sheetUrl',
    label: 'Google Sheet link',
    placeholder: 'https://docs.google.com/spreadsheets/d/…',
    hint:
      'The BOQ is appended here — one row per BOQ line, with the timestamp and the job number ' +
      'on every row, so a job can always be found again.',
    looksLike: /docs\.google\.com\/spreadsheets\/d\//i,
    shape: 'a Google Sheet link (…/spreadsheets/d/…)',
  },
  /*
   * There was an "Apps Script Web App link" box here. It is gone, not because
   * the field was wrong but because the design under it changed on 18 August:
   * the shop asked for two links and one shared ID rather than a script each
   * estimator deploys, and Phase 11 became "Sign in with Google" instead. A
   * **Connect Google** button belongs here once that is built.
   *
   * Taken off the form the same day the decision was taken, on this repo's own
   * rule that a control which silently does nothing is worse than no control —
   * the same reason the BOQ group field came off on 17 August. The columns stay
   * in `profiles`, and this screen no longer writes them, so anything already
   * typed is left alone rather than blanked.
   */
  {
    key: 'mailFrom',
    label: 'Send email from',
    placeholder: 'you@example.com',
    hint:
      'Left blank, email is sent from info@panelsuite.online. Any other address has to be ' +
      'verified as a sender in Brevo first or the send is refused — the mail service will not ' +
      'send as an address it cannot prove you own. Either way your own address is the ' +
      'Reply-To, so the customer replies to you.',
    looksLike: /^[^@\s]+@[^@\s]+\.[^@\s]+$/,
    shape: 'an email address',
  },
];

/**
 * The settings screen: read the profile, show the five, save them back.
 *
 * Modelled on `openAdmin` — same panel shape, same "read it back rather than
 * guess what it became" after a write.
 */
async function openSettings() {
  const back = $('#settingsBack');
  const body = $('#settingsBody');
  const panel = $('#settings');
  if (!panel || !body) return;

  panel.hidden = false;
  body.replaceChildren(el('p', { class: 'muted', text: 'Loading…' }));
  if (back && !back.dataset.wired) {
    back.dataset.wired = '1';
    back.addEventListener('click', () => {
      panel.hidden = true;
    });
  }

  if (!window.Auth || !Auth.user) {
    body.replaceChildren(el('p', { class: 'error', text: 'Sign in first.' }));
    return;
  }

  await Auth.profile();
  if (Auth.profileError) {
    body.replaceChildren(el('p', { class: 'error', text: Auth.profileError }));
    return;
  }

  const saved = Auth.settings;
  const inputs = {};
  const form = el('div', { class: 'settings-form' });

  for (const f of SETTINGS_FIELDS) {
    const input = el('input', {
      type: 'text',
      value: saved[f.key] || '',
      placeholder: f.placeholder,
      spellcheck: 'false',
    });
    inputs[f.key] = input;
    form.append(
      el('label', { class: 'settings-field' }, [
        el('span', { class: 'settings-label', text: f.label }),
        input,
        el('span', { class: 'hint', text: f.hint }),
      ]),
    );
  }

  const msg = el('p', { class: 'settings-msg' });
  const save = el('button', { class: 'btn primary', type: 'button', text: 'Save settings' });

  save.addEventListener('click', async () => {
    const fields = {};
    for (const f of SETTINGS_FIELDS) fields[f.key] = inputs[f.key].value;

    save.disabled = true;
    msg.className = 'settings-msg';
    msg.textContent = 'Saving…';
    try {
      await Auth.saveSettings(fields);
      /*
       * Said, not corrected. What was typed has already been saved by the time
       * this runs; anything that does not look like the link it is standing in
       * for is pointed at, and left alone. A shape this file has not seen may
       * still be a working link, and refusing it would be the app overruling
       * the estimator about their own Google account.
       */
      const odd = SETTINGS_FIELDS.filter(
        (f) => f.looksLike && fields[f.key].trim() && !f.looksLike.test(fields[f.key].trim()),
      );
      if (odd.length) {
        msg.className = 'settings-msg warn';
        msg.textContent =
          'Saved. Worth a look though — ' +
          odd.map((f) => `${f.label} does not look like ${f.shape}`).join('; ') + '.';
      } else {
        msg.className = 'settings-msg ok';
        msg.textContent = 'Saved.';
      }
    } catch (err) {
      msg.className = 'settings-msg error';
      msg.textContent = err.message;
    } finally {
      save.disabled = false;
    }
  });

  body.replaceChildren(
    el('p', {
      class: 'hint',
      text:
        'Filled in once, these are what send a job out of the calculator: the drawing and ' +
        'workbook into your Drive folder, the BOQ onto your sheet, and the email to the ' +
        'customer. Nothing here is shared with anybody else.',
    }),
    form,
    el('div', { class: 'settings-actions' }, [save]),
    msg,
  );
}

/* ---------- email ---------- */

/** Set by boot() from /api/config: whether the server can send at all. */
let MAIL = { on: false, reason: '' };

/** Set by boot() from /api/config: whether the server can read a drawing. */
let VISION = { on: false, reason: '' };

/**
 * The boxes on the email form.
 *
 * `To` is the only one that has to be filled in. CC and BCC take several
 * addresses separated by commas or newlines — the server splits them the same
 * way, so what is typed here and what is sent cannot drift.
 */
const MAIL_FIELDS = [
  { key: 'to', label: 'To', hint: 'One address, or several separated by commas.', rows: 1 },
  { key: 'cc', label: 'CC', hint: '', rows: 1 },
  { key: 'bcc', label: 'BCC', hint: '', rows: 1 },
  { key: 'subject', label: 'Subject', hint: 'Filled in with the job number. Change it if you like.', rows: 1 },
  { key: 'text', label: 'Message', hint: 'Sent as plain text, exactly as typed.', rows: 8 },
];

/** What is in the boxes, kept so that going Back and returning does not lose it. */
const mailDraft = { to: '', cc: '', bcc: '', subject: '', text: '' };

/**
 * The email screen.
 *
 * The two attachments are not chosen here and cannot be unticked: a job goes
 * out as its BOQ and its drawings or it does not go out. They are built by the
 * server from the job on screen, by the same calls the download buttons make,
 * so what the customer opens is what the estimator saw.
 */
function openMail() {
  const back = $('#mailBack');
  const body = $('#mailBody');
  const panel = $('#mail');
  if (!panel || !body) return;

  panel.hidden = false;
  if (back && !back.dataset.wired) {
    back.dataset.wired = '1';
    back.addEventListener('click', () => {
      panel.hidden = true;
    });
  }

  if (!MAIL.on) {
    // a button that opens a form which cannot post anywhere is worse than a
    // button that says why
    body.replaceChildren(
      el('p', { class: 'error', text: `Email is not set up on this server. ${MAIL.reason}` }),
      el('p', {
        class: 'hint',
        text:
          'BREVO_API_KEY and MAIL_FROM go in the host environment — SETUP.md Part B and Part D. ' +
          'Until they are set, use the Excel and PDF buttons and attach them yourself.',
      }),
    );
    return;
  }

  if (!window.Auth || !Auth.user) {
    body.replaceChildren(el('p', { class: 'error', text: 'Sign in to send an email.' }));
    return;
  }

  const jobNo = String(state.jobNo ?? '').trim();
  if (!mailDraft.subject) mailDraft.subject = `${jobNo || 'Panel Suite'} — drawings and BOQ`;

  const inputs = {};
  const form = el('div', { class: 'settings-form' });
  for (const f of MAIL_FIELDS) {
    const input =
      f.rows > 1
        ? el('textarea', { rows: f.rows })
        : el('input', { type: 'text', spellcheck: 'false' });
    // set on the node rather than through an attribute: a textarea's value is
    // its content in markup but its `value` everywhere else, and the form reads
    // `value` for both kinds
    input.value = mailDraft[f.key] || '';
    // keep what is typed, so Back and return does not empty the form
    input.addEventListener('input', (e) => {
      mailDraft[f.key] = e.target.value;
    });
    inputs[f.key] = input;
    form.append(
      el('label', { class: 'settings-field' }, [
        el('span', { class: 'settings-label', text: f.label }),
        input,
        f.hint ? el('span', { class: 'hint', text: f.hint }) : null,
      ]),
    );
  }

  const msg = el('p', { class: 'settings-msg' });
  const send = el('button', { class: 'btn primary', type: 'button', text: 'Send' });

  send.addEventListener('click', async () => {
    send.disabled = true;
    msg.className = 'settings-msg';
    msg.textContent = 'Building the attachments and sending…';
    try {
      const session = await Auth.session();
      const res = await fetch('/api/mail', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          Authorization: `Bearer ${session ? session.accessToken : ''}`,
        },
        body: JSON.stringify({
          job: jobSpec(),
          to: inputs.to.value,
          cc: inputs.cc.value,
          bcc: inputs.bcc.value,
          subject: inputs.subject.value,
          text: inputs.text.value,
        }),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) {
        msg.className = 'settings-msg error';
        msg.textContent = out.error || `Could not send (${res.status})`;
        return;
      }
      msg.className = 'settings-msg ok';
      msg.textContent =
        `Sent, with ${(out.attached || []).join(' and ')} attached. ` +
        `Replies go to ${out.replyTo}.`;
    } catch (err) {
      msg.className = 'settings-msg error';
      msg.textContent = err.message;
    } finally {
      send.disabled = false;
    }
  });

  body.replaceChildren(
    el('p', { class: 'hint', text: `Job ${jobNo || '(no number yet)'} — as it is on screen now.` }),
    el('p', { class: 'attached' }, [
      el('strong', { text: 'Attached automatically: ' }),
      el('span', { text: 'the BOQ as an Excel workbook and the drawings as a PDF. ' }),
      el('span', {
        text: 'Both are built from this job when you press Send, so they cannot be out of date.',
      }),
    ]),
    form,
    el('div', { class: 'settings-actions' }, [send]),
    msg,
  );
}

/* ---------- admin ---------- */

const DAY = 86400000;
const dayStamp = (days) => new Date(Date.now() + days * DAY).toISOString();

/**
 * The administrator's screen: who has an account, until when, and the two
 * things that can be done about it.
 *
 * The list itself is not filtered here. `listUsers` asks for every profile and
 * the database returns what the asker is allowed to see — one row for an
 * ordinary user, all of them for an admin. A screen that filtered would be a
 * screen that could forget to.
 */
async function openAdmin() {
  const back = $('#adminBack');
  const body = $('#adminBody');
  const panel = $('#admin');
  if (!panel || !body) return;

  panel.hidden = false;
  body.replaceChildren(el('p', { class: 'muted', text: 'Loading…' }));
  if (back && !back.dataset.wired) {
    back.dataset.wired = '1';
    back.addEventListener('click', () => {
      panel.hidden = true;
    });
  }

  let users = [];
  try {
    users = await Auth.listUsers();
  } catch (err) {
    body.replaceChildren(el('p', { class: 'error', text: err.message }));
    return;
  }

  const rows = users.map((u) => {
    const until = u.access_until ? new Date(u.access_until) : null;
    const live = u.is_admin || (until && until.getTime() > Date.now());
    const state = el('span', {
      class: live ? 'ok-tag' : 'dev-tag',
      text: u.is_admin
        ? 'admin'
        : until
          ? `${live ? 'until' : 'ended'} ${u.access_until.slice(0, 10)}`
          : 'no access',
    });

    const apply = async (fn, confirmText) => {
      if (confirmText && !window.confirm(confirmText)) return;
      try {
        await fn();
        await openAdmin(); //  read it back rather than guess what it became
      } catch (err) {
        body.append(el('p', { class: 'error', text: err.message }));
      }
    };

    const give = (days) => {
      const b = el('button', { class: 'btn', type: 'button', text: `+${days}d` });
      b.addEventListener('click', () => apply(() => Auth.setAccess(u.id, dayStamp(days))));
      return b;
    };

    // Any number of days, for the times the three buttons do not fit. Text
    // and not `type="number"` for the reason set out on `field`: `min` and
    // `max` were doing nothing here anyway — the count is checked below with
    // Math.floor and n > 0 — and a scroll wheel over a number input changes
    // it without being asked, which here is somebody's access.
    const days = el('input', {
      type: 'text',
      inputmode: 'numeric',
      class: 'days',
      placeholder: 'days',
    });
    const giveDays = el('button', { class: 'btn', type: 'button', text: 'Give' });
    const grantTyped = () => {
      const n = Math.floor(Number(days.value));
      if (!(n > 0)) {
        body.append(el('p', { class: 'error', text: 'How many days?' }));
        return;
      }
      apply(() => Auth.setAccess(u.id, dayStamp(n)));
    };
    giveDays.addEventListener('click', grantTyped);
    days.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') grantTyped();
    });

    const stop = el('button', { class: 'btn ghost', type: 'button', text: 'Stop' });
    stop.addEventListener('click', () =>
      apply(
        () => Auth.setAccess(u.id, null),
        `Stop access for ${u.email}? Their saved jobs are kept.`,
      ),
    );

    const del = el('button', { class: 'link-del', type: 'button', text: 'Delete' });
    del.addEventListener('click', () =>
      apply(
        () => Auth.deleteUser(u.id),
        `Delete ${u.email} for good, with every job they saved? This cannot be undone.`,
      ),
    );

    return el('tr', {}, [
      el('td', { text: u.email || u.id }),
      el('td', {}, [state]),
      el(
        'td',
        {},
        u.is_admin
          ? [el('span', { class: 'muted', text: '—' })]
          : [give(7), give(30), give(365), days, giveDays, stop, del],
      ),
    ]);
  });

  body.replaceChildren(
    el('div', { class: 'scroller' }, [
      el('table', {}, [
        el('thead', {}, [
          el('tr', {}, [
            el('th', { text: 'User' }),
            el('th', { text: 'Access' }),
            el('th', { text: 'Give access' }),
          ]),
        ]),
        el('tbody', {}, rows),
      ]),
    ]),
    el('p', {
      class: 'hint',
      text:
        'Stop keeps the account and its jobs and only ends access — it can be given back. ' +
        'Delete removes the account and every job it saved, and cannot be undone.',
    }),
  );
}

/** Set after a sign up, while the six digit code is being waited for. */
let pendingEmail = '';

/**
 * Whether the estimator has already picked Create or Upload this session.
 * renderGate() shows the landing chooser the moment the gate comes down —
 * once, not on every re-render — and this is what stops a later renderGate()
 * call (a profile refresh, a tab regaining focus) snapping someone back to
 * the chooser while they are mid-upload or mid-calculator. Reset to false
 * whenever the gate goes back up, so the next sign-in starts at the chooser
 * again rather than wherever they last were.
 */
let landingDismissed = false;

/**
 * The sign in / sign up controls. Built here rather than written into the page
 * so there is one of them, wherever it is shown.
 */
function authForm() {
  const email = el('input', { type: 'email', placeholder: 'your email', autocomplete: 'email' });
  const pass = el('input', {
    type: 'password',
    placeholder: 'password',
    autocomplete: 'current-password',
  });
  const note = el('p', { class: 'hint', text: '' });

  const run = async (what) => {
    /*
     * Checked here, before Supabase is asked. Sent empty, it answers
     * "Anonymous sign-ins are disabled" — true, and useless to somebody who
     * simply has not typed anything yet.
     */
    if (!email.value.trim() || !pass.value) {
      note.textContent = 'Enter your email and a password.';
      return;
    }
    note.textContent = 'working…';
    try {
      if (what === 'in') {
        await Auth.signIn(email.value.trim(), pass.value);
        await afterSignIn();
        return;
      }
      const { verified } = await Auth.signUp(email.value.trim(), pass.value);
      if (verified) {
        // confirmation is turned off on this project after all
        await afterSignIn();
        return;
      }
      pendingEmail = email.value.trim();
      renderGate(); //  hands over to the code screen
    } catch (err) {
      note.textContent = err.message;
    }
  };

  const signIn = el('button', { class: 'btn', type: 'button', text: 'Sign in' });
  const signUp = el('button', { class: 'btn ghost', type: 'button', text: 'Sign up' });
  signIn.addEventListener('click', () => run('in'));
  signUp.addEventListener('click', () => run('up'));
  for (const box of [email, pass]) {
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') run('in');
    });
  }

  return el('div', { class: 'auth-form' }, [
    email,
    pass,
    el('div', { class: 'row2' }, [signIn, signUp]),
    note,
    el('p', {
      class: 'hint',
      text: 'Signing up sends a confirmation email; the account works once that link is clicked.',
    }),
  ]);
}

/** The six digit code from the signup email. */
function otpForm() {
  const code = el('input', {
    type: 'text',
    inputmode: 'numeric',
    autocomplete: 'one-time-code',
    placeholder: '6-digit code',
    maxlength: 8,
  });
  const note = el('p', { class: 'hint', text: `Code sent to ${pendingEmail}.` });

  const verify = async () => {
    if (!code.value.trim()) {
      note.textContent = 'Enter the code from the email.';
      return;
    }
    note.textContent = 'checking…';
    try {
      await Auth.verifyOtp(pendingEmail, code.value);
      pendingEmail = '';
      await afterSignIn();
    } catch (err) {
      note.textContent = err.message;
    }
  };

  const go = el('button', { class: 'btn', type: 'button', text: 'Verify' });
  const again = el('button', { class: 'btn ghost', type: 'button', text: 'Send again' });
  go.addEventListener('click', verify);
  code.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') verify();
  });
  again.addEventListener('click', async () => {
    note.textContent = 'sending…';
    try {
      await Auth.resendConfirmation(pendingEmail);
      note.textContent = 'Sent. It can take a minute, and only one a minute is allowed.';
    } catch (err) {
      note.textContent = err.message;
    }
  });

  const back = el('button', { class: 'link-del', type: 'button', text: 'Use a different email' });
  back.addEventListener('click', () => {
    pendingEmail = '';
    renderGate();
  });

  return el('div', { class: 'auth-form' }, [
    code,
    el('div', { class: 'row2' }, [go, again]),
    note,
    back,
  ]);
}

/** Signed in, but nobody has given this account any time. */
function noAccessCard() {
  const until = Auth.accessUntil;
  const out = el('button', { class: 'btn', type: 'button', text: 'Sign out' });
  out.addEventListener('click', async () => {
    await Auth.signOut();
    renderAccount();
    renderGate();
  });
  // a database that has not been set up is not the same thing as an account
  // that has run out, and saying so sends people to the right place
  const why = Auth.profileError
    ? Auth.profileError
    : until
      ? `Your access ran out on ${String(until).slice(0, 10)}. Ask the administrator to extend it.`
      : 'This account has no access yet. Ask the administrator to grant it.';

  return el('div', { class: 'auth-form' }, [
    el('p', { class: 'hint', text: why }),
    el('p', { class: 'hint', text: `Signed in as ${Auth.email}.` }),
    out,
  ]);
}

/**
 * Sign in first, calculator after. The shop asked for this on 17 August: it is
 * a tool people log into, not a page that happens to offer saving.
 *
 * Four states, in order: waiting for a code, not signed in, signed in with no
 * access left, and in. The one exception is a server with no Supabase
 * configured, which shows the calculator and says so — gating there would lock
 * everyone out, owner included, with no way back in from the screen, and with
 * no Supabase there is no saved job to protect either.
 */
function renderGate() {
  const gate = $('#gate');
  const holder = $('#gateForm');
  const reason = $('#gateReason');
  const sub = $('#gateSub');
  if (!gate || !holder) return;

  const accounts = !!(window.Auth && Auth.available);
  const waiting = accounts && !!pendingEmail && !Auth.user;
  const signedOut = accounts && !Auth.user && !waiting;
  const noAccess = accounts && !!Auth.user && !Auth.hasAccess;
  const locked = waiting || signedOut || noAccess;

  document.body.className = locked ? 'signed-out' : '';
  gate.hidden = !locked;

  if (reason) {
    reason.textContent = accounts
      ? ''
      : `Accounts are not set up on this server — ${window.Auth ? Auth.reason : ''} Nothing can be saved.`;
  }

  /*
   * The landing chooser (Create / Upload) sits in front of the calculator,
   * not in front of the sign-in gate — an estimator picks what they are
   * doing only once they are actually in. While the gate is up, both the
   * landing card and the calculator stay hidden and the gate alone shows;
   * the moment it comes down for the first time this session, the chooser
   * takes over from showCalculator()'s default. A server with no accounts
   * configured never locks (see the file comment above), so this is also
   * what shows the chooser on first boot there.
   */
  if (locked) {
    landingDismissed = false;
    const landing = $('#landing');
    const upload = $('#upload');
    const top = document.querySelector('header.top');
    const app = document.querySelector('.app');
    if (landing) landing.hidden = true;
    if (upload) upload.hidden = true;
    if (top) top.hidden = true;
    if (app) app.hidden = true;
  } else if (!landingDismissed) {
    showLanding();
  }

  if (!locked) return;

  if (sub) {
    sub.textContent = waiting
      ? 'Enter the code we emailed you.'
      : noAccess
        ? 'This account is not active.'
        : 'Sign in to draw a job and build its BOQ.';
  }
  holder.replaceChildren(waiting ? otpForm() : noAccess ? noAccessCard() : authForm());
}

/** Everything that has to happen once a session exists. */
async function afterSignIn() {
  try {
    await Auth.profile();
  } catch {
    /* renderGate shows the no-access card if this leaves us without one */
  }
  renderAccount();
  renderGate();
  closeMenus();
  if (Auth.hasAccess) await refreshJobList();
}

/** Ask for a job number, offering the one already in the header. */
const askJobNo = (suggested) => {
  const asked = window.prompt('Save as job number', suggested || '');
  return asked === null ? null : asked.trim();
};

async function fileAction(what) {
  const msg = $('#jobSearchMsg');
  closeMenus();

  if (what === 'new') {
    if (!window.confirm('Start a new job? Anything unsaved on screen is lost.')) return;
    savedAs = '';
    state.jobNo = 'HI-';
    state.rooms = [newRoom()];
    clearUploadedDrawing();
    state.active = 0;
    $('#jobNo').value = state.jobNo;
    renderForm();
    refresh();
    return;
  }

  if (what === 'open') {
    const wanted = askJobNo(savedAs || state.jobNo);
    if (wanted) await openJobNo(wanted);
    return;
  }

  if (!window.Auth || !Auth.user) {
    msg.textContent = 'Sign in to save';
    return;
  }

  if (what === 'delete') {
    const gone = savedAs || String(state.jobNo ?? '').trim();
    if (!gone) {
      msg.textContent = 'No saved job open';
      return;
    }
    if (!window.confirm(`Delete ${gone} for good? This cannot be undone.`)) return;
    try {
      await Auth.deleteJob(gone);
      savedAs = '';
      msg.textContent = `deleted ${gone}`;
      await refreshJobList();
    } catch (err) {
      msg.textContent = err.message;
    }
    return;
  }

  /*
   * The job number in the header is the one that is saved to — both here and
   * for Save As, which only differs by asking first.
   *
   * That is what makes "open an old job, change its number, save" produce a
   * *new* job rather than overwriting the old one: `unique (user_id, job_no)`
   * means a different number is a different row. The old job is left exactly
   * as it was, which is the point of doing it.
   */
  const jobNo = what === 'saveAs' ? askJobNo(state.jobNo) : String(state.jobNo ?? '').trim();
  if (!jobNo) return;
  if (jobNo === 'HI-' || !jobNo.trim()) {
    msg.textContent = 'Give the job a number first';
    return;
  }

  const forked = !!savedAs && savedAs !== jobNo;
  try {
    // the spec is what is saved, never the BOQ — that is generated, and a
    // stored figure is how a saved job and a fresh one start to disagree
    await Auth.saveJob(jobNo, jobSpec());
    msg.textContent = forked ? `saved as a new job ${jobNo}` : `saved ${jobNo}`;
    savedAs = jobNo;
    state.jobNo = jobNo;
    $('#jobNo').value = jobNo;
    await refreshJobList();
    refresh();
  } catch (err) {
    msg.textContent = err.message;
  }
}

/* ---------- standalone door / panel catalog ---------- */

/**
 * Door and panel catalog sheets — HK-009, HI-15822, HI-15821, HI-15469
 * style. Not part of any job: the doors/panels typed here never touch the
 * job on screen or reach a BOQ. `/api/catalog` composes them into their own
 * sheet, exactly as `core/draw/catalog.ts` draws a single door or panel
 * on its own.
 */
const catalogState = {
  doors: [],
  panels: [],
  result: null,
  error: '',
};

function newCatalogDoor() {
  return {
    label: 'Flush Door 60 MM Thk. PP/PP.',
    thickness: 60,
    clearW: 860,
    clearH: 1980,
    frameW: 1180,
    frameH: 2900,
    hand: 'LHS',
    qty: 1,
    chqHeight: 600,
    doorLift: 0,
  };
}

function newCatalogPanel() {
  return { width: 1180, length: 2840, thickness: 60, qty: 1, lCut: true, camlock: true, flashingRequired: false };
}

async function renderCatalog() {
  const body = $('#catalogBody');
  if (!body) return;

  const form = el('div', { class: 'settings-form' });

  const doorsBox = el('div', { class: 'group' }, [el('h3', { text: 'Doors' })]);
  catalogState.doors.forEach((d, i) => {
    doorsBox.append(
      el('div', { class: 'chain-row' }, [
        field('Label', d.label, (v) => (d.label = v), { type: 'text' }),
        field('Thickness', d.thickness, (v) => (d.thickness = v), { unit: 'mm' }),
        field('Clear W', d.clearW, (v) => (d.clearW = v), { unit: 'mm' }),
        field('Clear H', d.clearH, (v) => (d.clearH = v), { unit: 'mm' }),
        field('Frame W', d.frameW, (v) => (d.frameW = v), { unit: 'mm' }),
        field('Frame H', d.frameH, (v) => (d.frameH = v), { unit: 'mm' }),
        select('Hand', d.hand, [['LHS', 'LHS'], ['RHS', 'RHS']], (v) => (d.hand = v)),
        field('Qty', d.qty, (v) => (d.qty = v)),
        field('AL. CHQ height', d.chqHeight, (v) => (d.chqHeight = v), { unit: 'mm' }),
        field('Door lift', d.doorLift, (v) => (d.doorLift = v), { unit: 'mm' }),
        (() => {
          const del = el('button', { class: 'chain-del', type: 'button', text: '×', title: 'remove this door' });
          del.addEventListener('click', () => {
            catalogState.doors.splice(i, 1);
            renderCatalog();
          });
          return del;
        })(),
      ]),
    );
  });
  const addDoor = el('button', { class: 'add-room', type: 'button', text: '+ Door' });
  addDoor.addEventListener('click', () => {
    catalogState.doors.push(newCatalogDoor());
    renderCatalog();
  });
  doorsBox.append(addDoor);

  const panelsBox = el('div', { class: 'group' }, [el('h3', { text: 'Wall panels' })]);
  catalogState.panels.forEach((p, i) => {
    panelsBox.append(
      el('div', { class: 'chain-row' }, [
        field('Width', p.width, (v) => (p.width = v), { unit: 'mm' }),
        field('Length', p.length, (v) => (p.length = v), { unit: 'mm' }),
        field('Thickness', p.thickness, (v) => (p.thickness = v), { unit: 'mm' }),
        field('Qty', p.qty, (v) => (p.qty = v)),
        toggle('L cut', p.lCut, (v) => (p.lCut = v)),
        toggle('Camlock', p.camlock, (v) => (p.camlock = v)),
        toggle('Flashing required', p.flashingRequired, (v) => (p.flashingRequired = v)),
        (() => {
          const del = el('button', { class: 'chain-del', type: 'button', text: '×', title: 'remove this panel' });
          del.addEventListener('click', () => {
            catalogState.panels.splice(i, 1);
            renderCatalog();
          });
          return del;
        })(),
      ]),
    );
  });
  const addPanel = el('button', { class: 'add-room', type: 'button', text: '+ Panel' });
  addPanel.addEventListener('click', () => {
    catalogState.panels.push(newCatalogPanel());
    renderCatalog();
  });
  panelsBox.append(addPanel);

  form.append(doorsBox, panelsBox);

  const msg = el('p', { class: 'settings-msg' });
  const draw = el('button', { class: 'btn primary', type: 'button', text: 'Draw sheet' });
  draw.addEventListener('click', async () => {
    draw.disabled = true;
    msg.textContent = 'Drawing…';
    try {
      const res = await fetch('/api/catalog', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          title: 'CATALOG',
          doors: catalogState.doors.map((d) => ({
            ...d,
            thickness: +d.thickness,
            clearW: +d.clearW,
            clearH: +d.clearH,
            frameW: +d.frameW,
            frameH: +d.frameH,
            qty: +d.qty,
            chqHeight: d.chqHeight ? +d.chqHeight : undefined,
            doorLift: d.doorLift ? +d.doorLift : undefined,
          })),
          panels: catalogState.panels.map((p) => ({
            ...p,
            width: +p.width,
            length: +p.length,
            thickness: +p.thickness,
            qty: +p.qty,
          })),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'could not draw the catalog sheet');
      catalogState.result = data;
      catalogState.error = '';
      msg.textContent = '';
    } catch (err) {
      catalogState.error = err.message;
      catalogState.result = null;
      msg.textContent = err.message;
    }
    draw.disabled = false;
    renderCatalog();
  });

  const resultBox = el('div', { class: 'block draw sheet' });
  if (catalogState.result?.drawable) {
    const holder = el('div', { class: 'draw-svg' });
    holder.innerHTML = catalogState.result.svg;
    const dxf = el('button', { class: 'btn', type: 'button', text: 'DXF — whole sheet' });
    dxf.addEventListener('click', async () => {
      const res = await fetch('/api/catalog-dxf', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          title: 'CATALOG',
          doors: catalogState.doors.map((d) => ({ ...d, thickness: +d.thickness, clearW: +d.clearW, clearH: +d.clearH, frameW: +d.frameW, frameH: +d.frameH, qty: +d.qty })),
          panels: catalogState.panels.map((p) => ({ ...p, width: +p.width, length: +p.length, thickness: +p.thickness, qty: +p.qty })),
        }),
      });
      const blob = await res.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'catalog.dxf';
      a.click();
    });
    resultBox.append(
      el('div', { class: 'draw-head' }, [
        el('div', {}, [el('h3', { text: catalogState.result.title }), el('p', { text: catalogState.result.subtitle })]),
        dxf,
      ]),
      holder,
    );
  }

  body.replaceChildren(form, draw, msg, resultBox);
}

function openCatalog() {
  const back = $('#catalogBack');
  const panel = $('#catalog');
  if (!panel) return;
  panel.hidden = false;
  if (back && !back.dataset.wired) {
    back.dataset.wired = '1';
    back.addEventListener('click', () => {
      panel.hidden = true;
    });
  }
  if (!catalogState.doors.length && !catalogState.panels.length) {
    catalogState.doors.push(newCatalogDoor());
  }
  renderCatalog();
}

/* ---------- landing screen: Create or Upload ---------- */

/** Hide the landing card and uncover the calculator, exactly as it always is. */
function showCalculator() {
  const landing = $('#landing');
  const upload = $('#upload');
  const top = document.querySelector('header.top');
  const app = document.querySelector('.app');
  if (landing) landing.hidden = true;
  if (upload) upload.hidden = true;
  if (top) top.hidden = false;
  if (app) app.hidden = false;
}

function showLanding() {
  const landing = $('#landing');
  const upload = $('#upload');
  const top = document.querySelector('header.top');
  const app = document.querySelector('.app');
  if (upload) upload.hidden = true;
  if (top) top.hidden = true;
  if (app) app.hidden = true;
  if (landing) landing.hidden = false;
}

/** A File read as base64, without its data: URL prefix. */
function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(reader.error || new Error('could not read the file'));
    reader.readAsDataURL(file);
  });
}

const uploadState = { file: null, url: null, result: null, error: '', busy: false };

const isPdfFile = (file) => (file.type || '').includes('pdf') || /\.pdf$/i.test(file.name);

/** A file object URL, or null where the browser will not make one. */
function objectUrlFor(file) {
  try {
    return URL.createObjectURL(file);
  } catch {
    return null;
  }
}

/** Take a new file: let go of the old preview's URL, forget the old reading. */
function setUploadFile(file) {
  if (uploadState.url) {
    try {
      URL.revokeObjectURL(uploadState.url);
    } catch {
      /* only a small leak */
    }
  }
  uploadState.file = file;
  uploadState.url = isPdfFile(file) ? null : objectUrlFor(file);
  uploadState.result = null;
  uploadState.error = '';
}

/**
 * One room of a reading, as the form's own room. Everything beyond the printed
 * dimensions was worked out from the printed chains by server/vision.ts, never
 * decided by the reading model:
 *
 *  - `open` edges are set as the neighbour's (shared), so the room builds no
 *    panels there — marked as from the drawing, and the estimator can take it back;
 *  - `panels` are the printed widths where they differ from the shop rule, set
 *    as Exact widths on that wall and marked as from the drawing.
 *
 * Neither is applied to make a total line up: both are what the drawing prints,
 * and the check beside the BOQ says so.
 */
function roomFromReading(entry, n) {
  const r = entry.room || {};
  const f = entry.form;
  const room = newRoom(n);
  room.name = r.name || `Room ${n}`;
  if (r.w) room.w = r.w;
  if (r.l) room.l = r.l;
  if (r.h) room.h = r.h;
  if (r.wallTh) room.wallTh = r.wallTh;
  // A ceiling or floor thickness the drawing did not give follows the wall
  // thickness when that was read (the shop builds them alike, and the server's
  // prediction assumes the same), and only otherwise the form's own default.
  // Either way server/vision.ts says so in the room's warnings.
  if (r.ceilTh) room.ceilTh = r.ceilTh;
  else if (r.wallTh) room.ceilTh = r.wallTh;
  if (!f) return room;

  if (f.floorKind) room.floorKind = f.floorKind;
  if (f.floorTh) room.floorTh = f.floorTh;
  else if (r.wallTh) room.floorTh = r.wallTh;
  room.corners = f.corners.slice();
  room.through = f.through.slice();
  room.cornerLegs = f.cornerLegs.map((x) => (x === '' ? '' : String(x)));
  for (const e of room.edges) {
    if (f.wallSkin.outer) e.skinOuter = { ...f.wallSkin.outer };
    if (f.wallSkin.inner) e.skinInner = { ...f.wallSkin.inner };
  }
  // The corner and roof panels follow the walls' sheets. Single-sample
  // inference (HI-15420, 6 October 2026, not confirmed by the shop): the plan
  // marks PPGI outside and SS inside the walls and labels the ceiling PP/SS,
  // so the whole room is one skin pair. Without this the corner inner and roof
  // rows printed PPGI 0.4 beside SS wall inners. Said in the room's warnings.
  if (f.wallSkin.outer) room.skin.outer = { ...f.wallSkin.outer };
  if (f.wallSkin.inner) room.skin.inner = { ...f.wallSkin.inner };

  // An open wall is set as the neighbour's (shared). That reading — dashed, one
  // overall dimension, no chain — comes from HI-15420 room 2's top wall alone
  // (one sample, 6 October 2026) and is NOT confirmed by the shop; README
  // "Open items" holds the question. The same goes for the door's PP/SS sheets
  // below: first outside, second inside, inferred from the wall sheets.
  (f.open || []).forEach((isOpen, i) => {
    const e = room.edges[i];
    if (!isOpen || !e) return;
    e.shared = true;
    e.fromDrawing.open = true;
  });
  (f.panels || []).forEach((list, i) => {
    const e = room.edges[i];
    if (!list || !list.length || !e || e.shared) return;
    e.split = 'exact';
    e.panelsText = list.join(', ');
    e.fromDrawing.exact = true;
  });

  const fd = f.door;
  if (fd && !room.edges[fd.edge]?.shared) {
    // A door figure the drawing does not print is not invented: the calculator
    // keeps its own default for the opening and module (each named in the
    // room's warnings by deriveForm), and the optional extras — the chequered
    // sheet and the lift — are simply left OFF unless the drawing printed them.
    const door = newDoor();
    door.chqOn = false;
    door.liftOn = false;
    if (fd.clearW) door.clearW = fd.clearW;
    if (fd.clearH) door.clearH = fd.clearH;
    if (fd.moduleW) door.moduleW = fd.moduleW;
    door.frame = Math.round((door.moduleW - door.clearW) / 2);
    if (fd.fromLeft != null) door.fromLeft = fd.fromLeft;
    door.label = fd.label;
    if (fd.hand) {
      door.handOn = true;
      door.hand = fd.hand;
      door.swing = fd.swing;
    }
    if (fd.skinOuter) door.skinOuter = { ...fd.skinOuter };
    if (fd.skinInner) door.skinInner = { ...fd.skinInner };
    if (fd.chqHeight) {
      door.chqOn = true;
      door.chqHeight = fd.chqHeight;
    }
    if (fd.lift != null) {
      door.liftOn = true;
      door.liftAboveFloor = fd.lift;
    }
    room.edges[fd.edge].door = door;
  }
  // what the exact widths were cut to, so a later edit that changes the run
  // releases them instead of leaving the engine to refuse them (releaseStaleExact)
  if (room.edges.some((e) => e.fromDrawing.exact)) room.exactKey = runKey(room);
  return room;
}

/**
 * The figures read for one room, as plain text. They are not editable here: the
 * calculator opens straight after a reading, and the wall layout was worked out
 * from these exact figures, so an edit on this screen could only put the layout
 * out of step with them. Anything misread is corrected in the calculator.
 */
function readingFields(r) {
  const d = r.door || null;
  const show = (label, v, unit = 'mm') => `${label} ${v ?? 'not read'}${v == null ? '' : ` ${unit}`}`;
  const lines = [
    [show('Width', r.w), show('Length', r.l), show('Height', r.h)].join(' · '),
    [show('Wall', r.wallTh), show('Ceiling', r.ceilTh)].join(' · '),
  ];
  if (d) {
    lines.push(
      `Door on ${d.wall ?? 'an unread wall'}: clear ${d.clearW ?? '?'} x ${d.clearH ?? '?'} mm, module ${d.moduleW ?? 'not read'}${d.moduleW == null ? '' : ' mm'}${d.hand ? `, ${d.hand}` : ''}`,
    );
  }
  return el('p', { class: 'hint upload-read', text: lines.join('\n') });
}

/**
 * The upload screen: pick a drawing, read it, show what was found, open the
 * calculator with the form pre-filled so the estimator checks and corrects
 * before Build — never a BOQ straight from the image. See server/vision.ts.
 *
 * A sheet can carry several rooms: every one is shown here and every one is
 * opened in the calculator.
 */
function renderUpload() {
  const body = $('#uploadBody');
  if (!body) return;
  let openNow = null;

  if (!VISION.on) {
    body.replaceChildren(
      el('p', { class: 'error', text: `Reading a drawing is not set up on this server. ${VISION.reason}` }),
      el('p', {
        class: 'hint',
        text: 'ANTHROPIC_API_KEY goes in the host environment. Until it is set, use Create and type the job in by hand.',
      }),
    );
    return;
  }

  const drop = el('div', { class: 'upload-drop' }, [
    el('p', { text: uploadState.file ? uploadState.file.name : 'Click to choose a drawing, or drop one here' }),
    el('p', {
      class: 'hint',
      text: 'PNG, JPEG or PDF, up to 5MB (32MB for a PDF) — a photo/scan of a WALL PANEL LAYOUT drawing, or a PDF exported from AutoCAD, works. One room or several on the sheet. A raw DWG/DXF cannot be read directly — export it to PDF first (AutoCAD: File → Export → PDF).',
    }),
  ]);
  const input = el('input', { type: 'file', accept: 'image/png,image/jpeg,.jpg,.jpeg,.png,application/pdf,.pdf' });
  drop.append(input);
  drop.addEventListener('click', () => input.click());
  drop.addEventListener('dragover', (e) => {
    e.preventDefault();
    drop.classList.add('is-over');
  });
  drop.addEventListener('dragleave', () => drop.classList.remove('is-over'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('is-over');
    const file = e.dataTransfer.files?.[0];
    if (file) {
      setUploadFile(file);
      renderUpload();
    }
  });
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (file) {
      setUploadFile(file);
      renderUpload();
    }
  });

  const parts = [drop];

  if (uploadState.file) {
    parts.push(
      isPdfFile(uploadState.file)
        ? el('p', { class: 'hint', text: `PDF selected: ${uploadState.file.name}` })
        : uploadState.url
          ? el('img', { class: 'upload-preview', src: uploadState.url })
          : null,
    );

    const msg = el('p', { class: 'settings-msg' });
    const read = el('button', {
      class: 'btn primary',
      type: 'button',
      text: uploadState.busy ? 'Reading…' : 'Read this drawing',
    });
    read.disabled = uploadState.busy;
    read.addEventListener('click', async () => {
      uploadState.busy = true;
      uploadState.error = '';
      renderUpload();
      try {
        const imageBase64 = await fileToBase64(uploadState.file);
        const mimeType =
          uploadState.file.type ||
          (/\.pdf$/i.test(uploadState.file.name)
            ? 'application/pdf'
            : /\.(jpe?g)$/i.test(uploadState.file.name)
              ? 'image/jpeg'
              : 'image/png');
        const res = await fetch('/api/extract-drawing', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ imageBase64, mimeType }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'could not read the drawing');
        if (!Array.isArray(data.rooms) || !data.rooms.length) throw new Error('no room was read from that drawing');
        uploadState.result = data;
        uploadState.autoOpen = true;
      } catch (err) {
        uploadState.error = err.message;
        uploadState.result = null;
      }
      uploadState.busy = false;
      renderUpload();
    });
    parts.push(read, msg);
  }

  if (uploadState.error) {
    parts.push(el('p', { class: 'error', text: uploadState.error }));
  }

  if (uploadState.result) {
    const result = uploadState.result;
    const many = result.rooms.length > 1;
    parts.push(
      el('h3', { text: 'What was read' }),
      el('p', {
        class: 'hint',
        text: many
          ? `${result.rooms.length} rooms were read off this drawing; all of them open in the calculator, where anything misread can be corrected.`
          : 'The calculator opens with these figures, where anything misread can be corrected.',
      }),
    );
    result.rooms.forEach((entry, i) => {
      const r = entry.room || {};
      parts.push(el('h4', { text: r.name || `Room ${i + 1}` }), readingFields(r));
      const warns = entry.form?.warnings ?? [];
      if (warns.length) {
        parts.push(
          el('div', {
            class: 'upload-notes',
            text: `${many ? `${r.name || `Room ${i + 1}`} — check` : 'Check'} before relying on this:\n${warns.join('\n')}`,
          }),
        );
      }
    });
    if (result.notes) {
      parts.push(
        el('div', {
          class: 'upload-notes',
          text: `The reading tool was not sure about some of this:\n${result.notes}`,
        }),
      );
    }
    const openIt = el('button', {
      class: 'btn primary',
      type: 'button',
      text: many ? `Open all ${result.rooms.length} rooms in the calculator` : 'Open in the calculator',
    });
    const openResult = () => {
      const rooms = result.rooms.map((entry, i) => roomFromReading(entry, i + 1));
      // rooms that share no wall stand clear of each other on the job plan
      rooms.forEach((room, i) => {
        if (i) placeClear(room, rooms.slice(0, i));
      });

      clearUploadedDrawing();
      state.drawingCheck = {
        rooms: result.rooms.map((entry, i) => ({
          name: rooms[i].name,
          expected: entry.form?.expected ?? null,
          warnings: entry.form?.warnings ?? [],
          panels: entry.form?.panels ?? [],
        })),
        notes: result.notes || '',
      };
      // the drawing as it was handed over, kept for the output column; its own
      // object URL, so a later upload cannot pull it out from under the sheet
      const url = uploadState.file ? objectUrlFor(uploadState.file) : null;
      if (url) state.uploadedDrawing = { url, name: uploadState.file.name, pdf: isPdfFile(uploadState.file) };

      state.jobNo = result.jobNo || state.jobNo;
      const jobBox = $('#jobNo');
      if (jobBox) jobBox.value = state.jobNo;
      state.rooms = rooms;
      state.active = 0;
      landingDismissed = true;
      showCalculator();
      renderForm();
      refresh();
    };
    openIt.addEventListener('click', openResult);
    openNow = openResult;
    parts.push(openIt);
  }

  body.replaceChildren(...parts);
  // a drawing that has just been read goes straight to the calculator: the BOQ
  // is the point, and everything it was built from is shown there, checked
  // against the drawing, rather than on a screen of its own
  if (uploadState.autoOpen && openNow) {
    uploadState.autoOpen = false;
    openNow();
  }
}

function openUpload() {
  const landing = $('#landing');
  const panel = $('#upload');
  if (!panel) return;
  if (landing) landing.hidden = true;
  panel.hidden = false;
  renderUpload();
}

function wireLanding() {
  const create = $('#landingCreate');
  const upload = $('#landingUpload');
  const uploadBack = $('#uploadBack');
  if (create) {
    create.addEventListener('click', () => {
      landingDismissed = true;
      showCalculator();
    });
  }
  if (upload) {
    upload.addEventListener('click', () => openUpload());
  }
  if (uploadBack) {
    uploadBack.addEventListener('click', () => {
      const landing = $('#landing');
      const panel = $('#upload');
      if (panel) panel.hidden = true;
      if (landing) landing.hidden = false;
    });
  }
  /*
   * The header's own "PS" mark, same job as clicking a site's logo
   * anywhere else: back to the Create/Upload chooser. Nothing in the
   * calculator is cleared — showLanding() only swaps which screen is
   * visible, so pressing Create picks up exactly where this was left.
   */
  const brandBack = $('#brandBack');
  if (brandBack) {
    brandBack.addEventListener('click', () => {
      landingDismissed = false;
      showLanding();
    });
  }
}

/* ---------- boot ---------- */

$('#jobNo').addEventListener('input', (e) => {
  state.jobNo = e.target.value;
  refresh();
});
$('#density').addEventListener('input', (e) => {
  state.density = e.target.value;
  refresh();
});
$('#printBtn').addEventListener('click', () => window.print());
$('#mailBtn').addEventListener('click', () => {
  closeMenus();
  openMail();
});
$('#catalogBtn').addEventListener('click', () => {
  closeMenus();
  openCatalog();
});

for (const b of document.querySelectorAll('#fileMenu [data-file]')) {
  b.addEventListener('click', () => fileAction(b.getAttribute('data-file')));
}

/**
 * Ctrl+Z / Ctrl+Y (or Ctrl+Shift+Z) — undo/redo for partition edits, scoped
 * to the active room's own history (see `snapshotPartitions`/`undoPartitions`
 * /`redoPartitions`), never a page-wide undo. Skipped while the estimator is
 * focused in any text input/select so it never fights the browser's own
 * undo inside a box they are typing into, and a no-op (no error) when that
 * room has no partition history yet.
 */
document.addEventListener('keydown', (e) => {
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  if (!(e.ctrlKey || e.metaKey)) return;
  const key = e.key;
  if (key !== 'z' && key !== 'Z' && key !== 'y' && key !== 'Y') return;
  const r = state.rooms[state.active];
  if (!r) return;
  const redo = key === 'y' || key === 'Y' || ((key === 'z' || key === 'Z') && e.shiftKey);
  const did = redo ? redoPartitions(r) : undoPartitions(r);
  if (did) {
    e.preventDefault();
    renderForm();
    refresh();
  }
});

/** Pick lists come from core/rules.ts so the form and the engine agree. */
async function boot() {
  try {
    RULES = await (await fetch('/api/rules')).json();
  } catch {
    /* keep the defaults — the form still works on PPGI 0.4 */
  }
  // whether the server can send email at all. A boolean, never a key — the
  // Brevo key stays in the host environment, which is why /api/mail exists
  try {
    const cfg = await (await fetch('/api/config')).json();
    MAIL = { on: !!cfg.mail, reason: cfg.mailReason || '' };
    VISION = { on: !!cfg.vision, reason: cfg.visionReason || '' };
  } catch {
    MAIL = { on: false, reason: 'the server did not answer /api/config' };
    VISION = { on: false, reason: 'the server did not answer /api/config' };
  }

  // an account is a convenience on top of the calculator, never a gate in
  // front of it: if this fails the form still works, unsaved
  if (window.Auth) {
    try {
      const session = await Auth.boot();
      // a kept session still has to say who it is and until when — the answer
      // decides whether the tool opens at all
      if (session) await Auth.profile();
    } catch {
      /* renderGate shows the sign-in card, which is the right fallback */
    }
  }
  renderAccount();
  renderGate();

  state.rooms = [newRoom()];
  renderForm();
  initJobSearch();
  render();
  wireLanding();
}

/**
 * Escape clears a selected partition's floating on-canvas editor, from
 * anywhere on the page — not only while the drawing itself has focus.
 */
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && state.selectedPartition) {
    state.selectedPartition = null;
    refresh();
  }
});

boot();
