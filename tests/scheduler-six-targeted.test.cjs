const assert = require('node:assert/strict')
const test = require('node:test')
const scheduler = import('../frontend/src/scheduler.js')

const roster = levels => [...levels].map((level, i) => ({ id: i + 1, name: `P${i + 1}`, level }))
const ids = round => [round.p1, round.p2, round.p3, round.p4]
function rng(seed) {
  return () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296 }
}
function exposure(players, rounds) {
  const high = players.find(p => p.level === 'H').id
  return players.filter(p => p.level === 'M').map(player => {
    let versus = 0, partners = 0
    for (const round of rounds) {
      const teams = [[round.p1, round.p2], [round.p3, round.p4]]
      const side = teams.findIndex(team => team.includes(player.id))
      if (side < 0) continue
      if (teams[side].includes(high)) partners++
      if (teams[1 - side].includes(high)) versus++
    }
    return { versus, partners }
  })
}

const weights = { H: 3, M: 2, L: 1 }
test('six-player refinement never trades balanced teams for high-middle partner coverage', async () => {
  const { buildSchedule } = await scheduler
  const players = roster('HMMMLL')
  const rounds = buildSchedule({ players, roundCount: 15, random: rng(1) })
  for (const round of rounds) {
    const levels = ids(round).map(id => players.find(p => p.id === id).level)
    assert.notEqual(levels.slice().sort().join(''), 'HMMM', 'HM vs MM is forbidden')
    assert.equal(weights[levels[0]] + weights[levels[1]], weights[levels[2]] + weights[levels[3]],
      `unbalanced teams: ${levels.slice(0, 2).join('')} vs ${levels.slice(2).join('')}`)
    if (levels.includes('H')) {
      assert.deepEqual([levels.slice(0, 2).sort().join(''), levels.slice(2).sort().join('')].sort(), ['HL', 'MM'])
    }
  }
})

// The previous refinement admitted this period-three attendance cycle.
// Keeping its first four rounds forces HMMM in the next round if nobody
// may play three times consecutively. Refuse instead of widening balance.
const incompatibleHistory = [
  { id: 1, p1: 2, p2: 6, p3: 4, p4: 5, status: 'completed', score1: 21, score2: 17 },
  { id: 2, p1: 1, p2: 3, p3: 2, p4: 4, status: 'completed', score1: 21, score2: 19 },
  { id: 3, p1: 1, p2: 6, p3: 3, p4: 5, status: 'completed', score1: 21, score2: 17 },
  { id: 4, p1: 2, p2: 6, p3: 4, p4: 5, status: 'completed', score1: 21, score2: 19 }
]
test('an incompatible retained cycle cannot force another forbidden six-player game', async () => {
  const { buildSchedule } = await scheduler
  const previousRounds = structuredClone(incompatibleHistory), before = structuredClone(previousRounds)
  assert.throws(() => buildSchedule({ players: roster('HMMMLL'), previousRounds, roundCount: 11, random: rng(1) }),
    /历史赛程.*无法.*实力均衡/)
  assert.deepEqual(previousRounds, before)
})

function checkPhysical(players, rounds) {
  players = players.filter(p => p.status !== 'withdrawn')
  const counts = [], doubles = [], triples = []
  for (const player of players) {
    let streak = 0, rest = 0, count = 0, double = 0
    for (const [game, round] of rounds.entries()) {
      const playing = ids(round).includes(player.id)
      if (playing) { count++; double += Number(streak > 0); streak++; rest = 0 }
      else { streak = 0; rest++ }
      assert.ok(streak <= (player.level === 'L' ? 3 : 2), `${player.name}: unexpected ${streak}-game streak`)
      if (streak === 3) triples.push({ id: player.id, game })
      assert.ok(rest <= 2, `${player.name}: three consecutive rests`)
    }
    counts.push(count); doubles.push(double)
  }
  for (const round of rounds) {
    const split = ids(round)
    assert.equal(new Set(split).size, 4)
    assert.ok(split.every(id => players.some(p => p.id === id)))
    const weight = id => weights[players.find(p => p.id === id).level]
    const gap = s => Math.abs(weight(s[0]) + weight(s[1]) - weight(s[2]) - weight(s[3]))
    assert.equal(gap(split), 0, 'every generated six-player game must have equal strength totals')
    assert.equal(gap(split), Math.min(...[
      split, [split[0], split[2], split[1], split[3]], [split[0], split[3], split[1], split[2]]
    ].map(gap)))
  }
  for (let j = 1; j < rounds.length; j++) {
    assert.ok(ids(rounds[j]).filter(id => ids(rounds[j - 1]).includes(id)).length <= 2)
  }
  assert.ok(Math.max(...counts) - Math.min(...counts) <= 1)
  if (rounds.length === 15) assert.ok(triples.length <= 2)
  for (const t of triples) {
    assert.equal(triples.filter(x => x.game === t.game).length, 1)
    assert.equal(triples.filter(x => x.id === t.id && Math.abs(x.game - t.game) < 15).length, 1)
    if (t.game + 1 < rounds.length) assert.ok(!ids(rounds[t.game + 1]).includes(t.id))
  }
  return { counts, doubles, triples, cap: Math.max(...doubles), spread: Math.max(...doubles) - Math.min(...doubles) }
}

for (const levels of ['HMMMLL', 'MLMHLM', 'LLMMMH']) test(`six players keep balanced teams and workload ahead of opponent diversity: ${levels}`, async () => {
  const { buildSchedule } = await scheduler
  const players = roster(levels).map(p => ({ ...p, id: 1791510444958 + p.id * 10001 }))
  const before = structuredClone(players)
  const plans = new Set()
  for (let seed = 1; seed <= 24; seed++) {
    const rounds = buildSchedule({ players, roundCount: 15, random: rng(seed) })
    const loads = exposure(players, rounds)
    // Ten HL vs MM games provide twenty opponent slots for three middles.
    assert.deepEqual(loads.map(p => p.versus).sort((a, b) => a - b), [6, 7, 7])
    assert.ok(loads.every(p => p.partners === 0), 'H/M partnerships must not bypass balanced teams')
    const physical = checkPhysical(players, rounds)
    assert.deepEqual(physical.counts, [10, 10, 10, 10, 10, 10])
    assert.equal(physical.triples.length, 2)
    assert.deepEqual(physical.triples.map(t => t.id).sort(), players.filter(p => p.level === 'L').map(p => p.id).sort())
    assert.ok(physical.cap <= 5 && physical.spread <= 1)
    assert.ok(physical.doubles.reduce((sum, count) => sum + count, 0) <= 28)
    plans.add(JSON.stringify(rounds))
    assert.deepEqual(players, before)
  }
  assert.ok(plans.size > 1, 'the existing randomized search still influences the result')
})

// Anonymous retained history from the old zero-gap plan. Its scores/status
// are input data, not optimizer state; all must survive suffix generation.
const legacy15 = [[2,6,3,5],[1,6,2,4],[1,5,3,4],[2,5,3,6],[1,6,2,4],
  [1,5,3,4],[2,6,3,5],[1,6,2,4],[1,5,3,4],[2,5,3,6],[1,6,2,4],
  [1,5,3,4],[2,6,3,5],[1,6,2,4],[1,5,3,4]]
  .map(([p1,p2,p3,p4], i) => ({ p1,p2,p3,p4,id:i+1,status:i===0?'active':'completed',score1:21,score2:17 }))

test('legacy suffix rebuilds preserve per-ID quotas and physical caps across the retained boundary', async () => {
  const { buildSchedule } = await scheduler
  const players = roster('HMMMLL')
  for (const seed of [1,7,239]) for (const retained of [1,4,8,14]) {
    const previousRounds = structuredClone(legacy15.slice(0,retained))
    const before = structuredClone(previousRounds)
    previousRounds.forEach(Object.freeze); Object.freeze(previousRounds)
    const added = buildSchedule({ players, previousRounds, roundCount:15-retained, random:rng(seed) })
    assert.deepEqual(previousRounds, before)
    assert.equal(added.length, 15-retained)
    const all = previousRounds.concat(added)
    const physical = checkPhysical(players, all)
    const versus = exposure(players, all).map(p => p.versus).sort((a,b) => a-b)
    // In this legacy opener H sits out game one. Appearing ten times
    // without a triple forces H to rest on games 1,4,7,10,13.
    assert.deepEqual(versus, [5,5,10])
    assert.equal(physical.triples.length, 0, 'avoid triples when they cannot improve exposure')
    assert.deepEqual(physical.counts, [10,10,10,10,10,10])
    assert.ok(physical.cap <= 5 && physical.spread <= 1)
    assert.ok(physical.doubles.reduce((sum, count) => sum + count, 0) <= 28)
  }
})

test('a retained HL vs MM opening still shares high opponents and protects every middle', async () => {
  const { buildSchedule } = await scheduler
  const players = roster('HMMMLL')
  const previousRounds = [{ ...legacy15[1], status: 'active', score1: null, score2: null }]
  const before = structuredClone(previousRounds)
  const next = buildSchedule({ players, previousRounds, roundCount: 14, random: rng(19) })
  const all = previousRounds.concat(next)
  assert.deepEqual(previousRounds, before)
  assert.deepEqual(exposure(players, all).map(p => p.versus).sort((a,b) => a-b), [6,7,7])
  assert.deepEqual(checkPhysical(players, all).triples.map(t => t.id).sort(), [5,6])
})

test('legacy five-round append preserves the incumbent extra-slot recipients by ID', async () => {
  const { buildSchedule } = await scheduler
  const players = roster('HMMMLL')
  for (const seed of [1,7,239]) {
    const previousRounds = structuredClone(legacy15), before = structuredClone(previousRounds)
    const added = buildSchedule({ players, previousRounds, roundCount:5, random:rng(seed) })
    assert.deepEqual(previousRounds, before)
    assert.equal(added.length, 5)
    const physical = checkPhysical(players, previousRounds.concat(added))
    // The existing search assigns these exact 13/14 totals for these seeds.
    assert.deepEqual(physical.counts, [13,14,13,13,13,14])
    assert.ok(physical.cap <= 7 && physical.spread <= 1)
    assert.ok(physical.doubles.reduce((sum, count) => sum + count, 0) <= 38)
  }
})

test('optimized histories support repeated five-round append and suffix rebuild without rewriting history', async () => {
  const { buildSchedule } = await scheduler
  const players = roster('HMMMLL')
  for (let seed = 1; seed <= 8; seed++) {
    const fresh = buildSchedule({ players, roundCount:15, random:rng(seed) })
    for (const retained of [1,4,8,14]) {
      const previousRounds = fresh.slice(0,retained), before = structuredClone(previousRounds)
      const added = buildSchedule({ players, previousRounds, roundCount:15-retained, random:rng(seed+retained) })
      assert.deepEqual(previousRounds, before)
      const all = previousRounds.concat(added)
      const physical = checkPhysical(players, all)
      assert.deepEqual(exposure(players, all).map(p => p.versus).sort((a,b) => a-b), [6,7,7])
      assert.deepEqual(physical.counts, [10,10,10,10,10,10])
      assert.ok(physical.cap <= 5 && physical.spread <= 1)
    }
    let history = fresh
    for (let batch = 0; batch < 3; batch++) {
      const before = structuredClone(history)
      const added = buildSchedule({ players, previousRounds:history, roundCount:5, random:rng(seed+31+batch) })
      assert.deepEqual(history, before)
      assert.equal(added.length,5)
      history = history.concat(added)
      const physical = checkPhysical(players, history)
      assert.ok(physical.triples.filter(t => t.game >= before.length).length <= 1)
      const loads = exposure(players, history)
      assert.ok(loads.every(p => p.partners === 0))
      const versus = loads.map(p => p.versus)
      if (batch === 0) assert.deepEqual(versus.sort((a,b) => a-b), [8,9,9])
      // Every retained batch constrains the next one. Check the best
      // spread compatible with balanced quotas at all three endpoints.
      assert.ok(Math.max(...versus) - Math.min(...versus) <= [1,2,4][batch])
      assert.ok(physical.spread <= 2)
    }
  }
})

test('only active HMMMLL players enter refinement, independent of roster order and withdrawn entries', async () => {
  const { buildSchedule } = await scheduler
  const active = roster('HMMMLL')
  for (let seed = 1; seed <= 8; seed++) {
    const order = active.slice(seed%6).concat(active.slice(0,seed%6)).reverse()
    const players = [{id:90,name:'P90',level:'X',status:'withdrawn'}, ...order,
      {id:91,name:'P91',level:'H',status:'withdrawn'}]
    const before = structuredClone(players)
    const rounds = buildSchedule({ players, roundCount:15, random:rng(seed) })
    const loads = exposure(active,rounds)
    assert.deepEqual(loads.map(p => p.versus).sort((a, b) => a - b), [6, 7, 7])
    assert.ok(loads.every(p => p.partners === 0))
    checkPhysical(players,rounds)
    assert.deepEqual(players,before)
  }
})

test('a one-round forced suffix keeps the incumbent when no fairer feasible split exists', async () => {
  const { buildSchedule } = await scheduler
  const players = roster('HMMMLL'), previousRounds = legacy15.slice(0,14)
  for (const seed of [1,7,239]) {
    const added = buildSchedule({ players, previousRounds, roundCount:1, random:rng(seed) })
    assert.deepEqual(added, [{p1:1,p2:5,p3:3,p4:4}])
    // Nine past opposing appearances cannot be changed by rebuilding one game.
    assert.equal(exposure(players,previousRounds.concat(added))[2].versus,10)
  }
})
