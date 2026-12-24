const config = require('../../config')
const { LEVELS, LEVEL_NAMES, decorateMatch, decoratePlayers, filterRounds } = require('./view-model')
const { friendlyErrorMessage } = require('./error-message')
const { scheduleEditorData, scheduleEditorMethods } = require('./schedule-editor')
function scoreBaseline(round) {
  return { id:round.id, status:round.status, score1:round.score1 ?? null, score2:round.score2 ?? null,
    p1:round.p1, p2:round.p2, p3:round.p3, p4:round.p4 }
}
Page({
  ...scheduleEditorMethods,
  data: { ...scheduleEditorData, scoreSaving:false, selectedPlayerId:'', selectedPlayerName:'', schedulePlayers:[], restingPlayers:[], progressPercent:0, remainingCount:0, remainingMinutes:0, isFinished:false, scheduleBusy:false, scheduleAction:'', levels:LEVELS.map(level => LEVEL_NAMES[level]), screen:'entry', entryMode:'join', inviteCode:'', createName:'羽毛球友谊赛', createInvite:'', error:'', notice:'', match:null, isCreator:false, currentRound:null, nextRound:null, players:[], adminPlayers:[], rounds:[], filteredRounds:[], playerCount:0, roundCount:0, filteredRoundCount:0, scheduleFilter:'all', rankingRows:[], rankingLeader:null, completedCount:0, ranking:[], score1:'', score2:'', editingRound:null, editScore1:'', editScore2:'', newPlayerName:'', newPlayerLevel:'M', newPlayerLevelIndex:LEVELS.indexOf('M'), newPlayerLevelLabel:LEVEL_NAMES.M, pollTimer:null },
  onLoad(options) { if (options && options.inviteCode) this.setData({ inviteCode:String(options.inviteCode) }) },
  onShow() { if (this.data.match) { this.refresh(); this.startPolling() } },
  onHide() { this.stopPolling(); this.cancelScheduleDrag() },
  onUnload() { this.stopPolling(); this.clearScheduleDrag() },
  call(action, payload = {}) {
    if (!wx.cloud || !config.envId || config.envId.includes('请填写')) return Promise.reject(new Error('请先在 miniprogram/config.js 填写云开发环境 ID'))
    return wx.cloud.callFunction({ name:'match', data:{ action, ...payload } }).then(response => { const result = response.result || {}; if (!result.ok) throw new Error(result.error || '操作失败'); return result })
  },
  onInput(e) {
    const field = e.currentTarget.dataset.field
    if ((field === 'score1' || field === 'score2') && this.data.currentRound) {
      this.beginScoreDraft()
      this._scoreDraftFields = { ...this._scoreDraftFields, [field]:true }
    }
    this.setData({ [field]:e.detail.value, error:'' })
  },
  chooseEntry(e) { this.setData({ entryMode:e.currentTarget.dataset.mode, error:'' }) },
  enterMatch() { this.call('joinMatch', { inviteCode:String(this.data.inviteCode).trim() }).then(result => this.acceptSnapshot(result)).catch(error => this.showError(error)) },
  createMatch() { this.call('createMatch', { name:this.data.createName, inviteCode:String(this.data.createInvite).trim() }).then(result => this.acceptSnapshot(result, true)).catch(error => this.showError(error)) },
  acceptSnapshot(result, forceAdmin = false) { this.applySnapshot(result.match); this.setData({ isCreator:forceAdmin || result.isCreator, screen:forceAdmin || result.isCreator ? 'admin' : 'match', error:'', notice:forceAdmin ? '比赛已创建，你可以添加球员' : '已进入比赛' }); this.startPolling() },
  applySnapshot(snapshot, preserveRoster = false) {
    if (this.data.match && this.data.match.id === snapshot.id &&
      (snapshot.revision || 0) < (this.data.match.revision || 0)) return false
    this.syncScheduleEditor(snapshot)
    const closedEditor = this.data.editingRound && (!this.data.match || this.data.match.id !== snapshot.id ||
      !(snapshot.rounds || []).some(round => round.id === this.data.editingRound.id))
    const sameMatch = this.data.match && this.data.match.id === snapshot.id
    if (!sameMatch) this._rosterNameDrafts = {}
    const drafts = this._rosterNameDrafts || {}
    const players = (preserveRoster ? this.data.players : snapshot.players || []).map(player =>
      drafts[player.id] ? { ...player, name:drafts[player.id].name } : player)
    const view = decorateMatch({ ...snapshot, players })
    const selectedPlayer = view.schedulePlayers.find(player => String(player.id) === String(this.data.selectedPlayerId))
    const selectedPlayerId = selectedPlayer ? selectedPlayer.id : ''
    const filteredRounds = filterRounds(view.rounds, this.data.scheduleFilter, selectedPlayerId)
    const sameRound = this.data.match && this.data.match.id === snapshot.id &&
      this.data.currentRound && view.currentRound && this.data.currentRound.id === view.currentRound.id &&
      ['p1','p2','p3','p4'].every(field => this.data.currentRound[field] === view.currentRound[field])
    if (!sameRound) { this._scoreDraftFields = {}; this._scoreBaseline = undefined }
    if (closedEditor) this._editScoreBaseline = undefined
    const scores = {}
    for (const field of ['score1', 'score2']) {
      // Polling still updates the match, but leaves edited native inputs untouched.
      if (!this._scoreDraftFields[field]) {
        const value = view.currentRound && view.currentRound[field]
        scores[field] = value === null || value === undefined ? '' : String(value)
      }
    }
    this.setData({
      match: snapshot,
      ...view,
      ranking: snapshot.ranking || [],
      filteredRounds,
      filteredRoundCount: filteredRounds.length,
      selectedPlayerId, selectedPlayerName:selectedPlayer ? selectedPlayer.name : '',
      ...scores,
      ...(!sameMatch ? { scoreSaving:false } : {}),
      ...(closedEditor ? { editingRound:null, editScore1:'', editScore2:'' } : {})
    })
    return true
  },
  applyAsyncSnapshot(snapshot, matchId, saveVersion) {
    if (!this.data.match || this.data.match.id !== matchId) return false
    // Name-only edits merge per player in applySnapshot; preserve the entire
    // roster only when structural/level changes have queued a roster save.
    const preserveRoster = this._rosterSavePending || saveVersion !== (this._rosterSaveVersion || 0)
    return this.applySnapshot(snapshot, preserveRoster)
  },
  async readScoreSnapshot(matchId) {
    const saveVersion = this._rosterSaveVersion || 0
    const result = await this.call('getMatch', { matchId })
    return this.applyAsyncSnapshot(result.match, matchId, saveVersion)
  },
  chooseFilter(e) {
    const scheduleFilter = e.currentTarget.dataset.filter
    const filteredRounds = filterRounds(this.data.rounds, scheduleFilter, this.data.selectedPlayerId)
    this.setData({ scheduleFilter, filteredRounds, filteredRoundCount: filteredRounds.length })
  },
  choosePlayer(e) {
    const player = this.data.schedulePlayers.find(player => String(player.id) === String(e.currentTarget.dataset.id))
    const selectedPlayerId = player ? player.id : ''
    const filteredRounds = filterRounds(this.data.rounds, this.data.scheduleFilter, selectedPlayerId)
    this.setData({ selectedPlayerId, selectedPlayerName:player ? player.name : '', filteredRounds, filteredRoundCount:filteredRounds.length })
  },
  focusPlayer(e) {
    this.setData({ screen:'schedule', scheduleFilter:'all' }, () => this.scrollToTop())
    this.choosePlayer(e)
  },
  adjustScore(e) {
    const { field, delta } = e.currentTarget.dataset
    if (!this.data.currentRound || this.data.scoreSaving || !['score1', 'score2'].includes(field) || ![1, -1].includes(Number(delta))) return
    const value = Number(this.data[field] || 0)
    if (!Number.isInteger(value) || value < 0) return
    this.beginScoreDraft()
    this._scoreDraftFields = { ...this._scoreDraftFields, [field]:true }
    this.setData({ [field]:String(Math.max(0, value + Number(delta))), error:'' })
  },
  copyInvite() {
    if (!this.data.match || !this.data.match.inviteCode) return
    wx.setClipboardData({ data:String(this.data.match.inviteCode), success:() => wx.showToast({title:'邀请码已复制', icon:'success'}) })
  },
  openRound(e) {
    const round = this.data.rounds.find(item => String(item.id) === String(e.currentTarget.dataset.id))
    if (round && round.status === 'active') this.switchScreen({currentTarget:{dataset:{screen:'match'}}})
    else this.openEdit(e)
  },
  refresh() {
    if (!this.data.match || this._rosterSavePending) return Promise.resolve()
    const matchId = this.data.match.id
    const saveVersion = this._rosterSaveVersion || 0
    return this.call('getMatch', { matchId }).then(result => {
      if (this._rosterSavePending || saveVersion !== (this._rosterSaveVersion || 0) || this.data.match.id !== matchId) return
      if (result.match.revision < this.data.match.revision) return
      this.applySnapshot(result.match)
    }).catch(() => {})
  },
  startPolling() { this.stopPolling(); this.data.pollTimer = setInterval(() => this.refresh(), 5000) },
  stopPolling() { if (this.data.pollTimer) { clearInterval(this.data.pollTimer); this.data.pollTimer = null } },
  scrollToTop() { if (wx.pageScrollTo) wx.pageScrollTo({scrollTop:0, duration:0}) },
  switchScreen(e) {
    const screen = e.currentTarget.dataset.screen
    if (screen === 'admin' && !this.data.isCreator) return
    if (this.data.scheduleSaving) return
    if (screen !== 'schedule') this.closeScheduleEditor()
    this.setData({ screen }, () => this.scrollToTop())
    if (screen === 'admin') this.refresh()
  },
  submitScore() { if (this.data.currentRound) return this.saveScore(this.data.currentRound.id, this.data.score1, this.data.score2) },
  beginScoreDraft() {
    if (!this._scoreBaseline) this._scoreBaseline = scoreBaseline(this.data.currentRound)
  },
  saveScore(roundId, score1, score2) {
    if (this.data.scoreSaving) return Promise.resolve(false)
    if ([score1, score2].some(value => value === null || value === undefined || String(value).trim() === '')) {
      return this.showError(new Error('请填写双方比分（0 分也请填写 0）'))
    }
    const a=Number(score1), b=Number(score2)
    if (!Number.isInteger(a) || !Number.isInteger(b) || a<0 || b<0) return this.showError(new Error('比分必须是非负整数'))
    const editing = this.data.editingRound && this.data.editingRound.id === roundId
    const current = this.data.currentRound && this.data.currentRound.id === roundId
    if (current && !editing) this.beginScoreDraft()
    const baseline = editing ? this._editScoreBaseline : current ? this._scoreBaseline : undefined
    const target = this.data.rounds.find(round => round.id === roundId)
    if (!target) return this.showError(new Error('未找到该小局'))
    const matchId = this.data.match.id
    const saveVersion = this._rosterSaveVersion || 0
    this.setData({scoreSaving:true, error:''})
    return this.call('saveScore', { matchId, scoreBaseline:baseline || scoreBaseline(target), roundId, score1:a, score2:b }).then(result => {
      if (this.applyAsyncSnapshot(result.match, matchId, saveVersion) === false) return
      this._editScoreBaseline = undefined
      this.setData({ editingRound:null, notice:'比分已保存，排名已更新' })
    }).catch(async error => {
      if (!this.data.match || this.data.match.id !== matchId) return
      this.showError(error)
      const text = [error && error.message, error && error.errMsg].join('\n')
      if (text.includes('该局数据已变更')) {
        if (current && !editing) await this.reviewScoreDraft(matchId, roundId, baseline)
        else if (editing) await this.readScoreSnapshot(matchId).catch(() => {})
      }
    }).finally(() => { if (this.data.match && this.data.match.id === matchId) this.setData({scoreSaving:false}) })
  },
  async reviewScoreDraft(matchId, roundId, originalBaseline) {
    try {
      if (await this.readScoreSnapshot(matchId) === false) return
      const round = this.data.currentRound
      if (!round || round.id !== roundId || this._scoreBaseline !== originalBaseline || !wx.showModal) return
      const reviewed = scoreBaseline(round)
      const confirm = await new Promise((resolve, reject) => wx.showModal({
        title:'本局信息已变更',
        content:`第 ${round.seq} 局：${round.team1} 对 ${round.team2}，云端比分 ${round.score1Label}:${round.score2Label}。核对后清空旧输入，重新填写本局比分。`,
        confirmText:'核对重填', cancelText:'保留草稿',
        success:result => resolve(!!result.confirm), fail:reject
      }))
      if (!confirm || this.data.match.id !== matchId || !this.data.currentRound ||
        this.data.currentRound.id !== roundId || this._scoreBaseline !== originalBaseline) return
      // Bind to exactly what was shown, even if polling advanced while the dialog was open.
      this._scoreBaseline = reviewed
      this._scoreDraftFields = { score1:true, score2:true }
      this.setData({ score1:'', score2:'', error:'', notice:'已核对本局信息，请重新填写双方比分' })
    } catch (error) { this.showError(error) }
  },
  openEdit(e) { const round=this.data.rounds.find(item => String(item.id)===String(e.currentTarget.dataset.id)); if (round && round.status==='completed') { this._editScoreBaseline = scoreBaseline(round); this.setData({ editingRound:round, editScore1:String(round.score1), editScore2:String(round.score2) }) } },
  closeEdit() { this._editScoreBaseline = undefined; this.setData({ editingRound:null }) },
  noop() {},
  saveEdit() { return this.saveScore(this.data.editingRound.id, this.data.editScore1, this.data.editScore2) },
  addPlayer() { const name=String(this.data.newPlayerName).trim(); if (!name) return; const players=this.data.players.slice(); if (players.some(player => player.name===name && player.status!=='withdrawn')) return this.showError(new Error('球员姓名不能重复')); const withdrawn=players.find(player => player.name===name && player.status==='withdrawn'); if (withdrawn) { withdrawn.status='active'; withdrawn.level=this.data.newPlayerLevel } else players.push({ id:Date.now()+players.length, name, level:this.data.newPlayerLevel, status:'active' }); this._rosterEditVersion = (this._rosterEditVersion || 0) + 1; this.setData({ players, newPlayerName:'' }); return this.savePlayers(players) },
  changeNewLevel(e) { const index=Number(e.detail.value); if (!Number.isInteger(index) || !LEVELS[index]) return; this.setData({ newPlayerLevel:LEVELS[index], newPlayerLevelIndex:index, newPlayerLevelLabel:this.data.levels[index] }) },
  changePlayer(e) {
    const players = this.data.players.map(player => ({ ...player }))
    const player = players.find(item => String(item.id) === String(e.currentTarget.dataset.id))
    if (!player) return
    const field = e.currentTarget.dataset.field
    if (field === 'level') player.level = LEVELS[Number(e.detail.value)] || player.level
    else {
      player.name = e.detail.value
      this._rosterNameDrafts = { ...this._rosterNameDrafts, [player.id]:{ name:player.name } }
    }
    this._rosterEditVersion = (this._rosterEditVersion || 0) + 1
    const decorated = decoratePlayers(players)
    this.setData({ players:decorated, adminPlayers:decorated.filter(item => item.status !== 'withdrawn') })
    if (field === 'level') return this.savePlayers(decorated)
  },
  savePlayerEdits() { return this.savePlayers(this.data.players) },
  removePlayer(e) {
    const players = this.data.players.map(player => ({ ...player }))
    const player = players.find(item => String(item.id) === String(e.currentTarget.dataset.id))
    if (!player) return
    const scheduled = this.data.rounds.some(round => [round.p1, round.p2, round.p3, round.p4].includes(player.id))
    if (scheduled) {
      if (!String(player.name || '').trim()) {
        const saved = this.data.match.players.find(item => item.id === player.id)
        if (saved) player.name = saved.name
      }
      player.status = player.status === 'withdrawn' ? 'active' : 'withdrawn'
    } else players.splice(players.indexOf(player), 1)
    if (this._rosterNameDrafts) delete this._rosterNameDrafts[player.id]
    this._rosterEditVersion = (this._rosterEditVersion || 0) + 1
    this.setData({ players })
    return this.savePlayers(players)
  },
  savePlayers(players=this.data.players) {
    const roster = players.map(player => ({ ...player }))
    const nameDrafts = { ...this._rosterNameDrafts }
    const matchId = this.data.match.id
    const editVersion = this._rosterEditVersion || 0
    const previous = this._rosterSavePending ? this._rosterSavePromise : Promise.resolve()
    const saveVersion = this._rosterSaveVersion = (this._rosterSaveVersion || 0) + 1
    this._rosterSavePending = (this._rosterSavePending || 0) + 1
    const save = previous.then(() => this.call('savePlayers', {
      matchId, revision:this.data.match.revision, players:roster
    })).then(result => {
      if (this.data.match.id !== matchId) return result
      for (const id of Object.keys(nameDrafts)) {
        if (this._rosterNameDrafts[id] === nameDrafts[id]) delete this._rosterNameDrafts[id]
      }
      // Earlier saves advance the revision without replacing newer local edits.
      const hasNewerEdits = saveVersion !== this._rosterSaveVersion || editVersion !== (this._rosterEditVersion || 0)
      this.applySnapshot(result.match, hasNewerEdits)
      this.setData({ notice:'名单已保存', error:'' })
      return result
    }).catch(error => {
      this.showError(error)
      throw error
    }).finally(() => { this._rosterSavePending-- })
    this._rosterSavePromise = save
    // Event handlers may ignore the promise; callers still receive its rejection.
    save.catch(() => {})
    return save
  },
  async waitForRosterSaves() {
    let save
    do {
      save = this._rosterSavePromise
      await save
    } while (save !== this._rosterSavePromise)
  },
  saveDefaultRoster() { this.call('saveDefaultRoster', { matchId:this.data.match.id, players:this.data.players }).then(result => { this.applySnapshot(result.match); this.setData({ notice:'默认名单已保存，下次创建比赛会自动带入' }) }).catch(error => this.showError(error)) },
  async generateSchedule() {
    if (this.data.scheduleBusy) return false
    this.setData({ scheduleBusy:true, scheduleAction:'generateSchedule' })
    try {
      do { await this.waitForRosterSaves() } while (this._rosterSavePending)
      const result = await this.call('generateSchedule', { matchId:this.data.match.id, revision:this.data.match.revision, roundCount:15 })
      this.applySnapshot(result.match)
      this.setData({ notice:'赛程已生成，已均衡局数并按休息、搭档轮换和实力匹配排场' })
      return result
    } catch (error) {
      this.showError(error)
      return false
    } finally {
      this.setData({ scheduleBusy:false, scheduleAction:'' })
    }
  },
  async extendSchedule() {
    if (this.data.scheduleBusy) return false
    this.setData({ scheduleBusy:true, scheduleAction:'extendSchedule' })
    try {
      do { await this.waitForRosterSaves() } while (this._rosterSavePending)
      const result = await this.call('extendSchedule', { matchId:this.data.match.id, revision:this.data.match.revision, count:5 })
      this.applySnapshot(result.match)
      this.setData({ notice:'已追加 5 局，历史比分和排名保留' })
      return result
    } catch (error) {
      this.showError(error)
      return false
    } finally {
      this.setData({ scheduleBusy:false, scheduleAction:'' })
    }
  },
  confirmRestart() {
    return new Promise((resolve, reject) => wx.showModal({
      title:'重新开始比赛？',
      content:'保留原邀请码、球员名单和当前参赛状态，重新安排 15 局。现有赛程、全部比分和排名将被清空，无法恢复。',
      confirmText:'重新开始', confirmColor:'#c24b40',
      success:result => resolve(!!result.confirm), fail:reject
    }))
  },
  async restartMatch() {
    if (this.data.scheduleBusy || !this.data.isCreator || !this.data.match) return false
    this.setData({ scheduleBusy:true, scheduleAction:'restartMatch', error:'' })
    try {
      if (!await this.confirmRestart()) return false
      do { await this.waitForRosterSaves() } while (this._rosterSavePending)
      const result = await this.call('restartMatch', { matchId:this.data.match.id, revision:this.data.match.revision })
      if (this.applySnapshot(result.match) === false) return false
      this.chooseFilter({ currentTarget:{ dataset:{ filter:'all' } } })
      this.setData({ editingRound:null, editScore1:'', editScore2:'', notice:'比赛已重新开始：原邀请码和名单保留，15 局新赛程已生成，比分与排名已清零' })
      return result
    } catch (error) {
      this.showError(error)
      return false
    } finally {
      this.setData({ scheduleBusy:false, scheduleAction:'' })
    }
  },
  levelName(level) { return LEVEL_NAMES[level] || '' },
  showError(error) {
    console.error('比赛操作失败', error)
    const text = [error && error.message, error && error.errMsg].join('\n')
    const message = text.includes('该局数据已变更') ? '本局信息已更新，请核对后重新填写；历史比分请关闭后重新打开' :
      text.includes('球员姓名不能为空') ? '球员姓名不能为空，请填写姓名或使用删除按钮' : friendlyErrorMessage(error)
    this.setData({ error:message, notice:'' })
  }
})








