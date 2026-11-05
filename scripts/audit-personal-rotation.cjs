const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { performance } = require('node:perf_hooks')
const { analyze, rng, ids, rollingViolations, recoveryViolations } = require('./audit-scheduler.cjs')
const current = require('../cloudfunctions/match/scheduler.cjs')
const before = process.argv[2] ? require(path.resolve(process.argv[2])) : null
const github = process.argv[3] ? require(path.resolve(process.argv[3])) : null
const report = { generatedAt: new Date().toISOString(), profiles: [], comparisons: [], failures: [] }
const outputDir = path.resolve(__dirname, '../docs/verification/2026-11-05-personal-rotation')
fs.mkdirSync(outputDir, { recursive: true })
const groupKey = round => ids(round).sort((a,b) => a-b).join(',')

for (const levels of ['MMMXLLHH','HHMMMXLL','HHMMMXLLL','MMMMMMMM','MMMMMMMMM','HHMMMMLL','HXXXLLLL','HHMMMLL','HHMMLL']) {
  const players = [...levels].map((level, i) => ({ id: i + 1, level }))
  const profile = { levels, seeds: 24, uniquePlans: 0, cases: 0, openingLocks: 0, personalRepeatedWindows: 0,
    maximumDoubles: 0, maximumRest: 0, maxTimeMs: 0, samples: [] }
  const plans = new Set()
  for (let seed = 1; seed <= 24; seed++) {
    const started = performance.now()
    try {
      const rounds = current.buildSchedule({ players, roundCount: 15, random: rng(seed) })
      profile.maxTimeMs = Math.max(profile.maxTimeMs, performance.now() - started)
      const m = analyze(players, rounds)
      assert.equal(rounds.length, 15)
      assert.ok(m.spread <= 1 && m.maxStreak <= 2 && m.maxRest <= (players.length >= 8 ? 3 : 2))
      assert.equal(m.unbalancedSplits, 0)
      if (players.length >= 8) {
        assert.deepEqual(recoveryViolations(players, rounds), [])
        assert.deepEqual(rollingViolations(players, rounds), [])
      }
      if (levels === 'MMMXLLHH' || levels === 'HHMMMXLL') {
        assert.equal(m.personalRepeatedWindows, 0)
        assert.ok(Math.max(...m.doubles) <= 2)
        assert.equal(m.fallbackRounds, 0)
        assert.deepEqual(m.highMiddleCoverage.map(p => p.length), [3,3])
      }
      plans.add(rounds.map(groupKey).join(';'))
      profile.cases++
      profile.openingLocks += m.openingPersonalLocks
      profile.personalRepeatedWindows += m.personalRepeatedWindows
      profile.maximumDoubles = Math.max(profile.maximumDoubles, ...m.doubles)
      profile.maximumRest = Math.max(profile.maximumRest, m.maxRest)
      if (seed <= 2) profile.samples.push({ seed, rounds: rounds.map(ids), metrics: m })
    } catch (error) { report.failures.push({ levels, seed, error: error.message }) }
  }
  profile.uniquePlans = plans.size
  report.profiles.push(profile)
  console.log(JSON.stringify({ levels, cases: profile.cases, uniquePlans: plans.size, openingLocks: profile.openingLocks }))
}

for (const [label, scheduler] of [['before',before],['github',github],['current',current]]) {
  if (!scheduler) continue
  const players = [...'MMMXLLHH'].map((level, i) => ({ id: i + 1, level }))
  const summary = { label, cases: 24, seedsWithOpeningLocks: 0, seedsWithRecoveryViolations: 0,
    seedsWithRollingViolations: 0, maximumDoubles: 0, maximumRest: 0, personalRepeatedWindows: 0, uniquePlans: 0 }
  const plans = new Set()
  for (let seed = 1; seed <= 24; seed++) {
    const rounds = scheduler.buildSchedule({ players, roundCount: 15, random: rng(seed) })
    const m = analyze(players, rounds)
    summary.seedsWithOpeningLocks += Number(m.openingPersonalLocks > 0)
    summary.seedsWithRecoveryViolations += Number(recoveryViolations(players, rounds).length > 0)
    summary.seedsWithRollingViolations += Number(rollingViolations(players, rounds).length > 0)
    summary.maximumDoubles = Math.max(summary.maximumDoubles, ...m.doubles)
    summary.maximumRest = Math.max(summary.maximumRest, m.maxRest)
    summary.personalRepeatedWindows += m.personalRepeatedWindows
    plans.add(rounds.map(groupKey).join(';'))
  }
  summary.uniquePlans = plans.size
  report.comparisons.push(summary)
}
fs.writeFileSync(path.join(outputDir, 'result.json'), JSON.stringify(report, null, 2) + '\n')
console.log(JSON.stringify({ failures: report.failures.length, comparisons: report.comparisons }))
if (report.failures.length) process.exitCode = 1
