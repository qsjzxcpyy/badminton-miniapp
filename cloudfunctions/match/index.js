const cloud = require('wx-server-sdk')
const { buildSchedule } = require('./scheduler.cjs')
const { publicSnapshot, requireCreator, applyScore, normalizeRoundProgress } = require('./logic.js')
const { reorderRounds, updateRoundPlayers } = require('./schedule-edit.js')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const matches = db.collection('matches')
const LEVELS = ['H', 'G', 'M', 'X', 'L']

function fail(message) { throw new Error(message) }
function now() { return new Date() }
async function getMatch(matchId) {
  if (!matchId) fail('缺少比赛编号')
  const result = await matches.doc(matchId).get()
  return result.data
}
async function getByInvite(inviteCode) {
  if (!/^\d{6}$/.test(String(inviteCode || ''))) fail('请输入 6 位邀请码')
  const result = await matches.where({ inviteCode: String(inviteCode) }).limit(1).get()
  if (!result.data.length) fail('未找到该比赛')
  return result.data[0]
}
function revisionOf(match) { return Number.isInteger(match.revision) ? match.revision : 0 }
function validateRevision(match, event) {
  if (event.revision !== undefined && event.revision !== revisionOf(match)) fail('数据已被其他人更新，请刷新后重试')
}
async function updateWithRevision(match, revision, patch) {
  const result = await matches.where({ _id: match._id, revision }).update({ data: { ...patch, revision: revision + 1, updatedAt: now() } })
  if (!result.stats || result.stats.updated !== 1) fail('数据已被其他人更新，请刷新后重试')
}
function activePlayers(match) { return (match.players || []).filter(player => (player.status || 'active') === 'active') }

exports.main = async (event = {}) => {
  const { OPENID: openId } = cloud.getWXContext()
  const action = event.action

  if (action === 'createMatch') {
    const name = String(event.name || '').trim()
    const inviteCode = String(event.inviteCode || '').trim()
    if (!name) fail('请输入比赛名称')
    if (!/^\d{6}$/.test(inviteCode)) fail('邀请码必须是 6 位数字')
    const existing = await matches.where({ inviteCode }).limit(1).get()
    if (existing.data.length) fail('邀请码已被使用，请更换一个')
    const rosterResult = await db.collection('rosters').where({ ownerOpenId: openId }).limit(1).get()
    const defaultPlayers = rosterResult.data.length && Array.isArray(rosterResult.data[0].players) ? rosterResult.data[0].players : []
    const result = await matches.add({ data: {
      name, inviteCode, creatorOpenId: openId, revision: 0, players: defaultPlayers, rounds: [], createdAt: now(), updatedAt: now()
    } })
    const match = { _id: result._id, name, inviteCode, creatorOpenId: openId, revision: 0, players: defaultPlayers, rounds: [] }
    return { ok: true, isCreator: true, match: publicSnapshot(match, true) }
  }

  let match = event.matchId ? await getMatch(event.matchId) : await getByInvite(event.inviteCode)
  match.rounds = normalizeRoundProgress(match.rounds || [])
  const isCreator = match.creatorOpenId === openId

  if (action === 'getMatch' || action === 'joinMatch') return { ok: true, isCreator, match: publicSnapshot(match, isCreator) }

  if (action === 'savePlayers') {
    requireCreator(match, openId)
    validateRevision(match, event)
    const players = Array.isArray(event.players) ? event.players.map(player => ({
      id: player.id, name: String(player.name || '').trim(), level: player.level, status: player.status || 'active'
    })) : []
    const existingIds = new Set((match.players || []).map(player => player.id))
    if (players.some(player => existingIds.has(player.id) && !player.name)) fail('球员姓名不能为空')
    if (players.some(player => existingIds.has(player.id) && !LEVELS.includes(player.level))) fail('球员 ID 必须唯一，等级必须为高、次高、中、次中或低')
    // Unused new rows may be blank; existing identities require explicit removal.
    const savedPlayers = players.filter(player => player.name && LEVELS.includes(player.level))
    if (savedPlayers.some(player => !Number.isFinite(player.id))) fail('球员编号无效')
    await updateWithRevision(match, revisionOf(match), { players: savedPlayers })
    match.players = savedPlayers
    match.revision = revisionOf(match) + 1
    return { ok: true, isCreator: true, match: publicSnapshot(match, true) }
  }

  if (action === 'saveDefaultRoster') {
    requireCreator(match, openId)
    const players = Array.isArray(event.players) ? event.players.map(player => ({ id: player.id, name: String(player.name || '').trim(), level: player.level, status: 'active' })).filter(player => player.name && LEVELS.includes(player.level)) : []
    const rosterCollection = db.collection('rosters')
    const existing = await rosterCollection.where({ ownerOpenId: openId }).limit(1).get()
    if (existing.data.length) await rosterCollection.doc(existing.data[0]._id).update({ data: { players, updatedAt: now() } })
    else await rosterCollection.add({ data: { ownerOpenId: openId, players, createdAt: now(), updatedAt: now() } })
    return { ok: true, isCreator: true, match: publicSnapshot(match, true) }
  }
  if (action === 'generateSchedule') {
    requireCreator(match, openId)
    validateRevision(match, event)
    const players = activePlayers(match)
    if (players.length < 4) fail('至少需要 4 名正常球员')
    const currentRounds = Array.isArray(match.rounds) ? match.rounds.map(round => ({ ...round })) : []
    const pending = currentRounds.filter(round => round.status === 'pending')
    const rounds = currentRounds.length ? currentRounds : Array.from({ length: Number(event.roundCount) || 15 }, (_, index) => ({ id: index + 1, seq: index + 1, status: 'pending', score1: null, score2: null }))
    const pendingRounds = rounds.filter(round => round.status === 'pending')
    if (!pendingRounds.length) fail('没有待生成的赛程')
    const previousRounds = rounds.filter(round => round.status === 'completed' || round.status === 'active')
    const generated = buildSchedule({ players, roundCount: pendingRounds.length, previousRounds, random: Math.random })
    if (generated.length !== pendingRounds.length) fail('当前人员组合无法生成合法赛程')
    pendingRounds.forEach((round, index) => Object.assign(round, generated[index], { score1: null, score2: null }))
    if (!rounds.some(round => round.status === 'active')) rounds.find(round => round.status === 'pending').status = 'active'
    await updateWithRevision(match, revisionOf(match), { rounds })
    match.rounds = rounds
    match.revision = revisionOf(match) + 1
    return { ok: true, isCreator: true, match: publicSnapshot(match, true) }
  }

  if (action === 'restartMatch') {
    requireCreator(match, openId)
    if (event.revision === undefined) fail('重新开始比赛需要最新数据，请刷新后重试')
    validateRevision(match, event)
    const players = activePlayers(match)
    if (players.length < 4) fail('至少需要 4 名正常球员')
    // Generate everything before replacing the match, so failure preserves results.
    const generated = buildSchedule({ players, roundCount: 15, random: Math.random })
    if (generated.length !== 15) fail('当前人员组合无法生成完整赛程')
    // Display sequence restarts at 1; internal IDs must never accept old scores.
    const nextId = Math.max(0, ...(match.rounds || []).map(round => Number(round.id) || 0)) + 1
    const rounds = generated.map((round, index) => ({
      ...round, id: nextId + index, seq: index + 1,
      status: index === 0 ? 'active' : 'pending', score1: null, score2: null
    }))
    await updateWithRevision(match, revisionOf(match), { rounds })
    match.rounds = rounds
    match.revision = revisionOf(match) + 1
    return { ok: true, isCreator: true, match: publicSnapshot(match, true) }
  }

  if (action === 'extendSchedule') {
    requireCreator(match, openId)
    validateRevision(match, event)
    const players = activePlayers(match)
    if (players.length < 4) fail('至少需要 4 名正常球员')
    const rounds = Array.isArray(match.rounds) ? match.rounds.map(round => ({ ...round })) : []
    const count = Math.max(1, Math.min(20, Number(event.count) || 5))
    const nextId = Math.max(0, ...rounds.map(round => Number(round.id) || 0)) + 1
    const nextSeq = Math.max(0, ...rounds.map(round => Number(round.seq) || 0)) + 1
    const newRounds = Array.from({ length: count }, (_, index) => ({ id: nextId + index, seq: nextSeq + index, status: 'pending', score1: null, score2: null }))
    // Appended rounds follow the entire fixed schedule, including pending rounds.
    const previousRounds = rounds
    const generated = buildSchedule({ players, roundCount: count, previousRounds, random: Math.random })
    if (generated.length !== count) fail('当前人员组合无法追加合法赛程')
    newRounds.forEach((round, index) => Object.assign(round, generated[index]))
    rounds.push(...newRounds)
    if (!rounds.some(round => round.status === 'active')) rounds.find(round => round.status === 'pending').status = 'active'
    await updateWithRevision(match, revisionOf(match), { rounds })
    match.rounds = rounds
    match.revision = revisionOf(match) + 1
    return { ok: true, isCreator: true, match: publicSnapshot(match, true) }
  }
  if (action === 'saveScore') {
    validateRevision(match, event)
    if (event.scoreBaseline !== undefined) {
      const round = match.rounds.find(round => round.id === event.roundId)
      const baseline = event.scoreBaseline
      const fields = ['id', 'status', 'score1', 'score2', 'p1', 'p2', 'p3', 'p4']
      if (!round || !baseline || typeof baseline !== 'object' || Array.isArray(baseline) ||
        fields.some(field => !Object.prototype.hasOwnProperty.call(baseline, field) ||
          baseline[field] !== (field === 'score1' || field === 'score2' ? round[field] ?? null : round[field]))) {
        fail('该局数据已变更，请核对后重新填写比分')
      }
    }
    const revision = revisionOf(match)
    applyScore(match, event.roundId, Number(event.score1), Number(event.score2))
    await updateWithRevision(match, revision, { rounds: match.rounds })
    match.revision = revision + 1
    return { ok: true, isCreator, match: publicSnapshot(match, isCreator) }
  }

  if (action === 'reorderRounds') {
    if (event.revision === undefined) fail('调整赛程需要最新数据，请刷新后重试')
    validateRevision(match, event)
    const rounds = reorderRounds(match.rounds || [], event.roundIds)
    await updateWithRevision(match, revisionOf(match), { rounds })
    match.rounds = rounds
    match.revision = revisionOf(match) + 1
    return { ok: true, isCreator, match: publicSnapshot(match, isCreator) }
  }

  if (action === 'updateRoundPlayers') {
    if (event.revision === undefined) fail('调整比赛需要最新数据，请刷新后重试')
    validateRevision(match, event)
    const rounds = updateRoundPlayers(match.rounds || [], event.roundId, event.playerIds, activePlayers(match).map(player => player.id))
    await updateWithRevision(match, revisionOf(match), { rounds })
    match.rounds = rounds
    match.revision = revisionOf(match) + 1
    return { ok: true, isCreator, match: publicSnapshot(match, isCreator) }
  }

  fail('不支持的操作')
}






