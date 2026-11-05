const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { decorateMatch, filterRounds } = require('../miniprogram/pages/index/view-model')
const players = ['示例球员甲', '示例球员乙', '示例球员丙', '示例球员丁', '球员K', '球员L', '长名字测试球友', '球员M']
  .map((name, i) => ({id:i + 1, name, level:'M', status:i === 7 ? 'withdrawn' : 'active'}))
const snapshot = () => ({id:'local', revision:1, name:'周末球局', players:structuredClone(players), ranking:[], rounds:[
  {id:1, seq:1, p1:1, p2:2, p3:3, p4:4, score1:21, score2:18, status:'completed'},
  {id:2, seq:2, p1:5, p2:6, p3:1, p4:2, score1:null, score2:null, status:'active'},
  {id:3, seq:3, p1:1, p2:3, p3:4, p4:7, score1:null, score2:null, status:'pending'}
]})
function pageFor(wx = {}) {
  let page
  const directory = path.resolve(__dirname, '../miniprogram/pages/index')
  vm.runInNewContext(fs.readFileSync(path.join(directory, 'index.js'), 'utf8'), {
    Page: definition => { page = definition }, wx,
    require: request => require(path.resolve(directory, request))
  })
  page.setData = (patch, callback) => { Object.assign(page.data, patch); if (callback) callback() }
  page.applySnapshot(snapshot())
  return page
}
const event = dataset => ({currentTarget:{dataset}})

test('court projection lists individuals, next-round readiness and the actual bench', () => {
  const view = decorateMatch(snapshot())
  assert.deepEqual(view.currentRound.team1Players.map(p => p.name), ['球员K', '球员L'])
  assert.deepEqual(view.nextRound.team1Players.map(p => p.readiness), ['继续上场', '准备上场'])
  assert.deepEqual(view.restingPlayers.map(p => p.id), [3, 4, 7])
  assert.ok(view.restingPlayers.every(p => p.upNext))
  assert.equal(view.playerCount, 7)
  assert.equal(view.progressPercent, 33)
  assert.equal(view.remainingMinutes, 24)
  assert.equal(view.rounds[0].winner, 'A')
  assert.equal(view.rounds[1].winner, '')
})

test('unfinished empty matches and finished matches have different states', () => {
  const empty = decorateMatch({...snapshot(), rounds:[]})
  assert.equal(empty.isFinished, false)
  assert.equal(empty.progressPercent, 0)
  assert.equal(empty.remainingMinutes, 0)
  const finished = decorateMatch({...snapshot(), rounds:[snapshot().rounds[0]]})
  assert.equal(finished.isFinished, true)
  assert.equal(finished.progressPercent, 100)
})

test('a tied completed match does not show either side as the winner', () => {
  const match = snapshot()
  match.rounds[0].score2 = 21
  assert.equal(decorateMatch(match).rounds[0].winner, '')
})

test('player and status filters combine and preserve historical withdrawn appearances', () => {
  const rounds = snapshot().rounds
  assert.deepEqual(filterRounds(rounds, 'pending', '1').map(r => r.id), [3])
  assert.deepEqual(filterRounds(rounds, 'completed', '7'), [])
  assert.equal(filterRounds(rounds, 'all', '').length, 3)
  const historical = {...snapshot(), rounds:[{...rounds[0], p1:8}]}
  assert.ok(decorateMatch(historical).schedulePlayers.some(p => p.id === 8))
})

test('tapping a name opens that player schedule and preserves the selection on refresh', () => {
  const page = pageFor()
  page.focusPlayer(event({id:7}))
  assert.equal(page.data.screen, 'schedule')
  assert.equal(page.data.selectedPlayerName, '长名字测试球友')
  assert.equal(page.data.filteredRoundCount, 1)
  page.chooseFilter(event({filter:'completed'}))
  assert.equal(page.data.filteredRoundCount, 0)
  page.applySnapshot({...snapshot(), revision:2})
  assert.equal(String(page.data.selectedPlayerId), '7')
  assert.equal(page.data.filteredRoundCount, 0)
  page.choosePlayer(event({id:''}))
  assert.equal(page.data.filteredRoundCount, 1)
})

test('a removed selected player clears the filter rather than leaving an empty hidden selection', () => {
  const page = pageFor()
  page.focusPlayer(event({id:7}))
  const changed = snapshot()
  changed.players = changed.players.filter(p => p.id !== 7)
  changed.rounds = changed.rounds.filter(r => ![r.p1, r.p2, r.p3, r.p4].includes(7))
  changed.revision = 2
  page.applySnapshot(changed)
  assert.equal(page.data.selectedPlayerId, '')
  assert.equal(page.data.selectedPlayerName, '')
  assert.equal(page.data.filteredRoundCount, 2)
})

test('score steppers preserve drafts across polling, clamp at zero and never submit', () => {
  const page = pageFor()
  page.call = () => { throw new Error('A score stepper must not call the cloud') }
  page.adjustScore(event({field:'score1', delta:1}))
  assert.equal(page.data.score1, '1')
  page.applySnapshot({...snapshot(), revision:2})
  assert.equal(page.data.score1, '1')
  page.adjustScore(event({field:'score1', delta:-1}))
  page.adjustScore(event({field:'score1', delta:-1}))
  assert.equal(page.data.score1, '0')
  page.adjustScore(event({field:'editScore1', delta:1}))
  assert.equal(page.data.editScore1, '')
  page.onInput({...event({field:'score2'}), detail:{value:'21'}})
  page.adjustScore(event({field:'score2', delta:1}))
  assert.equal(page.data.score2, '22')
})

test('opening a personal schedule and switching tabs reset scroll while preserving scores', () => {
  const scrolls = []
  const page = pageFor({pageScrollTo:options => scrolls.push(options)})
  page.onInput({...event({field:'score1'}), detail:{value:'21'}})
  page.focusPlayer(event({id:7}))
  assert.deepEqual(scrolls.map(s => s.scrollTop), [0])
  page.switchScreen(event({screen:'match'}))
  assert.deepEqual(scrolls.map(s => s.scrollTop), [0,0])
  assert.equal(page.data.score1, '21')
  assert.equal(page.data.screen, 'match')
})

test('repeated score confirmation while saving submits once and releases loading afterward', async () => {
  const page = pageFor()
  let finish
  let calls = 0
  page.call = () => { calls++; return new Promise(resolve => {finish = resolve}) }
  page.onInput({...event({field:'score1'}), detail:{value:'21'}})
  page.onInput({...event({field:'score2'}), detail:{value:'18'}})
  const saving = page.submitScore()
  assert.equal(page.data.scoreSaving, true)
  page.submitScore()
  assert.equal(calls, 1)
  finish({ok:true, match:{...snapshot(), revision:2}})
  await saving
  assert.equal(page.data.scoreSaving, false)
})

test('creator can enter management and return to match while keeping score drafts', () => {
  const page = pageFor()
  let refreshes = 0
  page.refresh = () => { refreshes++ }
  page.setData({isCreator:true, screen:'match', score1:'21', score2:'18'})
  page.switchScreen(event({screen:'admin'}))
  assert.equal(page.data.screen, 'admin')
  assert.equal(refreshes, 1)
  page.switchScreen(event({screen:'match'}))
  assert.equal(page.data.screen, 'match')
  assert.equal(page.data.score1, '21')
  assert.equal(page.data.score2, '18')
})

test('participant cannot navigate into creator management', () => {
  const page = pageFor()
  page.setData({isCreator:false, screen:'match'})
  page.refresh = () => assert.fail('participant must not refresh management')
  page.switchScreen(event({screen:'admin'}))
  assert.equal(page.data.screen, 'match')
})
