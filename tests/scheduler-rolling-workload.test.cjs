const assert = require('node:assert/strict')
const test = require('node:test')
const { buildSchedule } = require('../cloudfunctions/match/scheduler.cjs')
const { analyze, rng, ids } = require('../scripts/audit-scheduler.cjs')

const players = [...'MMMXLLHH'].map((level, i) => ({ id: i + 1, level }))
// Anonymized cloud revision 140: player 3 plays rounds 4,5,7,8.
const legacy = [[2,8,3,7],[1,5,4,6],[1,8,2,7],[3,6,4,5],[1,7,3,8],
  [2,6,4,5],[1,6,3,5],[2,7,3,8],[1,4,2,5],[3,5,4,6],
  [1,7,2,8],[2,5,4,6],[1,8,3,7],[1,6,4,5],[2,7,3,8]]
  .map(([p1,p2,p3,p4]) => ({p1,p2,p3,p4}))

function assertRolling(roster, rounds, retained = 0) {
  for (let end = Math.max(4, retained); end < rounds.length; end++) {
    for (const player of roster) {
      const appearances = rounds.slice(end - 4, end + 1).filter(r => ids(r).includes(player.id)).length
      assert.ok(appearances <= 3, `player ${player.id}, rounds ${end - 3}-${end + 1}: ${appearances}/5`)
    }
  }
}

test('regression fixture reproduces the reported play-play-rest-play-play', () => {
  assert.deepEqual(legacy.slice(3,8).map(r => ids(r).includes(3)), [true,true,false,true,true])
})

for (const retained of [0, 1, 5, 8, 15]) {
  test(`eight-player fresh/replan/append prevents four-in-five after ${retained} retained rounds`, () => {
    for (let seed = 1; seed <= 24; seed++) {
      const previousRounds = structuredClone(legacy.slice(0, retained))
      const before = structuredClone(previousRounds)
      const added = buildSchedule({players, previousRounds, roundCount: retained === 15 ? 5 : 15 - retained, random: rng(seed)})
      assertRolling(players, previousRounds.concat(added), retained)
      assert.deepEqual(previousRounds, before)
      const metrics = analyze(players, previousRounds.concat(added))
      assert.ok(metrics.spread <= 1, `counts: ${metrics.counts}`)
      assert.ok(metrics.maxStreak <= 2)
      assert.equal(metrics.unbalancedSplits, 0)
      if (!retained) {
        assert.equal(metrics.openingOverlap, 0)
        assert.ok(metrics.distinctQuartets >= 5, 'workload protection must still rotate real groups')
        assert.deepEqual(metrics.highMiddleCoverage.map(ids => ids.length), [3,3])
      }
    }
  })
}

test('nine-player fresh and repeated extensions enforce rolling workload across boundaries', () => {
  const players = [...'HHMMMXLLL'].map((level, i) => ({ id: i + 1, level }))
  for (let seed = 1; seed <= 12; seed++) {
    let rounds = []
    for (const roundCount of [15, 5, 5]) {
      rounds = rounds.concat(buildSchedule({players, previousRounds: rounds, roundCount, random: rng(seed)}))
      assertRolling(players, rounds)
      assert.ok(analyze(players, rounds).spread <= 1)
    }
  }
})
