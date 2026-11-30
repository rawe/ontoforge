import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  facingSide,
  portOffsets,
  routeEdges,
  type Box,
  type RouteEdge,
  type XY,
} from '../src/components/explore/edgeRouting.ts'

const W = 216
const H = 58
const card = (x: number, y: number): Box => ({ x, y, w: W, h: H })
const edge = (id: string, source: string, target: string, label = 'knows'): RouteEdge => ({ id, source, target, label })

/** The four points of the route's cubic `M s C c1, c2, e`. */
function cubic(path: string): [XY, XY, XY, XY] {
  const n = path.match(/-?\d+(\.\d+)?(e-?\d+)?/g)!.map(Number)
  assert.equal(n.length, 8, path)
  return [
    { x: n[0]!, y: n[1]! },
    { x: n[2]!, y: n[3]! },
    { x: n[4]!, y: n[5]! },
    { x: n[6]!, y: n[7]! },
  ]
}

function sample(path: string, t: number): XY {
  const [a, b, c, d] = cubic(path)
  const u = 1 - t
  return {
    x: u * u * u * a.x + 3 * u * u * t * b.x + 3 * u * t * t * c.x + t * t * t * d.x,
    y: u * u * u * a.y + 3 * u * u * t * b.y + 3 * u * t * t * c.y + t * t * t * d.y,
  }
}

const inside = (p: XY, b: Box) => p.x > b.x && p.x < b.x + b.w && p.y > b.y && p.y < b.y + b.h

function route(boxes: Record<string, Box>, edges: RouteEdge[]) {
  return routeEdges(edges, new Map(Object.entries(boxes)))
}

test('facingSide: the wider gap between the cards picks the pair of sides', () => {
  const a = card(0, 0)
  assert.equal(facingSide(a, card(400, 0)), 'right')
  assert.equal(facingSide(a, card(-400, 0)), 'left')
  assert.equal(facingSide(a, card(0, 200)), 'bottom')
  assert.equal(facingSide(a, card(0, -200)), 'top')
  // Diagonal: 84 px apart sideways, 142 px apart vertically → vertical.
  assert.equal(facingSide(a, card(300, 200)), 'bottom')
  // Diagonal: 284 px apart sideways, 42 px apart vertically → horizontal.
  assert.equal(facingSide(a, card(500, 100)), 'right')
})

test('an edge leaves the side facing its target and enters the side facing its source', () => {
  const cases: [Box, XY, XY][] = [
    // target, expected start, expected end
    [card(500, 0), { x: W, y: H / 2 }, { x: 500, y: H / 2 }],
    [card(-500, 0), { x: 0, y: H / 2 }, { x: -500 + W, y: H / 2 }],
    [card(0, 300), { x: W / 2, y: H }, { x: W / 2, y: 300 }],
    [card(0, -300), { x: W / 2, y: 0 }, { x: W / 2, y: -300 + H }],
  ]
  for (const [target, start, end] of cases) {
    const r = route({ a: card(0, 0), b: target }, [edge('e', 'a', 'b')]).get('e')!
    assert.deepEqual(r.start, start)
    assert.deepEqual(r.end, end)
    const [s, c1, c2, e] = cubic(r.path)
    assert.deepEqual(s, start)
    assert.deepEqual(e, end)
    // Leaves and enters at a right angle to the side.
    assert.ok(c1.x === s.x || c1.y === s.y)
    assert.ok(c2.x === e.x || c2.y === e.y)
  }
})

test('edges on one side spread out, ordered by where their targets lie', () => {
  const r = route(
    { a: card(0, 200), top: card(500, 0), mid: card(500, 200), low: card(500, 400) },
    [edge('low', 'a', 'low'), edge('top', 'a', 'top'), edge('mid', 'a', 'mid')],
  )
  const ys = ['top', 'mid', 'low'].map((id) => r.get(id)!.start)
  for (const p of ys) assert.equal(p.x, W)
  assert.ok(ys[0]!.y < ys[1]!.y && ys[1]!.y < ys[2]!.y, JSON.stringify(ys))
  assert.equal(ys[1]!.y, 200 + H / 2)
})

test('parallel edges between two cards keep one order at both ends and get their own labels', () => {
  const r = route({ a: card(0, 0), b: card(500, 0) }, [
    edge('e1', 'a', 'b'),
    edge('e2', 'b', 'a'),
    edge('e3', 'a', 'b', 'mentors'),
  ])
  const at = (id: string, end: 'a' | 'b') => {
    const x = r.get(id)!
    const pts = [x.start, x.end]
    return pts.find((p) => (end === 'a' ? p.x === W : p.x === 500))!.y
  }
  const orderA = ['e1', 'e2', 'e3'].sort((p, q) => at(p, 'a') - at(q, 'a'))
  const orderB = ['e1', 'e2', 'e3'].sort((p, q) => at(p, 'b') - at(q, 'b'))
  assert.deepEqual(orderA, orderB)
  assert.equal(new Set(['e1', 'e2', 'e3'].map((id) => at(id, 'a'))).size, 3)
  const labels = ['e1', 'e2', 'e3'].map((id) => r.get(id)!.label)
  assert.equal(new Set(labels.map((p) => `${Math.round(p.x)},${Math.round(p.y)}`)).size, 3)
})

test('many edges on a short side stay on that side', () => {
  const offsets = portOffsets(8, H)
  assert.equal(offsets.length, 8)
  assert.ok(Math.max(...offsets) <= H / 2 && Math.min(...offsets) >= -H / 2)
  assert.deepEqual(portOffsets(1, H), [0])
})

test('a self-relation loops around the top-right corner; a second loop nests outside', () => {
  const r = route({ a: card(0, 0) }, [edge('l1', 'a', 'a'), edge('l2', 'a', 'a', 'mentors')])
  const l1 = r.get('l1')!
  const l2 = r.get('l2')!
  assert.equal(l1.start.x, W)
  assert.equal(l1.end.y, 0)
  assert.notEqual(l1.path, l2.path)
  // Both labels sit above the card, the second one further out.
  assert.ok(l1.label.y < 0 && l2.label.y < l1.label.y)
})

test('a curve bows around a card standing between its ends', () => {
  const blocker = card(400, 0)
  const r = route({ a: card(0, 0), b: card(800, 0), mid: blocker }, [edge('e', 'a', 'b')]).get('e')!
  // Still from the right side to the left side…
  assert.equal(r.start.x, W)
  assert.equal(r.end.x, 800)
  // …but never under the card in between.
  for (let i = 1; i < 50; i++) assert.ok(!inside(sample(r.path, i / 50), blocker), `t=${i / 50}`)
  // The label is not on the blocking card either.
  assert.ok(!inside(r.label, blocker))
})

test('an edge to a card without a box is not routed', () => {
  const r = route({ a: card(0, 0) }, [edge('e', 'a', 'gone')])
  assert.equal(r.size, 0)
})
