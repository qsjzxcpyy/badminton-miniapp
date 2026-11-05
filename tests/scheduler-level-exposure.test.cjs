const assert = require('node:assert/strict')
const test = require('node:test')
const { buildSchedule } = require('../cloudfunctions/match/scheduler.cjs')
const { analyze, rng, ids, recoveryViolations, rollingViolations } = require('../scripts/audit-scheduler.cjs')

function exposure(players, rounds) {
  const highs = new Set(players.filter(p => p.level === 'H').map(p => p.id))
  return players.filter(p => p.level === 'M').map(p => rounds.filter(r => {
    const group = ids(r)
    return group.includes(p.id) && group.some(id => highs.has(id))
  }).length)
}

for (const levels of ['MMMMLLHH','HHMMMMLL']) test(`four middles share high-level appearances without increasing double-play load: ${levels}`, () => {
  const players = [...levels].map((level, i) => ({ id: 1791535002454 + i*17539, level }))
  const middleIndices = players.flatMap((p,i)=>p.level==='M'?[i]:[])
  const plans = new Set()
  for (let seed = 1; seed <= 24; seed++) {
    const rounds = buildSchedule({ players, roundCount: 15, random: rng(seed) })
    const loads = exposure(players, rounds), m = analyze(players, rounds)
    const mean = loads.reduce((a,b) => a+b,0) / loads.length
    assert.ok(loads.reduce((sum,c) => sum+(c-mean)**2,0) / loads.length <= 1.5, `seed ${seed}: high-level appearances ${loads}`)
    assert.ok(Math.max(...loads) <= 5)
    // Seed 46 is separately checked against its higher baseline burden.
    assert.ok(m.doubles.reduce((a, b) => a + b, 0) <= 11)
    assert.ok(Math.max(...m.doubles) <= 3)
    const middleDoubles = middleIndices.map(i=>m.doubles[i])
    assert.ok(Math.max(...middleDoubles) - Math.min(...middleDoubles) <= 1)
    assert.ok(m.spread <= 1 && m.maxStreak <= 2)
    assert.equal(m.unbalancedSplits, 0)
    assert.deepEqual(recoveryViolations(players, rounds), [])
    assert.deepEqual(rollingViolations(players, rounds), [])
    const simultaneous = rounds.slice(1).filter((r, i) => ids(r).filter(id => ids(rounds[i]).includes(id)).length >= 2).length
    assert.equal(simultaneous, 0, `seed ${seed}: ${simultaneous} simultaneous double-play transitions`)
    assert.equal(m.fallbackRounds, 0)
    assert.deepEqual(m.highMiddleCoverage.map(partners => partners.length), [4,4])
    assert.equal(m.personalRepeatedWindows, 0)
    plans.add(rounds.map(r=>ids(r).sort((a,b)=>a-b).join(',')).join(';'))
  }
  assert.ok(plans.size >= 8, `only ${plans.size} attendance plans`)
})

test('a lower individual cap cannot hide a larger shared burden and simultaneous doubles', () => {
  const players = [...'MMMMLLHH'].map((level,i) => ({id:i+1,level}))
  const rounds = buildSchedule({players,roundCount:15,random:rng(46)})
  const m = analyze(players,rounds), loads = exposure(players,rounds)
  // The deployed baseline used 12 doubles and four overlap-two transitions.
  assert.ok(m.doubles.reduce((sum,c)=>sum+c,0) < 12)
  assert.ok(Math.max(...m.doubles.slice(0,4))-Math.min(...m.doubles.slice(0,4)) <= 1)
  assert.ok(Math.max(...loads) <= 5)
  assert.ok(rounds.slice(1).every((r,i)=>ids(r).filter(id=>ids(rounds[i]).includes(id)).length <= 1))
  assert.equal(m.fallbackRounds,0)
  assert.deepEqual(m.highMiddleCoverage.map(p=>p.length),[4,4])
})

test('replanning and repeated additions preserve real history and all physical limits for four middles', () => {
  const players = [...'MMMMLLHH'].map((level,i)=>({id:i+1,level}))
  const cloudRevision155 = [[1,8,2,7],[3,6,4,5],[1,7,4,8],[2,6,3,5],[1,7,3,8],
    [2,5,4,6],[1,8,4,7],[2,5,3,6],[1,7,2,8],[3,5,4,6],[1,8,3,7],
    [2,6,4,5],[2,7,4,8],[1,6,3,5],[1,7,3,8]].map(([p1,p2,p3,p4],i)=>({p1,p2,p3,p4,id:i+1,status:i===0?'active':'pending',score1:null,score2:null}))
  for (let seed=1;seed<=4;seed++) {
    for (const retained of [1,4,8,14]) {
      const previousRounds=cloudRevision155.slice(0,retained),before=structuredClone(previousRounds)
      const added=buildSchedule({players,previousRounds,roundCount:15-retained,random:rng(seed*239)})
      assert.deepEqual(previousRounds,before)
      const all=previousRounds.concat(added),m=analyze(players,all)
      assert.ok(m.spread<=1&&m.maxStreak<=2&&m.maxRest<=3)
      assert.equal(m.unbalancedSplits,0)
      assert.deepEqual(recoveryViolations(players,all,retained),[])
      assert.deepEqual(rollingViolations(players,all,retained),[])
    }
    let history=buildSchedule({players,roundCount:15,random:rng(seed)})
    for (let batch=0;batch<2;batch++) {
      const before=structuredClone(history),retained=history.length
      const added=buildSchedule({players,previousRounds:history,roundCount:5,random:rng(seed+31*batch)})
      assert.deepEqual(history,before)
      history=history.concat(added)
      const m=analyze(players,history)
      assert.ok(m.spread<=1&&m.maxStreak<=2&&m.maxRest<=3)
      assert.equal(m.unbalancedSplits,0)
      assert.deepEqual(recoveryViolations(players,history,retained),[])
      assert.deepEqual(rollingViolations(players,history,retained),[])
    }
  }
})
