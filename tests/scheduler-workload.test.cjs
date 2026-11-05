const assert = require('node:assert/strict')
const test = require('node:test')
const { buildSchedule } = require('../cloudfunctions/match/scheduler.cjs')
const { analyze, rng, ids } = require('../scripts/audit-scheduler.cjs')

// Anonymized eight-player live roster, with the opening game already active.
const players = [...'MMMXLLHH'].map((level, i) => ({ id: i + 1, level }))
const previousRounds = [{ p1: 1, p2: 8, p3: 2, p4: 7, status: 'active', score1: null, score2: null }]

function fatigue(players, rounds) {
  return players.reduce((sum, player) => {
    const playing = rounds.map(round => Number(ids(round).includes(player.id)))
    return sum + playing.reduce((total, _, i) => total + Number(i >= 4 && playing.slice(i - 4, i + 1).reduce((a, b) => a + b, 0) >= 4), 0)
  }, 0)
}

test('replanning does not randomly choose avoidably concentrated consecutive games', () => {
  const before = JSON.stringify(previousRounds)
  const added = buildSchedule({ players, previousRounds, roundCount: 14, random: rng(12) })
  const metrics = analyze(players, previousRounds.concat(added))
  assert.equal(JSON.stringify(previousRounds), before)
  // Allow one extra double above the feasible spread of two so the sampler
  // retains meaningful changes of groups instead of collapsing to one plan.
  assert.ok(metrics.doubleSpread <= 3, 'double counts: ' + metrics.doubles)
  assert.ok(metrics.doubles.reduce((sum, count) => sum + count, 0) <= 9)
  assert.ok(metrics.maxRest <= 2, 'a comparable plan avoids three-round waits')
  assert.ok(metrics.spread <= 1)
  assert.ok(metrics.maxStreak <= 2)
  assert.equal(metrics.fallbackRounds, 0)
  assert.deepEqual(metrics.highMiddleCoverage.map(ids => ids.length), [3, 3])
})

test('replanning considers short-term workload across the retained opening game', () => {
  let totalFatigue = 0
  for (let seed = 1; seed <= 24; seed++) {
    const added = buildSchedule({ players, previousRounds, roundCount: 14, random: rng(seed) })
    totalFatigue += fatigue(players, previousRounds.concat(added))
  }
  assert.ok(totalFatigue <= 30, 'four appearances in five rounds across 24 plans: ' + totalFatigue)
})

test('extension avoids an unnecessary four-in-five across the fixed history boundary', () => {
  const players = [...'MMMMMMMM'].map((level, i) => ({ id: i + 1, level }))
  const previousRounds = [[1,3,2,7],[4,6,5,8],[1,2,6,7],[3,5,4,8],[1,7,5,6],
    [2,8,3,4],[1,5,3,6],[2,4,7,8],[1,6,3,8],[2,5,4,7],[3,7,6,8],
    [1,2,4,5],[2,6,3,8],[1,4,5,7],[1,8,2,3]].map(([p1,p2,p3,p4]) => ({p1,p2,p3,p4}))
  const before = JSON.stringify(previousRounds)
  const added = buildSchedule({ players, previousRounds, roundCount: 5, random: rng(4) })
  assert.equal(fatigue(players, previousRounds.concat(added)), 0)
  assert.equal(JSON.stringify(previousRounds), before)
  assert.ok(analyze(players, previousRounds.concat(added)).spread <= 1)
})

test('soft workload preference permits unavoidable four-in-five with six players', () => {
  const players = [...'MMMMMM'].map((level, i) => ({ id: i + 1, level }))
  const history = buildSchedule({ players, roundCount: 15, random: rng(8) })
  const added = buildSchedule({ players, previousRounds: history, roundCount: 5, random: rng(4) })
  assert.equal(added.length, 5)
  assert.ok(fatigue(players, history.concat(added)) > 0)
  const metrics = analyze(players, history.concat(added))
  assert.ok(metrics.spread <= 1)
  assert.ok(metrics.maxStreak <= 2)
})
