/**
 * Edge routing of the Explorer canvas — pure, unit-tested with `node --test`.
 *
 * An edge follows the arrangement the user drags: it leaves its source on the
 * side that faces the target and enters the target on the side that faces
 * the source (right → left, bottom → top, and so on), whichever gap between
 * the two cards is wider deciding between the horizontal and the vertical
 * pair. Several edges on one side spread along it, ordered by where their
 * other end lies so they do not cross at the card. The curve leaves and
 * enters each card at a right angle, so its arrowhead points into the side.
 * A self-relation loops around the card's top-right corner. Labels slide
 * along their edge to stay clear of cards and of each other.
 */

export interface XY {
  x: number
  y: number
}

/** A card's box in flow coordinates. */
export interface Box {
  x: number
  y: number
  w: number
  h: number
}

export type Side = 'left' | 'right' | 'top' | 'bottom'

export interface RouteEdge {
  id: string
  source: string
  target: string
  /** Label text, for label placement. */
  label: string
}

export interface Route {
  path: string
  start: XY
  end: XY
  label: XY
}

/** Distance between neighbouring attach points on one side. */
export const PORT_STEP = 18
/** Attach points keep this distance from a side's corners. */
const PORT_MARGIN = 10
/** Smallest distance a curve runs straight out of its side. */
const MIN_BEND = 28
/** Label positions along the curve, tried in order. */
const LABEL_T = [0.5, 0.38, 0.62, 0.28, 0.72, 0.18, 0.82] as const
/** Label box estimate for the mono 9.5 px label. */
const LABEL_HEIGHT = 16
const labelWidth = (label: string) => label.length * 5.8 + 10

const centre = (b: Box): XY => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 })

const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

const OPPOSITE: Record<Side, Side> = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' }
const NORMAL: Record<Side, XY> = {
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
  top: { x: 0, y: -1 },
  bottom: { x: 0, y: 1 },
}
const horizontal = (side: Side) => side === 'left' || side === 'right'

/**
 * The source side facing the target: left/right when the horizontal gap
 * between the cards is at least the vertical one, else top/bottom.
 */
export function facingSide(source: Box, target: Box): Side {
  const gapX = Math.max(target.x - (source.x + source.w), source.x - (target.x + target.w))
  const gapY = Math.max(target.y - (source.y + source.h), source.y - (target.y + target.h))
  const s = centre(source)
  const t = centre(target)
  if (gapX >= gapY) return t.x >= s.x ? 'right' : 'left'
  return t.y >= s.y ? 'bottom' : 'top'
}

/** The attach point `offset` px from the middle of a side (along it). */
function sidePoint(b: Box, side: Side, offset: number): XY {
  switch (side) {
    case 'left':
      return { x: b.x, y: b.y + b.h / 2 + offset }
    case 'right':
      return { x: b.x + b.w, y: b.y + b.h / 2 + offset }
    case 'top':
      return { x: b.x + b.w / 2 + offset, y: b.y }
    case 'bottom':
      return { x: b.x + b.w / 2 + offset, y: b.y + b.h }
  }
}

/** Offsets of `n` attach points along a side of length `length`, centred. */
export function portOffsets(n: number, length: number): number[] {
  if (n <= 1) return [0]
  const step = Math.min(PORT_STEP, Math.max(0, length - 2 * PORT_MARGIN) / (n - 1))
  return Array.from({ length: n }, (_, i) => (i - (n - 1) / 2) * step)
}

const cubicAt = (p0: XY, p1: XY, p2: XY, p3: XY, t: number): XY => {
  const u = 1 - t
  const a = u * u * u
  const b = 3 * u * u * t
  const c = 3 * u * t * t
  const d = t * t * t
  return { x: a * p0.x + b * p1.x + c * p2.x + d * p3.x, y: a * p0.y + b * p1.y + c * p2.y + d * p3.y }
}

export interface Curve {
  start: XY
  c1: XY
  c2: XY
  end: XY
}

const curvePath = (c: Curve) =>
  `M ${c.start.x} ${c.start.y} C ${c.c1.x} ${c.c1.y}, ${c.c2.x} ${c.c2.y}, ${c.end.x} ${c.end.y}`

/** A curve leaving `start` along `sSide`'s normal and entering `end` against `tSide`'s normal. */
function sideCurve(start: XY, sSide: Side, end: XY, tSide: Side): Curve {
  const along = horizontal(sSide) ? Math.abs(end.x - start.x) : Math.abs(end.y - start.y)
  const bend = Math.max(MIN_BEND, along / 2)
  const ns = NORMAL[sSide]
  const nt = NORMAL[tSide]
  return {
    start,
    c1: { x: start.x + ns.x * bend, y: start.y + ns.y * bend },
    c2: { x: end.x + nt.x * bend, y: end.y + nt.y * bend },
    end,
  }
}

/** A loop around the card's top-right corner; further loops nest outside. */
function selfLoop(b: Box, k: number): Curve {
  const reach = 60 + k * 48
  const start = { x: b.x + b.w, y: b.y + Math.min(b.h / 2, 16) }
  const end = { x: b.x + b.w - 32 - k * 6, y: b.y }
  return {
    start,
    c1: { x: start.x + reach, y: start.y },
    c2: { x: end.x, y: end.y - reach },
    end,
  }
}

/** Distance a detour keeps from the card it passes. */
const DETOUR_GAP = 14
/** Points sampled along a curve when testing it against cards. */
const SAMPLES = 24

const grown = (b: Box, by: number): Box => ({ x: b.x - by, y: b.y - by, w: b.w + 2 * by, h: b.h + 2 * by })
const inside = (p: XY, b: Box) => p.x > b.x && p.x < b.x + b.w && p.y > b.y && p.y < b.y + b.h

/** The first card (grown by the gap) the curve runs through, if any. */
function firstHit(c: Curve, cards: readonly Box[]): Box | undefined {
  const xs = [c.start.x, c.c1.x, c.c2.x, c.end.x]
  const ys = [c.start.y, c.c1.y, c.c2.y, c.end.y]
  const hull = { x: Math.min(...xs), y: Math.min(...ys), w: 0, h: 0 }
  hull.w = Math.max(...xs) - hull.x
  hull.h = Math.max(...ys) - hull.y
  const near = cards.map((b) => grown(b, DETOUR_GAP - 2)).filter((b) => overlaps(hull, b))
  if (near.length === 0) return undefined
  for (let i = 1; i < SAMPLES; i++) {
    const p = cubicAt(c.start, c.c1, c.c2, c.end, i / SAMPLES)
    const hit = near.find((b) => inside(p, b))
    if (hit !== undefined) return hit
  }
  return undefined
}

/**
 * A curve that runs under another card bows around it: both control points
 * shift sideways (perpendicular to the line between the ends) just far
 * enough for the curve's middle to clear the card, on the side needing the
 * smaller detour. Repeated a few times for a second card in the way; the
 * ends stay on their sides.
 */
export function aroundCards(curve: Curve, cards: readonly Box[]): Curve {
  const dx = curve.end.x - curve.start.x
  const dy = curve.end.y - curve.start.y
  const len = Math.hypot(dx, dy) || 1
  const n = { x: -dy / len, y: dx / len }
  let shift = 0
  let c = curve
  for (let round = 0; round < 3; round++) {
    const hit = firstHit(c, cards)
    if (hit === undefined) return c
    const b = grown(hit, DETOUR_GAP)
    const across = [
      { x: b.x, y: b.y },
      { x: b.x + b.w, y: b.y },
      { x: b.x, y: b.y + b.h },
      { x: b.x + b.w, y: b.y + b.h },
    ].map((p) => (p.x - curve.start.x) * n.x + (p.y - curve.start.y) * n.y)
    const hi = Math.max(...across)
    const lo = Math.min(...across)
    // The middle of a cubic moves by 3/4 of an equal shift of both control points.
    // A later card is passed on the side already chosen; when the estimate fell short, bow further.
    const wanted = (shift === 0 ? (Math.abs(hi) <= Math.abs(lo) ? hi : lo) : shift > 0 ? hi : lo) / 0.75
    shift = shift === 0 || Math.abs(wanted) > Math.abs(shift) ? wanted : shift + Math.sign(shift) * 16
    c = {
      ...curve,
      c1: { x: curve.c1.x + n.x * shift, y: curve.c1.y + n.y * shift },
      c2: { x: curve.c2.x + n.x * shift, y: curve.c2.y + n.y * shift },
    }
  }
  return c
}

interface Port {
  edge: string
  end: 'start' | 'end'
  /** Where the edge's other card lies along this side's axis (sort key). */
  key: number
  other: string
}

/**
 * Routes for the given edges between the given cards. An edge whose card
 * has no box is skipped.
 */
export function routeEdges(
  edges: readonly RouteEdge[],
  boxes: ReadonlyMap<string, Box>,
): Map<string, Route> {
  const sides = new Map<string, { s: Side; t: Side }>()
  const ports = new Map<string, Port[]>()
  const loops = new Map<string, number>()
  const loopIndex = new Map<string, number>()
  const addPort = (node: string, side: Side, port: Port) => {
    const key = `${node}:${side}`
    const list = ports.get(key)
    if (list === undefined) ports.set(key, [port])
    else list.push(port)
  }

  for (const e of edges) {
    const sb = boxes.get(e.source)
    const tb = boxes.get(e.target)
    if (sb === undefined || tb === undefined) continue
    if (e.source === e.target) {
      const k = loops.get(e.source) ?? 0
      loops.set(e.source, k + 1)
      loopIndex.set(e.id, k)
      continue
    }
    const s = facingSide(sb, tb)
    const t = OPPOSITE[s]
    sides.set(e.id, { s, t })
    const sc = centre(sb)
    const tc = centre(tb)
    addPort(e.source, s, { edge: e.id, end: 'start', key: horizontal(s) ? tc.y : tc.x, other: e.target })
    addPort(e.target, t, { edge: e.id, end: 'end', key: horizontal(t) ? sc.y : sc.x, other: e.source })
  }

  // Spread the attach points of each side, ordered by the other card, then the
  // other card's id and the edge id, so parallel edges keep one order at both ends.
  const points = new Map<string, XY>()
  for (const [key, list] of ports) {
    const sep = key.lastIndexOf(':')
    const node = key.slice(0, sep)
    const side = key.slice(sep + 1) as Side
    const box = boxes.get(node)!
    list.sort((a, b) => a.key - b.key || a.other.localeCompare(b.other) || a.edge.localeCompare(b.edge))
    const offsets = portOffsets(list.length, horizontal(side) ? box.h : box.w)
    list.forEach((p, i) => points.set(`${p.edge}:${p.end}`, sidePoint(box, side, offsets[i]!)))
  }

  const cards = [...boxes]
  const curves = new Map<string, Curve>()
  for (const e of edges) {
    const sb = boxes.get(e.source)
    if (sb === undefined || boxes.get(e.target) === undefined) continue
    if (e.source === e.target) {
      curves.set(e.id, selfLoop(sb, loopIndex.get(e.id)!))
      continue
    }
    const { s, t } = sides.get(e.id)!
    const curve = sideCurve(points.get(`${e.id}:start`)!, s, points.get(`${e.id}:end`)!, t)
    const others = cards.filter(([id]) => id !== e.source && id !== e.target).map(([, b]) => b)
    curves.set(e.id, aroundCards(curve, others))
  }

  // Labels: loops on their apex; then the shorter edges first, each on the first
  // slot clear of cards and placed labels, else clear of cards, else the middle.
  const cardBoxes = [...boxes.values()]
  const taken: Box[] = [...cardBoxes]
  const out = new Map<string, Route>()
  const length = (c: Curve) => Math.hypot(c.end.x - c.start.x, c.end.y - c.start.y)
  const ordered = edges
    .filter((e) => curves.has(e.id))
    .sort((a, b) => (a.source === a.target ? -1 : 0) - (b.source === b.target ? -1 : 0) || length(curves.get(a.id)!) - length(curves.get(b.id)!))
  for (const e of ordered) {
    const c = curves.get(e.id)!
    const w = labelWidth(e.label)
    const rectAt = (t: number): Box => {
      const p = cubicAt(c.start, c.c1, c.c2, c.end, t)
      return { x: p.x - w / 2, y: p.y - LABEL_HEIGHT / 2, w, h: LABEL_HEIGHT }
    }
    const clearOf = (among: Box[]) => LABEL_T.find((t) => !among.some((b) => overlaps(rectAt(t), b)))
    const t = e.source === e.target ? 0.5 : (clearOf(taken) ?? clearOf(cardBoxes) ?? 0.5)
    const r = rectAt(t)
    taken.push(r)
    out.set(e.id, {
      path: curvePath(c),
      start: c.start,
      end: c.end,
      label: { x: r.x + w / 2, y: r.y + LABEL_HEIGHT / 2 },
    })
  }
  return out
}
