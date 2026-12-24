const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')

// Exercise the real cloud entry point; only the SDK/database boundary is local.
function harness(options = {}) {
  const stored = {
    _id: 'local', creatorOpenId: 'creator', revision: 2, name: 'Local match', inviteCode: '123456',
    players: Array.from({ length: 5 }, (_, i) => ({ id: i + 1, name: `P${i + 1}`, level: 'M', status: 'active' })),
    rounds: [
      { id: 1, seq: 1, p1: 1, p2: 2, p3: 3, p4: 4, status: 'completed', score1: 21, score2: 18 },
      { id: 2, seq: 2, p1: 1, p2: 2, p3: 3, p4: 4, status: 'active', score1: null, score2: null }
    ]
  }
  let defaultRoster
  const created = []
  const matches = {
    doc: () => ({ get: async () => ({ data: structuredClone(stored) }) }),
    where: query => ({
      limit: () => ({ get: async () => ({ data: query.inviteCode === stored.inviteCode ? [structuredClone(stored)] : [] }) }),
      update: async ({ data }) => {
        if (options.beforeUpdate) options.beforeUpdate(stored)
        if (query._id !== stored._id || query.revision !== stored.revision) return { stats: { updated: 0 } }
        Object.assign(stored, structuredClone(data))
        return { stats: { updated: 1 } }
      }
    }),
    add: async ({ data }) => { created.push(structuredClone(data)); return { _id: 'new-match' } }
  }
  const rosters = {
    where: () => ({ limit: () => ({ get: async () => ({ data: defaultRoster ? [{ _id: 'roster', ...structuredClone(defaultRoster) }] : [] }) }) }),
    add: async ({ data }) => { defaultRoster = structuredClone(data); return { _id: 'roster' } }
  }
  const cloud = { init() {}, getWXContext: () => ({ OPENID: 'creator' }), database: () => ({ collection: name => name === 'matches' ? matches : rosters }) }
  const exports = {}, directory = path.resolve(__dirname, '..')
  vm.runInNewContext(fs.readFileSync(path.join(directory, 'index.js'), 'utf8'), {
    exports, Date, Math,
    require: name => name === 'wx-server-sdk' ? cloud : require(path.resolve(directory, name))
  })
  return { stored, created, call: event => exports.main({ matchId: 'local', ...event }) }
}

test('a delayed score correction with a stale supplied revision cannot replace accepted scores', async () => {
  const { call, stored } = harness()
  await call({ action: 'saveScore', revision: 2, roundId: 1, score1: 22, score2: 20 })
  const before = structuredClone(stored)
  await assert.rejects(call({ action: 'saveScore', revision: 2, roundId: 1, score1: 21, score2: 18 }), /数据已被其他人更新/)
  assert.deepEqual(stored, before)
})

test('score writes with the current revision and legacy writes without a revision remain supported', async () => {
  const { call, stored } = harness()
  await call({ action: 'saveScore', revision: 2, roundId: 1, score1: 22, score2: 20 })
  assert.equal(stored.revision, 3)
  await call({ action: 'saveScore', roundId: 1, score1: 23, score2: 20 })
  assert.equal(stored.revision, 4)
  assert.equal(stored.rounds[0].score1, 23)
  assert.equal(stored.rounds[1].status, 'active')
})

const completedBaseline = { id: 1, status: 'completed', score1: 21, score2: 18, p1: 1, p2: 2, p3: 3, p4: 4 }
const activeBaseline = { id: 2, status: 'active', score1: null, score2: null, p1: 1, p2: 2, p3: 3, p4: 4 }

test('a target score baseline allows unrelated roster and other-round updates', async () => {
  const { call, stored } = harness()
  await call({ action: 'savePlayers', revision: 2, players: stored.players.map(p => ({ ...p, name: 'Renamed ' + p.id })) })
  await call({ action: 'saveScore', roundId: 1, score1: 22, score2: 20 })
  await call({ action: 'saveScore', scoreBaseline: activeBaseline, roundId: 2, score1: 15, score2: 12 })
  assert.equal(stored.revision, 5)
  assert.equal(stored.players[0].name, 'Renamed 1')
  assert.equal(stored.rounds[0].score1, 22)
  assert.equal(stored.rounds[1].score1, 15)
})

for (const patch of [{ score1: 22 }, { score2: 19 }, { status: 'active' }, { p1: 5 }, { p2: 5 }, { p3: 5 }, { p4: 5 }]) {
  test(`a stale target baseline rejects ${JSON.stringify(patch)} without a write`, async () => {
    const { call, stored } = harness()
    Object.assign(stored.rounds[0], patch)
    stored.revision++
    const before = structuredClone(stored)
    await assert.rejects(call({ action: 'saveScore', scoreBaseline: completedBaseline, roundId: 1, score1: 30, score2: 20 }), /核对/)
    assert.deepEqual(stored, before)
  })
}

for (const baseline of [null, {}, [], { ...completedBaseline, id: 2 }, { ...completedBaseline, score1: '21' }]) {
  test(`a malformed or wrong-target baseline cannot bypass conflict checks: ${JSON.stringify(baseline)}`, async () => {
    const { call, stored } = harness()
    const before = structuredClone(stored)
    await assert.rejects(call({ action: 'saveScore', scoreBaseline: baseline, roundId: 1, score1: 30, score2: 20 }), /核对/)
    assert.deepEqual(stored, before)
  })
}

test('an explicit stale match revision is still rejected even with a matching target baseline', async () => {
  const { call, stored } = harness()
  const before = structuredClone(stored)
  await assert.rejects(call({ action: 'saveScore', revision: 1, scoreBaseline: completedBaseline, roundId: 1, score1: 30, score2: 20 }), /数据已被其他人更新/)
  assert.deepEqual(stored, before)
})

test('two simultaneous valid target baselines remain protected by the match CAS', async () => {
  const { call, stored } = harness()
  const outcomes = await Promise.allSettled([
    call({ action: 'saveScore', scoreBaseline: activeBaseline, roundId: 2, score1: 21, score2: 18 }),
    call({ action: 'saveScore', scoreBaseline: activeBaseline, roundId: 2, score1: 22, score2: 20 })
  ])
  assert.equal(outcomes.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal(outcomes.filter(r => r.status === 'rejected').length, 1)
  assert.equal(stored.revision, 3)
  assert.equal(stored.rounds[1].status, 'completed')
})

test('a concurrent roster write after baseline validation still prevents an obsolete full-round update', async () => {
  const { call, stored } = harness({ beforeUpdate: match => { match.revision++; match.players[0].name = 'Concurrent name' } })
  await assert.rejects(call({ action: 'saveScore', scoreBaseline: activeBaseline, roundId: 2, score1: 21, score2: 18 }), /数据已被其他人更新/)
  assert.equal(stored.players[0].name, 'Concurrent name')
  assert.equal(stored.rounds[1].status, 'active')
})

for (const id of [1, 5]) {
  test(`an existing ${id === 1 ? 'scheduled' : 'unscheduled'} player's blank name rejects the whole roster save`, async () => {
    const { call, stored } = harness()
    const before = structuredClone(stored)
    const players = stored.players.map(p => ({ ...p, name: p.id === id ? ' \t ' : 'Changed' }))
    await assert.rejects(call({ action: 'savePlayers', revision: 2, players }), /球员姓名不能为空/)
    assert.deepEqual(stored, before)
  })
}

test('upper-middle players survive roster edits, default roster and match creation', async () => {
  const { call, stored } = harness()
  const players = [...stored.players, { id: 6, name: 'P6', level: 'G' }]
  players[0].level = 'G'
  await call({ action: 'savePlayers', revision: 2, players })
  assert.deepEqual(stored.players.map(p => p.level), [...'GMMMMG'])
  await call({ action: 'saveDefaultRoster', players: stored.players })
  const next = await call({ action: 'createMatch', name: 'Next match', inviteCode: '654321' })
  assert.deepEqual(Array.from(next.match.players, p => p.level), [...'GMMMMG'])
})

for (const level of [undefined, null, '', 'invalid']) {
  test(`an existing player's invalid level ${String(level)} rejects the whole roster save`, async () => {
    const { call, stored } = harness()
    const before = structuredClone(stored)
    const players = stored.players.map(p => ({ ...p, level: p.id === 1 ? level : p.level }))
    await assert.rejects(call({ action: 'savePlayers', revision: 2, players }), /球员 ID 必须唯一，等级必须为高、次高、中、次中或低/)
    assert.deepEqual(stored, before)
  })
}

test('blank new placeholder rows are ignored while valid new names are trimmed and saved', async () => {
  const { call, stored } = harness()
  await call({ action: 'savePlayers', revision: 2, players: [
    ...stored.players,
    { id: 6, name: ' \t ', level: 'M' },
    { id: 7, name: ' New player ', level: 'M' },
    { name: '', level: 'M' }
  ] })
  assert.deepEqual(stored.players.map(p => p.id), [1, 2, 3, 4, 5, 7])
  assert.equal(stored.players[5].name, 'New player')
})

test('explicit roster deletion and withdrawal still preserve their existing behavior', async () => {
  const { call, stored } = harness()
  const rounds = structuredClone(stored.rounds)
  await call({ action: 'savePlayers', revision: 2, players: stored.players.filter(p => p.id !== 5).map(p => ({ ...p, status: p.id === 1 ? 'withdrawn' : 'active' })) })
  assert.equal(stored.players.some(p => p.id === 5), false)
  assert.equal(stored.players.find(p => p.id === 1).name, 'P1')
  assert.equal(stored.players.find(p => p.id === 1).status, 'withdrawn')
  assert.deepEqual(stored.rounds, rounds)
})

test('saving a default roster with an unused blank row still seeds creation with valid players only', async () => {
  const { call, stored, created } = harness()
  await call({ action: 'saveDefaultRoster', players: [...stored.players, { id: 6, name: ' ', level: 'M' }] })
  const result = await call({ action: 'createMatch', name: 'Next match', inviteCode: '654321' })
  assert.equal(result.ok, true)
  assert.equal(result.match.revision, 0)
  assert.equal(result.match.players.length, 5)
  assert.equal(created[0].players.some(p => !p.name.trim()), false)
  assert.equal(stored.revision, 2)
})
