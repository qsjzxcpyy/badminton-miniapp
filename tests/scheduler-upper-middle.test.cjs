const assert = require('node:assert/strict')
const test = require('node:test')
const { buildSchedule, isLegalGroup } = require('../cloudfunctions/match/scheduler.cjs')
const { analyze, ids, rng, recoveryViolations, rollingViolations } = require('../scripts/audit-scheduler.cjs')

const roster = levels => [...levels].map((level, i) => ({ id: i + 1, level }))

test('upper-middle mirrors lower-middle in the strict pool', () => {
  const legal = levels => isLegalGroup([1, 2, 3, 4], roster(levels))
  assert.equal(legal('HGMM'), true)
  assert.equal(legal('GMMX'), true)
  assert.equal(legal('GMML'), false)
  assert.equal(legal('HMMX'), false)
})

test('upper-middle balances H+M against G+G and G+L against M+X in fallback', () => {
  for (const [levels, pairs] of [['HGGM', ['GG', 'HM']], ['GMXL', ['GL', 'MX']]]) {
    const players = roster(levels)
    const [round] = buildSchedule({ players, roundCount: 1, random: rng(13) })
    const group = ids(round).map(id => levels[id - 1])
    assert.deepEqual([group.slice(0, 2), group.slice(2)].map(team => team.sort().join('')).sort(), pairs)
  }
})

for (const levels of ['HHGMMMLL', 'HGGMMMLL', 'HHGMMXLL']) {
  test(`upper-middle ${levels} keeps rest and balance on generation, reschedule and extension`, () => {
    const players = roster(levels)
    const random = rng(31909)
    function schedule(total, previousRounds = []) {
      const history = structuredClone(previousRounds)
      const next = buildSchedule({ players, random, roundCount: total - history.length, previousRounds })
      assert.deepEqual(previousRounds, history)
      const rounds = history.concat(next)
      assert.equal(rounds.length, total)
      const stats = analyze(players, rounds)
      assert.ok(stats.spread <= 1)
      assert.equal(stats.openingOverlap, 0)
      assert.ok(stats.maxStreak <= 2)
      assert.ok(stats.maxRest <= 3)
      assert.equal(stats.unbalancedSplits, 0)
      assert.deepEqual(rollingViolations(players, rounds), [])
      assert.deepEqual(recoveryViolations(players, rounds), [])
      return rounds
    }
    const initial = schedule(15)
    const revised = schedule(15, initial.slice(0, 5))
    schedule(20, revised)
  })
}
