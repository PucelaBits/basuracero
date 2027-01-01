const fs=require('fs');const path=require('path');
const script=fs.readFileSync(path.join(__dirname,'../../scripts/notification-n8n-rules.js.txt'),'utf8');
test('offline Code node prioritizes automatic work over manual FIFO on all pages',()=>{
 const base={state:'activa',consentedAt:1,reminderAt:2,jobs:{reminder:'sent'}};
 const input=[{json:{now:10,items:[{...base,subscriptionId:'manual-later',manualEligible:true,manualOrder:1,jobs:{...base.jobs,manual:'pending'}},{...base,subscriptionId:'event',firstNeighborVoteId:2}]}},{json:{now:10,items:[{...base,state:'solucionada',subscriptionId:'closure'},{...base,subscriptionId:'manual-first',manualEligible:true,manualOrder:0,jobs:{...base.jobs,manual:'pending'}},{...base,subscriptionId:'paused',manualEligible:false,jobs:{...base.jobs,manual:'pending'}}]}}];
 const out=new Function('$input',script)({all:()=>input});
 expect(out.map(x=>[x.json.subscriptionId,x.json.kind])).toEqual([['event','event'],['closure','closure'],['manual-first','manual'],['manual-later','manual']]);
});


test('municipal work is optional, follows ordinary notices across pages and precedes manual only when no ordinary notice applies',()=>{
 const base={state:'activa',consentedAt:1,reminderAt:100,jobs:{},municipalEligible:true};
 const input=[{json:{now:10,items:[{...base,subscriptionId:'city'},{...base,subscriptionId:'no-city',municipalEligible:false},{...base,subscriptionId:'event',firstNeighborVoteId:2},{...base,subscriptionId:'spent',jobs:{municipal:'sent'}}]}},{json:{now:10,items:[{...base,state:'solucionada',subscriptionId:'closure'},{...base,subscriptionId:'week',reminderAt:5},{...base,subscriptionId:'manual',municipalEligible:false,manualEligible:true,manualOrder:0,jobs:{manual:'pending'}},{...base,subscriptionId:'both',manualEligible:true,jobs:{manual:'pending'}}]}}];
 const out=new Function('$input',script)({all:()=>input});
 expect(out.map(x=>[x.json.subscriptionId,x.json.kind])).toEqual([['event','event'],['closure','closure'],['week','reminder'],['city','municipal'],['both','municipal'],['manual','manual']]);
 expect(out.map(x=>x.pairedItem.item)).toEqual([0,1,1,0,1,1]);
});

test('reopened follow-up only requests closure with exact round, never another reminder',()=>{
 const base={state:'solucionada',consentedAt:1,reminderAt:1,firstNeighborVoteId:1,manualEligible:true,municipalEligible:true,jobs:{}};
 const input=[{json:{now:10,items:[{...base,subscriptionId:'round2',followupRound:2},{...base,subscriptionId:'round3',followupRound:3,jobs:{closure:'pending'}},{...base,subscriptionId:'done',followupRound:2,jobs:{closure:'sent'}},{...base,subscriptionId:'open',followupRound:2,state:'activa'},{...base,subscriptionId:'bad',followupRound:1},{...base,subscriptionId:'bad2',followupRound:'3'},{...base,subscriptionId:'legacy'}]}}];
 const out=new Function('$input',script)({all:()=>input});
 expect(out.map(x=>x.json)).toEqual([{subscriptionId:'round2',kind:'closure',round:2},{subscriptionId:'round3',kind:'closure',round:3},{subscriptionId:'legacy',kind:'closure',eventId:null}]);
});
