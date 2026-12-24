const test = require('node:test')
const assert = require('node:assert/strict')
const { buildSchedule } = require('../cloudfunctions/match/scheduler.cjs')
const { analyze, rng, ids, recoveryViolations, rollingViolations } = require('../scripts/audit-scheduler.cjs')

const weights = { H: 3, G: 2.5, M: 2, L: 1 }
const roster = levels => [...levels].map((level, i) => ({ id: 200000 + i * 17, level }))
const group = round => ids(round).sort((a, b) => a - b).join(',')

function run(players, seed, previousRounds = [], roundCount = 15 - previousRounds.length) {
  const before = structuredClone(previousRounds)
  const added = buildSchedule({ players, roundCount, previousRounds, random: rng(seed) })
  assert.deepEqual(previousRounds, before)
  assert.equal(added.length, roundCount)
  const rounds = previousRounds.concat(added)
  const metrics = analyze(players, rounds)
  assert.ok(metrics.spread <= 1)
  assert.equal(metrics.openingOverlap, 0)
  assert.ok(metrics.maxStreak <= 2 && metrics.maxRest <= 3 && metrics.maxRestAfterDouble <= 2)
  assert.deepEqual(rollingViolations(players, rounds), [])
  assert.deepEqual(recoveryViolations(players, rounds), [])
  assert.equal(metrics.unbalancedSplits, 0)
  for (const round of added) {
    assert.equal(new Set(ids(round)).size, 4)
    const [a, b, c, d] = ids(round).map(id => weights[players.find(p => p.id === id).level])
    assert.ok(Math.abs(a + b - c - d) <= 0.5)
  }
  return { rounds, metrics }
}

function shapes(players, rounds) {
  const level = new Map(players.map(p => [p.id, p.level]))
  return rounds.map(r => ids(r).map(id => level.get(id)).sort().join(''))
}

function checkRotation({ metrics: m }) {
  assert.equal(m.personalRepeatedWindows, 0)
  assert.equal(m.simultaneousDoubleTransitions, 0)
  assert.ok(Math.max(...m.doubles) <= 2)
  assert.ok(Math.min(...m.opponentCoverage) >= 4)
}

function checkBands(players, plan) {
  const { rounds, metrics } = plan
  const forms = shapes(players, rounds)
  assert.equal(forms.filter(s => s === 'GGHH').length, 4)
  assert.equal(forms.filter(s => s === 'LLMM').length, 4)
  // Only a single M in a high game, or a single G in a low game.
  assert.ok(forms.every(s => ['GGHH', 'LLMM', 'GHHM', 'GLLM'].includes(s)), forms.join(' '))
  checkRotation(plan)
  assert.ok(metrics.distinctQuartets >= 6)
  assert.ok(metrics.maxQuartetRepeat <= 4)
  assert.ok(Math.min(...metrics.partnerCoverage) >= 2)
  // Two balanced splits per core quartet: four repeats are unavoidable.
  assert.equal(metrics.repeatedFixtures, 4)
  const lastPartner = new Map()
  for (const round of rounds) {
    const key = group(round)
    const first = Math.min(...ids(round))
    const [a,b,c,d] = ids(round)
    const partner = new Map([[a,b],[b,a],[c,d],[d,c]]).get(first)
    assert.notEqual(lastPartner.get(key), partner, 'same partners in returning quartet')
    lastPartner.set(key, partner)
  }
}

for (const levels of ['HHGGMMLL', 'MLHGGLHM']) {
  test('two per tier: rotate actual groups across seeds and share doubles: ' + levels, () => {
    const players = roster(levels)
    const plans = new Set()
    for (let i = 1; i <= 8; i++) {
      const plan = run(players, i * 31909)
      checkBands(players, plan)
      plans.add(plan.rounds.map(group).join(';'))
    }
    assert.ok(plans.size >= 6)
  })
}

test('an active HGMM forces HGLL in game two only; later rounds avoid H with L', () => {
  const players = roster('GHGMMLLH')
  const [p1,p2,p3,p4] = [1,4,2,3].map(i => players[i].id)
  const active = { p1,p2,p3,p4, id: 81, status: 'active' }
  for (let seed = 1; seed <= 8; seed++) {
    const plan = run(players, seed, [active])
    const forms = shapes(players, plan.rounds)
    assert.deepEqual(forms.slice(0,2), ['GHMM','GHLL'])
    assert.ok(forms.slice(2).every(s => !s.includes('H') || !s.includes('L')))
    assert.ok(forms.includes('GGHH'))
    assert.equal(plan.metrics.repeatedFixtures, 0)
    checkRotation(plan)
  }
})

test('an active HM vs HM does not justify mixing H and L later', () => {
  const players = roster('GHGMMLLH')
  const [p1,p2,p3,p4] = [1,3,4,7].map(i => players[i].id)
  const active = { p1,p2,p3,p4, id: 81, status: 'active' }
  for (let seed = 1; seed <= 8; seed++) {
    const plan = run(players, seed, [active])
    checkRotation(plan)
    const forms = shapes(players, plan.rounds)
    assert.ok(forms.every(s => !s.includes('H') || !s.includes('L')))
    assert.ok(forms.includes('LLMM') || forms.includes('GGHH'))
  }
})

test('replan after the old active ML vs ML or HG vs HG opening without locking either group', () => {
  const players = roster('HHGGMMLL')
  for (const team of [[4,6,5,7], [0,2,1,3]]) {
    const [p1,p2,p3,p4] = team.map(i => players[i].id)
    const active = { p1,p2,p3,p4, id: 81, status: 'active' }
    const plans = new Set()
    for (let seed = 1; seed <= 8; seed++) {
      const plan = run(players, seed, [active])
      checkBands(players, plan)
      plans.add(plan.rounds.map(group).join(';'))
    }
    assert.ok(plans.size >= 6)
  }
})

test('an old HGLL opener returns to nearby games rather than repeatedly mixing H and L', () => {
  const players = roster('HHGGMMLL')
  const [p1,p2,p3,p4] = [0,6,2,7].map(i => players[i].id)
  const plan = run(players, 197 * 31909, [{ p1,p2,p3,p4, status: 'active' }])
  const added = shapes(players, plan.rounds.slice(1))
  assert.ok(added.filter(s => s.includes('H') && s.includes('L')).length <= 1)
  checkRotation(plan)
})

test('a manually fixed opener keeps the only disjoint second quartet even outside the gap target', () => {
  const players = roster('HHGGMMLL')
  const [p1,p2,p3,p4] = [0,4,2,3].map(i => players[i].id)
  const history = [{ p1,p2,p3,p4, status: 'active' }]
  const next = buildSchedule({ players, previousRounds: history, roundCount: 14, random: rng(51) })
  assert.deepEqual(ids(next[0]).sort(), [1,5,6,7].map(i => players[i].id))
  const metrics = analyze(players, history.concat(next))
  assert.equal(metrics.unbalancedSplits, 0)
  checkRotation({ metrics })
})

test('append to the locked legacy schedule without perpetuating its two fixed groups', () => {
  const players = roster('HHGGMMLL')
  const history = ['4657','0213','4756','0312','4657','0312','4756','0213',
    '4657','0312','4756','0213','4756','1523','0423'].map(s => {
    const [p1,p2,p3,p4] = [...s].map(i => players[i].id)
    return { p1,p2,p3,p4 }
  })
  const plans = new Set()
  for (let seed = 1; seed <= 8; seed++) {
    const { rounds } = run(players, seed, history, 5)
    const groups = rounds.slice(15).map(group)
    assert.ok(new Set(groups).size >= 4)
    plans.add(groups.join(';'))
  }
  assert.ok(plans.size >= 2)
})

test('two per tier: replan and extend across saved results and recovery boundaries', () => {
  const players = roster('GLHMLGMH')
  for (let i = 1; i <= 4; i++) {
    const history = run(players, i).rounds.slice(0, 5)
    history[0] = { ...history[0], status: 'completed', score1: 21, score2: 16 }
    let plan = run(players, i + 10, history)
    assert.equal(plan.metrics.personalRepeatedWindows, 0)
    for (let j = 0; j < 3; j++) {
      plan = run(players, i + j, plan.rounds, 5)
      assert.equal(plan.metrics.personalRepeatedWindows, 0)
      assert.equal(plan.metrics.simultaneousDoubleTransitions, 0)
      assert.ok(shapes(players, plan.rounds).every(s => ['GGHH','LLMM','GHHM','GLLM'].includes(s)))
    }
  }
})
