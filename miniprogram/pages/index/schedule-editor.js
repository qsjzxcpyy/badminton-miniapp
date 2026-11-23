function editableRound(round) {
  return round && round.status !== 'completed' &&
    ![round.score1, round.score2].some(score => typeof score === 'number' && Number.isFinite(score))
}

function projectRounds(rounds) {
  let active = false
  return rounds.map(round => {
    const editable = editableRound(round)
    const status = editable ? (active ? 'pending' : 'active') : 'completed'
    if (editable) active = true
    return { ...round, manualEditable:editable, status, seqLabel:String(round.seq).padStart(2,'0'),
      statusText:{active:'正在上场',pending:'待上场',completed:'已记分'}[status] }
  })
}

const scheduleEditorData = {
  scheduleEditing:false, scheduleSaving:false, scheduleEditRounds:[], scheduleEditStale:false,
  scheduleDragging:false, scheduleDragId:null, scheduleDragRows:[], scheduleDragSettling:false,
  scheduleDragBoundary:'', scheduleDropTop:0, scheduleDropSeq:'', editorScrollTop:0,
  replaceRound:null, replaceSlots:[], replaceOptions:[], replacePlayers:[]
}

const scheduleEditorMethods = {
  openScheduleEditor() {
    if (!this.data.match || this.data.scheduleSaving || this.data.scoreSaving || this.data.scheduleBusy) return
    this.cancelScheduleDrag()
    this._scheduleEditorSession = (this._scheduleEditorSession || 0) + 1
    this._scheduleEditMatchId = this.data.match.id
    this._scheduleEditRevision = this.data.match.revision
    this._scheduleScrollTop = 0
    this._scheduleGeometry = null
    this.setData({ scheduleEditing:true, scheduleEditStale:false, editorScrollTop:0,
      scheduleEditRounds:projectRounds(this.data.rounds), replaceRound:null, replaceSlots:[] },
    () => this.measureScheduleEditor())
  },
  closeScheduleEditor() {
    if (this.data.scheduleSaving) return
    this.cancelScheduleDrag()
    this._scheduleEditorSession = (this._scheduleEditorSession || 0) + 1
    this.setData({ scheduleEditing:false, replaceRound:null, replaceSlots:[], replaceOptions:[] })
  },
  syncScheduleEditor(snapshot) {
    if (!this.data.scheduleEditing) return
    if (snapshot.id !== this._scheduleEditMatchId) {
      this.cancelScheduleDrag()
      this._scheduleEditorSession = (this._scheduleEditorSession || 0) + 1
      this.setData({ scheduleEditing:false, replaceRound:null, scheduleSaving:false })
    } else if (snapshot.revision !== this._scheduleEditRevision) {
      this.cancelScheduleDrag()
      this.setData({ scheduleEditStale:true })
    }
  },
  async reloadScheduleEditor() {
    if (this.data.scheduleSaving) return
    await this.refresh()
    this.openScheduleEditor()
  },
  measureScheduleEditor() {
    if (!this.createSelectorQuery || !this.data.scheduleEditing) return
    const session = this._scheduleEditorSession
    const query = this.createSelectorQuery()
    query.select('.schedule-edit-scroll').boundingClientRect()
    query.selectAll('.schedule-edit-row').boundingClientRect()
    query.exec(results => {
      if (!this.data.scheduleEditing || this._scheduleEditorSession !== session || this._scheduleDrag || !results || !results[0] || !results[1]?.length) return
      const [viewport, rows] = results
      this._scheduleGeometry = { top:viewport.top, bottom:viewport.bottom, rowHeight:rows[0].height }
    })
  },
  onEditorScroll(e) {
    this._scheduleScrollTop = Number(e.detail.scrollTop) || 0
    this.positionScheduleDrag()
  },
  onPageScroll(e) {
    const scrollTop = Number(e.scrollTop) || 0
    const delta = scrollTop - (this._schedulePageScroll || 0)
    this._schedulePageScroll = scrollTop
    if (this._scheduleGeometry) {
      this._scheduleGeometry.top -= delta
      this._scheduleGeometry.bottom -= delta
      this.positionScheduleDrag()
    }
  },
  moveScheduleRound(roundId, targetIndex) {
    if (this.data.scheduleSaving || this.data.scheduleEditStale) return
    const rounds = this.data.scheduleEditRounds
    const slots = rounds.map((round,i) => editableRound(round) ? i : -1).filter(i => i >= 0)
    const from = slots.findIndex(i => String(rounds[i].id) === String(roundId))
    const to = slots.indexOf(Number(targetIndex))
    if (from < 0 || to < 0 || from === to) return
    const editable = slots.map(i => rounds[i])
    const [moved] = editable.splice(from,1)
    editable.splice(to,0,moved)
    let cursor = 0
    const reordered = rounds.map(round => editableRound(round) ? { ...editable[cursor++], seq:round.seq } : round)
    this.setData({ scheduleEditRounds:projectRounds(reordered) })
  },
  startScheduleDrag(e) {
    if (this.data.scheduleDragging || this.data.scheduleSaving || this.data.scheduleEditStale || this.data.replaceRound || !this._scheduleGeometry) return
    const round = this.data.scheduleEditRounds.find(item => String(item.id) === String(e.currentTarget.dataset.id))
    const y = Number(e.touches?.[0]?.clientY)
    if (!editableRound(round) || !Number.isFinite(y)) return
    const original = this.data.scheduleEditRounds
    const index = original.indexOf(round)
    const { top, rowHeight } = this._scheduleGeometry
    this._scheduleDrag = { id:round.id, y, original, index,
      grabOffset:y-top+(this._scheduleScrollTop||0)-index*rowHeight }
    this.setData({ scheduleDragging:true, scheduleDragId:round.id, scheduleDragSettling:false,
      scheduleDragRows:original.map(item=>({...item,dragOffset:0})),
      scheduleDropTop:index*rowHeight, scheduleDropSeq:round.seqLabel, scheduleDragBoundary:'' })
  },
  moveScheduleDrag(e) {
    if (!this._scheduleDrag || this.data.scheduleDragSettling) return
    const y = Number(e.touches?.[0]?.clientY)
    if (!Number.isFinite(y)) return
    this._scheduleDrag.y = y
    this.positionScheduleDrag()
    this.scheduleDragScroll()
  },
  positionScheduleDrag() {
    const drag = this._scheduleDrag, box = this._scheduleGeometry
    if (!drag || !box || !box.rowHeight || this.data.scheduleDragSettling) return
    const rounds = this.data.scheduleEditRounds
    const available = rounds.map((round,i) => editableRound(round) ? i : -1).filter(i => i>=0)
    const scroll = this._scheduleScrollTop || 0
    const rawTop = drag.y-box.top+scroll-drag.grabOffset
    // Keep the complete card inside both the editable range and visible viewport.
    const minTop = Math.max(available[0]*box.rowHeight,scroll)
    const maxTop = Math.max(minTop,Math.min(available[available.length-1]*box.rowHeight,
      scroll+box.bottom-box.top-box.rowHeight))
    const cardTop = Math.max(minTop,Math.min(maxTop,rawTop))
    const index = Math.floor((cardTop+box.rowHeight/2)/box.rowHeight)
    // Recorded slots never move, even when unscored games cross over them.
    const target = available.reduce((best,i) => Math.abs(i-index)<Math.abs(best-index) ? i : best, available[0])
    this.moveScheduleRound(drag.id,target)
    const order = this.data.scheduleEditRounds
    const indices = new Map(order.map((round,i)=>[round.id,i]))
    this.setData({
      scheduleDragRows:drag.original.map((round,i)=>({ ...order[indices.get(round.id)],
        dragOffset:round.id===drag.id ? cardTop-drag.index*box.rowHeight : (indices.get(round.id)-i)*box.rowHeight })),
      scheduleDropTop:target*box.rowHeight, scheduleDropSeq:order[target].seqLabel,
      scheduleDragBoundary:rawTop<minTop ? 'top' : rawTop>maxTop ? 'bottom' : ''
    })
  },
  scheduleDragScroll() {
    if (this._scheduleDragTimer || !this._scheduleDrag || this.data.scheduleDragSettling) return
    const { y } = this._scheduleDrag, box = this._scheduleGeometry
    const direction = y < box.top+40 ? -1 : y > box.bottom-40 ? 1 : 0
    if (!direction) return
    const maxScroll = Math.max(0,this.data.scheduleEditRounds.length*box.rowHeight-(box.bottom-box.top))
    const next = Math.max(0,Math.min(maxScroll,(this._scheduleScrollTop||0)+direction*18))
    if (next === (this._scheduleScrollTop||0)) return
    this._scheduleScrollTop = next
    this.setData({ editorScrollTop:next })
    this.positionScheduleDrag()
    this._scheduleDragTimer = setTimeout(() => {
      this._scheduleDragTimer = null
      this.scheduleDragScroll()
    },60)
  },
  clearScheduleDrag() {
    if (this._scheduleDragTimer) clearTimeout(this._scheduleDragTimer)
    if (this._scheduleDropTimer) clearTimeout(this._scheduleDropTimer)
    this._scheduleDragTimer = null
    this._scheduleDropTimer = null
    if (this._scheduleDrag?.resolveDrop) this._scheduleDrag.resolveDrop(false)
    this._scheduleDrag = null
    this.setData({ scheduleDragging:false, scheduleDragId:null, scheduleDragRows:[],
      scheduleDragSettling:false, scheduleDragBoundary:'' })
  },
  cancelScheduleDrag() {
    const drag = this._scheduleDrag
    this.clearScheduleDrag()
    if (drag) this.setData({ scheduleEditRounds:drag.original })
  },
  endScheduleDrag() {
    const drag = this._scheduleDrag
    if (!drag) return Promise.resolve(false)
    if (drag.dropPromise) return drag.dropPromise
    const changed = drag.original.some((round,i) => round.id !== this.data.scheduleEditRounds[i].id)
    if (this._scheduleDragTimer) clearTimeout(this._scheduleDragTimer)
    this._scheduleDragTimer = null
    const index = this.data.scheduleEditRounds.findIndex(round=>round.id===drag.id)
    this.setData({ scheduleDragSettling:true, scheduleDragBoundary:'',
      scheduleDragRows:this.data.scheduleDragRows.map(round=>round.id===drag.id ?
        {...round,dragOffset:(index-drag.index)*this._scheduleGeometry.rowHeight} : round) })
    drag.dropPromise = new Promise(resolve=>{
      drag.resolveDrop = resolve
      this._scheduleDropTimer = setTimeout(async()=>{
        drag.resolveDrop = null
        this.clearScheduleDrag()
        resolve(changed ? await this.saveScheduleOrder() : false)
      },160)
    })
    return drag.dropPromise
  },
  editorIsCurrent() {
    return this.data.match && this.data.match.id === this._scheduleEditMatchId &&
      this.data.match.revision === this._scheduleEditRevision && !this.data.scheduleEditStale
  },
  async saveManualEdit(action, payload, notice) {
    if (this.data.scheduleSaving || this.data.scoreSaving) return false
    if (this._rosterSavePending) {
      this.cancelScheduleDrag()
      this.showError(new Error('名单正在保存，请稍候再调整'))
      this.setData({ scheduleEditRounds:projectRounds(this.data.rounds) })
      return false
    }
    if (!this.editorIsCurrent()) {
      this.setData({ scheduleEditStale:true })
      this.showError(new Error('赛程已更新，请重新载入后再调整'))
      return false
    }
    const matchId = this._scheduleEditMatchId
    const session = this._scheduleEditorSession
    const saveVersion = this._rosterSaveVersion || 0
    const isCurrent = () => this.data.match?.id === matchId && this._scheduleEditorSession === session
    this.setData({ scheduleSaving:true, error:'' })
    try {
      const result = await this.call(action,{ matchId, revision:this._scheduleEditRevision, ...payload })
      if (!isCurrent()) return false
      const applied = this.applyAsyncSnapshot(result.match,matchId,saveVersion)
      // A newer poll may arrive before this write response. Show that snapshot.
      this._scheduleEditRevision = this.data.match.revision
      this.setData({ scheduleEditRounds:projectRounds(this.data.rounds), scheduleEditStale:false,
        replaceRound:null, replaceSlots:[], replaceOptions:[], notice:applied === false ? '赛程已有新调整，请核对当前列表' : notice },
      () => { if (isCurrent()) this.measureScheduleEditor() })
      return true
    } catch (error) {
      if (isCurrent()) {
        this.setData({ scheduleEditStale:true })
        this.showError(error)
      }
      return false
    } finally {
      if (isCurrent()) this.setData({ scheduleSaving:false })
    }
  },
  saveScheduleOrder() {
    const roundIds = this.data.scheduleEditRounds.filter(editableRound).map(round => round.id)
    return this.saveManualEdit('reorderRounds',{roundIds},'顺序已更新，第一场未记分比赛正在上场')
  },
  openPlayerEditor(e) {
    if (this.data.scheduleDragging || this.data.scheduleSaving || !this.editorIsCurrent()) return
    const round = this.data.scheduleEditRounds.find(item => String(item.id) === String(e.currentTarget.dataset.id))
    if (!editableRound(round)) return
    const players = this.data.players.filter(player => player.status !== 'withdrawn').map(({id,name})=>({id,name}))
    this.setData({ replaceRound:round, replaceSlots:[round.p1,round.p2,round.p3,round.p4], replacePlayers:players })
    this.updateReplaceOptions()
  },
  updateReplaceOptions() {
    const players = this.data.replacePlayers
    this.setData({ replaceOptions:this.data.replaceSlots.map((id,index)=>({
      index, id, name:players.find(player=>player.id===id)?.name || '请选择球员',
      pickerIndex:Math.max(0,players.findIndex(player=>player.id===id))
    })) })
  },
  closePlayerEditor() {
    if (!this.data.scheduleSaving) this.setData({ replaceRound:null, replaceSlots:[], replaceOptions:[] })
  },
  changeReplacePlayer(e) {
    if (this.data.scheduleSaving || this.data.scheduleEditStale) return
    const index = Number(e.currentTarget.dataset.index)
    const player = this.data.replacePlayers[Number(e.detail.value)]
    if (!Number.isInteger(index) || index<0 || index>3 || !player) return
    const slots = this.data.replaceSlots.slice(), duplicate = slots.indexOf(player.id)
    if (duplicate >= 0 && duplicate !== index) slots[duplicate] = slots[index]
    slots[index] = player.id
    this.setData({replaceSlots:slots})
    this.updateReplaceOptions()
  },
  saveRoundPlayers() {
    const round = this.data.replaceRound, playerIds = this.data.replaceSlots.slice()
    if (!round) return Promise.resolve(false)
    if (playerIds.length!==4 || new Set(playerIds).size!==4) {
      this.showError(new Error('一局比赛必须选择 4 名不同球员'))
      return Promise.resolve(false)
    }
    return this.saveManualEdit('updateRoundPlayers',{roundId:round.id,playerIds},'本局球员已更新')
  }
}

module.exports = { editableRound, scheduleEditorData, scheduleEditorMethods }
