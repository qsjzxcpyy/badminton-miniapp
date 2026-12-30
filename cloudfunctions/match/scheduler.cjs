// One scheduler for the web preview and the packaged WeChat cloud function.
const LEVEL_WEIGHT = { H: 3, G: 2.5, M: 2, X: 1.5, L: 1 }

function combinations(items, size) {
  const result = []
  function visit(start, chosen) {
    if (chosen.length === size) { result.push([...chosen]); return }
    for (let i = start; i <= items.length - size + chosen.length; i++) {
      chosen.push(items[i]); visit(i + 1, chosen); chosen.pop()
    }
  }
  visit(0, [])
  return result
}

function isLegalGroup(ids, players) {
  if (ids.length !== 4 || new Set(ids).size !== 4) return false
  const levels = ids.map(id => players.find(p => p.id === id)?.level)
  if (levels.some(level => LEVEL_WEIGHT[level] === undefined)) return false
  if (levels.includes('H') && (levels.includes('X') || levels.includes('L'))) return false
  // Mirror H/X across M: a 1.5-point G/L gap also needs the fallback pool.
  if (levels.includes('G') && levels.includes('L')) return false
  if (levels.filter(l => l === 'H').length === 1 && levels.filter(l => l === 'M').length === 3) return false
  return !(levels.filter(l => l === 'M').length === 1 && levels.filter(l => l === 'L').length === 3)
}

// Compute achievable participation under the same rest/streak rules as search.
// A late joiner's historical deficit cannot be recovered in a short extension.
function participationBounds(rounds, streak, rest, lastRun, limit, restLimit, memo, recent = 0, recentLength = 0, rolling = false, recovery = 0) {
  if (!rounds) return [0, 0]
  const key = [rounds, streak, rest, lastRun, recent, recentLength, recovery].join(',')
  if (memo.has(key)) return memo.get(key)
  let minimum = Infinity, maximum = -Infinity
  for (const playing of [false, true]) {
    if (rolling && recentLength === 4 && bitCount[recent] + Number(playing) > 3) continue
    if (playing && recovery > 0) continue
    const nextStreak = playing ? streak + 1 : 0
    const nextRest = playing ? 0 : rest + 1
    const nextRun = playing ? lastRun : streak || lastRun
    if (nextStreak > limit || nextRest > restLimit || (nextRest >= 3 && nextRun >= 2)) continue
    const [low, high] = participationBounds(rounds - 1, nextStreak, nextRest, nextRun, limit, restLimit, memo,
      rolling ? ((recent << 1) | Number(playing)) & 15 : 0, rolling ? Math.min(4, recentLength + 1) : 0, rolling,
      rolling ? playing ? Number(nextStreak >= 2) * 2 : Math.max(0, recovery - 1) : 0)
    minimum = Math.min(minimum, Number(playing) + low)
    maximum = Math.max(maximum, Number(playing) + high)
  }
  const result = [minimum, maximum]
  memo.set(key, result)
  return result
}

const bitCount = Array.from({ length: 16 }, (_, mask) => mask.toString(2).replace(/0/g, '').length)

function quotaBounds(counts, rounds, participation) {
  const total = counts.reduce((sum, count) => sum + count, 0) + rounds * 4
  const minimum = counts.map((count, i) => count + participation[i][0])
  const maximum = counts.map((count, i) => count + participation[i][1])
  if (minimum.reduce((s,c) => s+c,0) > total || maximum.reduce((s,c) => s+c,0) < total) return null
  const atFloor = floor => counts.map((_, i) => Math.min(maximum[i], Math.max(minimum[i], floor)))
  let floor = Math.min(...counts)
  while (floor < Math.max(...maximum) && atFloor(floor + 1).reduce((s,c) => s+c,0) <= total) floor++
  const lower = atFloor(floor)
  const extra = total - lower.reduce((sum, count) => sum + count, 0)
  // Leave the extra slots flexible: assigning them to specific IDs can make
  // an otherwise feasible level rotation impossible (e.g. two highs together).
  const upper = atFloor(floor + Number(extra > 0))
  return { lower, upper }
}

function compare(left, right) {
  for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return left[i] - right[i]
  return 0
}

function buildSchedule({ players, roundCount, random = Math.random, previousRounds = [] }) {
  players = players.filter(p => p.status !== 'withdrawn')
  const n = players.length
  if (n < 4 || !Number.isInteger(roundCount) || roundCount <= 0) return []
  if (new Set(players.map(p => p.id)).size !== n || players.some(p => LEVEL_WEIGHT[p.level] === undefined)) {
    throw new Error('球员 ID 必须唯一，等级必须为高、次高、中、次中或低')
  }
  const balancedSix = n === 6 && players.filter(p => p.level === 'H').length === 1
    && players.filter(p => p.level === 'M').length === 3 && players.filter(p => p.level === 'L').length === 2
  const indexFor = new Map(players.map((p, i) => [p.id, i]))
  const indices = players.map((_, i) => i)
  const limit = n >= 6 ? 2 : n === 5 ? 4 : Infinity
  const restLimit = n >= 8 ? 3 : 2
  // With eight or more players, four appearances in any five rounds are
  // avoidable. Apply the same hard rule to fresh plans and retained history.
  // Six players necessarily exceed this load; keep their existing rules.
  const rolling = n >= 8
  const initialRecent = previousRounds.slice(-4).map(r => new Set([r.p1,r.p2,r.p3,r.p4].map(id => indexFor.get(id))))
  const recentMasks = indices.map(i => initialRecent.reduce((mask, set) => (mask << 1) | Number(set.has(i)), 0))
  const matrixSize = n * n
  const pairIndex = (a, b) => Math.min(a, b) * n + Math.max(a, b)
  const groups = combinations(indices, 4).map((ids, index) => {
    const splits = [[ids[0],ids[1],ids[2],ids[3]], [ids[0],ids[2],ids[1],ids[3]], [ids[0],ids[3],ids[1],ids[2]]]
    const balance = split => Math.abs(LEVEL_WEIGHT[players[split[0]].level] + LEVEL_WEIGHT[players[split[1]].level]
      - LEVEL_WEIGHT[players[split[2]].level] - LEVEL_WEIGHT[players[split[3]].level])
    const gap = Math.min(...splits.map(balance))
    return { ids, index, set: new Set(ids), legal: isLegalGroup(ids.map(i => players[i].id), players), gap,
      splits: splits.filter(split => balance(split) === gap),
      pairs: combinations(ids, 2).map(([a,b]) => pairIndex(a,b)) }
  })
  const groupForKey = new Map(groups.map(g => [g.ids.join(','), g.index]))
  const initial = {
    counts: Array(n).fill(0), streaks: Array(n).fill(0), rests: Array(n).fill(0), lastRuns: Array(n).fill(0), doubles: Array(n).fill(0),
    partners: Array(matrixSize).fill(0), opponents: Array(matrixSize).fill(0), coPlayers: Array(matrixSize).fill(0),
    quartets: Array(groups.length).fill(0), personalGroups: indices.map(() => []), highGames: Array(n).fill(0), fixtures: new Map(), previous: new Set(), rounds: []
  }
  const fixtureKey = split => [split.slice(0,2).sort((a,b) => a-b).join(','), split.slice(2).sort((a,b) => a-b).join(',')].sort().join('|')
  function record(state, split, group, delta) {
    const personalKey = split.filter(i => i !== undefined).slice().sort((a,b) => a-b).join(',')
    const hasHigh = split.some(j => j !== undefined && players[j].level === 'H')
    for (const i of split) if (i !== undefined) {
      if (delta > 0) state.personalGroups[i].push(personalKey)
      else state.personalGroups[i].pop()
      if (hasHigh) state.highGames[i] += delta
    }
    if (group) { state.quartets[group.index] += delta; for (const pair of group.pairs) state.coPlayers[pair] += delta }
    for (const [a,b] of [[split[0],split[1]], [split[2],split[3]]]) {
      if (a !== undefined && b !== undefined) state.partners[pairIndex(a,b)] += delta
    }
    for (const a of split.slice(0,2)) for (const b of split.slice(2)) {
      if (a !== undefined && b !== undefined) state.opponents[pairIndex(a,b)] += delta
    }
    const key = fixtureKey(split.filter(i => i !== undefined))
    state.fixtures.set(key, (state.fixtures.get(key) || 0) + delta)
  }
  for (const round of previousRounds) {
    const split = [round.p1,round.p2,round.p3,round.p4].map(id => indexFor.get(id))
    const selected = new Set(split.filter(i => i !== undefined))
    for (const i of indices) {
      if (selected.has(i)) { initial.counts[i]++; if (initial.streaks[i]) initial.doubles[i]++; initial.streaks[i]++; initial.rests[i] = 0 }
      else { if (initial.streaks[i]) initial.lastRuns[i] = initial.streaks[i]; initial.streaks[i] = 0; initial.rests[i]++ }
    }
    const group = groups[groupForKey.get([...selected].sort((a,b) => a-b).join(','))]
    record(initial, split, group, 1)
    initial.previous = selected
  }
  // Players absent from every historical round have just joined; their waiting
  // clock starts now, while their zero game count still receives catch-up priority.
  for (const i of indices) if (!initial.counts[i]) initial.rests[i] = 0
  // When a seventh-player match gains an eighth player, its last doubles
  // were governed by the small-roster rules. Start the new recovery rule
  // with newly scheduled doubles; do not retroactively make that boundary
  // impossible. Counts, streaks and waiting clocks still include all history.
  const oldRosterSize = new Set(previousRounds.slice(-4).flatMap(r => [r.p1,r.p2,r.p3,r.p4])).size
  const smallRosterBoundary = previousRounds.length >= 4 && oldRosterSize < 8
  initial.recoveries = indices.map(i => rolling && !smallRosterBoundary
    ? initial.streaks[i] >= 2 ? 2 : initial.rests[i] === 1 && initial.lastRuns[i] >= 2 ? 1 : 0 : 0)
  const continuation = previousRounds.length > 0
  const teamJitter = continuation ? 8 : 0.2
  const toRounds = rounds => rounds.map(split => ({ p1: players[split[0]].id, p2: players[split[1]].id, p3: players[split[2]].id, p4: players[split[3]].id }))

  // At exactly HMMMLL, all equal-strength games contain two middles.
  // A strict two-game streak limit forces the same six players to appear
  // twice per three games, locking the three quartets and the 5/5/10 split.
  // Search the nine balanced quartets with a small budget for changing cycle.
  function rotateSix() {
    const high = indices.find(i => players[i].level === 'H')
    const middle = indices.filter(i => players[i].level === 'M')
    const pool = groups.filter(g => g.gap === 0)
    const fixed = previousRounds.length, total = fixed + roundCount
    const min = Math.floor(total * 4 / n), max = Math.ceil(total * 4 / n)
    const exposure = middle.map(i => initial.opponents[pairIndex(i, high)])
    const counts = [...initial.counts], doubles = [...initial.doubles]
    const quartets = [...initial.quartets], path = [], triples = []
    const history = []
    // Changed rosters or incompatible manual lineups use the original search.
    for (const round of previousRounds) {
      const split = [round.p1,round.p2,round.p3,round.p4].map(id => indexFor.get(id))
      const group = groups[groupForKey.get([...split].sort((a,b) => a-b).join(','))]
      if (!group || group.gap || !group.splits.some(s => fixtureKey(s) === fixtureKey(split))) return
      history.push(group)
    }
    for (let i = Math.max(2, fixed - 14); i < fixed; i++) {
      for (const p of history[i].ids) {
        if (history[i-1].set.has(p) && history[i-2].set.has(p)) triples.push({ p, i })
      }
    }
    // Count retained triples too. A five-game addition can introduce at most
    // one more. The same player cannot get another within fifteen games.
    const cap = total === 15 ? 2 : triples.length + (roundCount <= 5 ? 1 : 2)
    function countOpponents(group, totals, delta) {
      if (group.set.has(high)) middle.forEach((p,j) => { if (group.set.has(p)) totals[j] += delta })
    }
    // Break ties by projecting a five-game addition with the last rest
    // cycle unchanged. It needs no extra triples from either low player.
    function nextSpread() {
      if (total !== 15) return 0
      const cycle = history.concat(path).slice(-3)
      const projected = [...exposure]
      for (let i = 0; i < 5; i++) countOpponents(cycle[i % 3], projected, 1)
      return Math.max(...projected) - Math.min(...projected)
    }
    let bestPlan, bestRank
    function search(i, streaks, previous) {
      if (i === total) {
        if (Math.max(...doubles) - Math.min(...doubles) > 1) return
        const spread = Math.max(...exposure) - Math.min(...exposure)
        const rank = [Math.max(0, spread - 1), triples.length,
          nextSpread(), Math.max(...quartets),
          quartets.reduce((sum,c) => sum + c*c, 0), random()]
        if (!bestPlan || compare(rank, bestRank) < 0) { bestPlan = path.slice(); bestRank = rank }
        return
      }
      for (const group of pool) {
        // Exactly two carry over, so both resting players always return.
        if (group.ids.filter(p => previous.has(p)).length > 2) continue
        if (indices.some(p => {
          const count = counts[p] + Number(group.set.has(p))
          return count > max || count + total - i - 1 < min
        })) continue
        const next = indices.map(p => group.set.has(p) ? streaks[p] + 1 : 0)
        // Only low players may take a third game, including across history.
        if (next.some((run,p) => run > (players[p].level === 'L' ? 3 : 2))) continue
        const third = next.indexOf(3)
        if (third >= 0) {
          if (next.lastIndexOf(3) !== third || triples.length >= cap) continue
          if (triples.length >= 2 && i - triples[triples.length-2].i < 10) continue
          if (triples.some(t => t.p === third && i - t.i < 15)) continue
          triples.push({ p: third, i })
        }
        for (const p of group.ids) { counts[p]++; if (streaks[p]) doubles[p]++ }
        countOpponents(group, exposure, 1)
        quartets[group.index]++
        path.push(group)
        search(i + 1, next, group.set)
        path.pop()
        quartets[group.index]--
        countOpponents(group, exposure, -1)
        for (const p of group.ids) { counts[p]--; if (streaks[p]) doubles[p]-- }
        if (third >= 0) triples.pop()
      }
    }
    search(fixed, initial.streaks, initial.previous)
    return bestPlan
  }

  if (balancedSix && roundCount <= 15 && previousRounds.length + roundCount >= 15) {
    const plan = rotateSix()
    if (plan) return toRounds(plan.map(group => {
      const { split } = teamChoice(group, initial)
      record(initial, split, group, 1)
      return split
    }))
  }

  const participationMemo = new Map()
  const participation = indices.map(i => participationBounds(roundCount, initial.streaks[i], initial.rests[i],
    initial.lastRuns[i], limit, restLimit, participationMemo, rolling ? recentMasks[i] : 0, rolling ? initialRecent.length : 0, rolling, initial.recoveries[i]))
  const quotas = quotaBounds(initial.counts, roundCount, participation)
  if (!quotas) throw new Error('当前历史赛程无法同时满足局数与休息约束，请增加场次或重新生成未打赛程')
  const { lower, upper } = quotas
  const initialTotal = initial.counts.reduce((sum, count) => sum + count, 0)
  const preferred = groups.filter(g => g.legal)
  // This roster needs H+L vs M+M as a balanced fallback. Opponent diversity
  // must not admit H+M vs M+M (or H+L vs M+L), even when extending history.
  const fallback = balancedSix ? groups.filter(g => g.gap === 0) : groups
  // Short continuations need exploration among similarly scored candidates;
  // sub-unit jitter cannot cross the historical partner/quartet penalties.
  const groupJitter = continuation ? 48 : 0.5

  // Necessary subset capacity bounds reject impossible strict-level quotas
  // before search, rather than silently starving players of a rare level.
  function capacityBounds(pool) {
    const bounds = []
    // Exhaustive subset pruning is only needed for the supported small rosters.
    if (n > 12) return bounds
    for (let mask = 1; mask < 2 ** n; mask++) {
      const subset = indices.filter(i => mask & (2 ** i))
      const max = Math.max(0, ...pool.map(g => g.ids.filter(i => mask & (2 ** i)).length))
      const demand = subset.reduce((sum, i) => sum + Math.max(0, lower[i] - initial.counts[i]), 0)
      if (demand > max * roundCount) return null
      if (max < Math.min(4, subset.length) && demand >= max * roundCount * 0.8) bounds.push({ subset, max })
    }
    return bounds
  }

  function teamChoice(group, state, fourTiers) {
    let chosen, best = Infinity
    // The same four may have to return. Alternate balanced pairings even
    // across a replan, without treating reversed court sides as a change.
    let lastFixture
    if (fourTiers && group.splits.length === 2 && state.quartets[group.index]) {
      lastFixture = group.lastFixture
      for (let i = state.rounds.length - 1; i >= 0; i--) {
        if (state.rounds[i].every(id => group.set.has(id))) {
          lastFixture = fixtureKey(state.rounds[i])
          break
        }
      }
    }
    for (const split of group.splits) {
      if (lastFixture && fixtureKey(split) === lastFixture) continue
      const partnerCounts = [state.partners[pairIndex(split[0],split[1])], state.partners[pairIndex(split[2],split[3])]]
      let highMiddle = 0
      for (const [a,b] of [[split[0],split[1]], [split[2],split[3]]]) {
        if ([players[a].level, players[b].level].sort().join('') === 'HM') highMiddle += state.partners[pairIndex(a,b)] === 0 ? -8 : state.partners[pairIndex(a,b)]
      }
      const opponents = split.slice(0,2).reduce((sum,a) => sum + split.slice(2).reduce((s,b) => s + state.opponents[pairIndex(a,b)], 0), 0)
      const cost = partnerCounts.reduce((sum, count) => sum + count * 4, 0) + highMiddle + opponents * 0.25
        + (state.fixtures.get(fixtureKey(split)) || 0) * (fourTiers ? 20 : 8) + random() * teamJitter
      if (cost < best) { best = cost; chosen = split }
    }
    return { split: chosen, cost: best }
  }

  const extensionMemo = new Map()
  // Bounded estimate of continuation flexibility, not a count of proven
  // solutions: an exhausted branch contributes one uncertain possibility.
  function extensionScore(state, recent, fourTiers) {
    // For the four-tier rotation, check two balanced five-round additions
    // with one overlap and close teams, not a return to identical rest masks.
    const cyclic = !fourTiers && n === 8 && recent.length === 4
    const horizon = cyclic || fourTiers ? 10 : 5
    const total = initialTotal + (roundCount + horizon) * 4
    const floor = Math.floor(total / n), ceiling = Math.ceil(total / n)
    const masks = indices.map(i => recent.reduce((mask, set) => (mask << 1) | Number(set.has(i)), 0))
    const goalKey = cyclic ? [state.counts.map(c => c - floor), masks].join(';') : fourTiers ? 'fourTiers' : ''
    let nodes = 0
    function visit(counts, streaks, rests, lastRuns, recoveries, masks, previous, remaining) {
      if (!remaining) return Number(cyclic
        ? counts.every((count, i) => count === state.counts[i] + 5 && masks[i] === recentMasksAtStart[i])
        : counts.every(count => count >= floor && count <= ceiling))
      // A bounded lookahead is only a rejection screen: on exhaustion keep
      // the candidate, rather than mistaking an incomplete search for proof.
      if (++nodes > 500) return 1
      const key = [goalKey, remaining, counts.map(c => c - floor), streaks, rests, lastRuns, recoveries, masks].join(';')
      if (extensionMemo.has(key)) return extensionMemo.get(key)
      if (horizon === 10 && remaining === 5) {
        const midpoint = initialTotal + (roundCount + 5) * 4
        if (counts.some(c => c < Math.floor(midpoint / n) || c > Math.ceil(midpoint / n))) { extensionMemo.set(key, 0); return 0 }
      }
      let minimum = 0, maximum = 0
      for (const i of indices) {
        const [low, high] = participationBounds(remaining, streaks[i], rests[i], lastRuns[i], limit, restLimit, participationMemo, masks[i], 4, rolling, recoveries[i])
        const targetLow = cyclic ? state.counts[i] + 5 : floor, targetHigh = cyclic ? targetLow : ceiling
        const nextLow = Math.max(targetLow, counts[i] + low), nextHigh = Math.min(targetHigh, counts[i] + high)
        if (nextLow > nextHigh) { extensionMemo.set(key, 0); return 0 }
        minimum += nextLow; maximum += nextHigh
      }
      if (minimum > total || maximum < total) { extensionMemo.set(key, 0); return 0 }
      let choices = 0
      for (const group of groups) {
        if (fourTiers && group.gap > 0.5) continue
        if (group.ids.filter(i => previous.has(i)).length > (fourTiers ? 1 : 2)) continue
        const nextCounts = [], nextStreaks = [], nextRests = [], nextRuns = [], nextRecoveries = [], nextMasks = []
        let valid = true
        for (const i of indices) {
          const playing = group.set.has(i), run = streaks[i] || lastRuns[i]
          const count = counts[i] + Number(playing), streak = playing ? streaks[i] + 1 : 0, rest = playing ? 0 : rests[i] + 1
          if (count > (cyclic ? state.counts[i] + 5 : ceiling) || streak > limit || rest > restLimit || (rest >= 3 && run >= 2)
            || (playing && recoveries[i] > 0) || bitCount[masks[i]] + Number(playing) > 3) { valid = false; break }
          nextCounts.push(count); nextStreaks.push(streak); nextRests.push(rest)
          nextRuns.push(playing ? lastRuns[i] : run); nextMasks.push(((masks[i] << 1) | Number(playing)) & 15)
          nextRecoveries.push(playing ? Number(streak >= 2) * 2 : Math.max(0, recoveries[i] - 1))
        }
        if (valid) choices += visit(nextCounts, nextStreaks, nextRests, nextRuns, nextRecoveries, nextMasks, group.set, remaining - 1)
        if (fourTiers && choices) break
        if (choices >= 8) { extensionMemo.set(key, 8); return 8 }
      }
      extensionMemo.set(key, choices)
      return choices
    }
    const recentMasksAtStart = masks
    return visit(state.counts, state.streaks, state.rests, state.lastRuns, state.recoveries, masks, state.previous, horizon)
  }

  function attempt(pool, bounds, nodeLimit, prioritizeRest, balanceDoubles = false, fallbackBudget = Infinity, doubleCaps = null, diversify = false, rotation = null) {
    // A player excluded from every strict quartet must spend one fallback
    // round per required appearance. Reject impossible budgets before DFS.
    if (fallbackBudget < Infinity && indices.some(i => lower[i] - initial.counts[i] > fallbackBudget
      && !pool.some(group => group.legal && group.set.has(i)))) return false
    const fourTiers = rotation?.fourTiers
    const recent = [...initialRecent]
    const state = {
      ...initial,
      counts: [...initial.counts], streaks: [...initial.streaks], rests: [...initial.rests], lastRuns: [...initial.lastRuns], doubles: [...initial.doubles],
      recoveries: [...initial.recoveries],
      partners: [...initial.partners], opponents: [...initial.opponents], coPlayers: [...initial.coPlayers],
      personalGroups: initial.personalGroups.map(history => [...history]),
      highGames: [...initial.highGames],
      quartets: [...initial.quartets], fixtures: new Map(initial.fixtures), rounds: [], fallbackCount: 0
    }
    let nodes = 0
    function visit(step) {
      if (step === roundCount) {
        if (rotation?.preferBands && !rotation.preferBands.some(g => state.quartets[g.index])) return false
        if (!state.counts.every((count,i) => count >= lower[i] && count <= upper[i])) return false
        if (rotation && !fourTiers) {
          const loads = rotation.members.map(i => state.highGames[i])
          const mean = loads.reduce((sum,c) => sum+c,0) / loads.length
          if (loads.reduce((sum,c) => sum+(c-mean)**2,0) / loads.length > rotation.variance) return false
          const doubles = rotation.members.map(i => state.doubles[i])
          if (Math.max(...doubles) - Math.min(...doubles) > rotation.doubleSpread) return false
          let missing = 0
          for (const a of indices) if (players[a].level === 'H') for (const b of rotation.members) if (!state.partners[pairIndex(a,b)]) missing++
          if (missing > rotation.missingHM) return false
        }
        if (rolling && Math.max(...state.counts) - Math.min(...state.counts) <= 1) {
          // Do not finish a balanced plan in a cooldown that makes the next
          // ordinary five-round extension necessarily unbalanced.
          state.extensionScore = extensionScore(state, recent, fourTiers && rotation.overlap === 1)
          if (!state.extensionScore) return false
        }
        return state
      }
      if (++nodes > nodeLimit) return false
      const remaining = roundCount - step - 1
      const scored = []
      // When a manual first game is fixed, its complement may exceed the
      // usual half-point gap. Only game two may need that forced quartet.
      const fixedOpening = fourTiers && previousRounds.length === 1 && initial.previous.size === 4 && step === 0
      for (const group of fixedOpening ? groups : pool) {
        if (rotation && step === 0 && rotation.opening !== undefined && group.index !== rotation.opening) continue
        if (state.fallbackCount + Number(!group.legal) > fallbackBudget) continue
        if (rotation && group.ids.some(i => state.personalGroups[i].length >= 2 && state.personalGroups[i].at(-1) === group.ids.join(',') && state.personalGroups[i].at(-2) === group.ids.join(','))) continue
        let overlap = 0, valid = true, pace = 0, restCost = 0, doubleCost = 0, fatigueCost = 0, capacity = 0, demand = 0
        for (const i of indices) {
          const playing = group.set.has(i)
          if (rolling && recent.length === 4 && recent.filter(set => set.has(i)).length + Number(playing) > 3) { valid = false; break }
          if (playing && state.recoveries[i] > 0) { valid = false; break }
          const count = state.counts[i] + Number(playing)
          const streak = playing ? state.streaks[i] + 1 : 0
          const rest = playing ? 0 : state.rests[i] + 1
          if (playing && state.previous.has(i)) overlap++
          const lastRun = state.streaks[i] || state.lastRuns[i]
          const nextRun = playing ? state.lastRuns[i] : lastRun
          const nextRecovery = rolling ? playing ? Number(streak >= 2) * 2 : Math.max(0, state.recoveries[i] - 1) : 0
          const nextMask = rolling ? ((recent.reduce((mask, set) => (mask << 1) | Number(set.has(i)), 0) << 1) | Number(playing)) & 15 : 0
          const [minFuture, maxFuture] = rolling ? participationBounds(remaining, streak, rest, nextRun, limit, restLimit, participationMemo, nextMask, Math.min(4, recent.length + 1), rolling, nextRecovery)
            : [0, limit === Infinity ? remaining : remaining - Math.floor((remaining + streak) / (limit + 1))]
          const doubles = state.doubles[i] + Number(playing && state.streaks[i] > 0)
          if (doubleCaps && doubles > doubleCaps[i]) { valid = false; break }
          // Seven players require at least one overlap per transition. Search
          // for a narrow shared double quota before accepting a looser solution.
          const doubleFloor = Math.floor((roundCount - 1) / n)
          const doubleCeiling = Math.ceil((roundCount - 1) / n) + 1
          if (balanceDoubles && (doubles > doubleCeiling || doubles + Math.ceil(remaining / 2) < doubleFloor)) { valid = false; break }
          if (count > upper[i] || streak > limit || rest > restLimit || (rest >= 3 && lastRun >= 2) || count + maxFuture < lower[i] || count + minFuture > upper[i]) { valid = false; break }
          capacity += Math.min(upper[i] - count, maxFuture)
          demand += Math.max(0, lower[i] - count)
          pace += (count - (initialTotal + (step + 1) * 4) / n) ** 2
          restCost += rest * rest
          if (playing && state.streaks[i]) doubleCost += state.doubles[i] * 2 + 1
          if (continuation && playing && recent.length === 4 && recent.filter(set => set.has(i)).length >= 3) fatigueCost++
        }
        if (!valid || capacity < remaining * 4 || demand > remaining * 4) continue
        if (n >= 6 && overlap > 2) continue
        if (rotation && overlap > rotation.overlap) continue
        if (fourTiers) {
          const game = previousRounds.length + step + 1
          if (game === 2 && overlap) continue
          if (rotation.starts && overlap !== Number(game >= rotation.starts[game % 2])) continue
        } else if (rotation && state.doubles.reduce((sum,c) => sum+c,0) + overlap > rotation.doubles) continue
        if (n >= 8 && step === 1 && !previousRounds.length && overlap !== 0) continue
        if (bounds.some(({subset,max}) => subset.reduce((sum,i) => sum + Math.max(0, lower[i] - state.counts[i] - Number(group.set.has(i))), 0) > max * remaining)) continue
        const team = teamChoice(group, state, fourTiers)
        // Count a player's own appearances, ignoring rests and team sides.
        // Whole-event coverage alone permits the same quartet at 1, 3, 5.
        const personalKey = group.ids.join(',')
        const personalRepeat = diversify ? group.ids.reduce((sum, i) => {
          const history = state.personalGroups[i]
          return sum + (history[history.length - 1] === personalKey ? history[history.length - 2] === personalKey ? 80 : 8 : 0)
        }, 0) : 0
        const exposureCost = rotation && group.ids.some(i => players[i].level === 'H')
          ? rotation.members.filter(i => group.set.has(i)).reduce((sum, i) => sum + state.highGames[i] * 4, 0) : 0
        const cost = pace * 5 + restCost * 2 + doubleCost * 1.5 + overlap * 2 + fatigueCost * 6
          + state.quartets[group.index] * 12 + group.pairs.reduce((sum,pair) => sum + state.coPlayers[pair], 0) * 0.25
          + team.cost + personalRepeat + exposureCost + (group.legal ? 0 : 12) + group.gap * (fourTiers ? 33 : 3)
          + random() * (diversify ? Math.max(fourTiers ? 40 : 24, groupJitter) : groupJitter)
        scored.push({ group, split: team.split, cost, restCost })
      }
      scored.sort((a,b) => (fourTiers && !rotation.explore ? a.group.band - b.group.band : 0)
        || (prioritizeRest ? a.restCost - b.restCost : 0) || a.cost - b.cost)
      for (const { group, split } of scored) {
        const streaks = [...state.streaks], rests = [...state.rests], lastRuns = [...state.lastRuns], recoveries = [...state.recoveries], previous = state.previous
        for (const i of indices) {
          if (group.set.has(i)) { state.counts[i]++; if (state.streaks[i]) state.doubles[i]++; state.streaks[i]++; state.rests[i] = 0 }
          else { if (state.streaks[i]) state.lastRuns[i] = state.streaks[i]; state.streaks[i] = 0; state.rests[i]++ }
          state.recoveries[i] = rolling ? group.set.has(i) ? Number(state.streaks[i] >= 2) * 2 : Math.max(0, recoveries[i] - 1) : 0
        }
        record(state, split, group, 1)
        state.fallbackCount += Number(!group.legal)
        state.previous = group.set
        state.rounds.push(split)
        const oldest = recent.length === 4 ? recent.shift() : null
        recent.push(group.set)
        if (visit(step + 1)) return state
        recent.pop()
        if (oldest) recent.unshift(oldest)
        state.rounds.pop()
        record(state, split, group, -1)
        state.fallbackCount -= Number(!group.legal)
        for (const i of group.ids) { state.counts[i]--; if (streaks[i]) state.doubles[i]-- }
        state.streaks = streaks; state.rests = rests; state.lastRuns = lastRuns; state.recoveries = recoveries; state.previous = previous
        if (nodes > nodeLimit) break
      }
      return false
    }
    return visit(0)
  }

  function quality(state) {
    const all = previousRounds.map(r => [r.p1,r.p2,r.p3,r.p4].map(id => indexFor.get(id))).concat(state.rounds)
    let maxRest = 0, maxStreak = 0, fallback = 0, imbalance = 0, fatigue = 0
    const rests = Array(n).fill(0), streaks = Array(n).fill(0)
    for (const [step, split] of all.entries()) {
      for (const i of indices) { const playing = split.includes(i); rests[i] = playing ? 0 : rests[i] + 1; streaks[i] = playing ? streaks[i] + 1 : 0; maxRest = Math.max(maxRest, rests[i]); maxStreak = Math.max(maxStreak, streaks[i]) }
      if (continuation && step >= 4) for (const i of indices) if (all.slice(step - 4, step + 1).filter(s => s.includes(i)).length >= 4) fatigue++
    }
    for (const split of state.rounds) {
      if (!isLegalGroup(split.map(i => players[i].id), players)) fallback++
      imbalance += Math.abs(split.slice(0,2).reduce((s,i) => s + LEVEL_WEIGHT[players[i].level],0) - split.slice(2).reduce((s,i) => s + LEVEL_WEIGHT[players[i].level],0))
    }
    let missingHM = 0, missingPartners = 0
    for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) {
      if (!state.partners[pairIndex(a,b)]) {
        missingPartners++
        if ([players[a].level, players[b].level].sort().join('') === 'HM') missingHM++
      }
    }
    const repeatedFixtures = [...state.fixtures.values()].reduce((sum,count) => sum + count * Math.max(0,count - 1), 0)
    let personalRepeats = 0
    for (const i of indices) {
      const history = state.personalGroups[i]
      for (let j = Math.max(2, initial.personalGroups[i].length); j < history.length; j++) {
        if (history[j] === history[j - 1] && history[j] === history[j - 2]) personalRepeats++
      }
    }
    // Within the hard rest/streak limits, coverage must precede minimizing
    // doubles. Otherwise the search simply chooses two alternating quartets.
    return [fallback, missingHM, Math.max(...state.quartets), repeatedFixtures,
      Math.max(...state.doubles) - Math.min(...state.doubles), maxRest, missingPartners,
      state.doubles.reduce((s,c) => s + c,0), imbalance, state.partners.reduce((s,c) => s + c*c,0), fatigue, -(state.extensionScore || 0), personalRepeats]
  }

  // Continuation flexibility is a bounded estimate. It must not outweigh
  // clearly worse double distribution or repeated groups/fixtures.
  const compareQuality = (a, b) => rolling ? compare(
    [a[0], a[1], Math.max(0, a[4] - 2), a[0] === 0 ? a[12] : 0, ...a.slice(2,5), a[11], ...a.slice(5,11)],
    [b[0], b[1], Math.max(0, b[4] - 2), b[0] === 0 ? b[12] : 0, ...b.slice(2,5), b[11], ...b.slice(5,11)]) : compare(a.slice(0,12), b.slice(0,12))

  // With HHGGMMLL, strict play leaves both L players exactly one quartet
  // (MMLL). Allow close cross-tier games only here, not in isLegalGroup.
  if (n === 8 && ['H', 'G', 'M', 'L'].every(level => players.filter(p => p.level === level).length === 2)) {
    // Remember the last actual pairing of each retained quartet.
    for (const round of previousRounds) {
      const split = [round.p1,round.p2,round.p3,round.p4].map(id => indexFor.get(id))
      const group = groups[groupForKey.get([...split].sort((a,b) => a-b).join(','))]
      if (group) group.lastFixture = fixtureKey(split)
    }
    // Classify the four people, independently of their best team split.
    // A single M can fill a G slot or a single G can fill an M slot.
    // Two substitutes are worse; H and L together is the last resort.
    for (const group of groups) {
      const levels = group.ids.map(i => players[i].level)
      const high = levels.includes('H'), low = levels.includes('L')
      group.band = high && low ? 3 : high ? levels.filter(l => l === 'M').length
        : low ? levels.filter(l => l === 'G').length : 0
    }
    const pool = groups.filter(g => g.gap <= 0.5)
    const openers = pool.filter(g => g.band === 0 && g.ids.some(i => ['H', 'L'].includes(players[i].level)))
    const bounds = capacityBounds(pool)
    const members = indices.filter(i => players[i].level === 'M')
    const total = previousRounds.length + roundCount
    const cap = total <= 15 ? 2 : Math.max(...initial.doubles) + Math.ceil(roundCount / n)
    const caps = initial.doubles.map(count => Math.max(count, cap))
    // With two rounds of recovery, a substitution can propagate through
    // every other game. Try changing only one parity before changing both.
    const starts = [[Infinity,5], [4,Infinity], [Infinity,3], [6,Infinity], [4,15], [14,5], [4,13], [12,5]]
    // Exhaust nearby options before allowing two substitutes or H with L.
    // Only a fixed first game can force a wider complement in game two.
    const wideStarts = [...starts.slice(0,4), [4,5], [6,3], [4,7], [8,3], [4,9], [8,5]]
    const passes = [[1,1,starts.length * 2], [2,1,starts.length * 2], [3,1,wideStarts.length + 8], [3,2,8]]
    if (roundCount <= 4) passes.unshift([0,1,4])
    for (const [band, overlap, attempts] of passes) {
      let selected, bestRank
      const candidates = pool.filter(g => g.band <= band)
      const limits = band === 3 ? bounds : capacityBounds(candidates)
      if (!limits) continue
      for (let i = 0; i < attempts; i++) {
        const rotation = { fourTiers: true, members, overlap, explore: band === 1 && i % 2 === 1 }
        // A retained cross-tier opening may need earlier swaps to get
        // back to close groups. Keep some free attempts for unusual history.
        if (band === 3 && overlap === 1 && total === 15 && continuation && i < wideStarts.length) rotation.starts = wideStarts[i]
        if (band > 0 && band < 3 && total === 15 && previousRounds.length <= 2) {
          if (!continuation) rotation.opening = openers[Math.floor(i / starts.length)].index
          // Start with two balanced games per band, then vary the incoming
          // substitutes. Also try one free changeover for a retained opener.
          if (!continuation && band === 1 && i % starts.length < starts.length / 2) rotation.starts = starts[0]
          else if (!continuation || i !== starts.length - 1) rotation.starts = starts[i % starts.length]
          if (continuation && i >= starts.length) rotation.preferBands = openers
        }
        const state = attempt(candidates, limits, 250, false, false, Infinity, caps, true, rotation)
        if (!state) continue
        const [, , peak, repeats, spread, , missingPairs, doubles, gap, pairCost] = quality(state)
        const distinct = state.quartets.filter(Boolean).length
        const counts = [0,0,0,0]
        for (const group of groups) counts[group.band] += state.quartets[group.index]
        const rank = [counts[3], -counts[0], counts[2], repeats, -distinct, peak,
          spread, doubles, missingPairs, gap, pairCost, random()]
        if (!selected || compare(rank, bestRank) < 0) { selected = state; bestRank = rank }
      }
      if (selected) return toRounds(selected.rounds)
    }
    // If even the relaxed rotation cannot fit, fall through to normal search.
  }

  let best, bestCost
  const continuations = []
  // Search strict-level rotations first. Only relax levels; quotas, opening
  // rest and streak constraints remain hard, including when extending history.
  for (const pool of [preferred, fallback]) {
    if (!pool.length) continue
    const bounds = capacityBounds(pool)
    if (!bounds) continue
    // Explore continuations with a small fallback budget first, rather than
    // letting greedy search return many avoidable mixed-level rounds and then
    // retaining only the one deterministic low-fallback rest-first result.
    const fallbackFloor = Math.max(1, ...indices.map(i => preferred.some(g => g.set.has(i))
      ? 0 : Math.max(0, lower[i] - initial.counts[i])))
    const budgets = continuation && pool === fallback
      ? [...new Set([fallbackFloor, fallbackFloor + 1, Infinity])] : [Infinity]
    for (const fallbackBudget of budgets) {
      const modes = n === 7 && !continuation ? [true, false] : [false]
      for (const balanceDoubles of modes) {
        const caps = rolling && pool === preferred ? n === 8 ? [1, 2, 3, Infinity] : [1, 2, Infinity] : [Infinity]
        for (const extra of caps) {
          const doubleCaps = extra < Infinity ? initial.doubles.map(count => Math.max(count, Math.min(...initial.doubles) + extra)) : null
          let rotated = false
          for (let i = 0; i < 8; i++) {
            // Repeating full strict searches under several cap tiers can
            // consume a three-second cloud invocation on rare nine-player
            // distributions. Keep every tier bounded; fallback retains the
            // full search and all hard participation/recovery constraints.
            const nodeBudget = extra === 1 ? 300 : n >= 9 && pool === preferred ? 800 : 2500
            const state = attempt(pool, bounds, nodeBudget, !balanceDoubles && i >= (continuation ? 6 : 4), balanceDoubles, fallbackBudget, doubleCaps)
            if (!state) continue
            rotated ||= continuation || state.quartets.filter(count => count > 0).length >= Math.min(6, roundCount, pool.length)
            const cost = quality(state)
            if (continuation) continuations.push({ state, quality: cost })
            if (!best || compareQuality(cost,bestCost) < 0) { best = state; bestCost = cost }
          }
          if (best && rotated && bestCost[1] === 0) break
        }
        if (best) break
      }
      if (best) break
    }
    if (best) break
  }
  if (!best) throw new Error(balancedSix
    ? '当前历史赛程无法同时满足实力均衡、局数与连打限制，请由管理员重新开始比赛后排赛'
    : '当前历史赛程无法同时满足局数与休息约束，请增加场次或重新生成未打赛程')
  // Refine a complete strict plan, preserving its workload ceiling. A failed
  // diversity search keeps the valid incumbent instead of relaxing recovery
  // or introducing mixed-strength rounds just to change a quartet sooner.
  if (rolling && bestCost[0] === 0 && bestCost[12] > 0) {
    const workloadLimit = Math.max(...best.doubles)
    const spreadLimit = bestCost[4]
    const doubleCaps = initial.doubles.map(count => Math.max(count, workloadLimit))
    const bounds = capacityBounds(preferred)
    for (let i = 0; i < 8; i++) {
      const state = attempt(preferred, bounds, n === 8 ? 2500 : 800, false, false, 0, doubleCaps, true)
      if (!state) continue
      const cost = quality(state)
      if (cost[1] > bestCost[1] || cost[4] > spreadLimit || cost[2] > bestCost[2] + 1) continue
      if (continuation) continuations.push({ state, quality: cost })
      if (compareQuality(cost, bestCost) < 0) { best = state; bestCost = cost }
    }
  }
  // Keep strict-level schedules unchanged. In fallback schedules, balancing
  // only a chosen quartet can still produce H+L vs H+M. Try closer-strength
  // quartets, keeping fallback use close and rotation constraints unchanged.
  const gapForSplit = split => groups[groupForKey.get([...split].sort((a,b) => a-b).join(','))].gap
  const maximumGap = state => Math.max(...state.rounds.map(gapForSplit))
  if (bestCost[0] > 0) {
    const worstGap = maximumGap(best)
    // A closer strength tier may require more concentrated doubles. Keep
    // the incumbent workload ceiling rather than trading recovery fairness
    // for a smaller level gap. Historical doubles are never retracted.
    const workloadLimit = rolling ? Math.max(2, ...best.doubles) : Infinity
    const spreadLimit = rolling ? Math.max(2, bestCost[4]) : Infinity
    const refinementCaps = rolling ? initial.doubles.map(count => Math.max(count, workloadLimit)) : null
    const closerGaps = [...new Set(groups.map(group => group.gap))].filter(gap => gap < worstGap).sort((a,b) => a-b)
    for (const gap of closerGaps) {
      const pool = groups.filter(group => group.gap <= gap)
      const bounds = capacityBounds(pool)
      if (!bounds) continue
      const candidates = []
      for (const budget of [...new Set([Math.max(1, bestCost[0] - 1), bestCost[0], Math.min(roundCount, bestCost[0] + 1)])]) {
        for (let i = 0; i < 8; i++) {
          const state = attempt(pool, bounds, rolling ? n === 8 ? 1000 : 300 : 2500, false, n === 7 && !continuation, budget, refinementCaps)
          if (state) {
            const cost = quality(state)
            if (cost[4] <= spreadLimit) candidates.push({ state, quality: cost })
          }
        }
        if (candidates.length) break
      }
      if (!candidates.length) continue
      candidates.sort((a,b) => compareQuality(a.quality, b.quality))
      best = candidates[0].state
      bestCost = candidates[0].quality
      // Continuation sampling must remain inside the improved strength tier.
      continuations.splice(0, continuations.length, ...candidates)
      break
    }
  }
  if (continuation) {
    // Keep the best fallback/H-M coverage tier, then sample complete plans
    // in a bounded quality band. Always taking the lexicographic minimum
    // otherwise collapses the diverse search back to one continuation.
    const score = q => q[2] * 12 + q[3] * 2 + q[4] * 2 + q[5] * 2
      + q[6] * 4 + q[7] + q[8] * 3 + q[9] * 0.5 + q[10] * 6 + q[11] * 4
    const strengthLimit = bestCost[0] > 0 ? maximumGap(best) : Infinity
    const candidates = continuations.filter(({ state, quality: q }) => q[0] === bestCost[0]
      && q[1] === bestCost[1] && q[2] <= bestCost[2] + 1 && (!rolling || bestCost[0] > 0 || q[12] === bestCost[12]) && maximumGap(state) <= strengthLimit)
    const minimum = Math.min(...candidates.map(({ quality: q }) => score(q)))
    // A little workload tolerance keeps real group rotation. Randomness must
    // not add both an extra double disparity and a longer wait when a similar
    // plan avoids them; nor may it add two levels of double disparity.
    const band = candidates.filter(({ quality: q }) => score(q) <= minimum + 12)
    const doubleLimit = Math.min(...band.map(({ quality: q }) => q[4])) + 1
    const restCeiling = Math.min(...band.filter(({ quality: q }) => q[4] <= doubleLimit).map(({ quality: q }) => q[5]))
    const seen = new Set()
    const comparable = band.filter(({ state, quality: q }) => {
      const key = state.rounds.map(fixtureKey).join(';')
      if (q[4] > doubleLimit || (q[4] === doubleLimit && q[5] > restCeiling) || seen.has(key)) return false
      seen.add(key)
      return true
    })
    best = comparable[Math.min(comparable.length - 1, Math.floor(random() * comparable.length))].state
  }
  // Coverage alone does not share the *number* of high-level appearances.
  // Explore another complete strict plan, retaining participation/recovery,
  // a fixed total double budget and minimum-gap team splits. Fresh rotations
  // also explore lower-tier openings, which avoid an entrenched high anchor.
  const middlePlayers = indices.filter(i => players[i].level === 'M')
  // This tier bottleneck is validated for two highs, four middles and two
  // lows. Other roster shapes retain their bounded search unchanged.
  if (n === 8 && middlePlayers.length === 4 && players.filter(p => p.level === 'H').length === 2 && players.filter(p => p.level === 'L').length === 2) {
    // Sampling may have selected a different state from the search incumbent.
    bestCost = quality(best)
    const exposureVariance = state => {
      const loads = middlePlayers.map(i => state.highGames[i]), mean = loads.reduce((sum,c) => sum+c,0) / loads.length
      return loads.reduce((sum,c) => sum+(c-mean)**2,0) / loads.length
    }
    const simultaneous = state => state.rounds.reduce((sum, split, j) => {
      const previous = j ? state.rounds[j - 1] : previousRounds.length ? [previousRounds.at(-1).p1,previousRounds.at(-1).p2,previousRounds.at(-1).p3,previousRounds.at(-1).p4].map(id=>indexFor.get(id)) : []
      return sum + Number(split.filter(i => previous.includes(i)).length > 1)
    },0)
    if (exposureVariance(best) > 1.5 || simultaneous(best)) {
      const rotation = { members: middlePlayers, variance: Math.min(1.5, exposureVariance(best)), overlap: 1,
        doubles: best.doubles.reduce((sum,c) => sum+c,0), missingHM: bestCost[1],
        doubleSpread: Math.max(1, Math.max(...middlePlayers.map(i=>initial.doubles[i]))-Math.min(...middlePlayers.map(i=>initial.doubles[i]))) }
      // Share a fixed total burden, instead of preserving a low individual
      // ceiling that was achieved by moving doubles onto other level tiers.
      const sharedCap = continuation ? Math.max(...best.doubles)
        : Math.min(Math.max(...best.doubles)+1, Math.max(Math.max(...best.doubles), Math.ceil(rotation.doubles / middlePlayers.length)))
      const doubleCaps = initial.doubles.map(count => Math.max(count, sharedCap))
      const pool = preferred.filter(g => g.gap <= maximumGap(best))
      const bounds = capacityBounds(pool)
      const openings = continuation ? [] : pool.filter(g => g.ids.every(i => players[i].level !== 'H'))
      const lightest = openings.length ? Math.min(...openings.map(g => g.ids.reduce((sum,i) => sum+LEVEL_WEIGHT[players[i].level],0))) : 0
      const starts = openings.filter(g => g.ids.reduce((sum,i) => sum+LEVEL_WEIGHT[players[i].level],0) === lightest)
      if (bounds) {
        for (let i = 0; i < 8; i++) {
          if (starts.length) rotation.opening = starts[(i + Math.floor(random() * starts.length)) % starts.length].index
          const state = attempt(pool, bounds, 4000, false, false, 0, doubleCaps, true, rotation)
          if (!state) continue
          const cost = quality(state)
          if (cost[12] > bestCost[12] || cost[1] > bestCost[1] || cost[8] > bestCost[8]) continue
          if (exposureVariance(state) < exposureVariance(best) || exposureVariance(state) === exposureVariance(best) && simultaneous(state) < simultaneous(best)) {
            best = state; bestCost = cost
            break
          }
        }
      }
    }
  }
  let finalRounds = best.rounds
  if (balancedSix) {
    // Six-player attendance is tightly constrained: zero-gap quartets can
    // leave one middle opposing the sole high in every appearance. Relabel
    // only the generated suffix, retaining zero-gap quartets throughout.
    // History, each ID's suffix quota and the incumbent workload caps stay
    // fixed. This deterministic refinement consumes no additional randomness.
    const high = indices.find(i => players[i].level === 'H')
    const workloadCap = Math.max(...best.doubles)
    const spreadCap = workloadCap - Math.min(...best.doubles)
    const totalCap = best.doubles.reduce((sum, count) => sum + count, 0)
    const suffixCounts = best.counts.map((count, i) => count - initial.counts[i])

    function optimizeTeams(rounds, improve) {
      const partners = [...initial.partners], opponents = [...initial.opponents]
      const fixtures = new Map(initial.fixtures)
      let fixtureRepeats = [...fixtures.values()].reduce((sum, count) => sum + count * count, 0)
      function update(split, delta) {
        for (const [a,b] of [[split[0],split[1]], [split[2],split[3]]]) partners[pairIndex(a,b)] += delta
        for (const a of split.slice(0,2)) for (const b of split.slice(2)) opponents[pairIndex(a,b)] += delta
        const key = fixtureKey(split), count = fixtures.get(key) || 0
        fixtureRepeats += 2 * count * delta + 1
        fixtures.set(key, count + delta)
      }
      function score() {
        const versus = middlePlayers.map(i => opponents[pairIndex(high,i)])
        const missing = middlePlayers.filter(i => !partners[pairIndex(high,i)]).length
        // First remove all-games opposition, then cover real H/M partners.
        // Counts include immutable history; fixed per-ID totals make exposure
        // comparable across candidates, including short continuations.
        return [middlePlayers.filter((i,j) => best.counts[i] > 0 && versus[j] === best.counts[i]).length,
          missing, Math.max(...versus), versus.reduce((sum, count) => sum + count * count, 0),
          partners.reduce((sum, count) => sum + count * count, 0), fixtureRepeats,
          opponents.reduce((sum, count) => sum + count * count, 0)]
      }
      for (const split of rounds) update(split, 1)
      let cost = score()
      // Coordinate descent rather than 3^roundCount split enumeration.
      // At most four sweeps, three minimum-gap splits per quartet.
      if (improve) for (let pass = 0; pass < 4; pass++) {
        let changed = false
        for (let step = 0; step < rounds.length; step++) {
          const j = pass % 2 ? rounds.length - 1 - step : step
          const original = rounds[j]
          const group = groups[groupForKey.get([...original].sort((a,b) => a-b).join(','))]
          update(original, -1)
          let chosen = original, chosenCost = cost
          for (const split of group.splits) {
            update(split, 1)
            const candidateCost = score()
            if (compare(candidateCost, chosenCost) < 0) { chosen = split; chosenCost = candidateCost }
            update(split, -1)
          }
          update(chosen, 1)
          rounds[j] = chosen
          changed ||= chosen !== original
          cost = chosenCost
        }
        if (!changed) break
      }
      return { rounds, cost }
    }

    let refined = optimizeTeams(best.rounds, false)
    const exposureCap = refined.cost[2]
    const seen = new Set()
    function consider(permutation) {
      if (indices.some(i => suffixCounts[i] !== suffixCounts[permutation[i]])) return
      const attendance = best.rounds.map(split => [...split].map(i => permutation[i]).sort((a,b) => a-b))
      const key = attendance.map(split => split.join(',')).join(';')
      if (seen.has(key)) return
      seen.add(key)
      const streaks = [...initial.streaks], rests = [...initial.rests], doubles = [...initial.doubles]
      let previous = initial.previous
      const rounds = []
      for (const split of attendance) {
        const group = groups[groupForKey.get(split.join(','))]
        if (group.gap !== 0 || split.filter(i => previous.has(i)).length > 2) return
        for (const i of indices) {
          const playing = group.set.has(i)
          if (playing && streaks[i]) doubles[i]++
          streaks[i] = playing ? streaks[i] + 1 : 0
          rests[i] = playing ? 0 : rests[i] + 1
          if (streaks[i] > 2 || rests[i] > 2 || doubles[i] > workloadCap) return
        }
        previous = group.set
        rounds.push(group.splits[0])
      }
      if (Math.max(...doubles) - Math.min(...doubles) > spreadCap || doubles.reduce((sum, count) => sum + count, 0) > totalCap) return
      const candidate = optimizeTeams(rounds, true)
      if (candidate.cost[2] <= exposureCap && compare(candidate.cost, refined.cost) < 0) refined = candidate
    }
    // Exactly 6! mappings at most; dedup identical attendance before replay.
    function permute(chosen, remaining) {
      if (!remaining.length) { consider(chosen); return }
      for (const i of remaining) permute([...chosen, i], remaining.filter(j => j !== i))
    }
    permute([], indices)
    finalRounds = refined.rounds
  }
  return toRounds(finalRounds)
}

module.exports = { buildSchedule, isLegalGroup }
