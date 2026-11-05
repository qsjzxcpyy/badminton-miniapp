const assert = require('node:assert/strict')
const test = require('node:test')
const { buildSchedule } = require('../cloudfunctions/match/scheduler.cjs')
const { analyze, rng, ids } = require('../scripts/audit-scheduler.cjs')

const roster = levels => [...levels].map((level, i) => ({ id: i + 1, name: `P${i + 1}`, level }))
const weights = { H: 3, M: 2, X: 1.5, L: 1 }
function gap(round, players) {
  const weight = id => weights[players.find(p => p.id === id).level]
  return Math.abs(weight(round.p1) + weight(round.p2) - weight(round.p3) - weight(round.p4))
}
function checkRotation(players, rounds) {
  const metrics = analyze(players, rounds)
  assert.ok(metrics.spread <= 1, `games: ${metrics.counts}`)
  assert.ok(metrics.maxStreak <= 2, `streak: ${metrics.maxStreak}`)
  assert.ok(metrics.maxRest <= 2, `rest: ${metrics.maxRest}`)
  assert.equal(metrics.unbalancedSplits, 0)
  assert.ok(rounds.every(r => new Set(ids(r)).size === 4))
  return metrics
}

test('seven mixed players avoid H+L versus H+M without sacrificing game quotas or shared doubles', () => {
  const players = roster('HHMMXLL')
  for (let seed = 1; seed <= 24; seed++) {
    const rounds = buildSchedule({ players, roundCount: 15, random: rng(seed) })
    const metrics = checkRotation(players, rounds)
    assert.ok(rounds.every(r => gap(r, players) <= 0.5), `seed ${seed}: avoidable strength gap`)
    assert.ok(metrics.doubleSpread <= 1, `seed ${seed}: doubles ${metrics.doubles}`)
    assert.ok(metrics.highMiddleCoverage.every(partners => partners.length === 2), `seed ${seed}: H/M coverage`)
    assert.ok(metrics.distinctQuartets >= 6)
  }
})

test('mixed seven-player balance survives shuffled rosters and large nonsequential IDs', () => {
  for (let seed = 1; seed <= 8; seed++) {
    const players = roster('HHMMXLL').map(p => ({ ...p, id: 1791510444958 + p.id * 10001 }))
    const shift = seed % players.length
    const reordered = players.slice(shift).concat(players.slice(0, shift)).reverse()
    const before = structuredClone(reordered)
    const rounds = buildSchedule({ players: reordered, roundCount: 15, random: rng(seed) })
    const metrics = checkRotation(players, rounds)
    assert.ok(rounds.every(r => gap(r, players) <= 0.5), `order seed ${seed}`)
    assert.ok(metrics.doubleSpread <= 1)
    assert.deepEqual(reordered, before)
  }
})

test('five-round extensions keep mixed seven-player history and cross-boundary rotation intact', () => {
  const players = roster('HHMMXLL')
  for (let seed = 1; seed <= 8; seed++) {
    let history = buildSchedule({ players, roundCount: 15, random: rng(seed) })
    for (let batch = 0; batch < 2; batch++) {
      const before = structuredClone(history)
      const added = buildSchedule({ players, previousRounds: history, roundCount: 5, random: rng(seed + 31 + batch) })
      assert.deepEqual(history, before)
      assert.equal(added.length, 5)
      checkRotation(players, history.concat(added))
      assert.ok(added.every(r => gap(r, players) <= 0.5), `seed ${seed} batch ${batch}`)
      history = history.concat(added)
    }
  }
})

test('continuation randomness cannot reintroduce a larger strength gap than the selected plan', () => {
  // Fixed history from the previous scheduler, including the reported mixed quartet.
  const previousRounds = [[1,3,2,4],[4,7,5,6],[1,5,2,3],[3,7,4,6],[1,6,2,5],
    [3,5,4,7],[1,7,2,6],[3,6,4,5],[1,4,2,7],[3,6,5,7],
    [1,4,2,3],[1,7,2,5],[3,5,4,6],[1,6,2,7],[1,5,2,4]]
    .map(([p1,p2,p3,p4]) => ({ p1,p2,p3,p4 }))
  const players = roster('HHMMXLL')
  for (const seed of [60, 63, 64, 68, 69]) {
    const before = structuredClone(previousRounds)
    const added = buildSchedule({ players, previousRounds, roundCount: 5, random: rng(seed) })
    assert.deepEqual(previousRounds, before)
    checkRotation(players, previousRounds.concat(added))
    assert.ok(added.every(r => gap(r, players) <= 0.5), `legacy seed ${seed}`)
  }
})
