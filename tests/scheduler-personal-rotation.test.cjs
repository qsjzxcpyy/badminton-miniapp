const assert = require('node:assert/strict')
const test = require('node:test')
const { buildSchedule } = require('../cloudfunctions/match/scheduler.cjs')
const { analyze, rng, ids, recoveryViolations, rollingViolations } = require('../scripts/audit-scheduler.cjs')

const roster = levels => [...levels].map((level, i) => ({ id: i + 1, level }))
const quartet = round => ids(round).sort((a, b) => a - b).join(',')
function repeatedPersonalWindows(players, rounds, retained = 0) {
  const windows = []
  for (const player of players) {
    const appearances = rounds.map((round, index) => ({ round, index }))
      .filter(({ round }) => ids(round).includes(player.id))
    for (let i = 2; i < appearances.length; i++) {
      if (appearances[i].index < retained) continue
      const last = appearances.slice(i - 2, i + 1)
      if (new Set(last.map(({ round }) => quartet(round))).size === 1) {
        windows.push({ player: player.id, rounds: last.map(({ index }) => index + 1) })
      }
    }
  }
  return windows
}

for (const levels of ['MMMXLLHH', 'HHMMMXLL']) {
  test(`three successive personal appearances rotate the real quartet: ${levels}`, () => {
    const players = roster(levels)
    const plans = new Set()
    for (let seed = 1; seed <= 24; seed++) {
      const rounds = buildSchedule({ players, roundCount: 15, random: rng(seed) })
      assert.deepEqual(repeatedPersonalWindows(players, rounds), [], `seed ${seed}`)
      const m = analyze(players, rounds)
      assert.ok(m.spread <= 1)
      assert.ok(Math.max(...m.doubles) <= 2, `seed ${seed}: ${m.doubles}`)
      const middleDoubles = m.doubles.filter((_, i) => players[i].level === 'M')
      assert.ok(Math.max(...middleDoubles) - Math.min(...middleDoubles) <= 1)
      assert.equal(m.fallbackRounds, 0)
      assert.equal(m.unbalancedSplits, 0)
      assert.deepEqual(m.highMiddleCoverage.map(partners => partners.length), [3, 3])
      assert.deepEqual(recoveryViolations(players, rounds), [])
      assert.deepEqual(rollingViolations(players, rounds), [])
      assert.equal(m.openingOverlap, 0)
      assert.ok(m.maxRest <= 3)
      plans.add(rounds.map(quartet).join(';'))
    }
    assert.ok(plans.size >= 6, `only ${plans.size} different attendance plans`)
  })
}

test('replanning and repeated extensions keep physical limits while measuring personal rotation across history', () => {
  for (const levels of ['MMMXLLHH', 'HHMMMXLLL', 'MMMMMMMM']) {
    const players = roster(levels)
    for (let seed = 1; seed <= 8; seed++) {
      const original = buildSchedule({ players, roundCount: 15, random: rng(seed) })
      for (const retained of [1, 4, 10]) {
        const previousRounds = original.slice(0, retained)
        const before = structuredClone(previousRounds)
        const added = buildSchedule({ players, previousRounds, roundCount: 15 - retained, random: rng(seed + 31) })
        assert.deepEqual(previousRounds, before)
        const all = previousRounds.concat(added)
        const m = analyze(players, all)
        assert.ok(m.spread <= 1 && m.maxStreak <= 2)
        assert.equal(m.unbalancedSplits, 0)
        assert.deepEqual(recoveryViolations(players, all, retained), [])
        assert.deepEqual(rollingViolations(players, all, retained), [])
        if (levels === 'MMMXLLHH' && retained === 1) {
          assert.deepEqual(repeatedPersonalWindows(players, all, retained), [], `seed ${seed}`)
        }
      }
      let history = original
      for (let batch = 1; batch <= 2; batch++) {
        const before = structuredClone(history)
        const added = buildSchedule({ players, previousRounds: history, roundCount: 5, random: rng(seed + 47 * batch) })
        assert.deepEqual(history, before)
        const retained = history.length
        history = history.concat(added)
        const m = analyze(players, history)
        assert.ok(m.spread <= 1 && m.maxStreak <= 2)
        assert.equal(m.unbalancedSplits, 0)
        assert.deepEqual(recoveryViolations(players, history, retained), [])
        assert.deepEqual(rollingViolations(players, history, retained), [])
      }
    }
  }
})
