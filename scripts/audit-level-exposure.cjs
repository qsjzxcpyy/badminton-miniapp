const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const current = require('../cloudfunctions/match/scheduler.cjs')
const before = process.argv[2] ? require(path.resolve(process.argv[2])) : null
const { analyze, rng, ids, rollingViolations, recoveryViolations } = require('./audit-scheduler.cjs')
const dir = path.resolve(__dirname, '../docs/verification/2026-11-05-level-exposure')
fs.mkdirSync(dir, {recursive:true})
const report = {generatedAt:new Date().toISOString(),cases:0,failures:[],profiles:[],maxTimeMs:0}

for (const levels of ['MMMMLLHH','HHMMMMLL','MHLMLHMM']) {
  const players = [...levels].map((level,i)=>({id:1791535002454+i*17539,level}))
  const profile = {levels,cases:0,uniquePlans:0,before:{simultaneous:0,variance:0,maxMiddleHigh:0,totalDoubles:0},after:{simultaneous:0,variance:0,maxMiddleHigh:0,totalDoubles:0},samples:[]}
  const plans = new Set()
  for (let seed=1;seed<=64;seed++) {
    const randomSeed = seed*104729
    try {
      const old = before && analyze(players,before.buildSchedule({players,roundCount:15,random:rng(randomSeed)}))
      const started=Date.now(),rounds=current.buildSchedule({players,roundCount:15,random:rng(randomSeed)})
      const elapsedMs=Date.now()-started,m=analyze(players,rounds)
      report.maxTimeMs=Math.max(report.maxTimeMs,elapsedMs)
      const middleDoubles=players.flatMap((p,i)=>p.level==='M'?[m.doubles[i]]:[])
      assert.equal(m.simultaneousDoubleTransitions,0)
      assert.ok(m.middleHighVariance<=1.5)
      assert.ok(Math.max(...m.middleHighAppearances)<=5)
      assert.ok(Math.max(...middleDoubles)-Math.min(...middleDoubles)<=1)
      assert.ok(Math.max(...m.doubles)<=3)
      if(old)assert.ok(m.totalDoubles<=old.totalDoubles)
      assert.ok(m.spread<=1&&m.maxStreak<=2&&m.maxRest<=3)
      assert.equal(m.fallbackRounds,0)
      assert.equal(m.unbalancedSplits,0)
      assert.equal(m.personalRepeatedWindows,0)
      assert.deepEqual(m.highMiddleCoverage.map(a=>a.length),[4,4])
      assert.deepEqual(recoveryViolations(players,rounds),[])
      assert.deepEqual(rollingViolations(players,rounds),[])
      plans.add(rounds.map(r=>ids(r).sort((a,b)=>a-b).join(',')).join(';'))
      for(const [name,metrics]of [['before',old],['after',m]])if(metrics){
        profile[name].simultaneous+=metrics.simultaneousDoubleTransitions
        profile[name].variance+=metrics.middleHighVariance
        profile[name].totalDoubles+=metrics.totalDoubles
        profile[name].maxMiddleHigh=Math.max(profile[name].maxMiddleHigh,...metrics.middleHighAppearances)
      }
      if(seed<=2)profile.samples.push({seed:randomSeed,elapsedMs,before:old,after:m,rounds})
      profile.cases++
    }catch(error){report.failures.push({levels,seed:randomSeed,error:error.message})}
    report.cases++
  }
  profile.uniquePlans=plans.size
  for(const name of ['before','after'])profile[name].variance/=Math.max(1,profile.cases)
  report.profiles.push(profile)
  console.log(JSON.stringify({levels,cases:profile.cases,uniquePlans:plans.size,failures:report.failures.length}))
}
fs.writeFileSync(path.join(dir,'target-comparison.json'),JSON.stringify(report,null,2)+'\n')
console.log(JSON.stringify({cases:report.cases,failures:report.failures,maxTimeMs:report.maxTimeMs}))
if(report.failures.length)process.exitCode=1
