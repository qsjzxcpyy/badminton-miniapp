const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')

function loadPage() {
  const directory = path.resolve(__dirname, '../miniprogram/pages/index')
  let page
  vm.runInNewContext(fs.readFileSync(path.join(directory, 'index.js'), 'utf8'), {
    Page: definition => { page = definition },
    wx: { pageScrollTo() {} },
    require: request => require(path.resolve(directory, request))
  })
  page.setData = (patch, callback) => { Object.assign(page.data, patch); if (callback) callback() }
  page.applySnapshot({
    id:'manual-ui', revision:7, players:[
      {id:1,name:'P1',level:'M',status:'active'},
      {id:2,name:'P2',level:'M',status:'active'},
      {id:3,name:'P3',level:'M',status:'active'},
      {id:4,name:'P4',level:'M',status:'active'},
      {id:5,name:'P5',level:'M',status:'active'},
      {id:6,name:'P6',level:'M',status:'active'}
    ], ranking:[], rounds:[
      {id:1,seq:1,p1:1,p2:2,p3:3,p4:4,status:'completed',score1:21,score2:18},
      {id:2,seq:2,p1:1,p2:2,p3:5,p4:6,status:'active',score1:null,score2:null},
      {id:3,seq:3,p1:3,p2:4,p3:5,p4:6,status:'pending',score1:null,score2:null}
    ]
  })
  return page
}

test('schedule editor exposes all unscored games and moving the active game changes the first active game', () => {
  const page = loadPage()
  page.openScheduleEditor()
  assert.deepEqual(page.data.scheduleEditRounds.map(round => round.id), [1,2,3])
  page.moveScheduleRound(3, 1)
  assert.deepEqual(page.data.scheduleEditRounds.map(round => round.id), [1,3,2])
  assert.equal(page.data.scheduleEditRounds[1].status, 'active')
  assert.equal(page.data.scheduleEditRounds[2].status, 'pending')
})

test('replacing the active lineup clears an in-progress score draft and sends four unique players', async () => {
  const page = loadPage()
  page.beginScoreDraft()
  page.onInput({ currentTarget:{dataset:{field:'score1'}}, detail:{value:'11'} })
  page.openScheduleEditor()
  page.openPlayerEditor({ currentTarget:{dataset:{id:2}} })
  page.data.replaceSlots = [3,4,5,6]
  let request
  page.call = async (action, payload) => {
    request = { action, payload }
    const match=structuredClone(page.data.match)
    Object.assign(match.rounds[1],{p1:3,p2:4,p3:5,p4:6});match.revision++
    return { match }
  }
  await page.saveRoundPlayers()
  assert.equal(request.action, 'updateRoundPlayers')
  assert.deepEqual(request.payload.playerIds, [3,4,5,6])
  assert.equal(Object.keys(page._scoreDraftFields).length,0)
  assert.equal(page.data.score1,'')
})

test('editing shows the global list while leaving the original name and status filters intact',()=>{
  const page=loadPage()
  page.choosePlayer({currentTarget:{dataset:{id:1}}})
  page.chooseFilter({currentTarget:{dataset:{filter:'completed'}}})
  page.openScheduleEditor()
  assert.equal(page.data.scheduleEditRounds.length,3)
  page.closeScheduleEditor()
  assert.equal(page.data.selectedPlayerId,1)
  assert.equal(page.data.scheduleFilter,'completed')
  assert.equal(page.data.filteredRounds.length,1)
})

test('an interleaved scored row stays in its exact slot when unscored games pass it',()=>{
  const page=loadPage(),snapshot=structuredClone(page.data.match)
  snapshot.rounds.push({...snapshot.rounds[0],id:4,seq:4},{...snapshot.rounds[2],id:5,seq:5})
  page.applySnapshot(snapshot);page.openScheduleEditor()
  page.moveScheduleRound(5,1)
  assert.deepEqual(Array.from(page.data.scheduleEditRounds,r=>r.id),[1,5,2,4,3])
  assert.deepEqual(Array.from(page.data.scheduleEditRounds,r=>r.seq),[1,2,3,4,5])
  assert.equal(page.data.scheduleEditRounds[1].statusText,'正在上场')
  assert.equal(page.data.scheduleEditRounds[1].seqLabel,'02')
})

test('polling a lineup change clears the score draft even though the active game ID is unchanged',()=>{
  const page=loadPage()
  page.onInput({currentTarget:{dataset:{field:'score1'}},detail:{value:'14'}})
  const snapshot=structuredClone(page.data.match)
  Object.assign(snapshot.rounds[1],{p1:3,p2:4});snapshot.revision++
  page.applySnapshot(snapshot)
  assert.equal(page.data.score1,'')
  assert.equal(page._scoreBaseline,undefined)
})

test('selecting a player already present swaps slots instead of duplicating a player',()=>{
  const page=loadPage();page.openScheduleEditor()
  page.openPlayerEditor({currentTarget:{dataset:{id:2}}})
  page.changeReplacePlayer({currentTarget:{dataset:{index:0}},detail:{value:1}})
  assert.deepEqual(Array.from(page.data.replaceSlots),[2,1,5,6])
  assert.equal(page.data.replaceOptions[0].name,'P2')
  assert.equal(page.data.replaceOptions[0].pickerIndex,1)
})

test('a newer polled revision cannot silently authorize a stale reordering',async()=>{
  const page=loadPage();page.openScheduleEditor();page.moveScheduleRound(3,1)
  page.applySnapshot({...structuredClone(page.data.match),revision:8})
  let calls=0
  page.call=async()=>{calls++;throw new Error('Must not write a stale edit')}
  page.showError=error=>page.setData({error:error.message})
  assert.equal(await page.saveScheduleOrder(),false)
  assert.equal(calls,0)
  assert.equal(page.data.scheduleEditStale,true)
})

test('a failed player save keeps the lineup draft and never retries the write',async()=>{
  const page=loadPage();page.openScheduleEditor();page.openPlayerEditor({currentTarget:{dataset:{id:2}}})
  page.setData({replaceSlots:[3,4,5,6]})
  let calls=0
  page.call=async()=>{calls++;throw new Error('network timeout')}
  page.showError=error=>page.setData({error:error.message})
  assert.equal(await page.saveRoundPlayers(),false)
  assert.equal(calls,1)
  assert.deepEqual(Array.from(page.data.replaceSlots),[3,4,5,6])
  assert.equal(page.data.scheduleSaving,false)
})

test('a cancelled drag restores the draft and performs no cloud write',()=>{
  const page=loadPage();page.openScheduleEditor()
  page.call=()=>{throw new Error('Cancelled drag must not write')}
  page._scheduleGeometry={top:100,bottom:322,rowHeight:74}
  page.startScheduleDrag({currentTarget:{dataset:{id:2}},touches:[{clientY:210}]})
  page.moveScheduleDrag({touches:[{clientY:300}]})
  page.cancelScheduleDrag()
  assert.deepEqual(Array.from(page.data.scheduleEditRounds,r=>r.id),[1,2,3])
  assert.equal(page.data.scheduleDragging,false)
})

test('dragged card follows short finger movements before a swap, then neighbors yield into the vacant slot',()=>{
  const page=loadPage();page.openScheduleEditor()
  page._scheduleGeometry={top:100,bottom:322,rowHeight:74}
  page.startScheduleDrag({currentTarget:{dataset:{id:2}},touches:[{clientY:210}]})
  page.moveScheduleDrag({touches:[{clientY:228}]})
  assert.equal(page.data.scheduleDragRows.find(r=>r.id===2).dragOffset,18)
  assert.deepEqual(page.data.scheduleEditRounds.map(r=>r.id),[1,2,3])
  page.moveScheduleDrag({touches:[{clientY:270}]})
  assert.deepEqual(page.data.scheduleDragRows.map(r=>r.id),[1,2,3],'physical rows keep their touch targets')
  assert.equal(page.data.scheduleDragRows.find(r=>r.id===2).dragOffset,60)
  assert.equal(page.data.scheduleDragRows.find(r=>r.id===3).dragOffset,-74)
  assert.deepEqual(page.data.scheduleEditRounds.map(r=>r.id),[1,3,2])
  page.cancelScheduleDrag()
})

test('drag boundaries stop the card at the editable range without shifting recorded slots',()=>{
  const page=loadPage();page.openScheduleEditor()
  page._scheduleGeometry={top:100,bottom:322,rowHeight:74}
  page.startScheduleDrag({currentTarget:{dataset:{id:2}},touches:[{clientY:210}]})
  page.moveScheduleDrag({touches:[{clientY:-300}]})
  assert.equal(page.data.scheduleDragRows.find(r=>r.id===2).dragOffset,0)
  assert.equal(page.data.scheduleDragRows[0].dragOffset,0)
  assert.equal(page.data.scheduleDragBoundary,'top')
  page.moveScheduleDrag({touches:[{clientY:900}]})
  assert.equal(page.data.scheduleDragRows.find(r=>r.id===2).dragOffset,74)
  assert.equal(page.data.scheduleDragRows[0].dragOffset,0)
  assert.equal(page.data.scheduleDragBoundary,'bottom')
  page.cancelScheduleDrag()
  assert.deepEqual(page.data.scheduleDragRows,[])
})

test('closing during drop animation cancels the pending save and clears all drag state',async()=>{
  const page=loadPage();page.openScheduleEditor()
  page._scheduleGeometry={top:100,bottom:322,rowHeight:74}
  page.call=()=>{throw new Error('Closing before drop settles must not write')}
  page.startScheduleDrag({currentTarget:{dataset:{id:2}},touches:[{clientY:210}]})
  page.moveScheduleDrag({touches:[{clientY:270}]})
  const drop=page.endScheduleDrag()
  assert.equal(page.data.scheduleDragSettling,true)
  assert.equal(page.data.scheduleDragRows.find(r=>r.id===2).dragOffset,74)
  page.closeScheduleEditor()
  assert.equal(await drop,false)
  assert.equal(page.data.scheduleDragging,false)
  assert.equal(page.data.scheduleDragSettling,false)
  assert.deepEqual(page.data.scheduleEditRounds.map(r=>r.id),[1,2,3])
})

test('reversing a drag yields back smoothly and keeps an interleaved scored card fixed',()=>{
  const page=loadPage(),snapshot=structuredClone(page.data.match)
  snapshot.rounds.push({...snapshot.rounds[0],id:4,seq:4},{...snapshot.rounds[2],id:5,seq:5})
  page.applySnapshot(snapshot);page.openScheduleEditor()
  page._scheduleGeometry={top:100,bottom:470,rowHeight:74}
  page.startScheduleDrag({currentTarget:{dataset:{id:5}},touches:[{clientY:432}]})
  page.moveScheduleDrag({touches:[{clientY:210}]})
  assert.deepEqual(page.data.scheduleEditRounds.map(r=>r.id),[1,5,2,4,3])
  assert.equal(page.data.scheduleDragRows.find(r=>r.id===4).dragOffset,0)
  assert.equal(page.data.scheduleDragRows.find(r=>r.id===2).dragOffset,74)
  assert.equal(page.data.scheduleDragRows.find(r=>r.id===3).dragOffset,148)
  page.moveScheduleDrag({touches:[{clientY:432}]})
  assert.deepEqual(page.data.scheduleEditRounds.map(r=>r.id),[1,2,3,4,5])
  assert.ok(page.data.scheduleDragRows.every(r=>r.dragOffset===0))
  page.cancelScheduleDrag()
})

test('dropping a moved row saves the entire unscored order with the captured revision',async()=>{
  const page=loadPage();page.openScheduleEditor()
  page._scheduleGeometry={top:100,bottom:322,rowHeight:74}
  let request
  page.call=async(action,payload)=>{
    request={action,payload}
    const snapshot=structuredClone(page.data.match)
    snapshot.rounds=[snapshot.rounds[0],{...snapshot.rounds[2],seq:2,status:'active'},{...snapshot.rounds[1],seq:3,status:'pending'}]
    snapshot.revision++
    return {match:snapshot}
  }
  page.startScheduleDrag({currentTarget:{dataset:{id:2}},touches:[{clientY:210}]})
  page.moveScheduleDrag({touches:[{clientY:300}]})
  await page.endScheduleDrag()
  assert.equal(request.action,'reorderRounds')
  assert.deepEqual(Array.from(request.payload.roundIds),[3,2])
  assert.equal(request.payload.revision,7)
  assert.equal(page.data.currentRound.id,3)
  assert.equal(page.data.scheduleEditing,true)
})

test('manual editing failures explain the next action without showing SDK diagnostics',()=>{
  const {friendlyErrorMessage}=require('../miniprogram/pages/index/error-message')
  for(const [reason,expected] of [
    ['已记录比分的小局不能换人','这局已记录比分，不能换人或调整顺序'],
    ['一局比赛必须选择 4 名不同球员','请选择 4 名不同球员'],
    ['只能选择当前正常参赛的球员','名单已更新，请重新载入后选择球员'],
    ['赛程已更新，请重新载入后再调整','赛程已更新，请重新载入后再调整']
  ]) assert.equal(friendlyErrorMessage(new Error('cloud.callFunction:fail '+reason+' internal stack')),expected)
})

test('outer page scrolling updates drag coordinates before the next touch movement',()=>{
  const page=loadPage();page.openScheduleEditor()
  page._scheduleGeometry={top:100,bottom:322,rowHeight:74}
  page.onPageScroll({scrollTop:74})
  page.startScheduleDrag({currentTarget:{dataset:{id:3}},touches:[{clientY:211}]})
  page.moveScheduleDrag({touches:[{clientY:212}]})
  assert.deepEqual(Array.from(page.data.scheduleEditRounds,r=>r.id),[1,2,3])
  page.cancelScheduleDrag()
})

test('manual writes wait for a pending roster save to finish without discarding edits',async()=>{
  const page=loadPage();page.openScheduleEditor();page.moveScheduleRound(3,1)
  page._rosterSavePending=1
  page.data.players[0].level='H'
  let requests=0
  page.call=async()=>{requests++;return {match:structuredClone(page.data.match)}}
  page.showError=error=>page.setData({error:error.message})
  assert.equal(await page.saveScheduleOrder(),false)
  assert.equal(requests,0)
  assert.equal(page.data.players[0].level,'H')
})

test('a response from an earlier editor visit cannot clear a new draft for the same match',async()=>{
  const page=loadPage();page.openScheduleEditor();page.moveScheduleRound(3,1)
  let resolve
  page.call=()=>new Promise(r=>{resolve=r})
  const old=structuredClone(page.data.match),pending=page.saveScheduleOrder()
  page.applySnapshot({...structuredClone(old),id:'another-match'})
  page.applySnapshot(old);page.openScheduleEditor()
  page.openPlayerEditor({currentTarget:{dataset:{id:2}}})
  page.setData({replaceSlots:[3,4,5,6]})
  resolve({match:{...old,revision:8}})
  assert.equal(await pending,false)
  assert.equal(page.data.replaceRound.id,2)
  assert.deepEqual(Array.from(page.data.replaceSlots),[3,4,5,6])
})

test('a delayed layout measurement cannot replace geometry from a newly opened editor',()=>{
  const page=loadPage(),callbacks=[]
  page.createSelectorQuery=()=>({select(){return this},selectAll(){return this},boundingClientRect(){return this},exec(callback){callbacks.push(callback)}})
  page.openScheduleEditor();page.closeScheduleEditor();page.openScheduleEditor()
  callbacks[1]([{top:200,bottom:600},[{height:74}]])
  callbacks[0]([{top:10,bottom:400},[{height:74}]])
  assert.equal(page._scheduleGeometry.top,200)
})
