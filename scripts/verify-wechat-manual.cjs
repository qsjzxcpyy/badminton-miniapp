// Isolated simulator UI verification. No real match writes; restore page and API mocks.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {execFileSync} = require('node:child_process')
const {decorateMatch,filterRounds} = require('../miniprogram/pages/index/view-model')
const {reorderRounds,updateRoundPlayers}=require('../cloudfunctions/match/schedule-edit')
const project = path.resolve(__dirname,'..')
const output = path.join(project,'.local/manual-schedule-20261119/ui')
fs.mkdirSync(output,{recursive:true})
let lastToolAt=0
function tool(name,options={}) {
  // Keep headroom below the IDE's shared 60-calls/minute limit.
  const pause=1500-(Date.now()-lastToolAt)
  if(pause>0)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,pause)
  lastToolAt=Date.now()
  const args=[path.join(__dirname,'wechat-cloud-tool.cjs'),name,'--project',project]
  for (const [key,value] of Object.entries(options)) {
    if (['args','detail','result','touches','changed-touches'].includes(key)) {
      const file=path.join(output,key+'.json')
      fs.writeFileSync(file,JSON.stringify(value));args.push('--'+key+'-file',file)
    } else args.push('--'+key,String(value))
  }
  let text
  try { text=execFileSync(process.execPath,args,{encoding:'utf8',timeout:55000,stdio:['pipe','pipe','pipe']}) }
  catch(error) { throw new Error(String(error.stdout||error.message)) }
  const wrapper=JSON.parse(text.slice(text.indexOf('{')))
  assert.equal(wrapper.ok,true,text);assert.notEqual(wrapper.result?.success,false,text)
  return wrapper.result
}
const evaluate=(fn,...args)=>tool('automation_evaluate',{'fn-source':fn.toString(),args}).result.result
const data=key=>tool('automation_page_action',{action:'getData',...(key?{'data-path':key}:{})}).data
const setData=patch=>tool('automation_page_action',{action:'setData',patch:JSON.stringify(patch)})
const method=(name,...args)=>tool('automation_page_action',{action:'callMethod',method:name,args})
const element=(selector,action,options={})=>tool('automation_element_action',{selector,action,...options})
const tap=selector=>element(selector,'trigger',{type:'tap'})
const capture=name=>tool('simulator_screenshot',{path:path.join(output,name+'.jpg'),wait:1})
const fixture={id:'manual-ui-anonymous-only',name:'赛程调整测试',revision:7,players:Array.from({length:6},(_,i)=>({id:i+1,name:'球友'+(i+1),status:'active'})),ranking:[],rounds:[
  {id:1,seq:1,p1:1,p2:2,p3:3,p4:4,status:'completed',score1:21,score2:18},
  ...Array.from({length:11},(_,i)=>({id:i+2,seq:i+2,p1:i%2?1:3,p2:i%2?2:4,p3:5,p4:6,status:i===0?'active':'pending',score1:null,score2:null}))
]}
let installed=false, mocked=false
const report={at:new Date().toISOString(),realCloudWrites:false,anonymous:true,checks:[]}
try {
  const backup=data()
  assert.ok(!backup.scoreSaving&&!backup.scheduleBusy,'Wait until pending work finishes')
  fs.writeFileSync(path.join(output,'page-backup.json'),JSON.stringify(backup))
  const reordered={...fixture,revision:8,rounds:reorderRounds(fixture.rounds,[3,2,...fixture.rounds.slice(3).map(r=>r.id)])}
  const replaced={...reordered,revision:9,rounds:updateRoundPlayers(reordered.rounds,3,[3,2,5,6],fixture.players.map(p=>p.id))}
  installed=true
  evaluate(function(text,responsesText){
    const pages=getCurrentPages(),page=pages[pages.length-1]
    page.__manualUiBackup={data:{...page.data},call:page.call,polling:!!page.data.pollTimer,
      scoreDraft:page._scoreDraftFields,scoreBaseline:page._scoreBaseline,editBaseline:page._editScoreBaseline,
      onEditorScroll:page.onEditorScroll}
    page.__manualScrollTrace=[]
    page.onEditorScroll=function(e){
      this.__manualScrollTrace.push({at:Date.now(),detail:e.detail,dragY:this._scheduleDrag?.y,command:this.data.editorScrollTop})
      return this.__manualUiBackup.onEditorScroll.call(this,e)
    }
    page.stopPolling()
    page.__manualUiFixture=JSON.parse(text)
    page.__manualUiRequests=[]
    page.__manualUiResponses=JSON.parse(responsesText)
    page.call=async function(action,payload){
      const match=this.__manualUiFixture
      this.__manualUiRequests.push({action,...payload})
      if(payload.matchId!==match.id)throw new Error('Only anonymous simulator fixture allowed')
      if(action!=='getMatch'&&payload.revision!==match.revision)throw new Error('Stale fixture revision')
      if(!['reorderRounds','updateRoundPlayers','getMatch'].includes(action))throw new Error('Blocked real cloud action: '+action)
      if(action!=='getMatch')this.__manualUiFixture=this.__manualUiResponses.shift()
      return {ok:true,isCreator:false,match:this.__manualUiFixture}
    }
    return true
  },JSON.stringify(fixture),JSON.stringify([reordered,replaced]))
  tool('automation_wx_api',{action:'mock',method:'cloud.callFunction',result:{result:{ok:true,match:fixture}}})
  mocked=true
  const view=decorateMatch(fixture)
  setData({...view,match:fixture,isCreator:false,screen:'schedule',scheduleEditing:false,scheduleSaving:false,
    filteredRounds:filterRounds(view.rounds,'all',''),filteredRoundCount:view.rounds.length,
    selectedPlayerId:'',selectedPlayerName:'',scheduleFilter:'all',error:'',notice:'',score1:'',score2:'',editingRound:null})
  tap('.schedule-adjust-button')
  assert.equal(data('scheduleEditing'),true)
  assert.equal(data('scheduleEditRounds').length,12)
  capture('01-adjust-list')
  const handles=tool('automation_page_action',{action:'querySelectorAll',selector:'.schedule-drag-handle'}).elements
  assert.equal(handles.length,11)
  const handle='#schedule-handle-2'
  const initialOffset=element(handle,'offset'),initialSize=element(handle,'size')
  const viewport=element('.schedule-edit-scroll','offset'),viewportSize=element('.schedule-edit-scroll','size')
  const dragX=initialOffset.left+initialSize.width/2,dragY=initialOffset.top+initialSize.height/2
  const edgeY=viewport.top+viewportSize.height-10
  const draggedTop=element('#schedule-row-2','offset').top
  const neighborTop=element('#schedule-row-3','offset').top
  const touch=y=>({identifier:2,pageX:dragX,pageY:y,clientX:dragX,clientY:y})
  element(handle,'touchstart',{touches:[touch(dragY)]})
  element(handle,'touchmove',{touches:[touch(dragY+18)]})
  const shortMove=element('#schedule-row-2','offset').top-draggedTop
  assert.ok(Math.abs(shortMove-18)<2,'card must follow finger before changing order')
  assert.deepEqual(data('scheduleEditRounds').map(r=>r.id),fixture.rounds.map(r=>r.id))
  capture('01b-drag-follow')
  element(handle,'touchmove',{touches:[touch(dragY+60)]})
  capture('01c-neighbor-yield')
  const neighborMove=element('#schedule-row-3','offset').top-neighborTop
  fs.writeFileSync(path.join(output,'motion-observation.json'),JSON.stringify({shortMove,neighborMove,
    rows:data('scheduleDragRows'),geometry:evaluate(function(){const p=getCurrentPages();return p[p.length-1]._scheduleGeometry})},null,2))
  assert.ok(Math.abs(neighborMove+74)<2,'neighbor must visibly yield exactly one compact row')
  assert.ok(Math.abs(element('#schedule-row-2','offset').top-draggedTop-60)<2)
  element(handle,'trigger',{type:'touchcancel'})
  element(handle,'touchend',{'changed-touches':[touch(dragY+60)]})
  report.checks.push('native card follows finger by 18px without swapping; at 60px adjacent card yields upward by 74px')
  report.motion={shortMove,neighborMove,rowHeight:74}
  console.log('PASS native follow-finger and neighbor displacement')
  const lockedBefore=element('.schedule-locked-mark','offset').top
  element(handle,'touchstart',{touches:[{identifier:2,pageX:dragX,pageY:dragY,clientX:dragX,clientY:dragY}]})
  element(handle,'touchmove',{touches:[{identifier:2,pageX:dragX,pageY:edgeY,clientX:dragX,clientY:edgeY}]})
  const autoScroll=data('editorScrollTop')
  const lockedAfter=element('.schedule-locked-mark','offset').top
  fs.writeFileSync(path.join(output,'auto-scroll.json'),JSON.stringify({autoScroll,lockedBefore,lockedAfter}))
  assert.ok(autoScroll>0,'dragging near the lower edge must auto-scroll')
  assert.ok(lockedAfter<lockedBefore,'the visible scroll viewport must actually move')
  element(handle,'trigger',{type:'touchcancel'})
  element(handle,'touchend',{'changed-touches':[touch(edgeY)]})
  assert.deepEqual(data('scheduleEditRounds').map(r=>r.id),fixture.rounds.map(r=>r.id))
  element('.schedule-edit-scroll','scrollTo',{x:0,y:0})
  setData({editorScrollTop:0})
  report.checks.push('edge auto-scroll during native dragging; cancelled drag restores original order without writing')
  console.log('PASS native edge scrolling and cancellation')
  const offset=element(handle,'offset'),size=element(handle,'size')
  const x=offset.left+size.width/2,y=offset.top+size.height/2
  // This IDE injects an extra scroll for identifier 1, even with drag handlers disabled.
  // Identifier 2 avoids that simulator side effect in the independent control.
  element(handle,'touchstart',{touches:[{identifier:2,pageX:x,pageY:y,clientX:x,clientY:y}]})
  const dragState=()=>evaluate(function(){const pages=getCurrentPages(),p=pages[pages.length-1];return {geometry:p._scheduleGeometry,scroll:p._scheduleScrollTop,drag:p._scheduleDrag&&{id:p._scheduleDrag.id,y:p._scheduleDrag.y,index:p._scheduleDrag.index,grabOffset:p._scheduleDrag.grabOffset},editorScroll:p.data.editorScrollTop}})
  const startState={offset,size,dragging:data('scheduleDragging'),start:dragState()}
  element(handle,'touchmove',{touches:[{identifier:2,pageX:x,pageY:y+82,clientX:x,clientY:y+82}]})
  startState.afterMove=data('scheduleEditRounds').map(r=>r.id)
  startState.move=dragState()
  startState.scrollEvents=evaluate(function(){const p=getCurrentPages();return p[p.length-1].__manualScrollTrace})
  fs.writeFileSync(path.join(output,'drag-debug.json'),JSON.stringify(startState,null,2))
  assert.equal(startState.move.scroll,0,'dragging inside viewport must preserve scroll position')
  startState.draggingAfterMove=data('scheduleDragging')
  element(handle,'touchend',{'changed-touches':[{identifier:2,pageX:x,pageY:y+82,clientX:x,clientY:y+82}]})
  startState.afterDrop={dragging:data('scheduleDragging'),error:data('error'),revision:data('match').revision,requests:evaluate(function(){const p=getCurrentPages();return p[p.length-1].__manualUiRequests})}
  fs.writeFileSync(path.join(output,'drag-debug.json'),JSON.stringify(startState,null,2))
  const current=data('currentRound')
  assert.equal(current.id,3,'dragging must move the active game below the next game')
  assert.equal(data('match').revision,8)
  report.checks.push('participant native touch drag saves full unscored order and changes active game')
  capture('02-after-drag')
  tap('.schedule-replace-button')
  assert.equal(data('replaceRound').id,3)
  const slots=data('replaceSlots')
  assert.equal(slots.length,4)
  element('.replace-player-picker','trigger',{type:'change',detail:{value:2}})
  assert.equal(data('replaceOptions')[0].name,'球友3')
  capture('03-replace-players')
  tap('.primary-button')
  assert.equal(data().replaceRound,null)
  assert.equal(data('match').revision,9)
  assert.equal(new Set([data('currentRound').p1,data('currentRound').p2,data('currentRound').p3,data('currentRound').p4]).size,4)
  report.checks.push('native four-slot player editor saves current unscored lineup without levels')
  const recorded=data('match').rounds[0]
  assert.deepEqual(recorded,fixture.rounds[0])
  report.checks.push('recorded zero-independent scores, lineup and identity unchanged')
  const requests=evaluate(function(){const pages=getCurrentPages();return pages[pages.length-1].__manualUiRequests})
  report.requests=requests
  assert.equal(requests.filter(r=>r.action==='reorderRounds').length,1)
  assert.equal(requests.filter(r=>r.action==='updateRoundPlayers').length,1)
  assert.deepEqual(requests[0].roundIds,reordered.rounds.slice(1).map(r=>r.id))
  assert.equal(requests[1].roundId,3)
  assert.deepEqual(requests[1].playerIds,[3,2,5,6])
  fs.writeFileSync(path.join(output,'result.json'),JSON.stringify(report,null,2))
  console.log(JSON.stringify(report,null,2))
} finally {
  if(installed) {
    evaluate(function(){
      const pages=getCurrentPages(),page=pages[pages.length-1],backup=page.__manualUiBackup
      if(!backup)return false
      page.clearScheduleDrag();page.call=backup.call
      page.onEditorScroll=backup.onEditorScroll
      page._scoreDraftFields=backup.scoreDraft;page._scoreBaseline=backup.scoreBaseline;page._editScoreBaseline=backup.editBaseline
      if(backup.polling)page.startPolling()
      return true
    })
    const backup=JSON.parse(fs.readFileSync(path.join(output,'page-backup.json'),'utf8'))
    delete backup.pollTimer;delete backup.__webviewId__
    setData(backup)
  }
  if(mocked)tool('automation_wx_api',{action:'restore',method:'cloud.callFunction'})
}
