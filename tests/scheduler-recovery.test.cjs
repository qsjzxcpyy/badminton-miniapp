const assert = require('node:assert/strict')
const test = require('node:test')
const { buildSchedule } = require('../cloudfunctions/match/scheduler.cjs')
const { analyze, rng, rollingViolations, recoveryViolations } = require('../scripts/audit-scheduler.cjs')
const players = [...'MMMXLLHH'].map((level, i) => ({id: i + 1, level}))
// Cloud revision 141, anonymized; player 3 doubles three times and rests only
// one round after two of the pairs. The five-round rule alone permits this.
const legacy = [[1,7,2,8],[3,6,4,5],[2,7,3,8],[1,5,4,6],[1,8,3,7],
  [2,5,4,6],[1,6,3,5],[2,8,3,7],[1,6,4,5],[1,8,2,7],
  [2,6,3,4],[1,7,3,8],[2,6,4,5],[1,8,3,7],[2,5,4,6]]
  .map(([p1,p2,p3,p4]) => ({p1,p2,p3,p4}))

test('live regression fixture has three doubles and two insufficient recoveries for player 3', () => {
  assert.equal(analyze(players, legacy).doubles[2], 3)
  assert.equal(recoveryViolations(players, legacy).filter(v => v.id === 3).length, 2)
})

test('replanning works after every possible current round in the actual legacy schedule', () => {
  for (let retained = 1; retained < 15; retained++) for (let seed = 1; seed <= 4; seed++) {
    const previousRounds = legacy.slice(0, retained)
    const added = buildSchedule({players, previousRounds, roundCount: 15 - retained, random: rng(seed)})
    assert.equal(added.length, 15 - retained)
    assert.deepEqual(recoveryViolations(players, previousRounds.concat(added), retained), [], `retained ${retained}, seed ${seed}`)
    assert.equal(rollingViolations(players, previousRounds.concat(added), retained).length, 0)
  }
})

for (const retained of [0, 1, 3, 8, 12, 15]) {
  test(`eight-player recovery and shared doubles with ${retained} retained rounds`, () => {
    for (let seed = 1; seed <= 24; seed++) {
      const previousRounds = legacy.slice(0, retained)
      const before = structuredClone(previousRounds)
      const added = buildSchedule({players, previousRounds, roundCount: retained === 15 ? 5 : 15 - retained, random: rng(seed)})
      const all = previousRounds.concat(added)
      assert.deepEqual(recoveryViolations(players, all, retained), [], `seed ${seed}`)
      assert.equal(rollingViolations(players, all, retained).length, 0)
      assert.deepEqual(previousRounds, before)
      const m = analyze(players, all)
      assert.ok(m.spread <= 1)
      assert.equal(m.unbalancedSplits, 0)
      if (!retained) {
        assert.ok(Math.max(...m.doubles) <= 2, `concentrated doubles: ${m.doubles}`)
        assert.ok(Math.max(...m.doubles.slice(0,3)) - Math.min(...m.doubles.slice(0,3)) <= 1, `middle-player doubles: ${m.doubles}`)
        assert.ok(m.distinctQuartets >= 5)
        assert.deepEqual(m.highMiddleCoverage.map(ids => ids.length), [3,3])
        assert.equal(m.fallbackRounds, 0)
      }
    }
  })
}

test('nine-player fresh plans and extensions respect recovery without locking groups', () => {
  const players = [...'HHMMMXLLL'].map((level, i) => ({id: i + 1, level}))
  for (let seed = 1; seed <= 12; seed++) {
    let history = []
    for (const roundCount of [15, 5, 5]) {
      history = history.concat(buildSchedule({players, previousRounds: history, roundCount, random: rng(seed)}))
      assert.deepEqual(recoveryViolations(players, history), [])
      assert.equal(rollingViolations(players, history).length, 0)
      const m = analyze(players, history)
      assert.ok(m.spread <= 1)
      assert.ok(m.distinctQuartets >= 5)
    }
  }
})

test('strength refinement preserves fair doubles and real rotation in fallback rosters', () => {
  for (const levels of ['HXXXLLLL','HXXLLLLL','HMMMXXLL']) {
    const roster = [...levels].map((level, i) => ({id: i + 1, level}))
    for (let seed = 1; seed <= 4; seed++) {
      const rounds = buildSchedule({players: roster, roundCount: 15, random: rng(seed)})
      const m = analyze(roster, rounds)
      assert.ok(Math.max(...m.doubles) <= 2, `${levels}, seed ${seed}: doubles ${m.doubles}`)
      assert.ok(m.doubleSpread <= 2)
      assert.ok(m.distinctQuartets >= 6, `${levels}, seed ${seed}: only ${m.distinctQuartets} groups`)
      assert.equal(m.fallbackRounds, 7)
      assert.equal(m.unbalancedSplits, 0)
      assert.deepEqual(recoveryViolations(roster, rounds), [])
      assert.ok(m.spread <= 1)
    }
  }
})

test('an intermediate strict double budget prevents jumping from two directly to uncapped load', () => {
  for (const levels of ['HHMMMMLL','HHMMMMXL','HHHMMXLL']) for (const seed of [1,2]) {
    const roster = [...levels].map((level,i) => ({id:i+1,level}))
    const rounds = buildSchedule({players:roster,roundCount:15,random:rng(seed)})
    const m = analyze(roster,rounds)
    assert.ok(Math.max(...m.doubles) <= 3, `${levels}, seed ${seed}: ${m.doubles}`)
    assert.equal(m.fallbackRounds,0)
    assert.ok(m.highMiddleCoverage.every(partners => partners.length === roster.filter(p=>p.level==='M').length))
    assert.ok(m.distinctQuartets >= 4)
    assert.deepEqual(recoveryViolations(roster,rounds),[])
  }
})

test('fallback rosters remain fair through repeated extensions instead of ending in cooldown traps', () => {
  for (const levels of ['HXXXLLLL','HMMXXLLL','HMMXXXXL','HMMMXXLL','HMMMXXXX','HMMMMXXL']) {
    const players = [...levels].map((level, i) => ({id: i + 1, level}))
    for (let seed = 1; seed <= 4; seed++) {
      let history = buildSchedule({players, roundCount: 15, random: rng(seed)})
      for (let batch = 1; batch <= 4; batch++) {
        const previous = structuredClone(history)
        const added = buildSchedule({players, previousRounds: history, roundCount: 5, random: rng(seed + batch * 31)})
        assert.deepEqual(history, previous)
        history = history.concat(added)
        assert.ok(analyze(players, history).spread <= 1, `${levels}, seed ${seed}, batch ${batch}`)
        assert.deepEqual(recoveryViolations(players, history), [])
      }
    }
  }
})

test('joining a seven-player match starts recovery requirements with the new eight-player doubles', () => {
  for (let seed = 1; seed <= 4; seed++) {
    const original = [...'HHMMMLL'].map((level, i) => ({id: i + 1, level}))
    const previousRounds = buildSchedule({players: original, roundCount: 15, random: rng(seed)})
    const before = structuredClone(previousRounds)
    for (const level of ['H','M','X','L']) for (const roundCount of [5,10,15,20]) {
      const players = original.concat({id: 8, level})
      const added = buildSchedule({players, previousRounds, roundCount, random: rng(seed + 10)})
      assert.equal(added.length, roundCount)
      assert.deepEqual(previousRounds, before)
      assert.deepEqual(recoveryViolations(players, previousRounds.concat(added), 15, 15), [])
      assert.equal(rollingViolations(players, previousRounds.concat(added), 15).length, 0)
      assert.ok(analyze(players, added).maxStreak <= 2)
    }
  }
})
