const assert = require('node:assert/strict')
const test = require('node:test')
const { buildSchedule } = require('../cloudfunctions/match/scheduler.cjs')
const { analyze, rng, ids } = require('../scripts/audit-scheduler.cjs')
const fixture = require('./fixtures/timeout-eight-player.json')

// Each high appearance consumes a fallback round: with only one H, HMMM is
// forbidden and no strict quartet includes that player. Searching a budget
// below the high player's required appearances cannot possibly succeed.
for (const scenario of ['restart', 'regenerate', 'extend']) {
  test(`${scenario} with one high and four middles avoids exhausting impossible fallback searches`, () => {
    const players = fixture.players.filter(p => p.status === 'active')
    const previousRounds = scenario === 'restart' ? [] : scenario === 'regenerate' ? fixture.rounds.filter(r => r.status !== 'pending') : fixture.rounds
    const roundCount = scenario === 'restart' ? 15 : scenario === 'regenerate' ? 2 : 5
    const before = structuredClone({ players, previousRounds })
    let draws = 0
    const seeded = rng(1)
    // Use a deterministic work limit instead of a flaky wall-clock assertion.
    const random = () => {
      if (++draws > 25000) throw new Error('排赛搜索工作量超限：重复探索不可行的等级兜底预算')
      return seeded()
    }
    const added = buildSchedule({ players, previousRounds, roundCount, random })
    assert.equal(added.length, roundCount)
    assert.deepEqual({ players, previousRounds }, before)
    assert.ok(added.every(r => new Set(ids(r)).size === 4))
    const m = analyze(players, previousRounds.concat(added))
    assert.ok(m.spread <= 1, `counts ${m.counts}`)
    assert.ok(m.maxStreak <= 2 && m.maxRest <= 3 && m.maxRestAfterDouble <= 2)
    assert.equal(m.unbalancedSplits, 0)
    if (!previousRounds.length) assert.equal(m.openingOverlap, 0)
  })
}

test('nine-player fresh schedules bound repeated strict-level searches before balanced fallback', () => {
  for (const levels of ['HHHHHMMML','HHHHHMMMX']) for (const seed of [1,2]) {
    const players = [...levels].map((level,i) => ({id:i+1,level}))
    const seeded = rng(seed)
    let draws = 0
    const rounds = buildSchedule({players, roundCount:15, random:() => {
      if (++draws > 200000) throw new Error('九人严格等级搜索重复耗尽工作预算')
      return seeded()
    }})
    const m = analyze(players,rounds)
    assert.equal(rounds.length,15)
    assert.ok(m.spread <= 1 && m.maxStreak <= 2 && m.maxRest <= 3)
    assert.equal(m.unbalancedSplits,0)
    assert.ok(m.highMiddleCoverage.every(partners => partners.length === 3))
  }
})
