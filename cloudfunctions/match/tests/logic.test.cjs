const assert = require('node:assert/strict')
const test = require('node:test')
const { publicSnapshot, calculateRanking, validateScore } = require('../logic.js')

test('public snapshots hide player levels', () => {
  const snapshot = publicSnapshot({ _id: 'm1', name: '羽毛球友谊赛', players: [{ id: 1, name: '小明', level: 'H', status: 'active' }], rounds: [] }, false)
  assert.deepEqual(snapshot.players, [{ id: 1, name: '小明', status: 'active' }])
})

test('ranking uses net score from completed rounds', () => {
  const ranking = calculateRanking(
    [{ id: 1, name: '甲' }, { id: 2, name: '乙' }, { id: 3, name: '丙' }, { id: 4, name: '丁' }],
    [{ p1: 1, p2: 2, p3: 3, p4: 4, score1: 15, score2: 7, status: 'completed' }]
  )
  assert.equal(ranking[0].id, 1)
  assert.equal(ranking[0].net, 8)
  assert.equal(ranking[2].net, -8)
})

test('scores accept any non-negative integer and reject negatives', () => {
  assert.equal(validateScore(0, 999), true)
  assert.equal(validateScore(-1, 0), false)
  assert.equal(validateScore(1.5, 0), false)
})

test('score corrections replace the result used by rankings', () => {
  const { applyScore } = require('../logic.js')
  const match = { players:[{id:1,name:'甲'},{id:2,name:'乙'},{id:3,name:'丙'},{id:4,name:'丁'}], rounds:[{id:1,p1:1,p2:2,p3:3,p4:4,score1:15,score2:7,status:'completed'}] }
  applyScore(match, 1, 9, 12)
  const ranking = calculateRanking(match.players, match.rounds)
  assert.equal(ranking.find(player => player.id === 1).net, -3)
  assert.equal(ranking.find(player => player.id === 3).net, 3)
})

test('only the creator identity can administer a match', () => {
  const { requireCreator } = require('../logic.js')
  assert.doesNotThrow(() => requireCreator({ creatorOpenId:'creator' }, 'creator'))
  assert.throws(() => requireCreator({ creatorOpenId:'creator' }, 'another-user'), /仅创建者/)
})


test('ranking removes withdrawn players even if old rounds still reference them', () => {
  const players = [
    { id: 1, name: 'Removed', status: 'withdrawn' },
    { id: 2, name: 'A', status: 'active' },
    { id: 3, name: 'B' },
    { id: 4, name: 'C', status: 'active' }
  ]
  const rounds = [{ id: 1, p1: 1, p2: 2, p3: 3, p4: 4, score1: 21, score2: 18, status: 'completed' }]
  const before = JSON.stringify({ players, rounds })
  assert.deepEqual(calculateRanking(players, rounds), [
    { id: 2, name: 'A', net: 3, wins: 1, games: 1 },
    { id: 3, name: 'B', net: -3, wins: 0, games: 1 },
    { id: 4, name: 'C', net: -3, wins: 0, games: 1 }
  ])
  assert.equal(JSON.stringify({ players, rounds }), before)
  players[0].status = 'active'
  assert.deepEqual(calculateRanking(players, rounds).find(p => p.id === 1),
    { id: 1, name: 'Removed', net: 3, wins: 1, games: 1 })
})

test('creator and participant snapshots exclude removed players from zero-game rankings', () => {
  const match = { id: 'roster', players: [
    { id: 1, name: 'A', level: 'M', status: 'active' },
    { id: 2, name: 'Removed', level: 'H', status: 'withdrawn' }
  ], rounds: [] }
  for (const isCreator of [true, false]) {
    const snapshot = publicSnapshot(match, isCreator)
    assert.deepEqual(snapshot.ranking.map(p => p.id), [1])
    assert.equal(snapshot.players.length, 2)
  }
})

function progressMatch(statuses) {
  return { rounds: statuses.map((status, index) => ({
    id: index + 1, seq: index + 1, status,
    score1: status === 'completed' ? 21 : null,
    score2: status === 'completed' ? 18 : null
  })) }
}

test('correcting history never starts another round', () => {
  const { applyScore } = require('../logic.js')
  const match = progressMatch(['completed', 'active', 'pending', 'pending'])
  applyScore(match, 1, 22, 20)
  assert.deepEqual(match.rounds.map(r => r.status), ['completed', 'active', 'pending', 'pending'])
  assert.equal(match.rounds[0].score1, 22)
})

test('repeated submissions advance exactly once and finishing the last round leaves none active', () => {
  const { applyScore } = require('../logic.js')
  const match = progressMatch(['active', 'pending', 'pending'])
  applyScore(match, 1, 21, 18)
  applyScore(match, 1, 21, 18)
  assert.deepEqual(match.rounds.map(r => r.status), ['completed', 'active', 'pending'])
  applyScore(match, 2, 0, 21)
  assert.deepEqual(match.rounds.map(r => r.status), ['completed', 'completed', 'active'])
  applyScore(match, 3, 21, 19)
  assert.equal(match.rounds.filter(r => r.status === 'active').length, 0)
})

test('snapshots recover duplicate active rounds without changing stored rounds or scores', () => {
  const match = progressMatch(['completed', 'active', 'active', 'pending'])
  const before = structuredClone(match)
  for (const creator of [true, false]) {
    const snapshot = publicSnapshot(match, creator)
    assert.deepEqual(snapshot.rounds.map(r => r.status), ['completed', 'active', 'pending', 'pending'])
    assert.deepEqual(snapshot.rounds.map(r => [r.score1, r.score2]), before.rounds.map(r => [r.score1, r.score2]))
  }
  assert.deepEqual(match, before)
})

test('scoring recovers duplicate active state and rejects skipping the current round atomically', () => {
  const { applyScore } = require('../logic.js')
  const match = progressMatch(['completed', 'active', 'active', 'pending'])
  const before = structuredClone(match)
  assert.throws(() => applyScore(match, 3, 21, 18), /\u8bf7\u5237\u65b0\u540e\u91cd\u8bd5/)
  assert.deepEqual(match, before)
  applyScore(match, 2, 21, 18)
  assert.deepEqual(match.rounds.map(r => r.status), ['completed', 'completed', 'active', 'pending'])
})

test('snapshots keep the first unfinished round active across repeated reads', () => {
  const match = progressMatch(['completed', 'pending', 'active'])
  for (let i = 0; i < 3; i++) {
    assert.deepEqual(publicSnapshot(match).rounds.map(r => r.status), ['completed', 'active', 'pending'])
  }
  assert.deepEqual(publicSnapshot(progressMatch([])).rounds, [])
  assert.deepEqual(publicSnapshot(progressMatch(['completed'])).rounds.map(r => r.status), ['completed'])
})
