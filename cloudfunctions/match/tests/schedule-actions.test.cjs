const assert=require('node:assert/strict')
const test=require('node:test')
const fs=require('node:fs')
const path=require('node:path')
const vm=require('node:vm')
const {buildSchedule}=require('../scheduler.cjs')
const {analyze,rng}=require('../../../scripts/audit-scheduler.cjs')
function harness(match, seed=9, options={}) {
  const stored=structuredClone(match)
  const matches={
    doc:()=>({get:async()=>({data:structuredClone(stored)})}),
    where:query=>({limit:()=>({get:async()=>({data:query.inviteCode===stored.inviteCode?[structuredClone(stored)]:[]})}),update:async({data})=>{if(options.beforeUpdate) options.beforeUpdate(stored); if(query.revision!==stored.revision) return {stats:{updated:0}}; Object.assign(stored,data);return {stats:{updated:1}}}})
  }
  const cloud={init:()=>{},database:()=>({collection:()=>matches}),getWXContext:()=>({OPENID:options.openId || 'creator'})}
  const exports={}
  const math=Object.create(Math); math.random=rng(seed)
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../index.js'),'utf8'),{
    require: name=>name==='wx-server-sdk'?cloud:name==='./scheduler.cjs' && options.buildSchedule?{buildSchedule:options.buildSchedule}:require(path.join(__dirname,'..',name)),
    exports,Date,Math:math
  })
  return {call:exports.main,stored}
}
function matchWithSchedule(levels) {
  const players=[...levels].map((level,i)=>({id:i+1,name:`P${i+1}`,level,status:'active'}))
  const rounds=buildSchedule({players,roundCount:15,random:rng(3)}).map((r,i)=>({...r,id:i+1,seq:i+1,status:i===0?'active':'pending',score1:null,score2:null}))
  return {_id:'local',creatorOpenId:'creator',revision:2,players,rounds}
}

test('two per tier: restart, replan around an active ML vs ML and append through the cloud entry', async () => {
  const match = matchWithSchedule('HHGGMMLL')
  Object.assign(match.rounds[0], { p1: 5, p2: 7, p3: 6, p4: 8 })
  match.players.push({ id: 9, name: 'P9', level: 'H', status: 'withdrawn' })
  const { call, stored } = harness(match, 37)
  const players = match.players.slice(0, 8)
  for (const action of ['generateSchedule', 'extendSchedule', 'restartMatch']) {
    const before = structuredClone(stored.rounds)
    await call({ action, matchId: 'local', revision: stored.revision, count: 5 })
    const { rounds } = stored
    if (action === 'generateSchedule') assert.deepEqual(structuredClone(rounds[0]), before[0])
    if (action === 'extendSchedule') assert.deepEqual(structuredClone(rounds.slice(0, 15)), before)
    assert.equal(rounds.length, action === 'extendSchedule' ? 20 : 15)
    assert.equal(rounds.filter(r => r.status === 'active').length, 1)
    const m = analyze(players, rounds)
    assert.equal(m.openingOverlap, 0)
    assert.equal(m.simultaneousDoubleTransitions, 0)
    assert.equal(m.personalRepeatedWindows, 0)
    assert.ok(m.distinctQuartets >= 6 && m.spread <= 1)
    const groups = rounds.map(r => [r.p1,r.p2,r.p3,r.p4].map(id => players[id-1].level).sort().join(''))
    assert.ok(groups.every(s => ['GGHH','LLMM','GHHM','GLLM'].includes(s)))
    if (action !== 'extendSchedule') {
      assert.equal(groups.filter(s => s === 'GGHH').length, 4)
      assert.equal(groups.filter(s => s === 'LLMM').length, 4)
      assert.equal(m.repeatedFixtures, 4)
    }
  }
})

for (const action of ['restartMatch', 'generateSchedule', 'extendSchedule']) {
  test(`${action} keeps the six-player special roster at equal team strength`, async () => {
    const weights = { H: 3, M: 2, L: 1 }
    for (const seed of [1, 7, 239]) {
      const match = matchWithSchedule('HMMMLL'), before = structuredClone(match.rounds)
      const { call, stored } = harness(match, seed)
      await call({ action, matchId: 'local', revision: match.revision, count: 5 })
      const added = action === 'restartMatch' ? stored.rounds : stored.rounds.slice(action === 'extendSchedule' ? 15 : 1)
      for (const round of added) {
        const levels = [round.p1, round.p2, round.p3, round.p4].map(id => stored.players.find(p => p.id === id).level)
        assert.equal(weights[levels[0]] + weights[levels[1]], weights[levels[2]] + weights[levels[3]])
        assert.notEqual(levels.slice().sort().join(''), 'HMMM')
      }
      if (action !== 'restartMatch') assert.deepEqual(structuredClone(stored.rounds.slice(0, action === 'extendSchedule' ? 15 : 1)), before.slice(0, action === 'extendSchedule' ? 15 : 1))
      const report = analyze(stored.players, stored.rounds)
      assert.ok(report.spread <= 1 && report.maxStreak <= 3 && report.maxRest <= 2)
      assert.ok(report.doubleSpread <= (action === 'extendSchedule' ? 2 : 1))
      for (const player of stored.players) {
        let run = 0
        for (const r of stored.rounds) {
          run = [r.p1,r.p2,r.p3,r.p4].includes(player.id) ? run + 1 : 0
          assert.ok(run <= (player.level === 'L' ? 3 : 2))
        }
      }
      const versus = report.middleHighAppearances.sort((a,b) => a-b)
      if (action === 'extendSchedule') assert.ok(versus[2] - versus[0] <= 1)
      else assert.deepEqual(versus, [6,7,7])
      assert.equal(stored.rounds.filter(r => r.status === 'active').length, 1)
    }
  })
}

for (const action of ['generateSchedule', 'extendSchedule']) {
  test(`${action} leaves stored scores and schedule intact when balanced continuation is impossible`, async () => {
    const match = matchWithSchedule('HMMMLL')
    const cycle = [[2,6,4,5], [1,3,2,4], [1,6,3,5]]
    match.rounds = Array.from({ length: 15 }, (_, i) => ({
      id: i + 1, seq: i + 1,
      ...Object.fromEntries(cycle[i % 3].map((id, slot) => [`p${slot + 1}`, id])),
      status: i < 4 ? 'completed' : i === 4 ? 'active' : 'pending',
      score1: i < 4 ? 21 : null, score2: i < 4 ? 17 : null
    }))
    const { call, stored } = harness(match), before = structuredClone(stored)
    await assert.rejects(call({ action, matchId: 'local', revision: match.revision, count: 5 }), /历史赛程.*无法.*实力均衡/)
    assert.deepEqual(stored, before)
  })
}

for (const action of ['restartMatch', 'generateSchedule', 'extendSchedule']) {
  test(`${action} balances the seven-player mixed roster and keeps existing results when applicable`, async () => {
    for (let seed = 1; seed <= 4; seed++) {
      const match = matchWithSchedule('HHMMXLL')
      match.rounds[0] = { ...match.rounds[0], status: 'completed', score1: 21, score2: 18 }
      match.rounds[1].status = 'active'
      const prefix = structuredClone(match.rounds.slice(0, 2))
      const { call, stored } = harness(match, seed)
      await call({ action, matchId: 'local', revision: match.revision, count: 5 })
      const weights = { H: 3, M: 2, X: 1.5, L: 1 }
      const weight = id => weights[stored.players.find(p => p.id === id).level]
      const added = action === 'extendSchedule' ? stored.rounds.slice(15) : action === 'generateSchedule' ? stored.rounds.slice(2) : stored.rounds
      assert.ok(added.every(r => Math.abs(weight(r.p1) + weight(r.p2) - weight(r.p3) - weight(r.p4)) <= 0.5), `seed ${seed}`)
      assert.equal(stored.rounds.filter(r => r.status === 'active').length, 1)
      const m = analyze(stored.players, stored.rounds)
      assert.ok(m.spread <= 1 && m.maxStreak <= 2 && m.maxRest <= 2)
      if (action !== 'restartMatch') assert.deepEqual(structuredClone(stored.rounds.slice(0, 2)), prefix)
    }
  })
}
// Same anonymized cloud revision 140 as tests/scheduler-rolling-workload.test.cjs.
// Player 3 already appears four times in rounds 4-8; retained history is immutable.
function rollingWorkloadMatch(current = 7) {
  const players = [...'MMMXLLHH'].map((level, i) => ({ id: i + 1, name: `P${i + 1}`, level, status: 'active' }))
  const rounds = [[2,8,3,7],[1,5,4,6],[1,8,2,7],[3,6,4,5],[1,7,3,8],
    [2,6,4,5],[1,6,3,5],[2,7,3,8],[1,4,2,5],[3,5,4,6],
    [1,7,2,8],[2,5,4,6],[1,8,3,7],[1,6,4,5],[2,7,3,8]]
    .map(([p1, p2, p3, p4], i) => ({
      p1, p2, p3, p4, id: i + 1, seq: i + 1,
      status: i < current ? 'completed' : i === current ? 'active' : 'pending',
      score1: i < current ? 21 : null, score2: i < current ? 18 : null
    }))
  return { _id: 'local', name: 'Rolling workload', inviteCode: '123456', creatorOpenId: 'creator', revision: 2, players, rounds }
}

for (const scenario of [
  { action: 'restartMatch', current: 7, retained: 0, label: 'resets legacy results and starts a fresh opening' },
  { action: 'generateSchedule', current: null, retained: 0, label: 'creates a fresh opening' },
  { action: 'generateSchedule', current: 0, retained: 1, label: 'preserves the active opening round' },
  { action: 'generateSchedule', current: 4, retained: 5, label: 'preserves four completed rounds and the current round' },
  { action: 'generateSchedule', current: 7, retained: 8, label: 'preserves legacy four-in-five history and the current round' },
  { action: 'extendSchedule', current: 7, retained: 15, label: 'preserves completed, active and pending history' },
  { action: 'extendSchedule', current: 15, retained: 15, label: 'preserves finished history and activates the first added round' }
]) {
  test(`${scenario.action} enforces rolling5 for MMMXLLHH and ${scenario.label}`, async t => {
    for (let seed = 1; seed <= 8; seed++) {
      await t.test(`seed ${seed}`, async () => {
        const { action, current, retained } = scenario
        const match = rollingWorkloadMatch(current)
        if (current === null) match.rounds = []
        const before = structuredClone(match)
        const { call, stored } = harness(match, seed)
        const result = await call({ action, matchId: 'local', revision: 2, roundCount: 15, count: 5 })
        assert.equal(result.ok, true)
        assert.equal(stored.revision, 3)
        assert.equal(result.match.revision, 3)
        assert.equal(stored.rounds.length, action === 'extendSchedule' ? 20 : 15)
        assert.deepEqual(stored.players, before.players)
        assert.equal(stored.inviteCode, before.inviteCode)
        assert.equal(stored.name, before.name)
        assert.deepEqual(structuredClone(stored.rounds.slice(0, retained)), before.rounds.slice(0, retained))

        const firstActive = action === 'restartMatch' || current === null ? 0 : current
        assert.deepEqual(structuredClone(stored.rounds.filter(r => r.status === 'active').map(r => r.id)), [stored.rounds[firstActive].id])
        assert.ok(stored.rounds.slice(firstActive + 1).every(r => r.status === 'pending'))
        assert.deepEqual(structuredClone(result.match.rounds), structuredClone(stored.rounds))

        const added = stored.rounds.slice(retained)
        assert.equal(added.length, action === 'extendSchedule' ? 5 : 15 - retained)
        for (const [i, round] of added.entries()) {
          const participants = [round.p1, round.p2, round.p3, round.p4]
          assert.equal(new Set(participants).size, 4)
          assert.ok(participants.every(id => stored.players.some(p => p.id === id && p.status === 'active')))
          assert.equal(round.seq, retained + i + 1)
          assert.equal(round.score1, null)
          assert.equal(round.score2, null)
        }
        if (action === 'restartMatch') {
          const oldIds = new Set(before.rounds.map(r => r.id))
          assert.ok(stored.rounds.every(r => !oldIds.has(r.id)))
          assert.ok(result.match.ranking.every(p => p.net === 0 && p.wins === 0 && p.games === 0))
        }
        if (retained === 0) {
          const opening = stored.rounds[0]
          const next = stored.rounds[1]
          assert.ok([opening.p1, opening.p2, opening.p3, opening.p4].every(id => ![next.p1, next.p2, next.p3, next.p4].includes(id)))
        }

        // Include boundary windows ending in new rounds; old violations stay untouched.
        assert.deepEqual(require('../../../scripts/audit-scheduler.cjs').recoveryViolations(stored.players, stored.rounds, retained), [])
        for (let end = Math.max(4, retained); end < stored.rounds.length; end++) {
          const window = stored.rounds.slice(end - 4, end + 1)
          for (const player of stored.players) {
            const appearances = window.filter(r => [r.p1, r.p2, r.p3, r.p4].includes(player.id)).length
            assert.ok(appearances <= 3, `${action}, seed ${seed}, player ${player.id}, rounds ${end - 3}-${end + 1}: ${appearances}/5`)
          }
        }
      })
    }
  })
}

test('cloud extension counts all scheduled rounds and preserves the existing pending schedule',async()=>{
  for(const levels of ['MMMMMM','MMMMMMM','HHMMMXLL','HHMMMXLLL']) {
    const match=matchWithSchedule(levels), original=JSON.stringify(match.rounds)
    const {call,stored}=harness(match)
    await call({action:'extendSchedule',matchId:'local',count:5})
    assert.equal(stored.rounds.length,20)
    assert.equal(JSON.stringify(stored.rounds.slice(0,15)),original)
    const m=analyze(stored.players,stored.rounds)
    assert.ok(m.spread<=1,`${levels}: ${m.counts}`)
    assert.ok(m.maxStreak<=2,`${levels}: streak ${m.maxStreak}`)
    assert.ok(m.maxRest<=3,`${levels}: rest ${m.maxRest}`)
  }
})
test('cloud regeneration keeps completed scores and the active round',async()=>{
  const match=matchWithSchedule('HHMMMXLL')
  match.rounds[0]={...match.rounds[0],status:'completed',score1:15,score2:9}
  match.rounds[1].status='active'
  const prefix=JSON.stringify(match.rounds.slice(0,2))
  const {call,stored}=harness(match)
  await call({action:'generateSchedule',matchId:'local',roundCount:15})
  assert.equal(JSON.stringify(stored.rounds.slice(0,2)),prefix)
  assert.equal(stored.revision,3)
  const m=analyze(stored.players,stored.rounds)
  assert.ok(m.spread<=1);assert.ok(m.maxStreak<=2);assert.ok(m.maxRest<=3)
})


for (const action of ['savePlayers', 'generateSchedule', 'extendSchedule']) {
  test(`${action} rejects a supplied stale revision without changing stored data`, async () => {
    const match = matchWithSchedule('MMMMMMMM')
    const { call, stored } = harness(match)
    const before = JSON.stringify(stored)
    await assert.rejects(call({
      action, matchId: 'local', revision: 1, count: 5, roundCount: 15,
      players: match.players.map(player => ({ ...player, name: 'Changed' }))
    }), /\u6570\u636e\u5df2\u88ab\u5176\u4ed6\u4eba\u66f4\u65b0/)
    assert.equal(JSON.stringify(stored), before)
  })
  test(`${action} accepts the current revision and advances it once`, async () => {
    const match = matchWithSchedule('MMMMMMMM')
    const { call, stored } = harness(match)
    const result = await call({ action, matchId: 'local', revision: 2, players: match.players, count: 5 })
    assert.equal(result.ok, true)
    assert.equal(stored.revision, 3)
    assert.equal(result.match.revision, 3)
  })
}

test('roster saves without a revision retain backward compatibility', async () => {
  const match = matchWithSchedule('MMMMMMMM')
  const { call, stored } = harness(match)
  await call({ action: 'savePlayers', matchId: 'local', players: match.players })
  assert.equal(stored.revision, 3)
})


for (const levels of ['MMMMMM', 'MMMMMMM', 'HHMMMXLL', 'HHMMMXLLL']) {
  for (const finished of [false, true]) {
    test(`restart ${levels} (${finished ? 'finished' : 'in progress'}) keeps the invite and roster and clears all results`, async () => {
      const match = matchWithSchedule(levels)
      Object.assign(match, { name: 'Weekly games', inviteCode: '123456' })
      match.rounds.forEach((round, i) => {
        if (finished || i < 3) Object.assign(round, { status: 'completed', score1: 21, score2: 18 })
        else if (i === 3) round.status = 'active'
      })
      const oldIds = new Set(match.rounds.map(r => r.id))
      const { call, stored } = harness(match)
      const result = await call({ action: 'restartMatch', matchId: 'local', revision: 2 })
      assert.equal(result.ok, true)
      assert.equal(stored._id, 'local')
      assert.equal(stored.name, match.name)
      assert.equal(stored.inviteCode, match.inviteCode)
      assert.equal(stored.creatorOpenId, match.creatorOpenId)
      assert.deepEqual(stored.players, match.players)
      assert.equal(stored.revision, 3)
      assert.equal(stored.rounds.length, 15)
      assert.equal(stored.rounds[0].status, 'active')
      assert.ok(stored.rounds.slice(1).every(r => r.status === 'pending'))
      assert.ok(stored.rounds.every((r, i) => r.seq === i + 1 && r.score1 === null && r.score2 === null && !oldIds.has(r.id)))
      assert.ok(result.match.ranking.every(p => p.net === 0 && p.wins === 0 && p.games === 0))
      const m = analyze(stored.players, stored.rounds)
      assert.ok(m.spread <= 1); assert.ok(m.maxStreak <= 2); assert.ok(m.maxRest <= 3)
      const joined = await call({ action: 'joinMatch', inviteCode: '123456' })
      assert.equal(joined.isCreator, true)
      assert.equal(joined.match.id, 'local')
      assert.equal(joined.match.rounds[0].id, stored.rounds[0].id)
    })
  }
}

for (const event of [{ revision: 1 }, {}, { revision: 2, guest: true }]) {
  test(`restart rejects ${event.guest ? 'a non-creator' : event.revision ? 'a stale revision' : 'an omitted revision'}`, async () => {
    const match = matchWithSchedule('MMMMMMMM')
    const { call, stored } = harness(match, 9, { openId: event.guest ? 'guest' : 'creator' })
    const before = JSON.stringify(stored)
    await assert.rejects(call({ action: 'restartMatch', matchId: 'local', ...event }), event.guest ? /仅创建者/ : event.revision ? /数据已被其他人更新/ : /需要最新数据/)
    assert.equal(JSON.stringify(stored), before)
  })
}

test('restart excludes withdrawn players while retaining the roster and their statuses', async () => {
  const match = matchWithSchedule('MMMMMMMM')
  match.players[7].status = 'withdrawn'
  const { call, stored } = harness(match)
  await call({ action: 'restartMatch', matchId: 'local', revision: 2 })
  assert.deepEqual(stored.players, match.players)
  assert.ok(stored.rounds.every(r => ![r.p1,r.p2,r.p3,r.p4].includes(8)))
})

for (const options of [
  { buildSchedule: () => { throw new Error('generation failed') } },
  { buildSchedule: () => [] }
]) {
  test('failed restart generation leaves the old schedule and scores intact', async () => {
    const match = matchWithSchedule('MMMMMMMM')
    const { call, stored } = harness(match, 9, options)
    const before = JSON.stringify(stored)
    await assert.rejects(call({ action: 'restartMatch', matchId: 'local', revision: 2 }), /generation failed|无法生成完整赛程/)
    assert.equal(JSON.stringify(stored), before)
  })
}

test('restart with fewer than four active players leaves the match unchanged', async () => {
  const match = matchWithSchedule('MMMMMMMM')
  match.players.slice(3).forEach(p => { p.status = 'withdrawn' })
  const { call, stored } = harness(match)
  const before = JSON.stringify(stored)
  await assert.rejects(call({ action: 'restartMatch', matchId: 'local', revision: 2 }), /至少需要/)
  assert.equal(JSON.stringify(stored), before)
})

test('a concurrent score write prevents restart from replacing the newer data', async () => {
  const match = matchWithSchedule('MMMMMMMM')
  const { call, stored } = harness(match, 9, { beforeUpdate: current => {
    current.revision++
    current.rounds[0].score1 = 21
  } })
  await assert.rejects(call({ action: 'restartMatch', matchId: 'local', revision: 2 }), /数据已被其他人更新/)
  assert.equal(stored.rounds[0].id, 1)
  assert.equal(stored.rounds[0].score1, 21)
})

test('multiple restarts and extensions never reuse IDs and reject old score submissions', async () => {
  const match = matchWithSchedule('MMMMMMMM')
  const { call, stored } = harness(match)
  const ids = new Set(stored.rounds.map(r => r.id))
  for (let i = 0; i < 2; i++) {
    await call({ action: 'restartMatch', matchId: 'local', revision: stored.revision })
    assert.ok(stored.rounds.every(r => !ids.has(r.id)))
    stored.rounds.forEach(r => ids.add(r.id))
    const before = JSON.stringify(stored)
    await assert.rejects(call({ action: 'saveScore', matchId: 'local', roundId: 1, score1: 21, score2: 18 }), /未找到/)
    assert.equal(JSON.stringify(stored), before)
    await call({ action: 'extendSchedule', matchId: 'local', revision: stored.revision, count: 5 })
    assert.ok(stored.rounds.slice(-5).every(r => !ids.has(r.id)))
    stored.rounds.forEach(r => ids.add(r.id))
  }
})


test('ordinary players can reuse the invite after restart and receive a fresh schedule without levels', async () => {
  const match = matchWithSchedule('HHMMMXLL')
  match.inviteCode = '123456'
  const admin = harness(match)
  await admin.call({ action: 'restartMatch', matchId: 'local', revision: 2 })
  const guest = harness(admin.stored, 9, { openId: 'guest' })
  const result = await guest.call({ action: 'joinMatch', inviteCode: '123456' })
  assert.equal(result.isCreator, false)
  assert.equal(result.match.id, 'local')
  assert.equal(result.match.rounds[0].seq, 1)
  assert.equal(result.match.rounds[0].id, 16)
  assert.ok(result.match.players.every(p => p.level === undefined))
  assert.equal(result.match.inviteCode, undefined)
  assert.ok(result.match.ranking.every(p => p.games === 0))
})

test('cloud extendSchedule uses varied real continuations and retains saved scores', async () => {
  for (const {levels,history} of require('../../../tests/fixtures/extension-history.cjs')) {
    const plans=new Set()
    for (let seed=1;seed<=12;seed++) {
      const match=matchWithSchedule(levels)
      match.rounds=history.map(([p1,p2,p3,p4],i)=>({p1,p2,p3,p4,id:i+1,seq:i+1,status:i<2?'completed':i===2?'active':'pending',score1:i<2?21:null,score2:i<2?18:null}))
      const before=JSON.stringify(match.rounds)
      const {call,stored}=harness(match,seed)
      const result=await call({action:'extendSchedule',matchId:'local',revision:2,count:5})
      assert.equal(result.ok,true)
      assert.equal(stored.revision,3)
      assert.equal(stored.rounds.length,20)
      assert.equal(JSON.stringify(stored.rounds.slice(0,15)),before)
      assert.ok(stored.rounds.slice(15).every((r,i)=>r.id===16+i&&r.seq===16+i&&r.status==='pending'&&r.score1===null&&r.score2===null))
      const key=team=>team.sort((a,b)=>a-b).join(',')
      plans.add(stored.rounds.slice(15).map(r=>[key([r.p1,r.p2]),key([r.p3,r.p4])].sort().join('|')).join(';'))
    }
    assert.ok(plans.size>=3,levels+': '+plans.size+' real continuations')
  }
})


for (const action of ['generateSchedule', 'restartMatch']) {
  test(`removing a scheduled player then ${action} synchronizes rankings for all viewers`, async () => {
    const match = matchWithSchedule('HHMMMXLLM')
    match.inviteCode = '123456'
    const players = match.players.map(player => ({ ...player, status: player.id === 9 ? 'withdrawn' : 'active' }))
    const { call, stored } = harness(match)
    await call({ action: 'savePlayers', matchId: 'local', revision: 2, players })
    const result = await call({ action, matchId: 'local', revision: 3 })
    assert.deepEqual(result.match.ranking.map(p => p.id).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8])
    assert.equal(stored.players.find(p => p.id === 9).status, 'withdrawn')
    assert.ok(stored.rounds.filter(r => r.status === 'pending').every(r => ![r.p1, r.p2, r.p3, r.p4].includes(9)))
    if (action === 'restartMatch') {
      assert.ok(stored.rounds.every(r => ![r.p1, r.p2, r.p3, r.p4].includes(9)))
      assert.ok(result.match.ranking.every(p => p.net === 0 && p.wins === 0 && p.games === 0))
    }
    for (const openId of ['creator', 'guest']) {
      const viewer = harness(stored, 9, { openId })
      for (const query of [{ action: 'getMatch', matchId: 'local' }, { action: 'joinMatch', inviteCode: '123456' }]) {
        const snapshot = (await viewer.call(query)).match
        assert.deepEqual(snapshot.ranking.map(p => p.id).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8])
        assert.equal(snapshot.players.length, 9)
      }
    }
  })
}

test('cloud score corrections and repeated submissions preserve a single current round', async () => {
  const { call, stored } = harness(matchWithSchedule('MMMMMMMM'))
  const score = roundId => call({ action: 'saveScore', matchId: 'local', roundId, score1: 21, score2: 18 })
  await score(1)
  await score(1)
  assert.deepEqual(stored.rounds.filter(r => r.status === 'active').map(r => r.id), [2])
  const before = structuredClone(stored)
  await assert.rejects(score(3), /\u8bf7\u5237\u65b0\u540e\u91cd\u8bd5/)
  assert.deepEqual(stored, before)
  await score(2)
  assert.deepEqual(stored.rounds.filter(r => r.status === 'active').map(r => r.id), [3])
})

test('reading legacy duplicate actives preserves the database and score saving repairs it', async () => {
  const match = matchWithSchedule('MMMMMMMM')
  match.rounds[0].status = 'completed'
  match.rounds[0].score1 = 21
  match.rounds[0].score2 = 18
  match.rounds[1].status = 'active'
  match.rounds[2].status = 'active'
  const { call, stored } = harness(match)
  const before = structuredClone(stored)
  const result = await call({ action: 'getMatch', matchId: 'local' })
  assert.deepEqual(result.match.rounds.filter(r => r.status === 'active').map(r => r.id), [2])
  assert.deepEqual(stored, before)
  await call({ action: 'saveScore', matchId: 'local', roundId: 1, score1: 22, score2: 20 })
  assert.deepEqual(stored.rounds.filter(r => r.status === 'active').map(r => r.id), [2])
  assert.equal(stored.rounds[0].score1, 22)
})

for (const action of ['generateSchedule', 'extendSchedule']) {
  test(`${action} repairs legacy duplicate actives while preserving the current round`, async () => {
    const match = matchWithSchedule('MMMMMMMM')
    match.rounds[1].status = 'active'
    const { call, stored } = harness(match)
    await call({ action, matchId: 'local', revision: match.revision, count: 5 })
    assert.deepEqual(stored.rounds.filter(r => r.status === 'active').map(r => r.id), [1])
    assert.deepEqual(structuredClone(stored.rounds[0]), match.rounds[0])
  })
}

test('concurrent submissions use the revision guard and never activate two rounds', async () => {
  const { call, stored } = harness(matchWithSchedule('MMMMMMMM'))
  const request = { action: 'saveScore', matchId: 'local', roundId: 1, score1: 21, score2: 18 }
  const results = await Promise.allSettled([call(request), call(request)])
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal(results.filter(r => r.status === 'rejected').length, 1)
  assert.deepEqual(stored.rounds.filter(r => r.status === 'active').map(r => r.id), [2])
})
