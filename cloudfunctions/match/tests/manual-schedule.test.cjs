const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

function fixture() {
  return { _id:'manual', creatorOpenId:'owner', revision:4, inviteCode:'123456',
    players:Array.from({length:7},(_,i)=>({id:i+1,name:`P${i+1}`,level:'M',status:i===6?'withdrawn':'active'})),
    rounds:[
      {id:101,seq:1,p1:1,p2:2,p3:3,p4:4,status:'completed',score1:0,score2:21},
      {id:102,seq:2,p1:1,p2:2,p3:5,p4:6,status:'active',score1:null,score2:null},
      {id:103,seq:3,p1:1,p2:3,p3:4,p4:6,status:'pending',score1:null,score2:null},
      {id:104,seq:4,p1:2,p2:3,p3:4,p4:5,status:'pending',score1:null,score2:null}
    ] }
}
function harness(match=fixture(), options={}) {
  const stored=structuredClone(match), directory=path.resolve(__dirname,'..')
  let writes=0
  const collection={doc:()=>({get:async()=>({data:structuredClone(stored)})}),where:query=>({update:async({data})=>{
    if(options.concurrent)stored.revision++
    if(query.revision!==stored.revision)return {stats:{updated:0}}
    writes++;Object.assign(stored,structuredClone(data));return {stats:{updated:1}}
  }})}
  const cloud={init(){},getWXContext:()=>({OPENID:'participant'}),database:()=>({collection:()=>collection})}
  const exports={}
  vm.runInNewContext(fs.readFileSync(path.join(directory,'index.js'),'utf8'),{exports,Date,Math,
    require:name=>name==='wx-server-sdk'?cloud:require(path.resolve(directory,name))})
  return {stored,writes:()=>writes,call:event=>exports.main({matchId:'manual',revision:4,...event})}
}

test('a participant can move the active unscored round and the first new round becomes active',async()=>{
  const {stored,call}=harness(),completed=structuredClone(stored.rounds[0])
  const response=await call({action:'reorderRounds',roundIds:[104,103,102]})
  assert.deepEqual(stored.rounds.map(r=>r.id),[101,104,103,102])
  assert.deepEqual(stored.rounds[0],completed)
  assert.deepEqual(stored.rounds.map(r=>r.seq),[1,2,3,4])
  assert.deepEqual(stored.rounds.map(r=>r.status),['completed','active','pending','pending'])
  assert.equal(stored.revision,5)
  assert.equal(response.isCreator,false)
  assert.ok(response.match.players.every(p=>!('level'in p)))
})

test('participant changes all four slots of the current round without changing other games or ranking',async()=>{
  const {stored,call}=harness(),before=structuredClone(stored.rounds)
  const result=await call({action:'updateRoundPlayers',roundId:102,playerIds:[6,5,4,3]})
  assert.deepEqual([stored.rounds[1].p1,stored.rounds[1].p2,stored.rounds[1].p3,stored.rounds[1].p4],[6,5,4,3])
  assert.equal(stored.rounds[1].status,'active')
  assert.deepEqual(stored.rounds.filter(r=>r.id!==102),before.filter(r=>r.id!==102))
  assert.equal(result.match.ranking.find(p=>p.id===1).games,1)
})

for(const roundIds of [[102,103],[102,103,103],[101,102,103],[102,103,999],null]){
  test(`malformed reorder ${JSON.stringify(roundIds)} leaves the stored schedule untouched`,async()=>{
    const {stored,call,writes}=harness(),before=structuredClone(stored)
    await assert.rejects(call({action:'reorderRounds',roundIds}),/未记分/)
    assert.deepEqual(stored,before);assert.equal(writes(),0)
  })
}
for(const playerIds of [[1,1,3,4],[1,2,3],[1,2,3,7],[1,2,3,999],['1',2,3,4]]){
  test(`invalid team ${JSON.stringify(playerIds)} is rejected without writing`,async()=>{
    const {stored,call,writes}=harness(),before=structuredClone(stored)
    await assert.rejects(call({action:'updateRoundPlayers',roundId:102,playerIds}),/4 名不同球员|正常参赛/)
    assert.deepEqual(stored,before);assert.equal(writes(),0)
  })
}
test('recorded zero scores lock the completed round against changing players',async()=>{
  const {stored,call,writes}=harness(),before=structuredClone(stored)
  await assert.rejects(call({action:'updateRoundPlayers',roundId:101,playerIds:[6,5,4,3]}),/已记录比分/)
  assert.deepEqual(stored,before);assert.equal(writes(),0)
})
for(const action of ['reorderRounds','updateRoundPlayers'])for(const revision of [undefined,3]){
  test(`${action} requires the current revision (${String(revision)})`,async()=>{
    const {call,writes}=harness()
    await assert.rejects(call({action,revision,roundIds:[103,102,104],roundId:102,playerIds:[1,2,3,4]}),/最新数据|数据已被其他人更新/)
    assert.equal(writes(),0)
  })
}
test('a simultaneous score prevents replacing the schedule with an old edit',async()=>{
  const {call,writes}=harness(fixture(),{concurrent:true})
  await assert.rejects(call({action:'reorderRounds',roundIds:[104,103,102]}),/数据已被其他人更新/)
  assert.equal(writes(),0)
})
test('scoring the new current round advances to the next round in the new order',async()=>{
  const {call,stored}=harness()
  await call({action:'reorderRounds',roundIds:[104,103,102]})
  await call({action:'saveScore',revision:5,roundId:104,score1:21,score2:19})
  assert.deepEqual(stored.rounds.filter(r=>r.status==='active').map(r=>r.id),[103])
  assert.equal(stored.rounds.find(r=>r.id===104).score1,21)
})

test('recorded rows in the middle retain their exact positions, IDs, scores and teams',async()=>{
  const match=fixture()
  match.rounds[2]={...match.rounds[2],status:'completed',score1:21,score2:0}
  const {call,stored}=harness(match),locked=structuredClone(stored.rounds[2])
  await call({action:'reorderRounds',roundIds:[104,102]})
  assert.deepEqual(stored.rounds.map(r=>r.id),[101,104,103,102])
  assert.deepEqual(stored.rounds[2],locked)
  assert.equal(stored.rounds[1].status,'active')
})

test('a numeric zero stored on an unfinished row still prevents changing its lineup',async()=>{
  const match=fixture()
  match.rounds[1].score1=0
  const {call,writes}=harness(match)
  await assert.rejects(call({action:'updateRoundPlayers',roundId:102,playerIds:[3,4,5,6]}),/已记录比分/)
  assert.equal(writes(),0)
})

test('a score draft for the previous lineup cannot score a manually replaced active round',async()=>{
  const {call,stored}=harness(),scoreBaseline=structuredClone(stored.rounds[1])
  await call({action:'updateRoundPlayers',roundId:102,playerIds:[3,4,5,6]})
  await assert.rejects(call({action:'saveScore',revision:undefined,roundId:102,scoreBaseline,score1:21,score2:18}),/该局数据已变更/)
  assert.equal(stored.rounds[1].score1,null)
})

test('inconsistent partial scores are preserved verbatim and require review before any reordering',async()=>{
  const match=fixture();match.rounds[1].score1=0
  const {call,stored,writes}=harness(match),before=structuredClone(stored)
  await assert.rejects(call({action:'reorderRounds',roundIds:[104,103]}),/比分记录不完整/)
  await assert.rejects(call({action:'updateRoundPlayers',roundId:104,playerIds:[1,2,3,4]}),/比分记录不完整/)
  assert.deepEqual(stored,before)
  assert.equal(writes(),0)
})
