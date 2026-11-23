function isRecorded(round) {
  return round && (
    round.status === 'completed' ||
    (typeof round.score1 === 'number' && Number.isFinite(round.score1)) ||
    (typeof round.score2 === 'number' && Number.isFinite(round.score2))
  )
}

function sameId(left, right) {
  return left === right
}

function findRound(rounds, roundId) {
  return rounds.find(round => sameId(round.id, roundId))
}

function editableRoundIds(rounds) {
  return rounds.filter(round => !isRecorded(round)).map(round => round.id)
}

function validateRecordedProgress(rounds) {
  if (rounds.some(round => isRecorded(round) && round.status !== 'completed')) {
    throw new Error('比分记录不完整，请先核对该局比分')
  }
}

function validateOrder(rounds, roundIds) {
  validateRecordedProgress(rounds)
  if (!Array.isArray(roundIds)) throw new Error('未记分比赛顺序无效')
  const editable = editableRoundIds(rounds)
  if (roundIds.length !== editable.length) throw new Error('只能调整未记分的小局')
  const expected = new Set(editable)
  const actual = new Set(roundIds)
  if (actual.size !== roundIds.length || roundIds.some(id => !expected.has(id))) {
    throw new Error('只能调整未记分的小局')
  }
}

function normalizeStatuses(rounds) {
  let activeAssigned = false
  return rounds.map(round => {
    if (isRecorded(round)) return { ...round }
    if (!activeAssigned) {
      activeAssigned = true
      return { ...round, status: 'active' }
    }
    return { ...round, status: 'pending' }
  })
}

function reorderRounds(rounds, roundIds) {
  const source = rounds.map(round => ({ ...round }))
  validateOrder(source, roundIds)
  let cursor = 0
  const ordered = roundIds.map(roundId => source.find(round => sameId(round.id, roundId)))
  const result = source.map(round => {
    if (isRecorded(round)) return round
    return { ...ordered[cursor++], seq: round.seq }
  })
  return normalizeStatuses(result)
}

function updateRoundPlayers(rounds, roundId, playerIds, activeIds) {
  if (!Array.isArray(playerIds) || playerIds.length !== 4 ||
      new Set(playerIds.map(id => String(id))).size !== 4) {
    throw new Error('一局比赛必须选择 4 名不同球员')
  }
  const round = findRound(rounds, roundId)
  if (!round) throw new Error('未找到该小局')
  if (isRecorded(round)) throw new Error('已记录比分的小局不能换人')
  validateRecordedProgress(rounds)
  const active = new Set(activeIds || [])
  if (playerIds.some(id => !active.has(id))) throw new Error('只能选择当前正常参赛的球员')
  const updated = rounds.map(item => sameId(item.id, roundId)
    ? { ...item, p1:playerIds[0], p2:playerIds[1], p3:playerIds[2], p4:playerIds[3] }
    : { ...item })
  return normalizeStatuses(updated)
}

module.exports = { isRecorded, editableRoundIds, reorderRounds, updateRoundPlayers }
